// Source data of the world tools (roads, terrain, water, building blocks), stored on DocState.world.
// The scene objects in the world group are generated from it (core/world/generate.ts) and replaced
// whenever it changes. Zod schemas double as command params and as the project file validation.
import { z } from 'zod';

const num = z.number().finite();
export const p2Schema = z.tuple([num, num]);

export const roadProfiles = ['anlieger', 'sammel', 'haupt', 'bundes', 'autobahn', 'feldweg', 'fussweg', 'gleis'] as const;
export type RoadProfileId = (typeof roadProfiles)[number];

export const nodeKinds = ['junction', 'roundabout', 'open'] as const;

export const roadNodeSchema = z.object({
  id: z.string().min(1).max(64),
  x: num,
  z: num,
  kind: z
    .enum(nodeKinds)
    .default('junction')
    .describe("'junction' (default; a dead end gets a turning circle), 'roundabout', or 'open' = the road continues beyond the map (no turning circle)."),
  radius: z.number().min(6).max(80).optional().describe('Roundabout: outer radius of the ring road in meters (default 14).'),
});
export type RoadNode = z.output<typeof roadNodeSchema>;

export const roadCurveSchema = z
  .object({
    control: p2Schema.optional().describe('Quadratic Bezier control point [x, z].'),
    arc: num.optional().describe('Circular arc: sagitta in meters, positive bulges to the right of from->to, negative to the left.'),
  })
  .describe('Optional curve of the edge: a Bezier control point or a circular arc.');

export const roadEdgeSchema = z.object({
  id: z.string().min(1).max(64).optional().describe('Default: "<from>-<to>".'),
  from: z.string().min(1),
  to: z.string().min(1),
  profile: z.enum(roadProfiles).default('sammel'),
  curve: roadCurveSchema.optional(),
});
export type RoadEdgeInput = z.input<typeof roadEdgeSchema>;
export type RoadEdge = z.output<typeof roadEdgeSchema> & { readonly id: string };

export interface RoadNetwork {
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly RoadEdge[];
  /** Under-bridge clearance in meters (default 6). */
  readonly clearance?: number;
}

export const surfaceLayers = ['gras', 'acker', 'wiese', 'sand', 'pflaster'] as const;
export type SurfaceLayer = (typeof surfaceLayers)[number];

export interface Terrain {
  /** Edge length of the square in meters. */
  readonly size: number;
  /** Cells per side; the grid has (resolution + 1)^2 vertices. */
  readonly resolution: number;
  /** Centre of the square [x, z]. */
  readonly center: readonly [number, number];
  /** Vertex heights, row by row (z rows, x columns), length (resolution + 1)^2. */
  readonly heights: readonly number[];
  /** Surface layer index (into `surfaceLayers`) per cell, row by row, length resolution^2. */
  readonly layers: readonly number[];
}

export const bankKinds = ['boeschung', 'kai'] as const;
export type BankKind = (typeof bankKinds)[number];

export interface River {
  readonly id: string;
  readonly kind: 'river';
  /** Centre line [x, z], smoothed through the points. */
  readonly path: readonly (readonly [number, number])[];
  /** Width of the water surface in meters. */
  readonly width: number;
  readonly depth: number;
  readonly bank: BankKind;
  /** Water surface height; absent = 0.5 m below the lowest ground along the river. */
  readonly level?: number;
}

export interface Lake {
  readonly id: string;
  readonly kind: 'lake';
  readonly polygon: readonly (readonly [number, number])[];
  readonly depth: number;
  readonly bank: BankKind;
  readonly level?: number;
}

export type WaterBody = River | Lake;

export const roofKinds = ['flat', 'gable', 'hip'] as const;
export const facadeStyles = ['altbau', 'gruenderzeit', 'nachkrieg', 'plattenbau', 'modern'] as const;
export type FacadeStyle = (typeof facadeStyles)[number];

export interface BuildingBlock {
  readonly id: string;
  /** Outer outline [x, z] along the street fronts. */
  readonly polygon: readonly (readonly [number, number])[];
  readonly floors: number;
  readonly floorHeight: number;
  readonly roof: (typeof roofKinds)[number];
  readonly facadeStyle: FacadeStyle;
  /** Depth of the houses from the street in meters (default 12). */
  readonly depth: number;
  /** Closed row around a courtyard (true) or one solid building (false). */
  readonly courtyard: boolean;
}

export interface WorldState {
  readonly roads?: RoadNetwork;
  readonly terrain?: Terrain;
  readonly water?: readonly WaterBody[];
  readonly buildingBlocks?: readonly BuildingBlock[];
}

// ------------------------------------------------------------------ file validation

const pathSchema = z.array(p2Schema);

export const worldFileSchema = z.object({
  roads: z
    .object({
      nodes: z.array(roadNodeSchema),
      edges: z.array(roadEdgeSchema.extend({ id: z.string().min(1) })),
      clearance: z.number().positive().optional(),
    })
    .optional(),
  terrain: z
    .object({
      size: z.number().positive(),
      resolution: z.number().int().min(1).max(512),
      center: p2Schema,
      heights: z.array(num),
      layers: z.array(z.number().int().min(0)),
    })
    .refine((t) => t.heights.length === (t.resolution + 1) ** 2 && t.layers.length === t.resolution ** 2, 'terrain grid size does not match')
    .optional(),
  water: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({ id: z.string(), kind: z.literal('river'), path: pathSchema.min(2), width: z.number().positive(), depth: z.number().positive(), bank: z.enum(bankKinds), level: num.optional() }),
        z.object({ id: z.string(), kind: z.literal('lake'), polygon: pathSchema.min(3), depth: z.number().positive(), bank: z.enum(bankKinds), level: num.optional() }),
      ]),
    )
    .optional(),
  buildingBlocks: z
    .array(
      z.object({
        id: z.string(),
        polygon: pathSchema.min(3),
        floors: z.number().int().min(1).max(60),
        floorHeight: z.number().positive(),
        roof: z.enum(roofKinds),
        facadeStyle: z.enum(facadeStyles),
        depth: z.number().positive(),
        courtyard: z.boolean(),
      }),
    )
    .optional(),
});

/** Reads the world data of a project file; anything invalid is dropped (the geometry objects stay as saved). */
export function parseWorld(raw: unknown): WorldState | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = worldFileSchema.safeParse(raw);
  return parsed.success ? (parsed.data as WorldState) : undefined;
}
