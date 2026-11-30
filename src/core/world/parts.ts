// What the world generators produce: meshes in world coordinates with their material and metadata.
import type { PolyMesh } from '../types';

export const worldKinds = ['road', 'water', 'terrain', 'building', 'bridge', 'sidewalk', 'marking'] as const;
export type WorldKind = (typeof worldKinds)[number];

/** Materials of generated objects: German name, colour (#rrggbb sRGB), roughness, metallic. */
export const WORLD_MATERIALS = {
  asphalt: { name: 'Asphalt', color: '#3d3f42', roughness: 0.9, metallic: 0 },
  gravel: { name: 'Schotterweg', color: '#a39274', roughness: 1, metallic: 0 },
  paving: { name: 'Pflaster', color: '#9c968c', roughness: 0.85, metallic: 0 },
  sidewalk: { name: 'Gehweg', color: '#b3aea5', roughness: 0.85, metallic: 0 },
  ballast: { name: 'Gleisschotter', color: '#76716b', roughness: 1, metallic: 0 },
  rail: { name: 'Gleis', color: '#5a5550', roughness: 0.5, metallic: 0.6 },
  marking: { name: 'Fahrbahnmarkierung', color: '#f2f2ee', roughness: 0.6, metallic: 0 },
  concrete: { name: 'Beton', color: '#a7a7a2', roughness: 0.8, metallic: 0 },
  island: { name: 'Verkehrsinsel', color: '#5f8a45', roughness: 0.95, metallic: 0 },
  water: { name: 'Wasser', color: '#2f6f9a', roughness: 0.05, metallic: 0 },
  bank: { name: 'Uferböschung', color: '#6e7f45', roughness: 0.95, metallic: 0 },
  quay: { name: 'Kaimauer', color: '#8d8478', roughness: 0.85, metallic: 0 },
  bed: { name: 'Flussbett', color: '#5c5140', roughness: 1, metallic: 0 },
  gras: { name: 'Gras', color: '#5b8c3a', roughness: 0.95, metallic: 0 },
  acker: { name: 'Acker', color: '#7a5b3a', roughness: 1, metallic: 0 },
  wiese: { name: 'Wiese', color: '#86a85a', roughness: 0.95, metallic: 0 },
  sand: { name: 'Sand', color: '#d8c79a', roughness: 1, metallic: 0 },
  pflaster: { name: 'Pflasterfläche', color: '#a19b90', roughness: 0.85, metallic: 0 },
  glass: { name: 'Fensterglas', color: '#2b3a46', roughness: 0.1, metallic: 0.3 },
  door: { name: 'Haustür', color: '#4a3526', roughness: 0.6, metallic: 0 },
  roof_tile: { name: 'Dachziegel', color: '#8c3b2a', roughness: 0.8, metallic: 0 },
  roof_flat: { name: 'Flachdach', color: '#5c5c5c', roughness: 0.9, metallic: 0 },
  facade_altbau_1: { name: 'Fassade Altbau 1', color: '#d9c7a3', roughness: 0.9, metallic: 0 },
  facade_altbau_2: { name: 'Fassade Altbau 2', color: '#c9a27e', roughness: 0.9, metallic: 0 },
  facade_altbau_3: { name: 'Fassade Altbau 3', color: '#e3d9c6', roughness: 0.9, metallic: 0 },
  facade_gruenderzeit_1: { name: 'Fassade Gründerzeit 1', color: '#e0cfae', roughness: 0.9, metallic: 0 },
  facade_gruenderzeit_2: { name: 'Fassade Gründerzeit 2', color: '#b9c4c9', roughness: 0.9, metallic: 0 },
  facade_gruenderzeit_3: { name: 'Fassade Gründerzeit 3', color: '#d6a98f', roughness: 0.9, metallic: 0 },
  facade_nachkrieg_1: { name: 'Fassade Nachkrieg 1', color: '#cfc8b8', roughness: 0.9, metallic: 0 },
  facade_nachkrieg_2: { name: 'Fassade Nachkrieg 2', color: '#bdb6a6', roughness: 0.9, metallic: 0 },
  facade_nachkrieg_3: { name: 'Fassade Nachkrieg 3', color: '#d8cfa9', roughness: 0.9, metallic: 0 },
  facade_plattenbau_1: { name: 'Fassade Plattenbau 1', color: '#c4c1b8', roughness: 0.85, metallic: 0 },
  facade_plattenbau_2: { name: 'Fassade Plattenbau 2', color: '#b5b8b2', roughness: 0.85, metallic: 0 },
  facade_plattenbau_3: { name: 'Fassade Plattenbau 3', color: '#d1c6a9', roughness: 0.85, metallic: 0 },
  facade_modern_1: { name: 'Fassade Modern 1', color: '#eeeeea', roughness: 0.7, metallic: 0 },
  facade_modern_2: { name: 'Fassade Modern 2', color: '#7d8287', roughness: 0.6, metallic: 0.1 },
  facade_modern_3: { name: 'Fassade Modern 3', color: '#c9b49b', roughness: 0.7, metallic: 0 },
} as const;
export type WorldMaterial = keyof typeof WORLD_MATERIALS;

/** Material ids of generated materials are fixed, so regenerating reuses (and never duplicates) them. */
export const worldMaterialId = (key: WorldMaterial): string => `world-${key}`;

export type MetaValue = string | number | boolean;

export interface WorldPart {
  /** Object name. */
  name: string;
  kind: WorldKind;
  material: WorldMaterial;
  /** World coordinates; the generator moves the origin to the part. */
  mesh: PolyMesh;
  /** Extra metadata (edge id, profile, block id, ...); `kind` and `generated` are added by the generator. */
  meta: Record<string, MetaValue>;
  /** Sub-group of the world group: 'roads', 'terrain', 'water', 'buildings'. */
  group: 'roads' | 'terrain' | 'water' | 'buildings';
}
