// The bones of the armature that is in pose mode or bone editing: the selected bones in the accent colour, the active one
// in the active colour, optionally all of them drawn over the meshes they sit in. It hangs on the armature's group,
// so it moves with the object and shows what the drag preview shows.
import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments } from 'three/webgpu';
import type { Armature, RigState } from '../core/types';
import { boneEdges } from './bones';
import { releaseObjects, type Entry } from './docScene';

/** Drawn after everything else, so that bones "in front" are not hidden by transparent surfaces. */
const RENDER_ORDER = 10;

interface Layer {
  lines: LineSegments;
  /** What the geometry was built for. */
  built: { armature: Armature; ids: string } | null;
}

export class BoneOverlay {
  /** Plain bones, selected bones, the active bone. */
  private readonly layers: Layer[];
  private host: Entry | null = null;
  private readonly materials: LineBasicMaterial[];

  /** `colours` are the shared wire materials [plain, selected, active], whose colours follow the theme. */
  constructor(private readonly colours: readonly LineBasicMaterial[]) {
    this.materials = [0, 1, 2].map(() => new LineBasicMaterial({ fog: false, transparent: true }));
    this.layers = this.materials.map((material): Layer => {
      const lines = new LineSegments(new BufferGeometry(), material);
      lines.renderOrder = RENDER_ORDER;
      lines.frustumCulled = false;
      return { lines, built: null };
    });
  }

  /**
   * Shows the bones of `armature` (the shape and pose being displayed) for the rig state `rig` on `entry`. Without
   * `rig` nothing is shown. `inFront` also draws the bones that are not selected, over everything.
   */
  sync(entry: Entry | undefined, armature: Armature | undefined, rig: RigState | undefined, inFront: boolean): void {
    if (!entry || !armature || !rig || armature.bones.length === 0) return this.hide();
    if (this.host !== entry) {
      this.hide();
      this.host = entry;
      for (const { lines } of this.layers) entry.group.add(lines);
    }
    this.materials.forEach((material, i) => {
      material.color.copy(this.colours[i].color);
      material.depthTest = !inFront;
      material.opacity = 1;
    });
    const selected = new Set(rig.bones);
    const sets: (ReadonlySet<string> | null)[] = [
      // Plain bones: only drawn in front (otherwise the marker of the armature itself shows them).
      inFront ? new Set(armature.bones.filter((b) => !selected.has(b.id)).map((b) => b.id)) : null,
      new Set([...selected].filter((id) => id !== rig.activeBone)),
      rig.activeBone === null ? null : new Set([rig.activeBone]),
    ];
    this.layers.forEach((layer, i) => this.fill(layer, armature, sets[i]));
  }

  private fill(layer: Layer, armature: Armature, ids: ReadonlySet<string> | null): void {
    const key = ids ? [...ids].join(',') : '';
    if (layer.built?.armature === armature && layer.built.ids === key) return;
    layer.built = { armature, ids: key };
    layer.lines.visible = ids !== null && ids.size > 0;
    const old = layer.lines.geometry;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(ids && ids.size > 0 ? boneEdges(armature, ids) : new Float32Array(0), 3));
    layer.lines.geometry = geometry;
    old.dispose();
  }

  /** Takes the overlay off its armature. */
  hide(): void {
    for (const layer of this.layers) {
      // The renderer keeps GPU data for what it has drawn until told otherwise (see releaseObjects).
      if (layer.lines.parent) releaseObjects(layer.lines);
      layer.lines.removeFromParent();
      layer.built = null;
    }
    this.host = null;
  }

  dispose(): void {
    this.hide();
    for (const { lines } of this.layers) lines.geometry.dispose();
    for (const material of this.materials) material.dispose();
  }
}
