// map.*: map sets (geo sets) - GeoJSON import with projection, extruded regions in style presets, borders,
// labels, rivers, markers, routes, mountains, and regions as addressable objects.
import { z } from 'zod';
import { SET_ONLY } from '../formats';
import { featuresCenter, readGeoJson, type GeoFeature } from '../map/geojson';
import { labelMesh, mapStylePresets, markerKinds, markerMesh, mountainMesh, objectsInRegion, regionCentroid, regionMesh, ribbonMesh, simplifyRings, inRegion, type MapStylePreset } from '../map/build';
import { project, type Projection } from '../map/projection';
import { resolveObjectIds } from '../refs';
import { ensureGroup, HEX_COLOR, makeObject, objectNames, plainMaterial, withMaterial, withObjects } from '../sets/docEdit';
import { setLibrary } from '../sets/library';
import { defaultSetSettings } from '../sets/schema';
import { mapFeatureKinds, mapStyles, type MapRegion, type MapSettings, type MapStyle, type SetSettings } from '../sets/types';
import type { DocState, SceneObject, Vec3 } from '../types';
import { defineCommand, docState, updateDocState } from './registry';

type Ring = [number, number][];

const lonLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const finiteVec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const color = z.string().regex(HEX_COLOR, 'must be a colour as #rrggbb');

const PLACE_HINT = 'Place it by "lonLat" [lon, lat] (projected like the regions) or by "position" [x, y, z] in set units; it stands on the region slab there.';

function mapOf(state: DocState): MapSettings {
  const map = state.set?.map;
  if (!map) throw new Error('This set is not a map yet: import regions with map_import_geojson first (or create it with set_new { preset: "map" })');
  return map;
}

const projectionOf = (state: DocState): Projection => ({ center: mapOf(state).center, unitMeters: state.set?.unitMeters ?? 1000 });

/** Larger side of all region outlines, in set units (1 if there are none). */
export function mapExtent(map: { readonly regions: Readonly<Record<string, Pick<MapRegion, 'rings'>>> }): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const region of Object.values(map.regions)) {
    for (const ring of region.rings) {
      for (const [x, z] of ring) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
    }
  }
  return Number.isFinite(minX) ? Math.max(maxX - minX, maxZ - minZ, 1e-6) : 1;
}

/** Heights of a map in set units for its style and extent. */
function dims(style: MapStylePreset, extent: number) {
  const thickness = style.thickness * extent;
  return { thickness, border: style.borderWidth * extent, lift: Math.max(thickness * 0.04, extent * 1e-5), label: extent * 0.018 };
}

const regionMaterialId = (region: Pick<MapRegion, 'objectId'>) => `map-region-${region.objectId}`;

/** Height of the map surface at a ground point: the top of the highest region slab there (raise included). */
function surfaceAt(state: DocState, map: MapSettings, point: [number, number]): number {
  const { thickness } = dims(mapStylePresets[map.style], mapExtent(map));
  let top = 0;
  for (const region of Object.values(map.regions)) if (inRegion(region, point)) top = Math.max(top, thickness + region.raise);
  return Object.keys(map.regions).length > 0 ? top : 0;
}

/** The region's slab, border and label meshes for a style (all in set coordinates, lifted by `raise` through their transform). */
function regionMeshes(region: Pick<MapRegion, 'rings' | 'name'>, style: MapStylePreset, extent: number, labels: boolean) {
  const d = dims(style, extent);
  const polygons = region.rings.map((ring) => [ring]);
  const slab = regionMesh(polygons, 0, d.thickness);
  const borderParts = region.rings.map((ring) => ribbonMesh(ring, d.thickness + d.lift, d.border, true));
  const border = { positions: borderParts.flatMap((m) => [...m.positions]), faces: [] as number[][] };
  let offset = 0;
  for (const part of borderParts) {
    for (const face of part.faces) border.faces.push(face.map((v) => v + offset));
    offset += part.positions.length / 3;
  }
  const label = labels ? labelMesh(region.name, d.label) : null;
  return { slab, border, label, dims: d };
}

/** Adds a region (slab, border, label) to the state. */
function addRegion(state: DocState, name: string, kind: MapRegion['kind'], rings: Ring[], color: string, labels: boolean, groups: { regions: string; borders: string; labels: string }): [DocState, MapRegion] {
  const map = state.set!.map!;
  const style = mapStylePresets[map.style];
  const extent = mapExtent({ regions: { ...map.regions, [name]: { rings } } });
  const built = regionMeshes({ name, rings }, style, extent, labels);
  const names = objectNames(state);
  const meta = { mapRegion: name, kind };
  const slab = makeObject(names, name, built.slab, { groupId: groups.regions, meta });
  const border = makeObject(names, `${name} Grenze`, built.border, { groupId: groups.borders, meta: { mapRegion: name, role: 'border' }, materialId: 'map-border' });
  const [cx, cz] = regionCentroid(rings);
  const label = built.label ? makeObject(names, `${name} Beschriftung`, built.label, { groupId: groups.labels, meta: { mapRegion: name, role: 'label' }, materialId: 'map-label', transform: { position: [cx, built.dims.thickness + built.dims.lift * 2, cz], rotation: [0, 0, 0], scale: [1, 1, 1] } }) : null;
  const region: MapRegion = { name, kind, rings, objectId: slab.id, borderId: border.id, ...(label ? { labelId: label.id } : {}), color, raise: 0 };
  let next = withMaterial(state, plainMaterial(regionMaterialId(region), name, color));
  next = withObjects(next, [{ ...slab, materialId: regionMaterialId(region) }, border, ...(label ? [label] : [])]);
  return [{ ...next, set: { ...next.set!, map: { ...next.set!.map!, regions: { ...next.set!.map!.regions, [name]: region } } } }, region];
}

/** Rebuilds every region for the map's current style and extent (after an import or a style change). */
function restyle(state: DocState, recolor: boolean): DocState {
  const map = state.set!.map!;
  const style = mapStylePresets[map.style];
  const extent = mapExtent(map);
  const objects = { ...state.objects };
  const regions: Record<string, MapRegion> = {};
  let materials = { ...state.materials };
  Object.values(map.regions).forEach((region, i) => {
    const color = recolor ? style.palette[i % style.palette.length] : region.color;
    regions[region.name] = { ...region, color };
    const built = regionMeshes(region, style, extent, region.labelId !== undefined);
    const lift = (obj: SceneObject | undefined, mesh: SceneObject['mesh'] | null, y = 0) => {
      if (!obj) return;
      const [x, , z] = obj.transform.position;
      objects[obj.id] = { ...obj, ...(mesh ? { mesh } : {}), transform: { ...obj.transform, position: [x, region.raise + y, z] } };
    };
    lift(objects[region.objectId], built.slab);
    lift(region.borderId ? objects[region.borderId] : undefined, built.border);
    if (region.labelId && objects[region.labelId]) lift(objects[region.labelId], built.label, built.dims.thickness + built.dims.lift * 2);
    materials[regionMaterialId(region)] = { ...(materials[regionMaterialId(region)] ?? plainMaterial(regionMaterialId(region), region.name, color)), baseColor: color };
  });
  materials = { ...materials, 'map-border': plainMaterial('map-border', 'Grenze', style.borderColor), 'map-label': plainMaterial('map-label', 'Beschriftung', style.labelColor), 'map-river': plainMaterial('map-river', 'Fluss', style.riverColor) };
  return { ...state, objects, materials, set: { ...state.set!, map: { ...map, regions } } };
}

/** Projects a feature's polygons (outer rings only) and simplifies them. */
function featureRings(feature: GeoFeature, projection: Projection, tolerance: number): Ring[] {
  return feature.polygons.map((polygon) => simplifyRings([polygon.rings[0].map((p) => project(projection, p))], tolerance)[0]).filter((ring) => ring.length >= 3);
}

/** A ground point from lonLat or position. */
function placePoint(state: DocState, p: { lonLat?: readonly [number, number]; position?: Vec3 }): { x: number; z: number; y?: number } {
  if (p.position) return { x: p.position[0], z: p.position[2], y: p.position[1] };
  if (p.lonLat) {
    const [x, z] = project(projectionOf(state), p.lonLat);
    return { x, z };
  }
  throw new Error('Give "lonLat" or "position"');
}

function requireRegion(state: DocState, name: string): MapRegion {
  const map = mapOf(state);
  const region = map.regions[name] ?? Object.values(map.regions).find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!region) throw new Error(`No region "${name}". Regions: ${Object.keys(map.regions).slice(0, 30).join(', ') || 'none'}`);
  return region;
}

function settingsOf(state: DocState): SetSettings {
  return state.set ?? defaultSetSettings;
}

async function readSource(p: { path?: string; geojson?: unknown }): Promise<unknown> {
  if (p.geojson !== undefined) return p.geojson;
  if (!p.path) throw new Error('Give "path" (a .geojson / .json file) or "geojson" (the data itself)');
  const reader = setLibrary.reader;
  if (!reader) throw new Error('Files can only be read in the desktop app; pass the data as "geojson"');
  return reader(p.path);
}

export const mapCommands = [
  defineCommand({
    id: 'map.import_geojson',
    title: 'GeoJSON importieren',
    description:
      'Import GeoJSON into the active MAP set (a set document; set_new { preset: "map" }): areas (Polygon/MultiPolygon: countries, states, districts) become extruded regions - one slab object per feature with border and label, addressable by name (map_region_set, map_region_objects) - lines (rivers) become ribbons, points (cities) become pin markers. ' +
      'PROJECTION: local equirectangular around `center` [lon, lat] (default: the centre of the data, or the map\'s existing centre): x = R·Δlon·cos(lat0) east, z = -R·Δlat (north = -Z), divided by the set\'s unitMeters (default 1000: 1 unit = 1 km). Error under ~1 % for a state, a few % at the edges of a country. ' +
      'Outlines are simplified (simplify: tolerance in set units; default by style). Returns { regions, rivers, cities, warnings }.',
    params: z.object({
      path: z.string().optional().describe('A .geojson or .json file.'),
      geojson: z.unknown().optional().describe('GeoJSON data (object or text) instead of a file.'),
      kind: z.enum([...mapFeatureKinds, 'auto']).default('auto').describe('What the features are; auto: areas = state, lines = river, points = city.'),
      nameProperty: z.string().optional().describe('Property that names a feature. Default: name, NAME, GEN, NAME_1, ...'),
      center: lonLat.optional(),
      unitMeters: z.number().positive().finite().optional().describe('Real metres per set unit; only for the first import into a map.'),
      style: z.enum(mapStyles).optional(),
      labels: z.boolean().default(true).describe('Add a label per region (and city).'),
      simplify: z.number().min(0).optional(),
      only: z.array(z.string()).optional().describe('Import only the features with these names.'),
    }),
    formats: SET_ONLY,
    async run(ctx, p) {
      const source = await readSource(p);
      const read = readGeoJson(source, { nameProperty: p.nameProperty, kind: p.kind });
      const features = p.only ? read.features.filter((f) => p.only!.some((n) => n.toLowerCase() === f.name.toLowerCase())) : read.features;
      if (features.length === 0) throw new Error(`Nothing to import: ${read.warnings.join('; ') || 'no matching features'}`);
      const before = docState(ctx);
      const settings = settingsOf(before);
      const fresh = !settings.map || Object.keys(settings.map.regions).length === 0;
      const center: [number, number] = p.center ? [p.center[0], p.center[1]] : fresh ? featuresCenter(features) : [settings.map!.center[0], settings.map!.center[1]];
      const style: MapStyle = p.style ?? settings.map?.style ?? 'lowpoly';
      const unitMeters = fresh ? (p.unitMeters ?? (settings.unitMeters === 1 ? 1000 : settings.unitMeters)) : settings.unitMeters;
      const projection: Projection = { center, unitMeters };
      const result = { regions: [] as string[], rivers: [] as string[], cities: [] as string[], warnings: read.warnings };
      updateDocState(ctx, (s0) => {
        let s: DocState = { ...s0, set: { ...settingsOf(s0), unitMeters, map: { center, style, regions: settingsOf(s0).map?.regions ?? {} } } };
        // Extent of what will be there, for the simplification tolerance and heights.
        const allRings = features.flatMap((f) => f.polygons.map((poly) => poly.rings[0].map((pt) => project(projection, pt))));
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const ring of allRings) for (const [x, z] of ring) [minX, maxX, minZ, maxZ] = [Math.min(minX, x), Math.max(maxX, x), Math.min(minZ, z), Math.max(maxZ, z)];
        const extent = Number.isFinite(minX) ? Math.max(maxX - minX, maxZ - minZ, mapExtent(s.set!.map!)) : mapExtent(s.set!.map!);
        const preset = mapStylePresets[style];
        const tolerance = p.simplify ?? preset.simplify * extent;
        let regionsGroup: string;
        let bordersGroup: string;
        let labelsGroup: string;
        [s, regionsGroup] = ensureGroup(s, 'Regionen');
        [s, bordersGroup] = ensureGroup(s, 'Grenzen');
        [s, labelsGroup] = ensureGroup(s, 'Beschriftungen');
        s = withMaterial(withMaterial(withMaterial(s, plainMaterial('map-border', 'Grenze', preset.borderColor)), plainMaterial('map-label', 'Beschriftung', preset.labelColor)), plainMaterial('map-river', 'Fluss', preset.riverColor));
        let index = Object.keys(s.set!.map!.regions).length;
        for (const feature of features) {
          if (feature.polygons.length > 0) {
            const rings = featureRings(feature, projection, tolerance);
            if (rings.length === 0) continue;
            let name = feature.name;
            for (let n = 2; s.set!.map!.regions[name]; n++) name = `${feature.name} ${n}`;
            [s] = addRegion(s, name, feature.kind === 'river' || feature.kind === 'city' ? 'state' : feature.kind, rings, preset.palette[index++ % preset.palette.length], p.labels, { regions: regionsGroup, borders: bordersGroup, labels: labelsGroup });
            result.regions.push(name);
          }
          if (feature.lines.length > 0) {
            let group: string;
            [s, group] = ensureGroup(s, 'Gewässer');
            const width = extent * 0.0025;
            const parts = feature.lines.map((line) => ribbonMesh(simplifyRings([line.map((pt) => project(projection, pt))], tolerance / 2)[0], 0, width));
            const positions = parts.flatMap((m) => [...m.positions]);
            const faces: number[][] = [];
            let offset = 0;
            for (const part of parts) {
              for (const face of part.faces) faces.push(face.map((v) => v + offset));
              offset += part.positions.length / 3;
            }
            const river = makeObject(objectNames(s), feature.name, { positions, faces }, { groupId: group, materialId: 'map-river', meta: { mapFeature: feature.name, kind: 'river' } });
            s = withObjects(s, [river]);
            result.rivers.push(river.name);
          }
          for (const point of feature.points) {
            let group: string;
            [s, group] = ensureGroup(s, 'Orte');
            const [x, z] = project(projection, point);
            const size = extent * 0.03;
            const y = surfaceAt(s, s.set!.map!, [x, z]);
            const pin = makeObject(objectNames(s), feature.name, markerMesh('pin', size), { groupId: group, materialId: 'map-label', transform: { position: [x, y, z], rotation: [0, 0, 0], scale: [1, 1, 1] }, meta: { mapFeature: feature.name, kind: 'city' } });
            const label = p.labels ? labelMesh(feature.name, extent * 0.012) : null;
            const labelObj = label ? makeObject(objectNames(s), `${feature.name} Beschriftung`, label, { groupId: group, materialId: 'map-label', transform: { position: [x, y + size * 0.05, z + size * 0.6], rotation: [0, 0, 0], scale: [1, 1, 1] }, meta: { mapFeature: feature.name, role: 'label' } }) : null;
            s = withObjects(s, [pin, ...(labelObj ? [labelObj] : [])]);
            result.cities.push(pin.name);
          }
        }
        // Heights follow the extent of the whole map: an import that grows the map restyles what was there.
        return restyle(s, false);
      });
      return result;
    },
  }),

  defineCommand({
    id: 'map.style',
    title: 'Kartenstil',
    description: 'Restyle the whole map: "lowpoly" (chunky slabs, bright flat colours), "relief" (higher slabs, earthy tones) or "paper" (flat cream paper, ink borders). Region colours are reset to the style palette unless keepColors is true.',
    params: z.object({ style: z.enum(mapStyles), keepColors: z.boolean().default(false) }),
    formats: SET_ONLY,
    run(ctx, p) {
      mapOf(docState(ctx));
      updateDocState(ctx, (s) => restyle({ ...s, set: { ...s.set!, map: { ...s.set!.map!, style: p.style } } }, !p.keepColors));
      return { style: p.style };
    },
  }),

  defineCommand({
    id: 'map.region_set',
    title: 'Region ändern',
    description: 'Change a map region: its colour, how high it is raised (set units; animatable afterwards with anim_set_key on its slab, border and label, which move together through their position Y) and whether it is visible.',
    params: z.object({ region: z.string(), color: color.optional(), raise: z.number().finite().optional(), visible: z.boolean().optional() }),
    formats: SET_ONLY,
    run(ctx, p) {
      const region = requireRegion(docState(ctx), p.region);
      updateDocState(ctx, (s) => {
        const next: MapRegion = { ...region, ...(p.color ? { color: p.color.toLowerCase() } : {}), ...(p.raise !== undefined ? { raise: p.raise } : {}) };
        const objects = { ...s.objects };
        for (const id of [region.objectId, region.borderId, region.labelId]) {
          const obj = id ? objects[id] : undefined;
          if (!obj) continue;
          const [x, y, z] = obj.transform.position;
          objects[obj.id] = { ...obj, ...(p.visible !== undefined ? { visible: p.visible } : {}), transform: { ...obj.transform, position: [x, y - region.raise + next.raise, z] } };
        }
        const materials = p.color ? { ...s.materials, [regionMaterialId(region)]: { ...(s.materials[regionMaterialId(region)] ?? plainMaterial(regionMaterialId(region), region.name, p.color)), baseColor: p.color.toLowerCase() } } : s.materials;
        return { ...s, objects, materials, set: { ...s.set!, map: { ...s.set!.map!, regions: { ...s.set!.map!.regions, [region.name]: next } } } };
      });
      return { region: region.name, color: p.color ?? region.color, raise: p.raise ?? region.raise };
    },
  }),

  defineCommand({
    id: 'map.region_list',
    title: 'Regionen auflisten',
    description: 'List the regions of the map: name, kind, colour, raise, centre [x, z] in set units, and the ids of its slab, border and label objects.',
    params: z.object({}),
    formats: SET_ONLY,
    history: false,
    run(ctx) {
      const map = mapOf(docState(ctx));
      return {
        style: map.style,
        center: map.center,
        regions: Object.values(map.regions).map((r) => ({ name: r.name, kind: r.kind, color: r.color, raise: r.raise, centre: regionCentroid(r.rings).map((v) => Math.round(v * 1000) / 1000), objectId: r.objectId, borderId: r.borderId, labelId: r.labelId })),
      };
    },
  }),

  defineCommand({
    id: 'map.region_objects',
    title: 'Objekte in Region',
    description:
      'The objects whose origin lies inside a region (on the ground plane, any height): "all trees in region X" - animate them afterwards (anim_add_motion, anim_set_key) or hide them. select: true also selects them; tag: a meta key that is set to the region name on them (e.g. "region"), so set parameter conditions like hideIf: "gerodeteRegionen has $region" work. Optional ids limit the search.',
    params: z.object({ region: z.string(), ids: z.array(z.string()).optional(), select: z.boolean().default(false), tag: z.string().min(1).optional() }),
    formats: SET_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      const region = requireRegion(state, p.region);
      const limit = p.ids ? new Set(resolveObjectIds(state, p.ids)) : null;
      const ids = objectsInRegion(state, region).filter((id) => !limit || limit.has(id)).filter((id) => !state.objects[id].meta?.mapRegion);
      if (p.select || p.tag) {
        updateDocState(ctx, (s) => {
          let next = s;
          if (p.tag) {
            const objects = { ...s.objects };
            for (const id of ids) objects[id] = { ...objects[id], meta: { ...(objects[id].meta ?? {}), [p.tag]: region.name } };
            next = { ...next, objects };
          }
          return p.select ? { ...next, selection: ids, activeId: ids[ids.length - 1] ?? null } : next;
        });
      }
      return { region: region.name, ids, count: ids.length };
    },
  }),

  defineCommand({
    id: 'map.add_marker',
    title: 'Marker hinzufügen',
    description: `Add a marker to the map: a pin, a little house or a figure, \`size\` set units tall (default: 3 % of the map). ${PLACE_HINT} Returns { id, position }.`,
    params: z.object({
      kind: z.enum(markerKinds).default('pin'),
      name: z.string().min(1).optional(),
      lonLat: lonLat.optional(),
      position: finiteVec3.optional(),
      size: z.number().positive().optional(),
      color: color.default('#d64541'),
      label: z.string().optional().describe('Text shown next to the marker.'),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      const map = state.set?.map;
      const extent = map ? mapExtent(map) : 100;
      const at = placePoint(state, p);
      const y = at.y ?? (map ? surfaceAt(state, map, [at.x, at.z]) : 0);
      const size = p.size ?? extent * 0.03;
      let id = '';
      updateDocState(ctx, (s0) => {
        let s = s0;
        let group: string;
        [s, group] = ensureGroup(s, 'Marker');
        const materialId = `map-marker-${p.color.slice(1).toLowerCase()}`;
        s = withMaterial(s, plainMaterial(materialId, p.color, p.color));
        const marker = makeObject(objectNames(s), p.name ?? p.label ?? p.kind, markerMesh(p.kind, size), { groupId: group, materialId, transform: { position: [at.x, y, at.z], rotation: [0, 0, 0], scale: [1, 1, 1] }, meta: { role: 'marker', kind: p.kind } });
        id = marker.id;
        const text = p.label ? labelMesh(p.label, size * 0.4) : null;
        const label = text ? makeObject(objectNames(s), `${marker.name} Beschriftung`, text, { groupId: group, materialId: 'map-label', transform: { position: [at.x, y + size * 0.02, at.z + size * 0.7], rotation: [0, 0, 0], scale: [1, 1, 1] }, meta: { role: 'label' } }) : null;
        return { ...withObjects(s, [marker, ...(label ? [label] : [])]), selection: [marker.id], activeId: marker.id };
      });
      return { id, position: [at.x, y, at.z] };
    },
  }),

  defineCommand({
    id: 'map.add_line',
    title: 'Linie hinzufügen',
    description: 'Add a line to the map along points (lonLat pairs or positions): "route" = a solid ribbon on the ground, "sight" = a dashed line of sight raised above the map. Width in set units (default: 0.6 % of the map). Returns { id }.',
    params: z.object({
      kind: z.enum(['route', 'sight']).default('route'),
      name: z.string().min(1).optional(),
      lonLats: z.array(lonLat).min(2).optional(),
      positions: z.array(finiteVec3).min(2).optional(),
      width: z.number().positive().optional(),
      color: color.default('#e0402a'),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      const map = state.set?.map;
      const extent = map ? mapExtent(map) : 100;
      const points: [number, number][] = p.positions ? p.positions.map((v) => [v[0], v[2]]) : p.lonLats ? p.lonLats.map((ll) => project(projectionOf(state), ll)) : [];
      if (points.length < 2) throw new Error('Give at least two "lonLats" or "positions"');
      const width = p.width ?? extent * 0.006;
      const top = map ? Math.max(...points.map((pt) => surfaceAt(state, map, pt))) : 0;
      const y = top + (p.kind === 'sight' ? extent * 0.02 : width * 0.3);
      const mesh = ribbonMesh(points, y, width, false, p.kind === 'sight' ? width * 3 : 0);
      let id = '';
      updateDocState(ctx, (s0) => {
        let s = s0;
        let group: string;
        [s, group] = ensureGroup(s, 'Linien');
        const materialId = `map-line-${p.color.slice(1).toLowerCase()}`;
        s = withMaterial(s, plainMaterial(materialId, p.color, p.color));
        const line = makeObject(objectNames(s), p.name ?? (p.kind === 'route' ? 'Route' : 'Sichtlinie'), mesh, { groupId: group, materialId, meta: { role: p.kind } });
        id = line.id;
        return { ...withObjects(s, [line]), selection: [line.id], activeId: line.id };
      });
      return { id };
    },
  }),

  defineCommand({
    id: 'map.add_mountain',
    title: 'Berg hinzufügen',
    description: `Add a low-poly mountain (a jagged cone) to the map. Height and radius in set units (default: 4 % / 3 % of the map). ${PLACE_HINT}`,
    params: z.object({
      name: z.string().min(1).optional(),
      lonLat: lonLat.optional(),
      position: finiteVec3.optional(),
      height: z.number().positive().optional(),
      radius: z.number().positive().optional(),
      color: color.default('#8b7d6b'),
      seed: z.number().int().default(1),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      const map = state.set?.map;
      const extent = map ? mapExtent(map) : 100;
      const at = placePoint(state, p);
      const y = at.y ?? (map ? surfaceAt(state, map, [at.x, at.z]) : 0);
      const mesh = mountainMesh(p.radius ?? extent * 0.03, p.height ?? extent * 0.04, p.seed);
      let id = '';
      updateDocState(ctx, (s0) => {
        let s = s0;
        let group: string;
        [s, group] = ensureGroup(s, 'Berge');
        const materialId = `map-mountain-${p.color.slice(1).toLowerCase()}`;
        s = withMaterial(s, plainMaterial(materialId, p.color, p.color));
        const mountain = makeObject(objectNames(s), p.name ?? 'Berg', mesh, { groupId: group, materialId, transform: { position: [at.x, y, at.z], rotation: [0, 0, 0], scale: [1, 1, 1] }, meta: { role: 'mountain' } });
        id = mountain.id;
        return { ...withObjects(s, [mountain]), selection: [mountain.id], activeId: mountain.id };
      });
      return { id };
    },
  }),
];
