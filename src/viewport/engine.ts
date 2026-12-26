import { InheritedView } from './inheritedView';
import {
  Box3,
  Color,
  DoubleSide,
  Euler,
  Line2NodeMaterial,
  LineBasicMaterial,
  MathUtils,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MOUSE,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Raycaster,
  Sphere,
  Vector2,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { blendPreviewState, frameOf, pause, stopBlendPreview, usePlayback } from '../app/playback';
import { getT } from '../i18n';
import { getAppearance, onAppearanceChange } from '../app/preferences';
import { execute, selectDocState, useApp } from '../app/store';
import { renderSettingsOf } from '../core/render';
import { StudioRenderer } from '../studio/StudioRenderer';
import { animatedState, cameraAt } from '../core/animation';
import { followingPlaces, movedDescendants, parentedIds } from '../core/hierarchy';
import { isAnimated } from '../core/parentKeys';
import { isMarker } from '../core/rig/model';
import { MAT, poseMatrices } from '../core/rig/pose';
import { restPoseState, showsStaticPose } from '../core/rig/rigMode';
import { spaceOf, updateBones } from '../core/rig/edit';
import { draggedPose, poseSetParams, restEdit, withBonePose, type GizmoKind, type PoseChannel } from '../core/rig/poseEdit';
import { useRigView } from '../app/rigView';
import { describeCamera, fitDistance as fitShot, screenshotViews, sheetLayout, viewLabel, type Rect } from '../core/screenshotViews';
import { isMinecraft } from '../core/formats';
import { showsScene } from '../core/workspace';
import { defaultPreferences, type Preferences } from '../core/preferences';
import { mappingOf, tableFor, type ButtonTable } from '../core/navigation';
import { selectionColors } from '../core/themes';
import type {
  AppState,
  Armature,
  BonePose,
  RigMode,
  CameraPose,
  DocState,
  ScreenshotOptions,
  ScreenshotResult,
  ScreenshotView,
  ScreenshotViewInfo,
  Tool,
  Transform,
  Vec3,
  ViewDocument,
  ViewportService,
  ViewPreset,
} from '../core/types';
import { applyTransform, transformOf, boxCorners, DocScene, selectionBox, Stage, type Entry, type SceneLooks } from './docScene';
import { gizmoSnap, sameSnap, type GizmoSnap } from './snapping';
import { AreaOverlay } from './areaOverlay';
import { EditMaterials, EditView, selectedVertices } from './editMesh';
import { ElementPicker } from './editPick';
import { EditTools } from './editTools';
import { DEFAULT_SPHERE, fitDistance, poseOrthographic, viewDirection } from './framing';
import { GeometryStore } from './geometry';
import { forceWebGL } from './devFlags';
import { clipPlanesOf, gridLayoutOf } from './viewSettings';
import { PaintView } from './paintView';
import { PixelPaintView } from './pixelPaintView';
import { WeightPaintView } from './weightPaintView';
import { PreviewController } from './preview/controller';
import { isUnmoved, rotateAbout, scaleAbout } from './groupTransform';
import { worldBoxOf } from './instancing';
import { RendererGuard, type Unavailable } from './rendererGuard';
import { dragCommand, editDragCommand, groupDragItems, objectDragItems, toVec3, type EditDragStart, type TransformItem } from './dragCommit';
import { notifyError } from '../ui/toast';
import { HOLD_SNAP_FINE, HOLD_SNAP_FINER } from '../ui/shortcuts/holdActions';
import { isHeld, subscribeHolds } from '../ui/shortcuts/holds';
import { doubleClickPlan } from '../ui/rig/rigLogic';
import { BoneOverlay } from './boneOverlay';
import { boneAtFace } from './bones';
import { SurfaceMaterials } from './surfaces';
import { setSelectionTint } from './instancing';
import { paletteOf, type ViewportPalette } from './theme';

/**
 * A drag belongs to the document and the objects it started with: an agent can change the active object, the
 * selection or the tab meanwhile, and the commit still goes to what the user dragged.
 */
type Drag =
  | {
      kind: 'object';
      docId: string | null;
      /** The active object, its entry and the pose that was displayed when the drag began. */
      active: { id: string; entry: Entry; shown: Transform };
      /** The other selected objects, which follow the active one when moving. */
      followers: Map<string, { entry: Entry; start: Vector3; shown: Transform }>;
      origin: Vector3;
      /** The gizmo mode when the drag began. */
      mode: 'translate' | 'rotate' | 'scale';
    }
  /** Several objects rotated or scaled as a unit about `pivot` (world space); `start` are their transforms before. */
  | { kind: 'group'; docId: string | null; start: Map<string, Transform>; entries: Map<string, Entry>; pivot: Vector3 }
  /** `view` shows the preview. */
  | { kind: 'edit'; view: EditView; start: EditDragStart }
  /**
   * The active bone of an armature in pose mode or bone editing. `shown` is the armature as displayed when the drag began;
   * `latest` what the gizmo has made of it since (a pose in pose mode, the item of armature.update_bones in bone editing).
   */
  | { kind: 'bone'; docId: string | null; armatureId: string; boneId: string; rigMode: RigMode; gizmo: GizmoKind; shown: Armature; latest: BoneDragResult | null };

type BoneDragResult = { pose: BonePose } | { items: NonNullable<ReturnType<typeof restEdit>> };

const gizmoModes: Record<Exclude<Tool, 'select'>, 'translate' | 'rotate' | 'scale'> = {
  move: 'translate',
  rotate: 'rotate',
  scale: 'scale',
};

const CLICK_TOLERANCE_PX = 4;
/** Wheel zoom factor of the orbit controls at zoomSpeed 1. */
const BASE_ZOOM_SPEED = 1.2;

/** How much the accent glows on the clay of [not selected, selected, active] objects (dark themes). */
const GLOW = [0, 0.06, 0.1];
/** How far the clay is mixed towards the accent for [not selected, selected, active] objects (light themes). */
const LIGHT_SELECTION_MIX = [0, 0.35, 0.55];

/** The look in which a document that is not the visible tab is drawn (only what bounding boxes need). */
const plainLook = (app: AppState): AppState => ({ ...app, workspace: 'modeling', shading: 'solid' });

/**
 * The imperative three.js side of the viewport. It mirrors the active document into a three scene
 * (`DocScene`, diffing by reference identity), renders on demand and turns mouse input into commands.
 *
 * Documents in the background (open, but not the visible tab) never enter that scene: a screenshot of
 * one builds a second `DocScene` on a stage of its own for the duration of the picture, and their
 * cameras are kept in `cameraByDoc`.
 */
export class ViewportEngine {
  readonly service: ViewportService;
  /** 'webgpu' or 'webgl2' once the renderer is initialised. */
  backend: 'webgpu' | 'webgl2' | null = null;

  private readonly renderer: WebGPURenderer;
  private readonly canvas: HTMLCanvasElement;
  /** What the user sees: background, grid and lights around the objects of the visible document. */
  private readonly stage = new Stage();
  private readonly scene = this.stage.scene;
  /** The same surroundings for pictures of documents in the background; made when first needed. */
  private backStage: Stage | null = null;
  private readonly camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  private readonly orbit: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly gizmoHelper: ReturnType<TransformControls['getHelper']>;
  private readonly grid = this.stage.grid;
  private readonly geometries = new GeometryStore();
  private readonly looks: SceneLooks;
  /** The objects of the visible document. */
  private readonly docScene: DocScene;
  /** What a Minecraft model inherits from its parent, drawn read-only. */
  private readonly inherited: InheritedView;
  private readonly entries: Map<string, Entry>;
  private readonly raycaster = new Raycaster();
  private readonly resizeObserver: ResizeObserver;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeAppearance: () => void;
  private readonly unsubscribeHolds: () => void;
  private readonly unsubscribePlayback: () => void;
  /** Named areas and the outline the area tool draws (areaOverlay.ts). */
  private readonly areaOverlay = new AreaOverlay();
  /**
   * "Kamera-Ansicht": while `previewing`, the viewport is drawn through this camera, posed from the
   * animated camera at the playhead. The user's own camera (`camera` with `orbit`) is not touched and
   * is what the viewport returns to.
   */
  private readonly animCamera = new PerspectiveCamera(40, 1, 0.1, 1000);
  private readonly animTarget = new Vector3();
  private previewing = false;
  /**
   * The orthographic projection (preference `viewportProjection`): drawn through this camera, which is
   * posed from the user's perspective camera every frame - same direction, and as much of the scene in
   * view as the perspective camera shows at the orbit target. Orbit and zoom keep working on `camera`.
   */
  private readonly orthoCamera = new OrthographicCamera();
  private orthographic = false;
  /** Preview scene, background, ground, pixel grid and reference models (src/viewport/preview). */
  private readonly preview: PreviewController;
  private readonly ready: Promise<void>;
  /**
   * The cameras of the documents in the background: where the user left them, or where a view command
   * for that document put them. A document without an entry has not been looked at or posed yet and
   * takes over the camera that is current when it becomes visible.
   */
  private readonly cameraByDoc = new Map<string, CameraPose>();

  private readonly clay: MeshStandardMaterial[];
  /** Wireframe shading for [not selected, selected, active]. */
  private readonly wireMaterials = [0, 1, 2].map(() => new LineBasicMaterial({ fog: false }));
  /** Faint all-edges overlay on solid objects for [selected, active]. */
  private readonly overlayMaterials = [0, 1].map(
    () => new LineBasicMaterial({ fog: false, transparent: true, opacity: 0.4, depthWrite: false }),
  );
  private readonly outlineMaterials: Line2NodeMaterial[];
  /** Other objects while one is being edited. */
  private readonly clayDim: MeshStandardMaterial;
  private readonly wireDim = new LineBasicMaterial({ fog: false });
  private readonly editMaterials = new EditMaterials();
  /** PBR materials and the UV checker; a texture that finishes decoding asks for another sync. */
  private readonly ambient = this.stage.ambient;
  private readonly surfaces = new SurfaceMaterials(() => {
    this.needsSync = true;
    this.invalidate();
  });
  /** The gizmo attaches to this in edit mode; a child of the edited object's group. */
  private readonly pivot = new Object3D();
  /** The gizmo attaches to this in pose mode and bone editing: the active bone, a child of the armature's group. */
  private readonly bonePivot = new Object3D();
  /** The selected bones of the armature that is worked on. */
  private readonly boneOverlay: BoneOverlay;
  private readonly unsubscribeRigView: () => void;
  /** The rotate / scale gizmo attaches to this when several objects are selected: the centre of their bounding box. */
  private readonly groupPivot = new Object3D();
  /** The objects the group pivot was placed for: what a group drag moves, whatever the selection is by the time of the press. */
  private groupPivotIds: readonly string[] = [];
  /** The armature and bone the bone pivot was placed for at the last sync. */
  private bonePivotFor: { armatureId: string; boneId: string; mode: RigMode } | null = null;
  /** Painting on the active object in the paint workspace; it handles the left mouse button there. */
  private readonly paintView: PaintView;
  private readonly pixelPaintView: PixelPaintView;
  private readonly weightPaintView: WeightPaintView;
  /** Rectangle of a box selection in progress. */
  private readonly boxElement = document.createElement('div');
  private readonly tools: EditTools;
  /** Whether the knife / slide tools leave the gizmo switched on (it goes off after a running drag). */
  private gizmoWanted = true;

  private initialised = false;
  private disposed = false;
  private frameRequest = 0;
  private needsSync = true;
  private docId: string | null = null;
  private preferences: Preferences | null = null;
  private navigation = mappingOf(defaultPreferences);
  private maxPixelRatio = defaultPreferences.maxPixelRatio;
  /** What the selection look was last set up from (see applyAppearance), to redo it when a preference changes. */
  private selectionLook = '';
  private pointerDown: { x: number; y: number; onGizmo: boolean; box: boolean } | null = null;
  private drag: Drag | null = null;

  /** Set once the renderer failed to start or lost its device; pictures are refused then. */
  private readonly guard = new RendererGuard((state) => this.onUnavailable?.(state));

  /** `onUnavailable` is called once if the renderer cannot start or loses its GPU device or WebGL context. */
  constructor(
    private readonly container: HTMLElement,
    private readonly onUnavailable?: (state: Unavailable) => void,
  ) {
    // A reversed floating-point depth buffer: surfaces millimetres apart stay apart at any distance (see core/clipPlanes.ts).
    this.renderer = new WebGPURenderer({ antialias: true, alpha: false, powerPreference: 'high-performance', reversedDepthBuffer: true, forceWebGL: import.meta.env.DEV && forceWebGL() });
    // three.js stops drawing for good after a lost device; keep its own handling and tell the viewport.
    const threeHandler = this.renderer.onDeviceLost;
    this.renderer.onDeviceLost = (info) => {
      threeHandler.call(this.renderer, info);
      if (!this.disposed) this.guard.markLost(info.message);
    };
    this.canvas = this.renderer.domElement as HTMLCanvasElement;
    Object.assign(this.canvas.style, { display: 'block', width: '100%', height: '100%', outline: 'none' });
    container.appendChild(this.canvas);
    Object.assign(this.boxElement.style, {
      display: 'none',
      position: 'absolute',
      pointerEvents: 'none',
      boxSizing: 'border-box',
    });
    container.appendChild(this.boxElement);

    // Clay for [not selected, selected, active]; the offset keeps edge overlays free of z-fighting.
    const clay = (glow: number) =>
      new MeshStandardMaterial({
        roughness: 0.9,
        metalness: 0,
        side: DoubleSide,
        emissiveIntensity: glow,
        fog: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
    this.clay = GLOW.map(clay);
    this.clayDim = clay(0);
    this.outlineMaterials = [0, 1].map(() => {
      const material = new Line2NodeMaterial({ linewidth: 2, worldUnits: false });
      material.fog = false;
      return material;
    });
    this.looks = {
      geometries: this.geometries,
      surfaces: this.surfaces,
      clay: this.clay,
      clayDim: this.clayDim,
      wireMaterials: this.wireMaterials,
      wireDim: this.wireDim,
      overlayMaterials: this.overlayMaterials,
      outlineMaterials: this.outlineMaterials,
      editMaterials: this.editMaterials,
    };
    this.boneOverlay = new BoneOverlay(this.wireMaterials);
    this.docScene = new DocScene(this.looks, (entry) => {
      // Nothing may stay attached to an object that leaves the scene.
      if (this.gizmo.object === entry.group || this.pivot.parent === entry.group || this.bonePivot.parent === entry.group) {
        this.gizmo.detach();
        this.pivot.removeFromParent();
        this.bonePivot.removeFromParent();
      }
    });
    this.entries = this.docScene.entries;
    this.scene.add(this.docScene.content);
    this.inherited = new InheritedView(this.looks, () => {
      this.needsSync = true;
      this.invalidate();
    });
    this.scene.add(this.inherited.content);
    this.scene.add(this.areaOverlay.object);
    this.preview = new PreviewController(this.stage, this.invalidate);

    this.camera.position.set(6.5, 4.5, 8);
    this.orbit = new OrbitControls(this.camera, this.canvas);
    this.orbit.enableDamping = false;
    // Left is reserved for selection. What the other buttons do is set before each press (onNavigationDown) from the
    // navigation mapping; this is Lowpo's table, for a press that never passes through there.
    this.orbit.mouseButtons = { LEFT: null, MIDDLE: MOUSE.ROTATE, RIGHT: MOUSE.ROTATE };
    // Capture phase on the container: the table has to be set before the controls' own listener on the canvas reads it.
    this.container.addEventListener('pointerdown', this.onNavigationDown, true);
    this.orbit.addEventListener('change', this.invalidate);
    this.orbit.update();

    this.gizmo = new TransformControls(this.camera, this.canvas);
    this.gizmoHelper = this.gizmo.getHelper();
    this.scene.add(this.gizmoHelper);
    this.gizmo.addEventListener('change', this.invalidate);
    this.gizmo.addEventListener('objectChange', this.onGizmoChange);
    this.gizmo.addEventListener('dragging-changed', this.onGizmoDragging);

    // The knife and slide tools take the pointer first (their listeners go in ahead of the ones below).
    this.tools = new EditTools({
      container,
      canvas: this.canvas,
      frame: () => this.editFrame(),
      context: () => this.editContext(),
      camera: () => this.viewCamera,
      raycaster: this.raycaster,
      onGizmo: () => this.gizmo.enabled && this.gizmo.object !== undefined && this.gizmo.axis !== null,
      gizmoEnabled: (on) => {
        // A drag that is running ends first (disabling the controls under it would leave the camera controls off).
        this.gizmoWanted = on;
        if (!on && this.gizmo.dragging) {
          const apply = (event: { value: unknown }) => {
            if (event.value) return;
            this.gizmo.removeEventListener('dragging-changed', apply);
            this.setGizmoEnabled(this.gizmoWanted);
          };
          this.gizmo.addEventListener('dragging-changed', apply);
          return;
        }
        this.setGizmoEnabled(on);
      },
      sync: () => this.syncIfNeeded(),
      invalidate: this.invalidate,
    });
    // Registered after the controls so that the gizmo has already updated its hover state.
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('mousedown', this.onMouseDown);
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    this.paintView = new PaintView({
      canvas: this.canvas,
      container,
      camera: this.camera,
      raycaster: this.raycaster,
      sync: () => this.syncIfNeeded(),
      target: (id) => {
        const entry = this.entries.get(id);
        return entry && !entry.edit && entry.obj.visible && !isMarker(entry.obj) ? { solid: entry.solid, mesh: entry.geometry.mesh } : null;
      },
      solids: () => [...this.entries.values()].filter((entry) => entry.obj.visible && !entry.edit && !isMarker(entry.obj)).map((entry) => entry.solid),
      refresh: () => {
        this.needsSync = true;
        this.invalidate();
      },
    });
    this.surfaces.paint = this.paintView;
    this.pixelPaintView = new PixelPaintView({
      canvas: this.canvas,
      container,
      camera: this.camera,
      raycaster: this.raycaster,
      sync: () => this.syncIfNeeded(),
      target: () => null,
      solids: () => [...this.entries.values()].filter((entry) => entry.obj.visible && !entry.edit && !isMarker(entry.obj)).map((entry) => entry.solid),
      objectIdOf: (solid) => {
        for (const [id, entry] of this.entries) if (entry.solid === solid) return id;
        return null;
      },
      refresh: () => {
        this.needsSync = true;
        this.invalidate();
      },
    });
    this.surfaces.pixels = this.pixelPaintView;
    this.weightPaintView = new WeightPaintView({
      canvas: this.canvas,
      container,
      camera: this.camera,
      raycaster: this.raycaster,
      sync: () => this.syncIfNeeded(),
      target: (id) => {
        const entry = this.entries.get(id);
        return entry && !entry.edit && entry.obj.visible && !isMarker(entry.obj) ? { solid: entry.solid, mesh: entry.geometry.mesh, group: entry.group } : null;
      },
      solids: () => [...this.entries.values()].filter((entry) => entry.obj.visible && !entry.edit && !isMarker(entry.obj)).map((entry) => entry.solid),
      firstShown: (hits) => this.surfaces.firstShown(hits),
      refresh: () => {
        this.needsSync = true;
        this.invalidate();
      },
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    // A change of the interface zoom changes the device pixel ratio, not always the viewport's size.
    window.addEventListener('resize', this.onWindowResize);
    // The hold actions of finer snapping (Shift and Ctrl by default; the shortcuts own the keys, see holds.ts).
    this.unsubscribeHolds = subscribeHolds(this.onHoldChange);
    this.onHoldChange();
    this.applyAppearance();
    this.unsubscribeAppearance = onAppearanceChange(this.applyAppearance);
    this.applyPreferences(useApp.getState().preferences);
    this.unsubscribe = useApp.subscribe((app) => {
      this.applyPreferences(app.preferences);
      this.needsSync = true;
      this.invalidate();
    });
    // The playhead moved, or the camera preview was switched: show the document at that frame.
    this.unsubscribePlayback = usePlayback.subscribe(() => {
      this.needsSync = true;
      this.invalidate();
    });
    // Bones in front or not.
    this.unsubscribeRigView = useRigView.subscribe(() => {
      this.needsSync = true;
      this.invalidate();
    });

    this.service = {
      screenshot: (opts, doc) => this.screenshot(opts, doc),
      getCamera: (doc) => this.getCamera(doc),
      setCamera: (pose, doc) => this.setCamera(pose, doc),
      setView: (preset, doc) => this.setView(preset, doc),
      frame: (ids, doc) => this.frame(ids, doc),
    };

    this.ready = this.renderer.init().then(() => {
      if (this.disposed) {
        this.renderer.dispose();
        return;
      }
      this.initialised = true;
      this.backend = (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
      // Lets the UI (and tests) see which backend is in use.
      this.container.dataset.backend = this.backend;
      // The stage (lights, background) of the dev tools: the render checks set up their own light.
      if (import.meta.env.DEV) (window as unknown as { __tesselStage: unknown }).__tesselStage = this.stage;
      this.surfaces.init(this.renderer);
      // A camera call may have synced already, without the environment the renderer has only now.
      this.needsSync = true;
      this.resize();
    });
    this.ready.catch((error) => {
      console.error('Viewport: renderer could not be initialised', error);
      if (!this.disposed) this.guard.markInitFailed(error);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    stopBlendPreview();
    // A lost device or a rebuild can end the engine in the middle of a drag: commit what the user sees.
    // (The paint views do the same for a stroke when they are disposed below.)
    try {
      this.endDrag();
    } catch (error) {
      console.error('Viewport: the running drag could not be committed', error);
    }
    this.disposed = true;
    cancelAnimationFrame(this.frameRequest);
    cancelAnimationFrame(this.refineRequest);
    this.studio?.dispose();
    this.pictureStudio?.dispose();
    this.unsubscribe();
    this.unsubscribeAppearance();
    this.unsubscribePlayback();
    this.unsubscribeRigView();
    this.boneOverlay.dispose();
    this.areaOverlay.dispose();
    this.tools.dispose();
    window.removeEventListener('resize', this.onWindowResize);
    this.unsubscribeHolds();
    this.resizeObserver.disconnect();
    this.container.removeEventListener('pointerdown', this.onNavigationDown, true);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.paintView.dispose();
    this.pixelPaintView.dispose();
    this.weightPaintView.dispose();
    this.preview.dispose();
    this.gizmo.detach();
    this.gizmo.dispose();
    this.orbit.dispose();
    for (const entry of this.entries.values()) entry.edit?.dispose();
    this.entries.clear();
    this.geometries.dispose();
    this.stage.dispose();
    this.backStage?.dispose();
    this.editMaterials.dispose();
    this.surfaces.dispose();
    [
      ...this.clay,
      this.clayDim,
      ...this.wireMaterials,
      this.wireDim,
      ...this.overlayMaterials,
      ...this.outlineMaterials,
    ].forEach((m) => m.dispose());
    try {
      if (this.initialised) this.renderer.dispose();
    } catch (error) {
      // A lost device can make this throw; the rest of the cleanup must still run.
      console.error('Viewport: renderer could not be disposed', error);
    }
    this.canvas.remove();
    this.boxElement.remove();
  }

  // ---------------------------------------------------------------- rendering

  /** Requests a render on the next animation frame. Multiple requests collapse into one. */
  private readonly invalidate = (): void => {
    this.studioFrames = 0;
    if (this.frameRequest || this.disposed) return;
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = 0;
      this.renderNow();
    });
  };

  private renderNow(): void {
    if (!this.initialised || this.disposed) return;
    this.syncIfNeeded();
    this.tools.refresh();
    const target = this.previewing ? this.animTarget : this.orbit.target;
    if (this.studioOnScreen()) return this.renderStudio(target);
    const camera = this.viewCamera;
    const distance = (this.previewing ? this.animCamera : this.camera).position.distanceTo(target);
    // An orthographic camera stands further back than the view distance; fog has to start that much later.
    this.preview.beforeDraw(distance, camera.position.distanceTo(target) - distance);
    // Manual clip planes are for what the user looks at; pictures (screenshot) and renders fit their own.
    this.stage.draw(this.renderer, camera, target, distance, this.docScene.worldBox(), clipPlanesOf(this.preferences ?? defaultPreferences));
  }

  // ---------------------------------------------------------------- studio renderer

  private studio: StudioRenderer | null = null;
  /** A second studio renderer for pictures: its temporal history never mixes with the screen's. */
  private pictureStudio: StudioRenderer | null = null;
  /** Pictures drawn of the current studio view since it last changed (temporal anti-aliasing refines it). */
  private studioFrames = 0;
  private refineRequest = 0;

  private studioRenderer(): StudioRenderer {
    if (!this.studio) {
      this.studio = new StudioRenderer(this.renderer);
      if (import.meta.env.DEV) (window as unknown as { __tesselStudio: unknown }).__tesselStudio = this.studio;
    }
    return this.studio;
  }

  /** Whether the viewport draws the visible document with the studio renderer (view.set_renderer). */
  private studioOnScreen(): boolean {
    const app = useApp.getState();
    return app.renderer === 'studio' && showsScene(app.workspace) && !isMinecraft(selectDocState(app));
  }

  /** The look the visible document is synced in: the studio always shows the materials. */
  private screenLook(app: AppState): AppState {
    return app.renderer === 'studio' && showsScene(app.workspace) && app.shading !== 'material' ? { ...app, shading: 'material' } : app;
  }

  /** Draws the visible document with the studio renderer, then the gizmo on top; refines a still view over a few frames. */
  private renderStudio(target: Vector3): void {
    const app = useApp.getState();
    const doc = app.docs[app.activeDocId];
    if (!doc) return;
    const studio = this.studioRenderer();
    const settings = renderSettingsOf(doc.state);
    // The studio always looks through a perspective camera.
    const camera = this.previewing ? this.animCamera : this.camera;
    camera.updateMatrixWorld();
    // The gizmo is drawn in the studio scene (its materials ignore depth, so it stays on top).
    const overlays = this.gizmo.object && this.gizmoHelper.visible ? [this.gizmoHelper] : [];
    // A rendered look: without the markers of empties.
    const empties = [...this.entries.values()].filter((entry) => isMarker(entry.obj) && entry.group.visible);
    for (const entry of empties) entry.group.visible = false;
    try {
      studio.draw(this.docScene.content, camera, target, { settings, bounds: this.docScene.renderedBox(), accumulate: 1, overlays });
    } finally {
      for (const entry of empties) entry.group.visible = true;
    }
    if (studio.isTemporal(settings) && ++this.studioFrames < studio.accumulationOf(settings) && !this.refineRequest) {
      this.refineRequest = requestAnimationFrame(() => {
        this.refineRequest = 0;
        if (!this.frameRequest) this.renderNow();
      });
    }
  }

  /** The camera the viewport is drawn through: the user's (perspective or orthographic), or the animated one in the camera preview. */
  private get viewCamera(): PerspectiveCamera | OrthographicCamera {
    if (this.previewing) return this.animCamera;
    // Painting projects the brush through the perspective camera, so the paint workspace keeps it.
    if (this.orthographic && useApp.getState().workspace !== 'paint') return this.poseOrtho();
    return this.camera;
  }

  /** Poses `orthoCamera` from the user's camera and returns it. */
  private poseOrtho(): OrthographicCamera {
    return poseOrthographic(this.orthoCamera, this.camera, this.orbit.target);
  }

  /**
   * What the viewport shows of a document: with an animation, the pose at the playhead; in edit mode the
   * static pose (the mesh is edited where the object rests). Objects that do not move keep their identity.
   */
  private displayed(doc: { id: string; state: DocState }): DocState {
    const state = doc.state;
    // A running blend preview (clip.preview_blend) replaces the pose at the playhead.
    const blended = state.animation ? blendPreviewState(doc.id, state) : null;
    if (blended) return blended;
    const shown = state.animation && !showsStaticPose(state) ? animatedState(state, frameOf(doc.id)) : state;
    // Bone editing works on the rest pose of its armature.
    return state.rig?.mode === 'edit' ? restPoseState(shown) : shown;
  }

  /** Switches the camera preview on or off for the document on screen and poses its camera for the playhead. */
  private updatePreview(app: AppState, doc: { id: string; state: DocState }): void {
    const playback = usePlayback.getState();
    const state = doc.state;
    // Painting and edit-mode picking work with the user's camera.
    const frame = playback.cameraView && !showsStaticPose(state) && app.workspace !== 'paint' ? cameraAt(state.animation, frameOf(doc.id, playback)) : null;
    this.previewing = frame !== null;
    if (frame) {
      const camera = this.animCamera;
      camera.fov = frame.fov;
      camera.aspect = this.camera.aspect;
      camera.position.set(...frame.position);
      this.animTarget.set(...frame.target);
      // Camera and target must not coincide.
      if (camera.position.distanceToSquared(this.animTarget) < 1e-12) camera.position.z += 1;
      camera.up.set(0, 1, 0);
      camera.lookAt(this.animTarget);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    }
    // The preview is not the user's camera to move.
    this.orbit.enabled = !this.previewing && !this.drag;
    if (this.gizmo.camera !== this.viewCamera) this.gizmo.camera = this.viewCamera;
  }

  private readonly onWindowResize = (): void => this.resize();

  /**
   * Sizes the drawing buffer to the canvas as it appears on screen, so the image stays sharp at
   * every interface scale. The webview zoom of the desktop app is part of devicePixelRatio; a CSS
   * zoom (plain browser) is not, and shows as the difference between the bounding rectangle (what
   * is on screen, and what pointer positions refer to) and the layout size.
   */
  private resize(draw = true): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const cssZoom = this.container.getBoundingClientRect().width / width || 1;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.animCamera.aspect = width / height;
    this.animCamera.updateProjectionMatrix();
    if (!this.initialised) return;
    this.renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * cssZoom, this.maxPixelRatio));
    this.preview.setPixelRatio(this.renderer.getPixelRatio());
    this.renderer.setSize(width, height, false);
    // Resizing clears the canvas, so draw right away instead of waiting for the next frame.
    if (draw) this.renderNow();
  }

  // ---------------------------------------------------------------- theme and preferences

  /** Colours everything for the current theme and accent. Only material properties and uniforms change. */
  private readonly applyAppearance = (): void => {
    const appearance = getAppearance();
    const { selectionColor, outlineWidth } = this.preferences ?? useApp.getState().preferences;
    this.selectionLook = `${selectionColor}|${outlineWidth}`;
    const { accent, accentActive, highlight } = selectionColors(appearance, selectionColor);
    const palette = paletteOf(appearance);
    setSelectionTint(highlight);
    this.docScene.retintInstances();
    this.container.style.background = palette.background;
    this.stage.setPalette(palette);
    this.preview.setPalette(palette);
    // Selected and active objects: on a dark theme the accent glows on the clay; a glow barely shows on the bright clay
    // of a light theme, so there the clay itself is mixed towards the accent, and the outline is a little thicker.
    const light = appearance.base === 'light';
    this.clay.forEach((material, i) => {
      material.color.set(palette.clay);
      if (light && i > 0) material.color.lerp(new Color(accent), LIGHT_SELECTION_MIX[i]);
      material.emissive.set(accent);
      material.emissiveIntensity = light ? 0 : GLOW[i];
    });
    // 0 = automatic.
    for (const material of this.outlineMaterials) material.linewidth = outlineWidth > 0 ? outlineWidth : light ? 3 : 2;
    this.clayDim.color.set(palette.clayDim);
    this.wireDim.color.set(palette.wireDim);
    [palette.wire, accent, accentActive].forEach((color, i) => this.wireMaterials[i].color.set(color));
    [accent, accentActive].forEach((color, i) => {
      this.overlayMaterials[i].color.set(color);
      this.outlineMaterials[i].color.set(color);
    });
    this.editMaterials.setColors(palette, accent);
    this.boxElement.style.border = `1px solid ${accent}`;
    this.boxElement.style.background = `${accent}26`;
    this.invalidate();
  };

  private applyPreferences(preferences: Preferences): void {
    if (preferences === this.preferences) return;
    this.preferences = preferences;
    this.grid.setVisible(preferences.showGrid, preferences.showAxes);
    this.preview.setOptions(preferences);
    const orthographic = preferences.viewportProjection === 'orthographic';
    if (orthographic !== this.orthographic) {
      this.orthographic = orthographic;
      // The gizmo follows the camera that draws (see updatePreview).
      this.needsSync = true;
    }
    // A negative speed makes the orbit controls turn or zoom the other way.
    this.orbit.rotateSpeed = preferences.orbitSpeed * (preferences.invertOrbit ? -1 : 1);
    this.orbit.panSpeed = preferences.panSpeed;
    this.orbit.zoomSpeed = BASE_ZOOM_SPEED * preferences.zoomSpeed * (preferences.invertZoom ? -1 : 1);
    this.orbit.zoomToCursor = preferences.zoomToCursor;
    this.navigation = mappingOf(preferences);
    if (this.camera.fov !== preferences.fieldOfView) {
      this.camera.fov = preferences.fieldOfView;
      this.camera.updateProjectionMatrix();
    }
    const layout = gridLayoutOf(preferences);
    this.grid.setLayout(layout);
    this.backStage?.grid.setLayout(layout);
    this.gizmo.size = preferences.gizmoSize;
    this.applySnapping();
    if (`${preferences.selectionColor}|${preferences.outlineWidth}` !== this.selectionLook) this.applyAppearance();
    if (preferences.maxPixelRatio !== this.maxPixelRatio) {
      this.maxPixelRatio = preferences.maxPixelRatio;
      this.resize();
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- state → scene

  private syncIfNeeded(): void {
    if (!this.needsSync || this.drag) return;
    this.needsSync = false;
    this.sync(useApp.getState());
  }

  private sync(app: AppState): void {
    // While a drag runs the scene on screen holds what is being dragged; syncing would take the gizmo away from it.
    if (this.drag) {
      this.needsSync = true;
      return;
    }
    const doc = app.docs[app.activeDocId];
    if (!doc) return;

    // Each document keeps its own camera.
    if (this.docId !== doc.id) {
      if (this.docId) this.cameraByDoc.set(this.docId, this.screenCamera());
      for (const id of this.cameraByDoc.keys()) if (!app.docs[id]) this.cameraByDoc.delete(id);
      const pose = this.cameraByDoc.get(doc.id);
      if (pose) this.poseScreenCamera(pose);
      this.docId = doc.id;
    }

    const state = this.displayed(doc);
    const edit = state.edit;
    // What the screen shows in studio mode: the materials (a picture with a look of its own keeps that).
    this.docScene.sync(app === useApp.getState() ? this.screenLook(app) : app, state);
    // The weights of the active bone in the Paint workspace (a no-op elsewhere).
    if (app === useApp.getState()) this.weightPaintView.update();
    this.inherited.sync(app, state);
    this.areaOverlay.sync(state);
    this.updatePreview(app, doc);
    this.surfaces.sweep(app);
    this.surfaces.applyLighting(app, this.scene, this.ambient);

    // The bones of an armature in pose mode or bone editing.
    const rig = app.workspace === 'paint' ? undefined : doc.state.rig;
    const rigEntry = rig ? this.entries.get(rig.objectId) : undefined;
    this.boneOverlay.sync(rigEntry?.obj.visible ? rigEntry : undefined, rigEntry?.obj.armature, rig, useRigView.getState().inFront);

    // The gizmo: on the active object, or in edit mode on the selected elements.
    let target: Object3D | null = null;
    if (app.tool === 'select' || app.workspace === 'paint' || (!edit && usePlayback.getState().blend?.docId === doc.id)) {
      // No gizmo (while a blend preview runs the objects show a pose that is not in the document: nothing to drag).
    } else if (rig) {
      // The active bone, along its own axes.
      const armature = rigEntry?.obj.armature;
      if (rigEntry?.obj.visible && armature && rig.activeBone !== null && this.placeBonePivot(rigEntry, armature, rig.activeBone, rig.mode)) target = this.bonePivot;
    } else if (edit) {
      const entry = this.entries.get(edit.objectId);
      const box = entry?.edit && entry.obj.visible ? selectionBox(entry.edit, edit) : null;
      if (entry && box) {
        box.getCenter(this.pivot.position);
        this.pivot.quaternion.identity();
        this.pivot.scale.setScalar(1);
        if (this.pivot.parent !== entry.group) entry.group.add(this.pivot);
        target = this.pivot;
      }
    } else if (app.tool !== 'move' && state.selection.length > 1) {
      // Several objects rotate and scale as a unit.
      if (this.placeGroupPivot(state.selection)) target = this.groupPivot;
    } else {
      const active = state.activeId ? this.entries.get(state.activeId) : undefined;
      if (active && active.obj.visible) target = active.group;
    }
    if (target && app.tool !== 'select' && app.workspace !== 'paint') {
      if (this.gizmo.object !== target) this.gizmo.attach(target);
      this.gizmo.setMode(gizmoModes[app.tool]);
      // Edit mode works along the object's local axes, and so do the bones.
      this.gizmo.setSpace(edit || rig ? 'local' : 'world');
    } else if (this.gizmo.object) {
      this.gizmo.detach();
    }
    this.minecraft = isMinecraft(state);
    this.applySnapping();
  }

  /**
   * Puts the bone pivot where bone `boneId` of `armature` is (in the armature object's own space) and turns it as the bone
   * is turned, so that the gizmo works along the bone's axes. False if the armature has no such bone.
   */
  private placeBonePivot(entry: Entry, armature: Armature, boneId: string, mode: RigMode): boolean {
    const index = armature.bones.findIndex((b) => b.id === boneId);
    if (index < 0) return false;
    const m = poseMatrices(armature).subarray(index * MAT, index * MAT + MAT);
    new Matrix4().set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1).decompose(this.bonePivot.position, this.bonePivot.quaternion, this.bonePivot.scale);
    if (this.bonePivot.parent !== entry.group) entry.group.add(this.bonePivot);
    this.bonePivotFor = { armatureId: entry.obj.id, boneId, mode };
    return true;
  }

  /** The pivot's place in the armature's space as a 3x4 matrix (row-major, as core/rig/pose.ts has them). */
  private bonePivotMatrix(): number[] {
    const e = new Matrix4().compose(this.bonePivot.position, this.bonePivot.quaternion, this.bonePivot.scale).elements;
    return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]];
  }

  /** Whether the displayed document is a Minecraft one: its gizmo snaps to the pixel grid. */
  private minecraft = false;
  private snapping: GizmoSnap | null = null;
  private fine = { shift: false, ctrl: false };

  /**
   * Minecraft documents snap the gizmo: moving to whole model pixels (1/16 m; a quarter with Shift, a tenth
   * with Ctrl), rotating in 22.5 degree steps (finer with the same keys). Free documents snap to the steps of
   * the settings when `freeSnap` is on; holding Ctrl does the opposite (see `gizmoSnap`).
   */
  private applySnapping(): void {
    const next = gizmoSnap(this.minecraft, (this.preferences ?? useApp.getState().preferences), this.fine);
    if (sameSnap(next, this.snapping)) return;
    this.snapping = next;
    this.gizmo.setTranslationSnap(next ? next.translation : null);
    this.gizmo.setRotationSnap(next ? MathUtils.degToRad(next.rotation) : null);
    this.gizmo.setScaleSnap(next ? next.scale : null);
  }

  /**
   * A hold action of snapping started or ended. The first one (Shift) makes the steps a quarter, the second (Ctrl) a
   * tenth, and in a free document it inverts snapping: the same two flags `gizmoSnap` always took as "shift" and "ctrl".
   */
  private readonly onHoldChange = (): void => {
    const shift = isHeld(HOLD_SNAP_FINE);
    const ctrl = isHeld(HOLD_SNAP_FINER);
    if (shift === this.fine.shift && ctrl === this.fine.ctrl) return;
    this.fine = { shift, ctrl };
    this.applySnapping();
  };

  /**
   * Puts the group pivot, unrotated and unscaled, at the centre of the world-space bounding box of the
   * visible objects among `ids` (the box around their own boxes). False if none of them is visible.
   */
  private placeGroupPivot(ids: readonly string[]): boolean {
    // Instance sets: the box around all instances, not one copy at the origin.
    const box = worldBoxOf(
      ids.flatMap((id) => {
        const entry = this.entries.get(id);
        return entry ? [{ visible: entry.obj.visible, group: entry.group, solid: entry.solid, geometry: entry.solid.geometry }] : [];
      }),
    );
    if (!box) return false;
    this.groupPivotIds = [...ids];
    box.getCenter(this.groupPivot.position);
    this.groupPivot.quaternion.identity();
    this.groupPivot.scale.setScalar(1);
    if (!this.groupPivot.parent) this.scene.add(this.groupPivot);
    return true;
  }

  /** The transforms a group drag gives the objects it started with, for the gizmo's current state. */
  private groupDragTransforms(drag: Extract<Drag, { kind: 'group' }>): Map<string, Transform> {
    const { quaternion, scale } = this.groupPivot;
    const result = new Map<string, Transform>();
    for (const [id, t] of drag.start) {
      result.set(id, this.gizmo.mode === 'rotate' ? rotateAbout(t, drag.pivot, quaternion) : scaleAbout(t, drag.pivot, scale));
    }
    return result;
  }

  /** Commits a group drag as one `scene.set_transform` with every object that changed. */
  private commitGroupDrag(drag: Extract<Drag, { kind: 'group' }>): void {
    if (isUnmoved(this.gizmo.mode, this.groupPivot.quaternion, this.groupPivot.scale)) return this.resetTransforms();
    const state = this.stateOf(drag.docId);
    const next = this.groupDragTransforms(drag);
    const following = state && drag.docId !== null ? followingPlaces(this.displayed({ id: drag.docId, state }), next) : undefined;
    const { items, gone } = groupDragItems(state?.objects, next, drag.start, following);
    if (gone) notifyError(new Error(getT().viewportNotices.dragTargetsGone));
    if (items.length === 0) return this.resetTransforms();
    this.commitTransforms(items, drag.docId);
  }

  /**
   * Commits dragged transforms as one undo step. On animated objects the drag changed the pose at the
   * playhead: channels that have keys get a key on that frame with the resulting value, channels without
   * keys change the static transform (anim.set_pose with autoKey). The same holds for a child whose parent is
   * animated, which is not displayed at its static place either. Otherwise it is a plain scene.set_transform.
   */
  private commitTransforms(items: TransformItem[], docId: string | null): void {
    const state = this.stateOf(docId);
    const plan = dragCommand(docId, (id) => state !== undefined && isAnimated(state, id), items, frameOf);
    const run = execute(plan.command, plan.params, plan.options);
    run.catch((error) => {
      this.reportDragFailure(error, docId);
      this.resetTransforms();
    });
  }

  /** Shows why a committed drag failed: a document closed while the drag waited in the command queue is told as such. */
  private reportDragFailure(error: unknown, docId: string | null): void {
    console.error(error);
    notifyError(docId && !this.stateOf(docId) ? new Error(getT().viewportNotices.dragTargetGone) : error);
  }

  // ---------------------------------------------------------------- mouse

  private readonly onMouseDown = (event: MouseEvent): void => {
    // Keeps the browser from starting middle-click autoscroll.
    if (event.button === 1) event.preventDefault();
  };

  /** Tells the camera controls what this button press does, from the navigation mapping (src/core/navigation.ts). */
  private readonly onNavigationDown = (event: PointerEvent): void => {
    tableFor(this.orbit.mouseButtons as unknown as ButtonTable, this.navigation, event);
  };

  private docState(): DocState | undefined {
    return useApp.getState().docs[this.docId ?? '']?.state;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // In the paint workspace the left button paints (paintView.ts) and never selects.
    if (event.button !== 0 || useApp.getState().workspace === 'paint') return;
    const onGizmo = this.gizmo.object !== undefined && this.gizmo.axis !== null;
    this.pointerDown = { x: event.clientX, y: event.clientY, onGizmo, box: false };
  };

  /** In edit mode a left drag that does not start on the gizmo draws a selection rectangle. */
  private readonly onPointerMove = (event: PointerEvent): void => {
    const down = this.pointerDown;
    if (!down || down.onGizmo) return;
    if (!down.box) {
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) <= CLICK_TOLERANCE_PX) return;
      if (!this.docState()?.edit) return;
      down.box = true;
    }
    const rect = this.canvas.getBoundingClientRect();
    Object.assign(this.boxElement.style, {
      display: 'block',
      left: `${Math.min(down.x, event.clientX) - rect.left}px`,
      top: `${Math.min(down.y, event.clientY) - rect.top}px`,
      width: `${Math.abs(event.clientX - down.x)}px`,
      height: `${Math.abs(event.clientY - down.y)}px`,
    });
  };

  private readonly onPointerCancel = (): void => {
    this.pointerDown = null;
    this.boxElement.style.display = 'none';
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const down = this.pointerDown;
    this.pointerDown = null;
    this.boxElement.style.display = 'none';
    if (!down || down.onGizmo) return;
    this.syncIfNeeded();
    if (down.box) {
      this.boxSelect(down, event);
      return;
    }
    // A drag is not a click.
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_TOLERANCE_PX) return;
    if (this.docState()?.edit) this.editClick(event);
    else this.click(event);
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    if (event.button !== 0 || this.gizmo.axis !== null || useApp.getState().workspace === 'paint') return;
    // The setting `doubleClickEdit`: a double click enters edit mode (today's behaviour) or does nothing.
    if (!(this.preferences ?? useApp.getState().preferences).doubleClickEdit) return;
    this.syncIfNeeded();
    const state = this.docState();
    if (!state || state.edit) return;
    const id = this.pick(event.clientX, event.clientY);
    // Not in pose mode or bone editing: the mesh under a bone must not end them (ui/rig/rigLogic.ts).
    const plan = id ? doubleClickPlan(state, id) : null;
    if (plan) execute(plan.command, plan.params).catch((error) => console.error(error));
  };

  private click(event: PointerEvent): void {
    const rig = this.docState()?.rig;
    if (rig) {
      // Bones come before everything else; a click on nothing clears the bone selection (another object ends the mode).
      const bone = this.pickBone(event.clientX, event.clientY);
      if (bone) return void execute('armature.select_bones', { bones: [bone], mode: event.shiftKey ? 'toggle' : 'replace' }).catch((error) => console.error(error));
      if (!this.pick(event.clientX, event.clientY)) {
        if (!event.shiftKey && rig.bones.length > 0) execute('armature.select_bones', { bones: [] }).catch((error) => console.error(error));
        return;
      }
    }
    const id = this.pick(event.clientX, event.clientY);
    const selection = this.docState()?.selection ?? [];
    let params: { ids: string[]; mode: 'replace' | 'toggle' } | null = null;
    if (id) params = { ids: [id], mode: event.shiftKey ? 'toggle' : 'replace' };
    else if (!event.shiftKey && selection.length > 0) params = { ids: [], mode: 'replace' };
    if (params) execute('scene.select', params).catch((error) => console.error(error));
  }

  // ---------------------------------------------------------------- edit mode picking

  /** How close (in CSS pixels) a click must be to a vertex or edge to pick it (the setting `pickTolerance`). */
  private pickTolerance(): number {
    return (this.preferences ?? useApp.getState().preferences).pickTolerance;
  }

  /** The edit state, the view that shows it and a picker for the current camera; null if not ready. */
  private editFrame() {
    const edit = this.docState()?.edit;
    const entry = edit ? this.entries.get(edit.objectId) : undefined;
    const view = entry?.edit;
    const rect = this.canvas.getBoundingClientRect();
    if (!edit || !entry || !view || view.shown !== edit || !entry.obj.visible || rect.width < 1 || rect.height < 1) return null;
    this.scene.updateMatrixWorld();
    const camera = this.viewCamera;
    camera.updateMatrixWorld();
    const matrix = new Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(entry.group.matrixWorld);
    return { edit, entry, view, rect, camera, matrix };
  }

  private editContext() {
    const frame = this.editFrame();
    if (!frame) return null;
    const { edit, entry, view, rect, camera, matrix } = frame;
    // In wireframe shading the elements behind faces are visible, so they can be picked.
    const occlusion = useApp.getState().shading !== 'wireframe';
    // The projection matrix is built for the depth range the camera was last rendered with.
    const orthographic = (camera as OrthographicCamera).isOrthographicCamera === true;
    const picker = new ElementPicker(view, matrix, Math.round(rect.width), Math.round(rect.height), occlusion, orthographic, camera.reversedDepth);
    return { edit, view, rect, picker, matrix, group: entry.group };
  }

  private select(command: string, params: object): void {
    execute(command, params).catch((error) => console.error(error));
  }

  private selectNone(edit: NonNullable<DocState['edit']>): void {
    if (edit.vertices.length + edit.edges.length + edit.faces.length > 0) this.select('mesh.select_none', {});
  }

  /** Click: select the element under the cursor (shift toggles). Alt: edge loop, Ctrl+Alt: edge ring. */
  private editClick(event: PointerEvent): void {
    const context = this.editContext();
    if (!context) return;
    const { edit, view, rect, picker } = context;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    if (event.altKey) {
      const edge = picker.pickEdge(x, y, this.pickTolerance());
      const command = event.ctrlKey ? 'mesh.select_ring' : 'mesh.select_loop';
      if (edge) this.select(command, { edge, action: event.shiftKey ? 'add' : 'replace' });
      return;
    }

    let params: { indices?: number[]; edges?: [number, number][] } | null = null;
    if (edit.elementMode === 'vertex') {
      const vertex = picker.pickVertex(x, y, this.pickTolerance());
      if (vertex !== null) params = { indices: [vertex] };
    } else if (edit.elementMode === 'edge') {
      const edge = picker.pickEdge(x, y, this.pickTolerance());
      if (edge) params = { edges: [edge] };
    } else {
      const ndc = new Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, this.viewCamera);
      const hit = this.raycaster.intersectObject(view.solid, false)[0];
      if (hit && hit.faceIndex != null) params = { indices: [view.triToFace[hit.faceIndex]] };
    }
    if (params) this.select('mesh.select', { ...params, action: event.shiftKey ? 'toggle' : 'replace' });
    else if (!event.shiftKey) this.selectNone(edit);
  }

  /** Selects the elements inside the dragged rectangle (shift adds to the selection). */
  private boxSelect(down: { x: number; y: number }, event: PointerEvent): void {
    const context = this.editContext();
    if (!context) return;
    const { edit, rect, picker } = context;
    const box = {
      x0: Math.min(down.x, event.clientX) - rect.left,
      y0: Math.min(down.y, event.clientY) - rect.top,
      x1: Math.max(down.x, event.clientX) - rect.left,
      y1: Math.max(down.y, event.clientY) - rect.top,
    };
    const params: { indices?: number[]; edges?: [number, number][] } =
      edit.elementMode === 'vertex'
        ? { indices: picker.boxVertices(box) }
        : edit.elementMode === 'edge'
          ? { edges: picker.boxEdges(box) }
          : { indices: picker.boxFaces(box) };
    const count = (params.indices ?? params.edges ?? []).length;
    if (count > 0) this.select('mesh.select', { ...params, action: event.shiftKey ? 'add' : 'replace' });
    else if (!event.shiftKey) this.selectNone(edit);
  }

  /**
   * The frontmost visible object under the given client coordinates and, for a cuboid element, the
   * index of the face hit (in `cuboidFaces` order). For dropping library textures onto faces.
   */
  pickFace(clientX: number, clientY: number): { id: string; face: number | null } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const targets: Mesh[] = [];
    for (const entry of this.entries.values()) if (entry.obj.visible && !isMarker(entry.obj)) targets.push(entry.solid);
    this.scene.updateMatrixWorld();
    this.viewCamera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.viewCamera);
    const hit = this.surfaces.firstShown(this.raycaster.intersectObjects(targets, false));
    if (!hit) return null;
    const id = hit.object.userData.id as string;
    const cuboid = this.entries.get(id)?.obj.cuboid;
    // A cuboid's six quads are two triangles each, in face order (and one geometry group per face).
    const face = cuboid ? (hit.face?.materialIndex ?? (hit.faceIndex != null ? Math.floor(hit.faceIndex / 2) : null)) : null;
    return { id, face: face !== null && face >= 0 && face < 6 ? face : null };
  }

  /**
   * The world point under the given client coordinates: on the frontmost visible object (`onObjects`) or else
   * on the ground plane y = 0; null when the ray hits neither. For tools that place things (asset drop,
   * instance brush, area drawing; ui/scene).
   */
  groundPoint(clientX: number, clientY: number, onObjects = true): Vec3 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.scene.updateMatrixWorld();
    this.viewCamera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.viewCamera);
    if (onObjects) {
      const targets: Mesh[] = [];
      for (const entry of this.entries.values()) if (entry.obj.visible && !isMarker(entry.obj)) targets.push(entry.solid);
      const hit = this.surfaces.firstShown(this.raycaster.intersectObjects(targets, false));
      if (hit) return [hit.point.x, hit.point.y, hit.point.z];
    }
    const { origin, direction } = this.raycaster.ray;
    if (Math.abs(direction.y) < 1e-9) return null;
    const t = -origin.y / direction.y;
    return t > 0 ? [origin.x + direction.x * t, 0, origin.z + direction.z * t] : null;
  }

  /** Shows the outline the area tool is drawing ([x, z] points; [] hides it). */
  setAreaDraft(points: readonly (readonly [number, number])[]): void {
    this.areaOverlay.setDraft(points);
    this.invalidate();
  }

  /** Marks preview points on the ground ([x, z]; [] removes them), e.g. where scatter would put instances. */
  setPreviewPoints(points: readonly (readonly [number, number])[]): void {
    this.areaOverlay.setPoints(points);
    this.invalidate();
  }

  /** Id of the bone of the armature in pose mode or bone editing under the given client coordinates, or null. Meshes in front of it do not matter. */
  private pickBone(clientX: number, clientY: number): string | null {
    const rig = this.docState()?.rig;
    const entry = rig ? this.entries.get(rig.objectId) : undefined;
    const armature = entry?.obj.armature;
    const rect = this.canvas.getBoundingClientRect();
    // The studio renderer does not show armatures, so there their bones cannot be clicked either.
    if (!entry || !armature || !entry.obj.visible || rect.width === 0 || rect.height === 0 || this.studioOnScreen()) return null;
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.scene.updateMatrixWorld();
    this.viewCamera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.viewCamera);
    const face = this.raycaster.intersectObject(entry.solid, false)[0]?.faceIndex;
    const index = face === undefined || face === null ? -1 : boneAtFace(armature, face);
    return index >= 0 ? armature.bones[index].id : null;
  }

  /** Id of the frontmost visible object under the given client coordinates. */
  private pick(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const targets: Mesh[] = [];
    // The studio renderer does not show empties, so there they cannot be clicked either.
    const empties = !this.studioOnScreen();
    for (const entry of this.entries.values()) if (entry.obj.visible && (empties || !isMarker(entry.obj))) targets.push(entry.solid);
    this.scene.updateMatrixWorld();
    // Objects are picked where they are displayed (the animated pose), through the camera that displays them.
    this.viewCamera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.viewCamera);
    const hit = this.surfaces.firstShown(this.raycaster.intersectObjects(targets, false));
    if (!hit) return null;
    return hit.object.userData.id as string;
  }

  // ---------------------------------------------------------------- gizmo

  /** Switches the gizmo on or off. A disabled gizmo no longer updates its hover, so it must not keep the axis it had. */
  private setGizmoEnabled(on: boolean): void {
    this.gizmo.enabled = on;
    if (!on) this.gizmo.axis = null;
  }

  private readonly onGizmoDragging = (event: { value: unknown }): void => {
    const dragging = event.value === true;
    this.orbit.enabled = !dragging && !this.previewing;
    if (dragging) this.beginDrag();
    else this.endDrag();
  };

  private beginDrag(): void {
    // The pose is edited at the frame the playhead stands on, not on a blend preview.
    pause();
    stopBlendPreview();
    const state = this.docState();
    if (this.gizmo.object === this.bonePivot) {
      // The pivot sits at the bone it was placed for at the last sync, not necessarily the store's active bone.
      const placed = this.bonePivotFor;
      const rig = state?.rig;
      // `armature` is the synced one the pivot was built from (what the drag works on); `current` only checks the bone still exists.
      const armature = placed ? this.entries.get(placed.armatureId)?.obj.armature : undefined;
      const current = placed ? state?.objects[placed.armatureId]?.armature : undefined;
      if (!placed || !rig || !armature || !current?.bones.some((b) => b.id === placed.boneId)) return;
      // A switch of mode or armature since the sync changes what the pivot means (rest or posed bone): no drag.
      if (rig.mode !== placed.mode || rig.objectId !== placed.armatureId) return;
      this.drag = { kind: 'bone', docId: this.docId, armatureId: placed.armatureId, boneId: placed.boneId, rigMode: placed.mode, gizmo: this.gizmo.mode, shown: armature, latest: null };
      return;
    }
    if (this.gizmo.object === this.pivot) {
      // The pivot sits in the edited object's group as of the last sync, not necessarily the store's edit object.
      const view = [...this.entries.values()].find((entry) => entry.group === this.pivot.parent)?.edit;
      if (!view?.shown) return;
      const vertices = selectedVertices(view.mesh, view.shown);
      view.beginPreview(vertices);
      const start = { docId: this.docId, objectId: view.shown.objectId, vertices, mode: this.gizmo.mode, pivot: this.pivot.position.toArray(), mesh: view.mesh };
      this.drag = { kind: 'edit', view, start };
      return;
    }
    if (this.gizmo.object === this.groupPivot) {
      if (!state) return;
      const transforms = new Map<string, Transform>();
      const entries = new Map<string, Entry>();
      // The transforms as displayed: at the playhead, animated objects are not where their static values put them.
      for (const id of this.groupPivotIds) {
        const entry = this.entries.get(id);
        if (!entry) continue;
        transforms.set(id, entry.obj.transform);
        entries.set(id, entry);
      }
      this.drag = { kind: 'group', docId: this.docId, start: transforms, entries, pivot: this.groupPivot.position.clone() };
      return;
    }
    // The gizmo sits on the object it was attached to at the last sync, which the store may have moved on from.
    const active = [...this.entries.values()].find((entry) => entry.group === this.gizmo.object);
    if (!state || !active) return;
    const followers = new Map<string, { entry: Entry; start: Vector3; shown: Transform }>();
    for (const id of state.selection) {
      const entry = this.entries.get(id);
      if (entry && entry !== active) followers.set(id, { entry, start: entry.group.position.clone(), shown: entry.obj.transform });
    }
    this.drag = {
      kind: 'object',
      docId: this.docId,
      active: { id: active.obj.id, entry: active, shown: active.obj.transform },
      followers,
      origin: active.group.position.clone(),
      mode: this.gizmo.mode,
    };
  }

  /**
   * Object mode: while moving, the other selected objects follow the active one by the same
   * translation. Edit mode: the selected vertices follow the gizmo, in the GPU buffers only.
   */
  private readonly onGizmoChange = (): void => {
    const active = this.gizmo.object;
    if (!this.drag || !active) return;
    if (this.drag.kind === 'bone') return this.previewBone(this.drag);
    if (this.drag.kind === 'edit') {
      const [x, y, z] = this.drag.start.pivot;
      const matrix = new Matrix4()
        .compose(this.pivot.position, this.pivot.quaternion, this.pivot.scale)
        .multiply(new Matrix4().makeTranslation(-x, -y, -z));
      this.drag.view.preview(matrix);
      return;
    }
    if (this.drag.kind === 'group') {
      for (const [id, t] of this.groupDragTransforms(this.drag)) {
        const entry = this.drag.entries.get(id);
        if (entry) applyTransform(entry.group, t);
      }
      this.previewChildren(this.drag.start.keys());
      return;
    }
    if (this.drag.mode === 'translate') {
      const delta = active.position.clone().sub(this.drag.origin);
      for (const { entry, start } of this.drag.followers.values()) entry.group.position.copy(start).add(delta);
    }
    this.previewChildren([this.drag.active.id, ...this.drag.followers.keys()]);
  };

  /**
   * A bone is being dragged: works out what the gizmo makes of it (a pose, or a changed rest pose) and shows it on the
   * armature's marker, the bone overlay and the meshes bound to it. The document only changes when the drag ends.
   */
  private previewBone(drag: Extract<Drag, { kind: 'bone' }>): void {
    const doc = useApp.getState().docs[drag.docId ?? ''];
    const entry = this.entries.get(drag.armatureId);
    const index = drag.shown.bones.findIndex((b) => b.id === drag.boneId);
    if (!doc || !entry || index < 0) return;
    const bone = drag.shown.bones[index];
    let shown: Armature;
    if (drag.rigMode === 'pose') {
      const pose = draggedPose(drag.shown, index, this.bonePivotMatrix(), drag.gizmo, drag.shown.pose?.[drag.boneId]);
      drag.latest = { pose };
      shown = withBonePose(drag.shown, drag.boneId, pose);
    } else {
      const rotation = new Euler().setFromQuaternion(this.bonePivot.quaternion, 'XYZ');
      const { position, scale } = this.bonePivot;
      const items = restEdit(drag.shown, bone, drag.gizmo, [position.x, position.y, position.z], [MathUtils.radToDeg(rotation.x), MathUtils.radToDeg(rotation.y), MathUtils.radToDeg(rotation.z)], [scale.x, scale.y, scale.z]);
      drag.latest = items ? { items } : null;
      try {
        shown = items ? updateBones(drag.shown, items, spaceOf('armature', entry.obj.transform)).armature : drag.shown;
      } catch {
        // A move that gives no bone (a length of 0) shows nothing new.
        shown = drag.shown;
      }
    }
    this.docScene.previewArmature(this.displayed(doc), drag.armatureId, shown);
    this.boneOverlay.sync(entry, shown, doc.state.rig, useRigView.getState().inFront);
  }

  /** Moves everything below the dragged objects along: the scene is flat, and the document only changes when the drag ends. */
  private previewChildren(dragged: Iterable<string>): void {
    const doc = useApp.getState().docs[this.docId ?? ''];
    if (!doc || parentedIds(doc.state.objects).length === 0) return;
    const moved = new Map<string, Transform>();
    for (const id of dragged) {
      const group = this.entries.get(id)?.group;
      if (group) moved.set(id, transformOf(group));
    }
    for (const [id, transform] of movedDescendants(this.displayed(doc), moved)) {
      const entry = this.entries.get(id);
      if (entry) applyTransform(entry.group, transform);
    }
  }

  /** Commits the dragged transform as one command, i.e. one undo step. */
  private endDrag(): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    // Picks up anything that changed in the store while the drag was in progress.
    this.needsSync = true;
    this.invalidate();
    if (drag.kind === 'bone') {
      this.commitBoneDrag(drag);
      return;
    }
    if (drag.kind === 'edit') {
      this.commitEditDrag(drag.view, drag.start);
      return;
    }
    if (drag.kind === 'group') {
      this.commitGroupDrag(drag);
      return;
    }
    const state = this.stateOf(drag.docId);
    const mode = drag.mode;
    // Compared with what was displayed when the drag began: the pose at the playhead.
    const dragged = [{ id: drag.active.id, group: drag.active.entry.group, shown: drag.active.shown }];
    if (mode === 'translate') {
      for (const [id, f] of drag.followers) dragged.push({ id, group: f.entry.group, shown: f.shown });
    }
    const items = objectDragItems(state?.objects, dragged, mode);
    if (!state?.objects[drag.active.id]) notifyError(new Error(getT().viewportNotices.dragTargetGone));
    if (items.length > 0) this.commitTransforms(items, drag.docId);
    else this.resetTransforms();
  }

  /**
   * Commits a bone drag as one command, i.e. one undo step. Pose mode: `pose.set` with the channel the gizmo changed; on
   * a bone with keys, or with auto-key on, it is keyed at the playhead like the pose of an animated object (the same
   * rule as `dragCommand`), else the static pose changes. Bone editing: `armature.update_bones`.
   */
  private commitBoneDrag(drag: Extract<Drag, { kind: 'bone' }>): void {
    const state = this.stateOf(drag.docId);
    const options = drag.docId === null ? undefined : { documentId: drag.docId };
    const fail = (error: unknown) => {
      this.reportDragFailure(error, drag.docId);
      this.needsSync = true;
      this.invalidate();
    };
    if (!state || !state.objects[drag.armatureId]?.armature || !drag.latest) {
      // Nothing moved, or the armature is gone: show the document again.
      this.needsSync = true;
      return;
    }
    if ('items' in drag.latest) {
      execute('armature.update_bones', { armatureId: drag.armatureId, items: drag.latest.items }, options).catch(fail);
      return;
    }
    const channel = { translate: 'position', rotate: 'rotation', scale: 'scale' }[drag.gizmo] as PoseChannel;
    const value = drag.latest.pose[channel];
    const before = drag.shown.pose?.[drag.boneId]?.[channel] ?? (channel === 'scale' ? [1, 1, 1] : [0, 0, 0]);
    if (!value || value.every((v, i) => v === Math.round(before[i] * 1e6) / 1e6)) {
      this.needsSync = true;
      return;
    }
    execute('pose.set', poseSetParams(state, drag.armatureId, drag.boneId, channel, value, frameOf(drag.docId!), useRigView.getState().autoKey), options).catch(fail);
  }

  /** The state of an open document, or undefined if it was closed. */
  private stateOf(docId: string | null): DocState | undefined {
    return useApp.getState().docs[docId ?? '']?.state;
  }

  /** Commits an edit-mode gizmo drag as one `mesh.transform` in the object's local space. */
  private commitEditDrag(view: EditView, start: EditDragStart): void {
    const plan = editDragCommand(start, this.stateOf(start.docId), this.pivot);
    const restore = () => {
      view.preview(new Matrix4());
      this.invalidate();
    };
    if (!plan) return restore();
    if ('lost' in plan) {
      const texts = getT().viewportNotices;
      notifyError(new Error({ gone: texts.dragTargetGone, 'left-edit': texts.dragLeftEditMode, 'mesh-changed': texts.dragMeshChanged }[plan.lost]));
      return restore();
    }
    execute('mesh.transform', plan.params, plan.options).catch((error) => {
      this.reportDragFailure(error, start.docId);
      restore();
    });
    // The screen shows another document by now: nothing rebuilds the view for this change.
    if (start.docId !== useApp.getState().activeDocId) restore();
  }

  /** Puts all three objects back to their document transform. */
  private resetTransforms(): void {
    for (const entry of this.entries.values()) applyTransform(entry.group, entry.obj.transform);
    this.invalidate();
  }

  // ---------------------------------------------------------------- camera / service

  /**
   * The document a service call is about if that is NOT the one on screen, else null. Brings the scene up
   * to date first, so that a tab switch that has not been drawn yet counts.
   */
  private inBackground(doc: ViewDocument | undefined): ViewDocument | null {
    this.syncIfNeeded();
    if (!doc) return null;
    return doc.id === (this.docId ?? useApp.getState().activeDocId) ? null : doc;
  }

  /** Every document's camera, including the visible one's, to carry over to a rebuilt engine. */
  exportCameras(): Map<string, CameraPose> {
    const poses = new Map(this.cameraByDoc);
    if (this.docId) poses.set(this.docId, this.screenCamera());
    return poses;
  }

  /** Takes over the cameras of a previous engine; they apply when the document becomes visible. */
  importCameras(poses: ReadonlyMap<string, CameraPose>): void {
    for (const [id, pose] of poses) this.cameraByDoc.set(id, pose);
    this.needsSync = true;
    this.invalidate();
  }

  /** The camera the user gets when they switch to that document's tab. */
  private rememberedCamera(id: string): CameraPose {
    return this.cameraByDoc.get(id) ?? this.screenCamera();
  }

  private getCamera(doc?: ViewDocument): CameraPose {
    const background = this.inBackground(doc);
    if (background) return this.rememberedCamera(background.id);
    return this.screenCamera();
  }

  private screenCamera(): CameraPose {
    return { position: toVec3(this.camera.position), target: toVec3(this.orbit.target) };
  }

  private setCamera(pose: Partial<CameraPose>, doc?: ViewDocument): void {
    const background = this.inBackground(doc);
    if (background) {
      const current = this.rememberedCamera(background.id);
      const position = pose.position ?? current.position;
      const target = pose.target ?? current.target;
      // Camera and target must not coincide.
      const apart = Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) >= 1e-6;
      this.cameraByDoc.set(background.id, { position: apart ? position : [position[0], position[1], position[2] + 1], target });
      return;
    }
    this.poseScreenCamera(pose);
  }

  private poseScreenCamera(pose: Partial<CameraPose>): void {
    if (pose.position) this.camera.position.set(...pose.position);
    if (pose.target) this.orbit.target.set(...pose.target);
    // Camera and target must not coincide.
    if (this.camera.position.distanceToSquared(this.orbit.target) < 1e-12) this.camera.position.z += 1;
    this.orbit.update();
    this.invalidate();
  }

  /** The camera that looks at `sphere` from `direction` with all of it in frame. */
  private framed(direction: Vector3, sphere: Sphere): CameraPose {
    const distance = fitDistance(sphere.radius, this.camera.fov, this.camera.aspect);
    return { position: sphere.center.clone().addScaledVector(direction, distance).toArray(), target: sphere.center.toArray() };
  }

  /**
   * Moves the camera of the document a call is about: the viewport camera, or for a document in the
   * background its remembered one. `pose` gets that camera's current viewing direction and the scene that
   * shows the document - for a document in the background one built just for this, to measure it.
   */
  private moveCamera(doc: ViewDocument | undefined, pose: (direction: Vector3, scene: DocScene, state: DocState | undefined) => CameraPose): void {
    const direction = (from: CameraPose) => {
      const d = new Vector3(...from.position).sub(new Vector3(...from.target));
      return d.lengthSq() > 0 ? d.normalize() : viewDirection('iso');
    };
    const background = this.inBackground(doc);
    if (!background) {
      this.syncIfNeeded();
      this.setCamera(pose(direction({ position: this.camera.position.toArray(), target: this.orbit.target.toArray() }), this.docScene, this.docState()));
      return;
    }
    const scene = new DocScene(this.looks);
    try {
      scene.sync(plainLook(useApp.getState()), background.state);
      this.cameraByDoc.set(background.id, pose(direction(this.rememberedCamera(background.id)), scene, background.state));
    } finally {
      scene.dispose();
    }
  }

  private setView(preset: ViewPreset, doc?: ViewDocument): void {
    this.moveCamera(doc, (_, scene) => this.framed(viewDirection(preset), scene.bounds([])));
  }

  /** Frames the objects; in edit mode the selected elements, if there are any. */
  private frame(ids: readonly string[], doc?: ViewDocument): void {
    this.moveCamera(doc, (direction, scene, state) => this.framed(direction, (state && scene.editSelectionBounds(state)) ?? scene.bounds(ids)));
  }

  /** The surroundings for a picture of a document in the background, in the current theme and preferences. */
  private backgroundStage(): Stage {
    const stage = (this.backStage ??= new Stage());
    stage.setPalette(paletteOf(getAppearance()));
    const preferences = useApp.getState().preferences;
    stage.grid.setVisible(preferences.showGrid, preferences.showAxes);
    stage.grid.setLayout(gridLayoutOf(preferences));
    return stage;
  }

  /**
   * Renders a document to a PNG: one view, or several on a captioned sheet.
   *
   * The visible document is rendered from the scene on screen: everything changed for the picture (camera,
   * size, shading, which objects show, x-ray) is put back before this returns, in the same task as the
   * rendering, so the user never sees it and no state of the app is touched.
   *
   * While a gizmo drag runs, the scene on screen is the user's: the visible document is then drawn like one
   * in the background, from its state.
   *
   * A document in the background (`doc` is not the visible tab) gets a scene of its own for the picture,
   * built from its state on the background stage and thrown away afterwards; geometry, materials and
   * textures come from the shared caches. It shows that document's selection and edit mode and uses its
   * remembered camera for `current`. The scene on screen is not touched; it is only drawn again at the end,
   * because the picture is rendered through the same canvas.
   */
  private async screenshot(opts: ScreenshotOptions, doc?: ViewDocument): Promise<ScreenshotResult> {
    this.guard.assertAvailable();
    await this.ready.catch(() => undefined);
    this.guard.assertAvailable();
    const width = Math.max(1, Math.round(opts.width));
    const height = Math.max(1, Math.round(opts.height));
    const views = screenshotViews(opts);
    const sheet = opts.views && opts.views.length > 0 ? sheetLayout(views.length, width, height) : null;
    const rects: Rect[] = sheet ? sheet.tiles.map((t) => t.image) : [{ x: 0, y: 0, width, height }];

    const output = document.createElement('canvas');
    output.width = width;
    output.height = height;
    const context = output.getContext('2d');
    if (!context) throw new Error('Could not create a canvas for the screenshot');

    // Drawn apart from the scene on screen: a document in the background, or (`offscreen`) the state that came with the call.
    let apart = this.inBackground(doc) ?? (opts.offscreen && doc ? doc : null);
    const type = opts.imageType ?? 'image/png';
    const encode = (info: Omit<ScreenshotResult, 'base64'>): ScreenshotResult => {
      // The device may have been lost while drawing: the picture is then stale or blank.
      this.guard.assertAvailable();
      const url = output.toDataURL(type, opts.imageQuality);
      // A browser that cannot write the type falls back to PNG; say what it is.
      const mimeType = url.slice(5, url.indexOf(';'));
      return { base64: url.slice(url.indexOf(',') + 1), ...info, ...(opts.imageType ? { mimeType } : {}) };
    };
    let look = this.shotLook(opts, apart !== null);
    if (!apart) {
      const shot = this.drag ? null : await this.renderShot(opts, output, context, sheet, views, rects, look, this.docScene, this.stage, null);
      if (shot) return encode(shot);
      // A drag runs (or began while the picture waited for textures): the same picture, drawn apart.
      apart = this.visibleDocument(doc);
      const own = this.shotLook(opts, false);
      look = () => {
        const app = own();
        return app === useApp.getState() ? this.screenLook(app) : app;
      };
    }
    const scene = new DocScene(this.looks);
    const stage = this.backgroundStage();
    stage.scene.add(scene.content);
    try {
      // Never null: the scene made for this picture is not the one a drag works on.
      return encode((await this.renderShot(opts, output, context, sheet, views, rects, look, scene, stage, apart))!);
    } finally {
      stage.scene.remove(scene.content);
      scene.dispose();
    }
  }

  /** The document a call is about (default: the active one) in the pose the viewport shows it in. */
  private visibleDocument(doc: ViewDocument | undefined): ViewDocument {
    const app = useApp.getState();
    const open = app.docs[doc?.id ?? app.activeDocId] ?? app.docs[app.activeDocId];
    return { id: open.id, state: this.displayed(open) };
  }

  /** The look a picture is drawn in: the app's, with the picture's own shading. */
  private shotLook(opts: ScreenshotOptions, apart: boolean): () => AppState {
    return () => {
      const app = useApp.getState();
      const shading = opts.shading ?? app.shading;
      // The UV checker and the paint look belong to what the user does in their own tab; a document
      // drawn apart from the scene on screen is drawn as the modeling workspace shows it.
      const workspace = apart ? 'modeling' : app.workspace;
      return shading === app.shading && workspace === app.workspace ? app : { ...app, shading, workspace };
    };
  }

  /**
   * The rendering of `screenshot`: `scene` on `stage` is the scene on screen, or for `background` one made for this picture.
   * Null if a drag began before the scene on screen could be drawn.
   */
  private async renderShot(
    opts: ScreenshotOptions,
    output: HTMLCanvasElement,
    context: CanvasRenderingContext2D,
    sheet: ReturnType<typeof sheetLayout> | null,
    views: ReturnType<typeof screenshotViews>,
    rects: Rect[],
    look: () => AppState,
    scene: DocScene,
    stage: Stage,
    background: ViewDocument | null,
  ): Promise<Omit<ScreenshotResult, 'base64'> | null> {
    const { width, height } = output;
    /** Brings `scene` to the look of `app`. */
    const show = (app: AppState) => {
      if (background) {
        scene.sync(app, background.state);
        this.surfaces.applyLighting(app, stage.scene, stage.ambient);
      } else if (app === useApp.getState()) this.syncIfNeeded();
      else this.sync(app);
    };
    // Texture images are decoded asynchronously. Ask for them, step back to the user's look and wait,
    // so that materials show their maps in the picture.
    for (let attempt = 0; attempt < 3; attempt++) {
      const app = look();
      if (this.disposed || !this.initialised || app.shading !== 'material') break;
      show(app);
      const decoding = this.surfaces.settled();
      if (!background && app !== useApp.getState()) this.sync(useApp.getState());
      if (!decoding) break;
      await decoding;
    }
    if (!background && this.drag) return null;
    this.guard.assertAvailable();
    if (this.disposed || !this.initialised) throw new Error('The 3D viewport is not available');

    const app = look();
    const overridden = !background && app !== useApp.getState();
    // `current`: the camera of the document the picture shows.
    // (A state of the visible document that is drawn apart from the screen still has the camera on screen.)
    const current: CameraPose =
      background && background.id !== this.docId
        ? this.rememberedCamera(background.id)
        : { position: this.camera.position.toArray(), target: this.orbit.target.toArray() };
    const hide = new Set(opts.hideIds);
    const only = opts.onlyIds ? new Set(opts.onlyIds) : null;
    const infos: ScreenshotViewInfo[] = [];
    const undo: (() => void)[] = [];
    const pixelRatio = this.renderer.getPixelRatio();
    const gizmoVisible = this.gizmoHelper.visible;
    this.gizmoHelper.visible = false;
    // Pictures show the plain stage: the preview scene is a view setting of the user's, not part of the document.
    const restorePreview = stage === this.stage ? this.preview.suspend() : () => {};
    try {
      show(app);

      const shown: Entry[] = [];
      for (const [id, entry] of scene.entries) {
        if (!entry.obj.visible) continue;
        // Empties are helpers of the editor, not part of a picture.
        const show = !isMarker(entry.obj) && !hide.has(id) && (!only || only.has(id));
        entry.group.visible = show;
        if (show) shown.push(entry);
      }
      if (opts.xray) scene.applyXray(shown, undo);

      const fitIds = typeof opts.fit === 'boolean' ? [] : opts.fit;
      // What presets and `fit` frame: the corners of the objects' boxes.
      let corners = scene.cornersOf(fitIds.length > 0 ? fitIds.map((id) => scene.entries.get(id)) : shown, shown);
      if (corners.length === 0) corners = [DEFAULT_SPHERE.center.clone()];
      const bounds = new Box3().setFromPoints(corners);
      // An empty scene or a single point still needs some room around it.
      if (bounds.getSize(new Vector3()).length() < 1e-6) corners = boxCorners(bounds.expandByScalar(corners.length > 1 ? 0.5 : DEFAULT_SPHERE.radius));
      const frame = { points: corners.map((c) => c.toArray()), centre: bounds.getCenter(new Vector3()) };
      const palette = paletteOf(getAppearance());
      if (sheet) {
        context.fillStyle = palette.gridMajor;
        context.fillRect(0, 0, width, height);
      }
      this.renderer.setPixelRatio(1);
      const studio = opts.studio ? (this.pictureStudio ??= new StudioRenderer(this.renderer)) : null;
      if (import.meta.env.DEV && studio) (window as unknown as { __tesselPictureStudio: unknown }).__tesselPictureStudio = studio;
      const accumulate = studio && opts.studio ? studio.accumulationOf(opts.studio.settings) : 1;
      views.forEach(({ name, view }, i) => {
        const rect = rects[i];
        const camera = new PerspectiveCamera(this.camera.fov, rect.width / rect.height);
        const target = this.poseShot(camera, view, opts.fit !== false, frame, current);
        // Each view is rendered at its own size, not scaled down from a larger picture.
        this.renderer.setSize(rect.width, rect.height, false);
        if (studio && opts.studio) studio.draw(scene.content, camera, target, { settings: opts.studio.settings, bounds: scene.renderedBox(), accumulate });
        else stage.draw(this.renderer, camera, target, undefined, scene.worldBox());
        // Read the canvas in the same task, before the browser presents (and may discard) the frame.
        context.drawImage(this.canvas, rect.x, rect.y, rect.width, rect.height);
        const cameraPosition = toVec3(camera.position);
        const cameraTarget = toVec3(target);
        const words = describeCamera(cameraPosition, cameraTarget);
        infos.push({ name, cameraPosition, cameraTarget, fov: camera.fov, ...words, rect });
        if (sheet) this.drawCaption(context, sheet.tiles[i].tile, sheet.labelHeight, sheet.fontSize, viewLabel(name, words), palette);
      });
    } finally {
      undo.forEach((restore) => restore());
      for (const entry of scene.entries.values()) entry.group.visible = entry.obj.visible;
      if (overridden) this.sync(useApp.getState());
      // Materials are shared by id: should the two documents have one in common (the same file opened
      // twice), it was last set up for the other document, and the scene on screen sets it up again.
      if (background) this.needsSync = true;
      this.gizmoHelper.visible = gizmoVisible;
      restorePreview();
      this.renderer.setPixelRatio(pixelRatio);
      // Draws what the user sees again, in this same task: the picture went through the visible canvas.
      // (The studio look on screen is too slow to draw after every picture: it follows on the next frame.)
      if (this.studioOnScreen()) {
        this.resize(false);
        this.invalidate();
      } else this.resize();
    }
    return { views: infos, width, height, backend: this.backend ?? 'webgl2' };
  }

  /**
   * Places a screenshot camera for `view` and returns the point it looks at. Presets always frame
   * `frame`; the document's camera (`current`) and a given camera keep their direction and frame it if `fit` is set.
   */
  private poseShot(camera: PerspectiveCamera, view: ScreenshotView, fit: boolean, frame: { points: Vec3[]; centre: Vector3 }, current: CameraPose): Vector3 {
    const target = new Vector3();
    if (view === 'current') {
      camera.position.set(...current.position);
      target.set(...current.target);
    } else if (typeof view !== 'string') {
      camera.position.set(...view.position);
      target.set(...view.target);
      // Camera and target must not coincide.
      if (camera.position.distanceToSquared(target) < 1e-12) camera.position.z += 1;
      if (view.fov !== undefined) camera.fov = view.fov;
    }
    const preset = typeof view === 'string' && view !== 'current' ? view : null;
    if (preset || fit) {
      const direction = preset ? viewDirection(preset) : camera.position.clone().sub(target).normalize();
      target.copy(frame.centre);
      camera.position.copy(target).addScaledVector(direction, fitShot(frame.points, target.toArray(), direction.toArray(), camera.fov, camera.aspect));
    }
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return target;
  }

  /** The caption strip at the top of a sheet tile; the text shrinks to fit the tile's width. */
  private drawCaption(
    context: CanvasRenderingContext2D,
    tile: Rect,
    labelHeight: number,
    fontSize: number,
    text: string,
    palette: ViewportPalette,
  ): void {
    const padding = 8;
    const font = (size: number) => `600 ${size}px "Segoe UI", system-ui, sans-serif`;
    context.save();
    context.beginPath();
    context.rect(tile.x, tile.y, tile.width, labelHeight);
    context.clip();
    context.fillStyle = palette.background;
    context.fillRect(tile.x, tile.y, tile.width, labelHeight);
    context.font = font(fontSize);
    const available = tile.width - 2 * padding;
    const needed = context.measureText(text).width;
    if (needed > available) context.font = font(Math.max(8, Math.floor((fontSize * available) / needed)));
    context.fillStyle = palette.caption;
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    context.fillText(text, tile.x + padding, tile.y + labelHeight / 2 + 1);
    context.restore();
  }
}
