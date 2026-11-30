// World tools: road network, terrain, water and building blocks (core/world), plus vehicles that follow
// roads. The source data lives on DocState.world; every change regenerates the objects of the
// "Welt (generiert)" group in the same undo step.
import { z } from 'zod';
import { animatedState, countKeys, defaultAnimation, MAX_KEY_FRAME, MAX_KEYS, replaceRange, withTracks } from '../animation';
import { worldBounds } from '../bounds';
import { FREE_ONLY } from '../formats';
import { objectsInGroup } from '../groups';
import { resolveGroupId, resolveObjectIds } from '../refs';
import { own } from '../state';
import { eulerMatrix, rotateAbout, roundVec3 } from '../transformMath';
import type { DocState, Key, ObjectTrack, Transform, Vec3 } from '../types';
import { blocksInWater, objectPlacements } from '../world/check';
import { applyWorld, isWorldObject, worldEnv, worldLayout } from '../world/generate';
import { laneOffset } from '../world/profiles';
import { checkRoads, components, lanePath, nearestRoad, networkErrors, normalizeEdges, shortestPath, type RoadLayout } from '../world/roads';
import { createTerrain, layerAt, MAX_TERRAIN_RESOLUTION, paintModes, paintTerrain } from '../world/terrain';
import {
  bankKinds,
  facadeStyles,
  p2Schema,
  roadCurveSchema,
  roadEdgeSchema,
  roadNodeSchema,
  roadProfiles,
  roofKinds,
  surfaceLayers,
  type BuildingBlock,
  type RoadNetwork,
  type WaterBody,
  type WorldState,
} from '../world/types';
import { waterAt } from '../world/water';
import { defineCommand, docState, updateDocState, type CommandContext } from './registry';

const num = z.number().finite();
const formats = FREE_ONLY;

const GENERATED_HINT =
  'All world geometry is generated into the group "Welt (generiert)" (sub-groups Straßen, Gelände, Wasser, Gebäude); every generated object has meta { generated: true, source: "world", kind: road|sidewalk|marking|bridge|water|terrain|building, ... } and is replaced whenever the world data changes, so edit the data (these tools), not the objects.';

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Replaces the world data (one undo step) and regenerates its objects. */
function setWorld(ctx: CommandContext, update: (world: WorldState) => WorldState): DocState {
  updateDocState(ctx, (s) => applyWorld(s, update(s.world ?? {})));
  return docState(ctx);
}

/** How many generated objects there are, by kind. */
function generatedSummary(state: DocState): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of state.order) {
    const obj = state.objects[id];
    if (!isWorldObject(obj)) continue;
    const kind = String(obj.meta?.kind ?? 'other');
    out[kind] = (out[kind] ?? 0) + 1;
  }
  return out;
}

function networkOf(state: DocState): RoadNetwork {
  return state.world?.roads ?? { nodes: [], edges: [] };
}

function layoutOf(state: DocState): RoadLayout {
  const layout = worldLayout(state.world);
  if (!layout) throw new Error('The document has no road network yet (road_network_set or road_add_node)');
  return layout;
}

/** A short description of the laid-out network for command results. */
function layoutSummary(state: DocState) {
  const env = worldEnv(state.world);
  const layout = worldLayout(state.world, env);
  if (!layout) return { nodes: [], edges: [], issues: [] };
  return {
    nodes: layout.nodes.map((n) => ({
      id: n.node.id,
      type: n.type,
      arms: n.arms.length,
      ...(n.turningRadius ? { turningCircleRadius: round3(n.turningRadius) } : {}),
      ...(n.ringRadius ? { roundaboutRadius: n.ringRadius } : {}),
    })),
    edges: layout.edges.map((e) => ({
      id: e.edge.id,
      from: e.edge.from,
      to: e.edge.to,
      profile: e.profile.id,
      length: round3(e.length),
      ...(e.bridges.length > 0
        ? { bridges: e.bridges.map((b) => ({ over: b.waterIds, from: round3(b.s0), to: round3(b.s1), deckHeight: round3(b.deck), waterLevel: round3(b.waterLevel), clearance: round3(b.deck - 1 - b.waterLevel) })) }
        : {}),
      ...(e.overpass.some((o) => o > 0) ? { overpass: true } : {}),
    })),
    ramps: layout.ramps.length,
    issues: checkRoads(layout, env),
  };
}

function setNetwork(ctx: CommandContext, network: RoadNetwork) {
  const errors = networkErrors(network);
  if (errors.length > 0) throw new Error(errors.join('; '));
  const state = setWorld(ctx, (w) => ({ ...w, roads: network }));
  return { ...layoutSummary(state), generated: generatedSummary(state) };
}

const uniqueId = (taken: Iterable<string>, base: string) => {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base}${i}`)) return `${base}${i}`;
};

const targetsParams = {
  ids: z.array(z.string()).optional().describe('Objects (ids, exact names or glob patterns). Default (without groupId): the selection.'),
  groupId: z.string().optional().describe('Group id or name: all objects inside it (nested groups included).'),
};

function targets(state: DocState, ids: readonly string[] | undefined, groupId: string | undefined): string[] {
  if (ids === undefined && groupId === undefined) {
    if (state.selection.length === 0) throw new Error('No objects given (ids or groupId) and nothing is selected');
    return [...state.selection];
  }
  const result = new Set(resolveObjectIds(state, ids ?? []));
  if (groupId !== undefined) for (const id of objectsInGroup(state, resolveGroupId(state, groupId))) result.add(id);
  if (result.size === 0) throw new Error('The list of objects is empty');
  return [...result];
}

const forwardAxes = ['+x', '-x', '+z', '-z'] as const;
/** Heading (degrees about +Y, 0 = +X, as anim.follow_path counts it) of a horizontal direction. */
const headingOf = (dx: number, dz: number) => (Math.atan2(-dz, dx) * 180) / Math.PI;
const axisHeading: Record<(typeof forwardAxes)[number], number> = { '+x': 0, '-x': 180, '+z': -90, '-z': 90 };

export const worldCommands = [
  // ------------------------------------------------------------------ roads
  defineCommand({
    id: 'road.network_set',
    title: 'Straßennetz setzen',
    formats,
    description:
      'Replace the whole road network of the document with a graph of nodes and edges and generate it in one step. ' +
      'Nodes: { id, x, z, kind?, radius? } (meters, ground plane; Y is up). kind "junction" (default) joins its edges with a clean polygon junction (T, +, skewed: kerbs rounded, sidewalk corners, zebra crossings with lowered kerbs on urban roads at 3+ arms); a junction node with only one edge is a dead end and gets a turning circle (Wendehammer) for car roads; kind "roundabout" makes a roundabout (ring road, island, flared arms; radius = outer ring radius, default 14); kind "open" marks a road that continues beyond the map (no turning circle). ' +
      'Edges: { from, to, profile, curve?, id? } with profile anlieger (5.5 m), sammel (7 m, dashed centre line), haupt (9 m, centre line, edge lines), bundes (8.5 m, no sidewalks), autobahn (2 x 2 lanes + hard shoulders, 25 m, median), feldweg (3 m gravel), fussweg (2.5 m paving), gleis (railway track on ballast). Urban profiles get sidewalks with kerbs. ' +
      'curve: { control: [x, z] } = quadratic Bezier control point, or { arc: s } = circular arc with sagitta s meters (positive bulges to the right of from->to). ' +
      'Automatic: where an edge crosses a river or lake it becomes a bridge whose deck leaves `clearance` (default 6 m) above the water, with ramps at the profile\'s maximum grade, piers and parapets; where two motorway edges meet another road at a node, the motorway passes over it on a bridge and slip roads (on/off ramps) connect the quadrants. ' +
      `${GENERATED_HINT} Returns per node its type (end, open, junction, roundabout, motorway), per edge its length, bridges { over, deckHeight, waterLevel, clearance } and whether it is an overpass, the number of ramps, road_check issues and the generated object counts. One undo step.`,
    params: z.object({
      nodes: z.array(roadNodeSchema).max(2000),
      edges: z.array(roadEdgeSchema).max(4000),
      clearance: z.number().min(2).max(60).optional().describe('Clearance under bridges in meters (default 6).'),
    }),
    run(ctx, p) {
      return setNetwork(ctx, { nodes: p.nodes, edges: normalizeEdges(p.edges), ...(p.clearance !== undefined ? { clearance: p.clearance } : {}) });
    },
  }),

  defineCommand({
    id: 'road.network_get',
    title: 'Straßennetz abfragen',
    formats,
    history: false,
    description: 'The road network of the document as { nodes, edges, clearance } (the same shape road_network_set takes), plus the laid-out summary: node types, edge lengths, bridges, ramps and road_check issues.',
    params: z.object({}),
    run(ctx) {
      const state = docState(ctx);
      const network = networkOf(state);
      return { nodes: network.nodes, edges: network.edges, clearance: network.clearance ?? 6, layout: layoutSummary(state) };
    },
  }),

  defineCommand({
    id: 'road.add_node',
    title: 'Straßenknoten hinzufügen',
    formats,
    description:
      'Add one node to the road network, optionally connected by a new edge to an existing node (connectTo) with the given profile. Without id a free id "n1", "n2", ... is used. Returns the node id, the edge id (if any) and the laid-out summary. One undo step.',
    params: z.object({
      id: z.string().min(1).max(64).optional(),
      x: num,
      z: num,
      kind: roadNodeSchema.shape.kind,
      radius: roadNodeSchema.shape.radius,
      connectTo: z.string().optional().describe('Existing node to connect the new node to.'),
      profile: z.enum(roadProfiles).default('sammel').describe('Profile of the connecting edge.'),
    }),
    run(ctx, p) {
      const network = networkOf(docState(ctx));
      const ids = network.nodes.map((n) => n.id);
      if (p.id && ids.includes(p.id)) throw new Error(`Node "${p.id}" already exists`);
      const id = p.id ?? uniqueId(ids, 'n' + (ids.length + 1));
      if (p.connectTo && !ids.includes(p.connectTo)) throw new Error(`Unknown node "${p.connectTo}"`);
      const node = { id, x: p.x, z: p.z, kind: p.kind, ...(p.radius !== undefined ? { radius: p.radius } : {}) };
      const edges = p.connectTo ? normalizeEdges([...network.edges, { from: p.connectTo, to: id, profile: p.profile }]) : network.edges;
      const result = setNetwork(ctx, { ...network, nodes: [...network.nodes, node], edges });
      return { id, ...(p.connectTo ? { edgeId: edges[edges.length - 1].id } : {}), ...result };
    },
  }),

  defineCommand({
    id: 'road.update_node',
    title: 'Straßenknoten ändern',
    formats,
    description: 'Move a node of the road network or change its kind / roundabout radius. Connected edges follow (their curve control points stay where they are). One undo step.',
    params: z.object({ id: z.string(), x: num.optional(), z: num.optional(), kind: z.enum(['junction', 'roundabout', 'open']).optional(), radius: z.number().min(6).max(80).nullable().optional() }),
    run(ctx, p) {
      const network = networkOf(docState(ctx));
      if (!network.nodes.some((n) => n.id === p.id)) throw new Error(`Unknown node "${p.id}"`);
      const nodes = network.nodes.map((n) => {
        if (n.id !== p.id) return n;
        const { radius: _r, ...rest } = n;
        void _r;
        const radius = p.radius === null ? undefined : (p.radius ?? n.radius);
        return { ...rest, x: p.x ?? n.x, z: p.z ?? n.z, kind: p.kind ?? n.kind, ...(radius !== undefined ? { radius } : {}) };
      });
      return setNetwork(ctx, { ...network, nodes });
    },
  }),

  defineCommand({
    id: 'road.remove_node',
    title: 'Straßenknoten löschen',
    formats,
    description: 'Remove a node and every edge connected to it. One undo step.',
    params: z.object({ id: z.string() }),
    run(ctx, p) {
      const network = networkOf(docState(ctx));
      if (!network.nodes.some((n) => n.id === p.id)) throw new Error(`Unknown node "${p.id}"`);
      return setNetwork(ctx, { ...network, nodes: network.nodes.filter((n) => n.id !== p.id), edges: network.edges.filter((e) => e.from !== p.id && e.to !== p.id) });
    },
  }),

  defineCommand({
    id: 'road.add_edge',
    title: 'Straße verbinden',
    formats,
    description: 'Connect two existing nodes with a new edge (profile, optional curve). One undo step. Returns the edge id and the laid-out summary.',
    params: roadEdgeSchema,
    run(ctx, p) {
      const network = networkOf(docState(ctx));
      const edges = normalizeEdges([...network.edges, p]);
      const result = setNetwork(ctx, { ...network, edges });
      return { edgeId: edges[edges.length - 1].id, ...result };
    },
  }),

  defineCommand({
    id: 'road.update_edge',
    title: 'Straße ändern',
    formats,
    description: 'Change the profile or the curve of an edge (curve null makes it straight). One undo step.',
    params: z.object({ id: z.string(), profile: z.enum(roadProfiles).optional(), curve: roadCurveSchema.nullable().optional() }),
    run(ctx, p) {
      const network = networkOf(docState(ctx));
      if (!network.edges.some((e) => e.id === p.id)) throw new Error(`Unknown edge "${p.id}"`);
      const edges = network.edges.map((e) => {
        if (e.id !== p.id) return e;
        const { curve: _c, ...rest } = e;
        void _c;
        const curve = p.curve === null ? undefined : (p.curve ?? e.curve);
        return { ...rest, profile: p.profile ?? e.profile, ...(curve ? { curve } : {}) };
      });
      return setNetwork(ctx, { ...network, edges });
    },
  }),

  defineCommand({
    id: 'road.remove_edge',
    title: 'Straße löschen',
    formats,
    description: 'Remove one edge of the road network (its nodes stay). One undo step.',
    params: z.object({ id: z.string() }),
    run(ctx, p) {
      const network = networkOf(docState(ctx));
      if (!network.edges.some((e) => e.id === p.id)) throw new Error(`Unknown edge "${p.id}"`);
      return setNetwork(ctx, { ...network, edges: network.edges.filter((e) => e.id !== p.id) });
    },
  }),

  defineCommand({
    id: 'road.nearest',
    title: 'Nächste Straße',
    formats,
    history: false,
    description:
      'The closest point on the road network to a ground position [x, z]: edge id, profile, the point, distance (meters to the centre line), along (meters from the edge\'s from node), side (+1 right / -1 left of from->to), onCarriageway and onRoad (including sidewalks), and the nearest node.',
    params: z.object({ x: num, z: num }),
    run(ctx, p) {
      const layout = layoutOf(docState(ctx));
      const hit = nearestRoad(layout, [p.x, p.z]);
      let node: { id: string; distance: number } | null = null;
      for (const n of layout.nodes) {
        const d = Math.hypot(n.pos[0] - p.x, n.pos[1] - p.z);
        if (!node || d < node.distance) node = { id: n.node.id, distance: round3(d) };
      }
      if (!hit) return { edge: null, node };
      return { ...hit, point: [round3(hit.point[0]), round3(hit.point[1])], distance: round3(hit.distance), along: round3(hit.along), length: round3(hit.length), node };
    },
  }),

  defineCommand({
    id: 'road.is_connected',
    title: 'Straßenverbindung prüfen',
    formats,
    history: false,
    description: 'Whether node b can be reached from node a on the road network; with the shortest route (node ids, edge ids) and its length in meters.',
    params: z.object({ a: z.string(), b: z.string() }),
    run(ctx, p) {
      const layout = layoutOf(docState(ctx));
      for (const id of [p.a, p.b]) if (!layout.nodeIndex.has(id)) throw new Error(`Unknown node "${id}"`);
      const path = shortestPath(layout, p.a, p.b);
      if (!path) return { connected: false };
      return { connected: true, route: path.nodes, edges: path.edges.map((e) => layout.edges[e].edge.id), length: round3(path.length) };
    },
  }),

  defineCommand({
    id: 'road.check',
    title: 'Straßennetz prüfen',
    formats,
    history: false,
    description:
      'Checks the road network: dead ends of car roads without turning circle (dead_end_without_turning_circle), isolated nodes, edges that cross without a common node, doubled edges between the same nodes, separate parts of the network, bridge ramps steeper than the profile allows, edges too short for their junctions and very sharp angles. Returns { ok, issues: [{ kind, message, nodeId?, edgeIds?, at? }], parts }.',
    params: z.object({}),
    run(ctx) {
      const state = docState(ctx);
      const env = worldEnv(state.world);
      const layout = worldLayout(state.world, env);
      if (!layout) return { ok: true, issues: [], parts: 0 };
      const issues = checkRoads(layout, env);
      return { ok: issues.length === 0, issues, parts: components(layout).length };
    },
  }),

  // ------------------------------------------------------------------ terrain
  defineCommand({
    id: 'terrain.create',
    title: 'Gelände erstellen',
    formats,
    description:
      `Create (or replace) the terrain: a square height field of size x size meters centred on center [x, z], with resolution cells per side (max ${MAX_TERRAIN_RESOLUTION}; a cell of 2-5 m is typical), flat at height or with gentle hills { amplitude, scale, seed }. The whole terrain starts with one surface layer (gras, acker, wiese, sand, pflaster; paint others with terrain_paint mode "layer"). Rivers and lakes carve their beds and banks into it; roads and building blocks sit on it. ${GENERATED_HINT} One undo step.`,
    params: z.object({
      size: z.number().min(10).max(20000),
      resolution: z.number().int().min(2).max(MAX_TERRAIN_RESOLUTION).default(64),
      height: num.default(0),
      center: p2Schema.default([0, 0]),
      hills: z.object({ amplitude: num, scale: z.number().positive().default(80), seed: z.number().int().default(1) }).optional(),
      layer: z.enum(surfaceLayers).default('gras'),
    }),
    run(ctx, p) {
      const terrain = createTerrain(p);
      const state = setWorld(ctx, (w) => ({ ...w, terrain }));
      return { size: terrain.size, resolution: terrain.resolution, cell: round3(terrain.size / terrain.resolution), center: terrain.center, generated: generatedSummary(state) };
    },
  }),

  defineCommand({
    id: 'terrain.paint',
    title: 'Gelände malen',
    formats,
    description:
      'Apply a round brush to the terrain at center [x, z] (or at every point of path, for a stroke). mode "height": raise by strength meters at the centre (negative lowers), fading smoothly to 0 at radius; "flatten": move heights towards target (default: the height at the first centre) by strength 0..1; "smooth": blend towards the neighbours by strength 0..1; "layer": paint the surface layer (gras, acker, wiese, sand, pflaster) on every cell within radius. Returns how many vertices or cells changed. One undo step.',
    params: z.object({
      mode: z.enum(paintModes),
      center: p2Schema.optional(),
      path: z.array(p2Schema).max(500).optional().describe('Stroke: brush stamps at each point (instead of center).'),
      radius: z.number().positive().max(5000),
      strength: num.default(1),
      target: num.optional(),
      layer: z.enum(surfaceLayers).optional(),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      let terrain = state.world?.terrain;
      if (!terrain) throw new Error('The document has no terrain yet (terrain_create)');
      const stamps = p.path ?? (p.center ? [p.center] : []);
      if (stamps.length === 0) throw new Error('Give center or path');
      if (p.mode === 'layer' && !p.layer) throw new Error('mode "layer" needs layer');
      let changed = 0;
      for (const center of stamps) {
        const r = paintTerrain(terrain, { mode: p.mode, center, radius: p.radius, strength: p.strength, target: p.target, layer: p.layer });
        terrain = r.terrain;
        changed += r.changed;
      }
      if (changed === 0) return { changed: 0 };
      const t = terrain;
      setWorld(ctx, (w) => ({ ...w, terrain: t }));
      return { changed };
    },
  }),

  defineCommand({
    id: 'terrain.remove',
    title: 'Gelände entfernen',
    formats,
    description: 'Remove the terrain (the ground becomes flat at height 0 again). One undo step.',
    params: z.object({}),
    run(ctx) {
      if (!docState(ctx).world?.terrain) throw new Error('The document has no terrain');
      setWorld(ctx, (w) => {
        const { terrain: _t, ...rest } = w;
        void _t;
        return rest;
      });
      return { ok: true };
    },
  }),

  defineCommand({
    id: 'terrain.height_at',
    title: 'Geländehöhe abfragen',
    formats,
    history: false,
    description:
      'Ground height at ground positions: give x and z, or points [[x, z], ...]. Returns per point height (the final ground, river beds carved in), ground (the painted terrain without water), layer (surface layer or null outside the terrain) and water (null, or { id, kind, level, depth } when the point is in a river or lake). Without terrain the ground is flat at 0.',
    params: z.object({ x: num.optional(), z: num.optional(), points: z.array(p2Schema).max(10000).optional() }),
    run(ctx, p) {
      const state = docState(ctx);
      const env = worldEnv(state.world);
      const pts = p.points ?? (p.x !== undefined && p.z !== undefined ? [[p.x, p.z] as [number, number]] : []);
      if (pts.length === 0) throw new Error('Give x and z, or points');
      const results = pts.map(([x, z]) => {
        const w = waterAt(env.water, [x, z]);
        return {
          x,
          z,
          height: round3(env.bedAt(x, z)),
          ground: round3(env.groundAt(x, z)),
          layer: state.world?.terrain ? layerAt(state.world.terrain, x, z) : null,
          water: w ? { id: w.body.id, kind: w.body.kind, level: round3(w.level), depth: w.body.depth } : null,
        };
      });
      return p.points ? { points: results } : results[0];
    },
  }),

  // ------------------------------------------------------------------ water
  defineCommand({
    id: 'water.add',
    title: 'Gewässer hinzufügen',
    formats,
    description:
      'Add a river or lake. kind "river": path = centre line [[x, z], ...] (smoothed into curves through the points), width = water surface width, depth; kind "lake": polygon = shore outline [[x, z], ...], depth. bank "boeschung" = sloped embankment (1:1.5) up to the ground, "kai" = vertical quay walls with a coping. level = water surface height (default: 0.5 m below the lowest ground along the shore). The bed and banks are carved into the terrain; roads crossing the water automatically become bridges with 6 m clearance; world_check flags objects standing in it. Returns the water id. One undo step.',
    params: z.object({
      id: z.string().min(1).max(64).optional(),
      kind: z.enum(['river', 'lake']),
      path: z.array(p2Schema).min(2).max(1000).optional(),
      polygon: z.array(p2Schema).min(3).max(1000).optional(),
      width: z.number().positive().max(2000).default(20),
      depth: z.number().positive().max(200).default(3),
      bank: z.enum(bankKinds).default('boeschung'),
      level: num.optional(),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const existing = (state.world?.water ?? []).map((w) => w.id);
      if (p.id && existing.includes(p.id)) throw new Error(`Water "${p.id}" already exists`);
      const id = p.id ?? uniqueId(existing, p.kind === 'river' ? 'fluss' : 'see');
      let body: WaterBody;
      if (p.kind === 'river') {
        if (!p.path) throw new Error('A river needs path');
        body = { id, kind: 'river', path: p.path, width: p.width, depth: p.depth, bank: p.bank, ...(p.level !== undefined ? { level: p.level } : {}) };
      } else {
        if (!p.polygon) throw new Error('A lake needs polygon');
        body = { id, kind: 'lake', polygon: p.polygon, depth: p.depth, bank: p.bank, ...(p.level !== undefined ? { level: p.level } : {}) };
      }
      const next = setWorld(ctx, (w) => ({ ...w, water: [...(w.water ?? []), body] }));
      const level = worldEnv(next.world).water.find((w) => w.body.id === id)?.level;
      return { id, level: level !== undefined ? round3(level) : undefined, roads: layoutSummary(next).edges.filter((e) => 'bridges' in e), generated: generatedSummary(next) };
    },
  }),

  defineCommand({
    id: 'water.remove',
    title: 'Gewässer entfernen',
    formats,
    description: 'Remove a river or lake by id. One undo step.',
    params: z.object({ id: z.string() }),
    run(ctx, p) {
      const water = docState(ctx).world?.water ?? [];
      if (!water.some((w) => w.id === p.id)) throw new Error(`Unknown water "${p.id}"`);
      setWorld(ctx, (w) => ({ ...w, water: water.filter((b) => b.id !== p.id) }));
      return { ok: true };
    },
  }),

  // ------------------------------------------------------------------ buildings
  defineCommand({
    id: 'building.block',
    title: 'Gebäudeblock erstellen',
    formats,
    description:
      'Add a building block: a closed row of houses along the outline polygon [[x, z], ...] (the street fronts), depth meters deep (default 12), around a courtyard (courtyard true, the default when the block is large enough; false = one solid building). floors x floorHeight (default 3.2 m) high; roof "flat", "gable" (40 degree ridge roof running round the block) or "hip" (30 degrees); facadeStyle altbau, gruenderzeit, nachkrieg, plattenbau or modern (window size and rhythm, colours). Corners are mitred cleanly; the street front is split into house parcels of about 15 m with varying colours, each with a front door; windows on every floor of the street and courtyard sides. Walls, roof, windows (one object of all panes) and doors are separate objects. Returns the block id. One undo step.',
    params: z.object({
      id: z.string().min(1).max(64).optional(),
      polygon: z.array(p2Schema).min(3).max(200),
      floors: z.number().int().min(1).max(60).default(5),
      floorHeight: z.number().min(2).max(10).default(3.2),
      roof: z.enum(roofKinds).default('gable'),
      facadeStyle: z.enum(facadeStyles).default('altbau'),
      courtyard: z.boolean().default(true),
      depth: z.number().min(4).max(60).default(12),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const existing = (state.world?.buildingBlocks ?? []).map((b) => b.id);
      if (p.id && existing.includes(p.id)) throw new Error(`Building block "${p.id}" already exists`);
      const id = p.id ?? uniqueId(existing, 'block');
      const block: BuildingBlock = { id, polygon: p.polygon, floors: p.floors, floorHeight: p.floorHeight, roof: p.roof, facadeStyle: p.facadeStyle, courtyard: p.courtyard, depth: p.depth };
      const next = setWorld(ctx, (w) => ({ ...w, buildingBlocks: [...(w.buildingBlocks ?? []), block] }));
      const objects = next.order.filter((o) => next.objects[o].meta?.block === id).map((o) => ({ id: o, name: next.objects[o].name, part: next.objects[o].meta?.part, count: next.objects[o].meta?.count }));
      const inWater = blocksInWater(next.world).filter((b) => b.block === id);
      return { id, objects, ...(inWater.length > 0 ? { warnings: [`Building block "${id}" stands in water "${inWater[0].water}"`] } : {}) };
    },
  }),

  defineCommand({
    id: 'building.remove_block',
    title: 'Gebäudeblock entfernen',
    formats,
    description: 'Remove a building block by id. One undo step.',
    params: z.object({ id: z.string() }),
    run(ctx, p) {
      const blocks = docState(ctx).world?.buildingBlocks ?? [];
      if (!blocks.some((b) => b.id === p.id)) throw new Error(`Unknown building block "${p.id}"`);
      setWorld(ctx, (w) => ({ ...w, buildingBlocks: blocks.filter((b) => b.id !== p.id) }));
      return { ok: true };
    },
  }),

  // ------------------------------------------------------------------ whole world
  defineCommand({
    id: 'world.get',
    title: 'Welt abfragen',
    formats,
    history: false,
    description: 'Summary of the world data: terrain (size, resolution, centre), water bodies, building blocks, road network summary, and the generated objects by kind.',
    params: z.object({}),
    run(ctx) {
      const state = docState(ctx);
      const w = state.world ?? {};
      const env = worldEnv(w);
      return {
        terrain: w.terrain ? { size: w.terrain.size, resolution: w.terrain.resolution, center: w.terrain.center } : null,
        water: env.water.map((x) => ({ ...x.body, level: round3(x.level) })),
        buildingBlocks: w.buildingBlocks ?? [],
        roads: layoutSummary(state),
        generated: generatedSummary(state),
      };
    },
  }),

  defineCommand({
    id: 'world.check',
    title: 'Welt prüfen',
    formats,
    history: false,
    description:
      'Checks the placement of everything in the world: objects (not generated, visible) that stand in a river or lake (water: { water, part: "center" | "edge" }; objects with meta.allowWater = true, e.g. boats, are skipped), objects floating above or sunk into the ground by more than tolerance meters (gap = bottom minus ground), building blocks reaching into water, and the road_check issues. Returns { ok, inWater, offGround, blocksInWater, roadIssues }.',
    params: z.object({ tolerance: z.number().min(0).default(0.25) }),
    run(ctx, p) {
      const state = docState(ctx);
      const env = worldEnv(state.world);
      const placements = objectPlacements(state, env);
      const layout = worldLayout(state.world, env);
      const inWater = placements.filter((o) => o.water).map((o) => ({ id: o.id, name: o.name, water: o.water }));
      const offGround = placements.filter((o) => Math.abs(o.gap) > p.tolerance).map((o) => ({ id: o.id, name: o.name, gap: o.gap, ground: o.ground }));
      const blocks = blocksInWater(state.world, env);
      const roadIssues = layout ? checkRoads(layout, env) : [];
      return { ok: inWater.length + blocks.length + roadIssues.length === 0, inWater, offGround, blocksInWater: blocks, roadIssues };
    },
  }),

  defineCommand({
    id: 'world.snap_to_terrain',
    title: 'Auf Gelände setzen',
    formats,
    description:
      'Move objects up or down so that the bottom of each one sits on the ground under the centre of its footprint (the terrain with river beds carved in; flat 0 without terrain). Objects are moved one by one; for a vehicle made of parts use a group and moveAsUnit. Objects that end up in water are reported (water: { water, part }), and with rejectWater true they are not moved at all. One undo step.',
    params: z.object({
      ...targetsParams,
      moveAsUnit: z.boolean().default(false).describe('Move all objects by the same amount (the lowest point of the unit onto the ground).'),
      rejectWater: z.boolean().default(false).describe('Leave objects that stand in water where they are.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = targets(state, p.ids, p.groupId);
      const env = worldEnv(state.world);
      const placements = objectPlacements(state, env, ids);
      const moves = new Map<string, number>();
      if (p.moveAsUnit) {
        const b = worldBounds(state, ids);
        if (b) {
          const cx = (b.min[0] + b.max[0]) / 2;
          const cz = (b.min[2] + b.max[2]) / 2;
          const dy = env.bedAt(cx, cz) - b.min[1];
          const wet = placements.some((o) => o.water);
          if (!(wet && p.rejectWater)) for (const id of ids) moves.set(id, dy);
        }
      } else {
        for (const o of placements) {
          if (o.water && p.rejectWater) continue;
          const b = worldBounds(state, [o.id])!;
          const ground = env.bedAt((b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2);
          moves.set(o.id, ground - b.min[1]);
        }
      }
      updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        for (const [id, dy] of moves) {
          const obj = own(s.objects, id);
          if (!obj || Math.abs(dy) < 1e-9) continue;
          const [x, y, z] = obj.transform.position;
          objects[id] = { ...obj, transform: { ...obj.transform, position: roundVec3([x, y + dy, z]) } };
        }
        return { ...s, objects };
      });
      return {
        objects: placements.map((o) => ({ id: o.id, name: o.name, moved: moves.has(o.id) ? round3(moves.get(o.id)!) : 0, water: o.water })),
        ...(placements.some((o) => o.water) ? { warnings: placements.filter((o) => o.water).map((o) => `"${o.name}" stands in water "${o.water!.water}"`) } : {}),
      };
    },
  }),

  defineCommand({
    id: 'world.regenerate',
    title: 'Welt neu erzeugen',
    formats,
    description: `Regenerate all world objects from the world data (e.g. after generated objects were deleted or edited by hand). ${GENERATED_HINT} One undo step.`,
    params: z.object({}),
    run(ctx) {
      const state = setWorld(ctx, (w) => w);
      return { generated: generatedSummary(state) };
    },
  }),

  defineCommand({
    id: 'world.clear',
    title: 'Welt leeren',
    formats,
    description: 'Remove parts of the world data and their generated objects: roads, terrain, water, buildings (each true removes it; with none given, everything). One undo step.',
    params: z.object({ roads: z.boolean().optional(), terrain: z.boolean().optional(), water: z.boolean().optional(), buildings: z.boolean().optional() }),
    run(ctx, p) {
      const all = p.roads === undefined && p.terrain === undefined && p.water === undefined && p.buildings === undefined;
      const state = setWorld(ctx, (w) => ({
        ...(all || p.roads ? {} : w.roads ? { roads: w.roads } : {}),
        ...(all || p.terrain ? {} : w.terrain ? { terrain: w.terrain } : {}),
        ...(all || p.water ? {} : w.water ? { water: w.water } : {}),
        ...(all || p.buildings ? {} : w.buildingBlocks ? { buildingBlocks: w.buildingBlocks } : {}),
      }));
      return { generated: generatedSummary(state) };
    },
  }),

  // ------------------------------------------------------------------ vehicles
  defineCommand({
    id: 'anim.follow_road',
    title: 'Straße entlangfahren',
    description:
      'Animate vehicles (objects or a group moving as one unit) along the road network: route = node ids in order of travel (consecutive nodes should share an edge; gaps are filled with the shortest path), driving in lane (1 = rightmost lane of the direction, right-hand traffic) at the lane centre on the road surface (bridges and ramps included), at constant speed in m/s (default: the first edge profile\'s typical speed) starting at frame from (default 0). ' +
      'Junctions are taken on smooth curves, roundabouts counter-clockwise around the island, a U-turn at a turning circle loops round it. The unit is kept upright and turned about the vertical axis to face the direction of travel; forward is the WORLD axis the unit faces in its pose at frame from (default "+x"). The bottom centre of the unit\'s bounding box follows the lane. ' +
      'Writes linear position and rotation keys (replacing keys of those channels between the first and last frame); the animation range grows if needed. Returns the route actually driven (edges), length, speed, fromFrame, toFrame and the key frames count. One undo step.',
    params: z.object({
      ...targetsParams,
      route: z.array(z.string()).min(2).max(1000),
      speed: z.number().positive().max(200).optional().describe('Meters per second (50 km/h = 13.9 m/s).'),
      lane: z.number().int().min(1).max(4).default(1),
      from: z.number().int().min(0).max(MAX_KEY_FRAME).default(0),
      forward: z.enum(forwardAxes).default('+x').describe('World axis the unit faces at frame `from`.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = targets(state, p.ids, p.groupId);
      const env = worldEnv(state.world);
      const layout = layoutOf(state);
      const path = lanePath(layout, env, p.route, p.lane);
      if (path.length < 0.01) throw new Error('The route has no length');
      const firstEdge = layout.edges.find((e) => e.edge.id === path.edges[0])!;
      const speed = p.speed ?? firstEdge.profile.speed;
      const animation = state.animation ?? defaultAnimation();
      const span = Math.max(1, Math.round((path.length / speed) * animation.fps));
      const fromFrame = p.from;
      const toFrame = fromFrame + span;
      if (toFrame > MAX_KEY_FRAME) throw new Error('The drive would end after the last possible frame');

      const pts = path.points;
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
      const total = cum[cum.length - 1];
      const at = (d: number): Vec3 => {
        const s = Math.max(0, Math.min(total, d));
        let i = 0;
        while (i < cum.length - 2 && cum[i + 1] < s) i++;
        const t = cum[i + 1] > cum[i] ? (s - cum[i]) / (cum[i + 1] - cum[i]) : 0;
        return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, pts[i][2] + (pts[i + 1][2] - pts[i][2]) * t];
      };
      const frames = new Set([fromFrame, toFrame]);
      for (const c of cum) {
        const f = fromFrame + (c / total) * span;
        frames.add(Math.floor(f));
        frames.add(Math.ceil(f));
      }
      const keyFrames = [...frames].filter((f) => f >= fromFrame && f <= toFrame).sort((a, b) => a - b);

      const pose = animatedState(state, fromFrame);
      const box = worldBounds(pose, ids);
      const anchor: Vec3 = box
        ? [(box.min[0] + box.max[0]) / 2, box.min[1], (box.min[2] + box.max[2]) / 2]
        : roundVec3([0, 1, 2].map((a) => ids.reduce((s, id) => s + pose.objects[id].transform.position[a], 0) / ids.length));
      const base = axisHeading[p.forward];
      let previous: number | null = null;
      const stations = keyFrames.map((frame) => {
        const d = (total * (frame - fromFrame)) / span;
        const point = at(d);
        const a = at(d - 1.5);
        const b = at(d + 1.5);
        let heading = headingOf(b[0] - a[0], b[2] - a[2]);
        if (previous !== null) {
          while (heading - previous > 180) heading -= 360;
          while (heading - previous < -180) heading += 360;
        }
        previous = heading;
        return { frame, point, yaw: heading - base };
      });

      const entries = ids.map((id): [string, ObjectTrack] => {
        const start = pose.objects[id].transform;
        const poses = stations.map(({ point, yaw }): Transform => {
          const turned = rotateAbout(start, anchor, eulerMatrix([0, yaw, 0]));
          return { ...turned, position: roundVec3(turned.position.map((v, a) => v + point[a] - anchor[a])) };
        });
        const track: { -readonly [K in keyof ObjectTrack]: ObjectTrack[K] } = { ...own(animation.tracks, id) };
        for (const channel of ['position', 'rotation'] as const) {
          const keys = stations.map(({ frame }, i): Key<Vec3> => ({ frame, value: poses[i][channel], interpolation: 'linear' }));
          track[channel] = replaceRange(track[channel], fromFrame, toFrame, keys);
        }
        return [id, track];
      });
      const tracked = withTracks(animation, entries);
      const next = { ...tracked, frameCount: Math.max(tracked.frameCount, Math.min(100000, toFrame + 1)) };
      const count = countKeys(next);
      if (count > MAX_KEYS) throw new Error(`This would give the animation ${count} keys, more than the ${MAX_KEYS} that are allowed`);
      updateDocState(ctx, (s) => ({ ...s, animation: next }));
      return {
        ids,
        edges: path.edges,
        length: round3(path.length),
        speed: round3(speed),
        lane: p.lane,
        laneOffset: round3(laneOffset(firstEdge.profile, p.lane)),
        fromFrame,
        toFrame,
        seconds: round3(span / next.fps),
        keyFrames: keyFrames.length,
      };
    },
  }),
];
