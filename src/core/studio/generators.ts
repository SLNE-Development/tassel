// Asset generator (8.7): parametric low-poly models (Einfamilienhaus, Mehrfamilienhaus, Kirche, Auto) as a
// group of plain objects. Pure: `generateAsset` returns an importer scene that asset.generate adds to the
// document (and that a prefab system can take as its source later).
import { createPrimitive } from '../mesh/primitives';
import type { ImportedScene, PolyMesh, Vec3 } from '../types';

/** One slider of a generator. */
export interface GeneratorParam {
  key: string;
  /** German label for the panel. */
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface GeneratorColor {
  key: string;
  label: string;
  default: string;
}

export interface GeneratorDef {
  /** German name. */
  title: string;
  params: GeneratorParam[];
  colors: GeneratorColor[];
}

const p = (key: string, label: string, min: number, max: number, step: number, value: number): GeneratorParam => ({ key, label, min, max, step, default: value });
const c = (key: string, label: string, value: string): GeneratorColor => ({ key, label, default: value });

export const generatorKinds = ['einfamilienhaus', 'mehrfamilienhaus', 'kirche', 'auto'] as const;
export type GeneratorKind = (typeof generatorKinds)[number];

export const GENERATORS: Readonly<Record<GeneratorKind, GeneratorDef>> = {
  einfamilienhaus: {
    title: 'Einfamilienhaus',
    params: [
      p('width', 'Breite (m)', 4, 20, 0.5, 8),
      p('depth', 'Tiefe (m)', 4, 20, 0.5, 10),
      p('floors', 'Geschosse', 1, 3, 1, 1),
      p('floorHeight', 'Geschosshöhe (m)', 2.2, 4, 0.1, 2.8),
      p('roofPitch', 'Dachneigung (°)', 10, 60, 1, 38),
      p('overhang', 'Dachüberstand (m)', 0, 1.2, 0.05, 0.4),
      p('windows', 'Fenster je Seite', 0, 8, 1, 3),
      p('chimney', 'Schornstein (0/1)', 0, 1, 1, 1),
    ],
    colors: [c('wall', 'Wand', '#efe6d2'), c('roof', 'Dach', '#b8432f'), c('trim', 'Fenster/Tür', '#3d4b5c')],
  },
  mehrfamilienhaus: {
    title: 'Mehrfamilienhaus',
    params: [
      p('width', 'Breite (m)', 8, 40, 0.5, 16),
      p('depth', 'Tiefe (m)', 8, 25, 0.5, 12),
      p('floors', 'Geschosse', 2, 12, 1, 4),
      p('floorHeight', 'Geschosshöhe (m)', 2.6, 4, 0.1, 3),
      p('windows', 'Fenster je Geschoss', 1, 12, 1, 5),
      p('balconies', 'Balkone (0/1)', 0, 1, 1, 1),
      p('parapet', 'Attika (m)', 0, 1.5, 0.05, 0.6),
    ],
    colors: [c('wall', 'Wand', '#d9d4c7'), c('roof', 'Dach', '#5d6166'), c('trim', 'Fenster/Tür', '#2e3a46')],
  },
  kirche: {
    title: 'Kirche',
    params: [
      p('length', 'Schiff Länge (m)', 10, 50, 1, 22),
      p('width', 'Schiff Breite (m)', 6, 24, 0.5, 10),
      p('height', 'Schiff Höhe (m)', 4, 20, 0.5, 8),
      p('roofPitch', 'Dachneigung (°)', 25, 65, 1, 48),
      p('towerHeight', 'Turm Höhe (m)', 10, 60, 1, 24),
      p('towerWidth', 'Turm Breite (m)', 3, 10, 0.5, 5),
      p('spire', 'Turmspitze (m)', 0, 30, 0.5, 10),
      p('windows', 'Fenster je Seite', 0, 10, 1, 4),
    ],
    colors: [c('wall', 'Wand', '#e6dcc8'), c('roof', 'Dach', '#4f5b66'), c('trim', 'Fenster/Tür', '#3a4f7a')],
  },
  auto: {
    title: 'Auto',
    params: [
      p('length', 'Länge (m)', 2.8, 6, 0.05, 4.2),
      p('width', 'Breite (m)', 1.4, 2.2, 0.05, 1.8),
      p('height', 'Höhe (m)', 1.1, 2.2, 0.05, 1.45),
      p('cabin', 'Kabine (Anteil)', 0.3, 0.8, 0.01, 0.5),
      p('wheelRadius', 'Radradius (m)', 0.22, 0.5, 0.01, 0.33),
    ],
    colors: [c('body', 'Lack', '#d23b2f'), c('glass', 'Glas', '#2b3946'), c('tire', 'Reifen', '#1d1d1d')],
  },
};

/** Parameter values: the defaults with what was given (clamped to the slider ranges); unknown keys are refused. */
export function generatorValues(kind: GeneratorKind, params: Readonly<Record<string, number | string>> = {}): { values: Record<string, number>; colors: Record<string, string> } {
  const def = GENERATORS[kind];
  const values: Record<string, number> = {};
  const colors: Record<string, string> = {};
  const known = new Set([...def.params.map((x) => x.key), ...def.colors.map((x) => x.key)]);
  for (const key of Object.keys(params)) {
    if (!known.has(key)) throw new Error(`${kind} has no parameter "${key}". Parameters: ${[...known].join(', ')}`);
  }
  for (const param of def.params) {
    const given = params[param.key];
    const n = typeof given === 'number' ? given : typeof given === 'string' && given.trim() !== '' ? Number(given) : param.default;
    if (!Number.isFinite(n)) throw new Error(`${kind}.${param.key} must be a number`);
    values[param.key] = Math.min(param.max, Math.max(param.min, param.step >= 1 ? Math.round(n) : n));
  }
  for (const color of def.colors) {
    const given = params[color.key];
    if (given !== undefined && (typeof given !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(given))) throw new Error(`${kind}.${color.key} must be a colour #rrggbb`);
    colors[color.key] = (given as string | undefined) ?? color.default;
  }
  return { values, colors };
}

// ---- geometry helpers --------------------------------------------------------------------------------

type Obj = ImportedScene['objects'][number];

/** Builds the scene: objects reference materials by slot name. */
class Builder {
  readonly objects: Obj[] = [];
  private readonly slots: string[] = [];
  constructor(private readonly colors: Record<string, string>) {}

  private material(slot: string): number {
    let index = this.slots.indexOf(slot);
    if (index < 0) index = this.slots.push(slot) - 1;
    return index;
  }

  add(name: string, mesh: PolyMesh, slot: string, position: Vec3, rotation: Vec3 = [0, 0, 0]): void {
    this.objects.push({ name, mesh, transform: { position, rotation, scale: [1, 1, 1] }, smooth: false, material: this.material(slot), group: 0 });
  }

  box(name: string, slot: string, center: Vec3, size: Vec3, rotation?: Vec3): void {
    this.add(name, createPrimitive('cube', { dimensions: size }), slot, center, rotation);
  }

  scene(groupName: string, names: Record<string, string>): ImportedScene {
    return {
      objects: this.objects,
      groups: [{ name: groupName, parent: null }],
      materials: this.slots.map((slot) => ({ name: names[slot] ?? slot, baseColor: this.colors[slot] ?? '#cccccc', metallic: 0, roughness: slot === 'glass' ? 0.15 : 0.85, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} })),
      textures: [],
      warnings: [],
    };
  }
}

/**
 * A gable roof (a prism) over a w x d footprint centred on the origin, ridge along Z, eaves at y = 0, with
 * `overhang` on every side. Faces CCW seen from outside.
 */
export function gableRoof(w: number, d: number, pitchDeg: number, overhang: number): PolyMesh {
  const hw = w / 2 + overhang;
  const hd = d / 2 + overhang;
  const rise = (w / 2) * Math.tan((pitchDeg * Math.PI) / 180);
  // The roof planes run down past the walls by the overhang, at the same slope.
  const drop = overhang * Math.tan((pitchDeg * Math.PI) / 180);
  const positions = [
    -hw, -drop, -hd, // 0 left back eave
    hw, -drop, -hd, // 1 right back eave
    hw, -drop, hd, // 2 right front eave
    -hw, -drop, hd, // 3 left front eave
    0, rise, -hd, // 4 ridge back
    0, rise, hd, // 5 ridge front
  ];
  const faces = [
    [3, 5, 4, 0], // left slope (normal -X, +Y)
    [2, 1, 4, 5], // right slope
    [2, 5, 3], // front gable
    [1, 0, 4], // back gable
    [0, 1, 2, 3], // underside
  ];
  return { positions, faces };
}

const roofRise = (w: number, pitch: number) => (w / 2) * Math.tan((pitch * Math.PI) / 180);

/** Windows along a facade: `count` boxes evenly spaced on the face at z = `z` (or x = `x` for side walls). */
function windowRow(b: Builder, name: string, count: number, span: number, y: number, size: [number, number], face: { axis: 'x' | 'z'; at: number }): void {
  for (let i = 0; i < count; i++) {
    const u = -span / 2 + ((i + 0.5) * span) / count;
    const center: Vec3 = face.axis === 'z' ? [u, y, face.at] : [face.at, y, u];
    const dims: Vec3 = face.axis === 'z' ? [size[0], size[1], 0.08] : [0.08, size[1], size[0]];
    b.box(`${name} ${i + 1}`, 'trim', center, dims);
  }
}

function einfamilienhaus(v: Record<string, number>, colors: Record<string, string>): ImportedScene {
  const b = new Builder(colors);
  const wallHeight = v.floors * v.floorHeight;
  b.box('Wände', 'wall', [0, wallHeight / 2, 0], [v.width, wallHeight, v.depth]);
  b.add('Dach', gableRoof(v.width, v.depth, v.roofPitch, v.overhang), 'roof', [0, wallHeight, 0]);
  for (let floor = 0; floor < v.floors; floor++) {
    const y = floor * v.floorHeight + v.floorHeight * 0.55;
    windowRow(b, `Fenster vorne G${floor + 1}`, floor === 0 ? Math.max(0, v.windows - 1) : v.windows, v.width * 0.8, y, [0.9, 1.1], { axis: 'z', at: v.depth / 2 + 0.02 });
    windowRow(b, `Fenster hinten G${floor + 1}`, v.windows, v.width * 0.8, y, [0.9, 1.1], { axis: 'z', at: -v.depth / 2 - 0.02 });
    windowRow(b, `Fenster links G${floor + 1}`, Math.max(0, v.windows - 1), v.depth * 0.7, y, [0.9, 1.1], { axis: 'x', at: -v.width / 2 - 0.02 });
    windowRow(b, `Fenster rechts G${floor + 1}`, Math.max(0, v.windows - 1), v.depth * 0.7, y, [0.9, 1.1], { axis: 'x', at: v.width / 2 + 0.02 });
  }
  b.box('Tür', 'trim', [v.width * 0.3, 1.05, v.depth / 2 + 0.03], [1.0, 2.1, 0.1]);
  if (v.chimney >= 1) {
    const rise = roofRise(v.width, v.roofPitch);
    b.box('Schornstein', 'trim', [-v.width / 4, wallHeight + rise * 0.75, -v.depth / 6], [0.6, rise, 0.6]);
  }
  return b.scene('Einfamilienhaus', { wall: 'Wand', roof: 'Dach', trim: 'Fenster' });
}

function mehrfamilienhaus(v: Record<string, number>, colors: Record<string, string>): ImportedScene {
  const b = new Builder(colors);
  const height = v.floors * v.floorHeight;
  b.box('Baukörper', 'wall', [0, height / 2, 0], [v.width, height, v.depth]);
  b.box('Dach', 'roof', [0, height + 0.05, 0], [v.width - 0.2, 0.1, v.depth - 0.2]);
  if (v.parapet > 0) {
    const t = 0.25;
    b.box('Attika vorne', 'wall', [0, height + v.parapet / 2, v.depth / 2 - t / 2], [v.width, v.parapet, t]);
    b.box('Attika hinten', 'wall', [0, height + v.parapet / 2, -v.depth / 2 + t / 2], [v.width, v.parapet, t]);
    b.box('Attika links', 'wall', [-v.width / 2 + t / 2, height + v.parapet / 2, 0], [t, v.parapet, v.depth - 2 * t]);
    b.box('Attika rechts', 'wall', [v.width / 2 - t / 2, height + v.parapet / 2, 0], [t, v.parapet, v.depth - 2 * t]);
  }
  for (let floor = 0; floor < v.floors; floor++) {
    const y = floor * v.floorHeight + v.floorHeight * 0.55;
    windowRow(b, `Fenster vorne G${floor}`, v.windows, v.width * 0.85, y, [1.2, 1.4], { axis: 'z', at: v.depth / 2 + 0.02 });
    windowRow(b, `Fenster hinten G${floor}`, v.windows, v.width * 0.85, y, [1.2, 1.4], { axis: 'z', at: -v.depth / 2 - 0.02 });
    if (v.balconies >= 1 && floor > 0) {
      for (let i = 0; i < Math.max(1, Math.floor(v.windows / 2)); i++) {
        const u = -v.width * 0.85 / 2 + ((i * 2 + 1) * v.width * 0.85) / v.windows;
        b.box(`Balkon G${floor} ${i + 1}`, 'roof', [u, floor * v.floorHeight + 0.1, v.depth / 2 + 0.65], [2.2, 0.15, 1.3]);
        b.box(`Brüstung G${floor} ${i + 1}`, 'trim', [u, floor * v.floorHeight + 0.6, v.depth / 2 + 1.27], [2.2, 0.9, 0.06]);
      }
    }
  }
  b.box('Eingang', 'trim', [0, 1.2, v.depth / 2 + 0.04], [1.8, 2.4, 0.1]);
  return b.scene('Mehrfamilienhaus', { wall: 'Fassade', roof: 'Dach', trim: 'Fenster' });
}

function kirche(v: Record<string, number>, colors: Record<string, string>): ImportedScene {
  const b = new Builder(colors);
  // Nave along Z, tower at the front (+Z end).
  b.box('Kirchenschiff', 'wall', [0, v.height / 2, 0], [v.width, v.height, v.length]);
  b.add('Dach', gableRoof(v.width, v.length, v.roofPitch, 0.3), 'roof', [0, v.height, 0]);
  const towerZ = v.length / 2 + v.towerWidth / 2;
  b.box('Turm', 'wall', [0, v.towerHeight / 2, towerZ], [v.towerWidth, v.towerHeight, v.towerWidth]);
  if (v.spire > 0) {
    const spire = createPrimitive('cone', { radius: (v.towerWidth / 2) * Math.SQRT2 * 1.02, height: v.spire, segments: 4 });
    // A four-sided cone has its corners on the axes; turned by 45° its sides line up with the tower.
    b.add('Turmspitze', spire, 'roof', [0, v.towerHeight + v.spire / 2, towerZ], [0, 45, 0]);
  }
  b.box('Portal', 'trim', [0, 1.6, towerZ + v.towerWidth / 2 + 0.04], [1.6, 3.2, 0.1]);
  b.box('Schallfenster', 'trim', [0, v.towerHeight * 0.82, towerZ + v.towerWidth / 2 + 0.03], [v.towerWidth * 0.35, v.towerHeight * 0.1, 0.08]);
  windowRow(b, 'Fenster links', v.windows, v.length * 0.8, v.height * 0.55, [1.2, v.height * 0.5], { axis: 'x', at: -v.width / 2 - 0.02 });
  windowRow(b, 'Fenster rechts', v.windows, v.length * 0.8, v.height * 0.55, [1.2, v.height * 0.5], { axis: 'x', at: v.width / 2 + 0.02 });
  return b.scene('Kirche', { wall: 'Mauerwerk', roof: 'Dach', trim: 'Fenster' });
}

function auto(v: Record<string, number>, colors: Record<string, string>): ImportedScene {
  const b = new Builder(colors);
  const r = v.wheelRadius;
  const bodyH = (v.height - r) * 0.5;
  const bodyY = r * 0.9 + bodyH / 2;
  b.box('Karosserie', 'body', [0, bodyY, 0], [v.width, bodyH, v.length]);
  const cabinLength = v.length * v.cabin;
  const cabinH = v.height - (bodyY + bodyH / 2);
  b.box('Kabine', 'body', [0, bodyY + bodyH / 2 + cabinH / 2, -v.length * 0.05], [v.width * 0.9, cabinH, cabinLength]);
  b.box('Frontscheibe', 'glass', [0, bodyY + bodyH / 2 + cabinH / 2, -v.length * 0.05 + cabinLength / 2 + 0.01], [v.width * 0.82, cabinH * 0.75, 0.04]);
  b.box('Heckscheibe', 'glass', [0, bodyY + bodyH / 2 + cabinH / 2, -v.length * 0.05 - cabinLength / 2 - 0.01], [v.width * 0.82, cabinH * 0.7, 0.04]);
  b.box('Seitenscheiben', 'glass', [0, bodyY + bodyH / 2 + cabinH / 2, -v.length * 0.05], [v.width * 0.92, cabinH * 0.65, cabinLength * 0.85]);
  const wheel = () => createPrimitive('cylinder', { radius: r, height: 0.22, segments: 16 });
  const x = v.width / 2 - 0.12;
  const z = v.length / 2 - r * 1.6;
  ([[x, z, 'vorne rechts'], [-x, z, 'vorne links'], [x, -z, 'hinten rechts'], [-x, -z, 'hinten links']] as const).forEach(([wx, wz, label]) => {
    b.add(`Rad ${label}`, wheel(), 'tire', [wx, r, wz], [0, 0, 90]);
  });
  b.box('Scheinwerfer', 'glass', [0, bodyY, v.length / 2 + 0.01], [v.width * 0.8, bodyH * 0.25, 0.03]);
  return b.scene('Auto', { body: 'Lack', glass: 'Glas', tire: 'Reifen' });
}

/** Generates a model: one group of plain objects with materials, origin on the ground at its centre. */
export function generateAsset(kind: GeneratorKind, params: Readonly<Record<string, number | string>> = {}): ImportedScene {
  const { values, colors } = generatorValues(kind, params);
  switch (kind) {
    case 'einfamilienhaus':
      return einfamilienhaus(values, colors);
    case 'mehrfamilienhaus':
      return mehrfamilienhaus(values, colors);
    case 'kirche':
      return kirche(values, colors);
    case 'auto':
      return auto(values, colors);
  }
}
