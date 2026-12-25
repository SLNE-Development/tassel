// The studio renderer: a real-time look in the spirit of Eevee on three.js' WebGPU renderer and TSL
// post-processing. Sun with cascaded soft shadows, image-based light from the procedural sky, GTAO,
// screen-space reflections, distance fog melting into a hazy horizon, a cloud layer high in the sky,
// bloom, depth of field, motion blur, tone mapping and MSAA / TAA. It draws any three.js content (the
// objects of a document) on a scene of its own, through the viewport's renderer and canvas.
import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  BlendMode,
  Box3,
  CircleGeometry,
  Color,
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  Mesh,
  MeshStandardNodeMaterial,
  NeutralToneMapping,
  NormalBlending,
  PerspectiveCamera,
  PMREMGenerator,
  RenderPipeline,
  RGBAFormat,
  Scene,
  Sphere,
  UnsignedByteType,
  Vector3,
  type NodeFrame,
  type Object3D,
  type RenderTarget,
  type ToneMapping,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  cameraPosition,

  convertToTexture,
  packNormalToRGB,
  dot,
  equirectUV,
  exp,
  float,
  getViewPosition,
  isBackgroundDepth,
  length,
  max,
  metalness,
  mix,
  mrt,
  mx_fractal_noise_float,
  normalView,
  normalWorldGeometry,
  normalize,
  output,
  pass,
  positionLocal,
  pow,
  roughness,
  sample,
  unpackRGBToNormal,
  screenUV,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
  velocity,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { computeClipPlanes, type ClipPlanes } from '../core/clipPlanes';
import { sunDirection, type RenderSettings, type ToneMapping as ToneMappingName } from '../core/render';
import { shadowBlurRadius, shadowDistance, studioEffects, studioPipelineKey, type StudioEffects } from '../core/studio';
import type { Vec3 } from '../core/types';
import { orderBlended } from '../viewport/docScene';
import { surfaceAlpha } from '../viewport/surfacePick';
import { buildSkyImage, skyKey, studioSunColor } from './sky';
import { applyCascadeShadows, createSunRig, disposeSunRig, sunRigKey, type SunRig } from './sunRig';

// TSL nodes are loosely typed here: the node graph is checked by three when it is built.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** 0 while a blended surface is drawn (it leaves the normal, metal/rough and velocity targets alone), else 1. */
export const blendWrites = (frame: NodeFrame): number => (frame.material && surfaceAlpha(frame.material)?.mode === 'blend' ? 0 : 1);

/** The MRT targets besides `output` that exist for these effects. */
export function mrtTargetNames(effects: StudioEffects): string[] {
  const temporal = effects.taa || effects.motionBlur;
  return ['normal', ...(effects.ssr ? ['metalrough'] : []), ...(temporal ? ['velocity'] : [])];
}

/** The studio ground is see-through at its edge: it comes before blended surfaces (-1), and only then. */
export const groundOrder = (anythingBlended: boolean): number => (anythingBlended ? -1 : 0);

const DEG = Math.PI / 180;
const toneMappingOf: Record<ToneMappingName, ToneMapping> = { aces: ACESFilmicToneMapping, agx: AgXToneMapping, neutral: NeutralToneMapping };
/** How large the cloud cells are, in meters on the cloud layer. */
const CLOUD_SCALE = 2600;

export interface StudioDrawOptions {
  settings: RenderSettings;
  /** World-space box of everything that is drawn; null for an empty scene. */
  bounds: Box3 | null;
  /** Times the picture is rendered (temporal anti-aliasing accumulates over them). */
  accumulate: number;
  /** Helpers drawn along with the content (the gizmo on screen), moved into the studio scene for the duration. */
  overlays?: readonly Object3D[];
}

/** three's node frame, which only its animation loop counts up and which it offers no public way to. */
type NodeFrames = { _nodes?: { nodeFrame?: { frameId: number; update?(): void } } };

/**
 * three draws a post-processing pass (and AO, reflections, temporal anti-aliasing) once per node frame, so every
 * further render within one animation frame would repeat the first one's picture: several pictures taken by one
 * script, the views of a sheet, the passes that settle temporal anti-aliasing. Call the returned function before
 * each render: it counts the frame up unless it is a new one already (as between the screen's own renders, whose
 * temporal pattern so stays as it is). A three without these fields just behaves as before.
 */
export function frameCounter(renderer: WebGPURenderer): () => void {
  let last: number | undefined;
  return () => {
    const frame = (renderer as unknown as NodeFrames)._nodes?.nodeFrame;
    if (!frame) return;
    if (frame.frameId === last) frame.update?.();
    last = frame.frameId;
  };
}

interface Pipeline {
  key: string;
  pipeline: RenderPipeline;
  dispose(): void;
}

export class StudioRenderer {
  readonly scene = new Scene();
  /** The camera every studio picture is drawn through (posed from the caller's camera). */
  private readonly camera = new PerspectiveCamera(40, 1, 0.1, 1000);
  private readonly ground: Mesh<CircleGeometry, MeshStandardNodeMaterial>;
  private readonly sky: DataTexture;
  private skyKeyValue = '';
  private environment: RenderTarget | null = null;
  private readonly pmrem: PMREMGenerator;
  private sun: SunRig | null = null;
  private pipeline: Pipeline | null = null;
  private readonly nextFrame: () => void;
  private readonly u: Record<string, N> = {
    envIntensity: uniform(1),
    sunDir: uniform(new Vector3(0, 1, 0)),
    sunColor: uniform(new Color(1, 1, 1)),
    sunDisc: uniform(0),
    sunCos: uniform(Math.cos(2 * DEG)),
    sunEdge: uniform(0.0004),
    haze: uniform(0.5),
    clouds: uniform(0.25),
    cloudHeight: uniform(2000),
    cloudSun: uniform(new Color(1, 1, 1)),
    fogDistance: uniform(0),
    hazeSun: uniform(new Color(0, 0, 0)),
    hazeNear: uniform(1e9),
    hazeFar: uniform(2e9),
    hazeCentre: uniform(new Vector3()),
    fogColor: uniform(new Color()),
    fogCustom: uniform(0),
    bgMode: uniform(0),
    bgColor: uniform(new Color()),
    bgTop: uniform(new Color()),
    aoStrength: uniform(1),
    bloom: uniform(0.25),
    motion: uniform(0),
    dofFocus: uniform(10),
    dofRange: uniform(10),
    dofBokeh: uniform(1),
    ssrIntensity: uniform(0.6),
  };
  private readonly projectionInverse: N = uniform(this.camera.projectionMatrixInverse);
  private readonly cameraWorld: N = uniform(this.camera.matrixWorld);
  /** The colour of the haze in a world direction: the sky at the horizon below it, or the fog colour. */
  private readonly hazeColor: (dir: N) => N;

  constructor(private readonly renderer: WebGPURenderer) {
    renderer.shadowMap.enabled = true;
    this.nextFrame = frameCounter(renderer);
    this.pmrem = new PMREMGenerator(renderer);
    this.sky = new DataTexture(new Uint16Array(4 * 4 * 2 * 4), 4, 2, RGBAFormat, HalfFloatType);
    this.sky.mapping = EquirectangularReflectionMapping;
    this.sky.magFilter = LinearFilter;
    this.sky.minFilter = LinearFilter;
    this.sky.generateMipmaps = false;
    this.sky.flipY = false;

    const u = this.u;
    const skyTexture = this.sky;
    const horizon = (dir: N): N => {
      const flat = normalize(vec3(dir.x, 0, dir.z).add(vec3(0, 0, 1e-5)));
      return texture(skyTexture, equirectUV(flat)).rgb.mul(u.envIntensity);
    };
    // Sunlight scattered in the haze brightens the horizon (most towards the sun), as bright as distant lit ground.
    const scatter = (dir: N) => u.hazeSun.mul(float(0.6).add(pow(max(dot(normalize(dir), u.sunDir), 0), 4).mul(0.6)));
    this.hazeColor = (dir: N) => mix(horizon(dir).add(scatter(dir)), u.fogColor, u.fogCustom);
    const hazeColor = this.hazeColor;

    // The sky behind everything: the preset's surroundings blending into haze at the horizon, the sun
    // disc and a cloud layer far above the camera (camera-independent: it never comes near the scene).
    const background = Fn(() => {
      const d = normalize(normalWorldGeometry).toVar();
      const haze = hazeColor(d).toVar();
      const env = texture(skyTexture, equirectUV(d)).rgb.mul(u.envIntensity);
      const band = u.haze.mul(0.3).add(0.004);
      const color = mix(haze, env, smoothstep(0, band, d.y)).toVar();
      // Sun disc: bright enough to bloom, soft at its edge.
      const disc = smoothstep(u.sunCos.sub(u.sunEdge), u.sunCos, dot(d, u.sunDir));
      color.addAssign(u.sunColor.mul(disc.mul(u.sunDisc)));
      // Clouds on a plane cloudHeight above the camera, seen from below.
      const up = max(d.y, 0.002);
      const distance = u.cloudHeight.div(up);
      const p = cameraPosition.xz.add(d.xz.mul(distance)).div(CLOUD_SCALE);
      const noise = mx_fractal_noise_float(vec3(p.x, p.y, 0.37), 5, 2.0, 0.5).mul(0.5).add(0.5);
      const threshold = float(1).sub(u.clouds);
      const cover = smoothstep(threshold.sub(0.12), threshold.add(0.18), noise);
      const fade = smoothstep(0.0, 0.12, d.y).mul(exp(distance.div(u.cloudHeight.mul(-30))));
      const thick = smoothstep(threshold, threshold.add(0.45), noise);
      const lit = haze.mul(1.3).add(u.cloudSun).mul(mix(float(1), float(0.62), thick));
      color.assign(mix(color, lit, cover.mul(fade).mul(select(u.clouds.greaterThan(0.001), 1, 0))));
      const flatColor = vec3(u.bgColor);
      const gradient = mix(vec3(u.bgTop), vec3(u.bgColor), screenUV.y);
      return select(u.bgMode.equal(0), color, select(u.bgMode.equal(1), flatColor, gradient));
    });
    this.scene.backgroundNode = background();

    // A matte ground at the lowest point of the scene that fades out towards its edge (into the haze).
    const groundMaterial = new MeshStandardNodeMaterial({ transparent: true, depthWrite: true });
    groundMaterial.opacityNode = float(1).sub(smoothstep(0.45, 1.0, length(positionLocal.xz)));
    this.ground = new Mesh(new CircleGeometry(1, 128).rotateX(-Math.PI / 2), groundMaterial);
    this.ground.receiveShadow = true;
    this.ground.visible = false;
    this.scene.add(this.ground);
  }

  /** Sky texture and environment lighting for these settings (rebuilt only when they change). */
  private applySky(settings: RenderSettings): void {
    const key = skyKey(settings.environment, settings.sun);
    if (key === this.skyKeyValue && this.environment) return;
    this.skyKeyValue = key;
    const image = buildSkyImage(settings.environment, settings.sun, 512);
    const half = new Uint16Array(image.data.length);
    for (let i = 0; i < half.length; i++) half[i] = DataUtils.toHalfFloat(Math.min(image.data[i], 65000));
    this.sky.image = { data: half, width: image.width, height: image.height } as unknown as typeof this.sky.image;
    this.sky.needsUpdate = true;
    this.environment?.dispose();
    this.environment = this.pmrem.fromEquirectangular(this.sky);
    this.scene.environment = this.environment.texture;
  }

  private ensureSun(effects: StudioEffects, blur: number): SunRig {
    if (this.sun?.key === sunRigKey(effects)) return this.sun;
    if (this.sun) disposeSunRig(this.sun);
    this.sun = createSunRig(effects, blur, this.camera, this.renderer);
    this.scene.add(this.sun.light, this.sun.light.target);
    return this.sun;
  }

  /** The post-processing chain for these effects; rebuilt when their structure changes. */
  private pipelineFor(effects: StudioEffects): RenderPipeline {
    const key = studioPipelineKey(effects);
    if (this.pipeline?.key === key) return this.pipeline.pipeline;
    this.pipeline?.dispose();
    const u = this.u;
    const camera = this.camera;
    const disposables: { dispose(): void }[] = [];
    const scenePass = pass(this.scene, camera, { samples: effects.msaa });
    disposables.push(scenePass);
    const temporal = effects.taa || effects.motionBlur;
    const mrtNeeded = effects.ao || effects.ssr || temporal;
    if (mrtNeeded) {
      // A blended surface must not overwrite normals, metal/rough and velocity: the depth is that of what lies behind.
      // Their targets blend by alpha (three's default is no blending): `writes` is 0 for blended surfaces, 1 otherwise.
      // On WebGPU opaque surfaces now draw with blending at alpha 1 (src * 1 + dst * 0 = src); on WebGL2 they keep it off.
      const writes = uniform(1).onObjectUpdate(blendWrites);
      const targets = mrt({
        output,
        normal: vec4(packNormalToRGB(normalView), writes),
        ...(effects.ssr ? { metalrough: vec4(metalness, roughness, 0, writes) } : {}),
        ...(temporal ? { velocity: vec4(velocity as N, 0, writes) } : {}),
      });
      for (const name of mrtTargetNames(effects)) targets.setBlendMode(name, new BlendMode(NormalBlending));
      scenePass.setMRT(targets);
      scenePass.getTexture('normal').type = UnsignedByteType;
      if (effects.ssr) scenePass.getTexture('metalrough').type = UnsignedByteType;
    }
    const sceneColor: N = scenePass.getTextureNode('output');
    const sceneDepth: N = scenePass.getTextureNode('depth');
    const sceneNormal: N = mrtNeeded ? sample((uv: N) => unpackRGBToNormal(scenePass.getTextureNode('normal').sample(uv))) : null;
    const sceneVelocity: N = temporal ? scenePass.getTextureNode('velocity') : null;

    const notSky = select(isBackgroundDepth(sceneDepth), float(0), float(1));
    let color: N = sceneColor;
    if (effects.ao) {
      const aoPass = ao(sceneDepth, sceneNormal, camera);
      aoPass.resolutionScale = effects.aoScale;
      aoPass.useTemporalFiltering = effects.taa;
      disposables.push(aoPass);
      const occlusion = aoPass.getTextureNode().sample(screenUV).r;
      color = vec4(color.rgb.mul(mix(float(1), occlusion, u.aoStrength.min(1).mul(notSky)).pow(max(u.aoStrength, 1))), color.a);
    }
    if (effects.ssr) {
      const metalRough: N = scenePass.getTextureNode('metalrough');
      const ssrPass = ssr(sceneColor, sceneDepth, sceneNormal, { metalnessNode: metalRough.r, roughnessNode: metalRough.g, reflectNonMetals: true, camera });
      ssrPass.resolutionScale = 0.5;
      disposables.push(ssrPass);
      const reflection = ssrPass.getTextureNode().sample(screenUV);
      const smooth = float(1).sub(metalRough.sample(screenUV).g).clamp();
      color = vec4(color.rgb.add(reflection.rgb.mul(u.ssrIntensity).mul(smooth).mul(notSky)), color.a);
    }
    // Distance fog towards the haze colour of the direction the pixel is in.
    const viewPosition = getViewPosition(screenUV, sceneDepth, this.projectionInverse);
    const worldDirection = normalize(this.cameraWorld.mul(vec4(viewPosition, 0)).xyz);
    const distance = length(viewPosition);
    const fog = select(u.fogDistance.greaterThan(0), float(1).sub(pow(float(0.5), distance.div(max(u.fogDistance, 1e-3)))), float(0));
    // Horizon haze: what lies towards the edge of the ground melts into the haze, so the ground never ends in a visible line.
    // Measured from the centre of the ground across it, so that the scene itself is never hazed, however far the camera is.
    const worldPosition = this.cameraWorld.mul(vec4(viewPosition, 1)).xyz;
    const across = length(worldPosition.xz.sub(u.hazeCentre.xz));
    const horizonHaze = smoothstep(u.hazeNear, u.hazeFar, across).mul(u.haze.mul(0.5).add(0.5));
    const fogAmount = max(fog, horizonHaze).mul(notSky);
    color = vec4(mix(color.rgb, this.hazeColor(worldDirection), fogAmount), float(1) as N);
    if (effects.dof) {
      const dofPass = dof(color, scenePass.getViewZNode(), u.dofFocus, u.dofRange, u.dofBokeh);
      disposables.push(dofPass);
      color = dofPass;
    }
    if (effects.motionBlur) color = motionBlur(convertToTexture(color), sceneVelocity.mul(u.motion));
    if (effects.bloom) {
      const bloomPass = bloom(color, u.bloom, 0.4, 1.1);
      disposables.push(bloomPass);
      color = color.add(bloomPass);
    }
    if (effects.taa) {
      const taaPass = traa(color, sceneDepth, sceneVelocity, camera);
      disposables.push(taaPass);
      color = taaPass;
    }
    const pipeline = new RenderPipeline(this.renderer, color);
    this.pipeline = {
      key,
      pipeline,
      dispose: () => {
        pipeline.dispose();
        for (const d of disposables) d.dispose();
      },
    };
    return pipeline;
  }

  /** Sets every uniform, light and the ground from the settings, for the camera as posed. */
  private applySettings(settings: RenderSettings, effects: StudioEffects, target: Vector3, bounds: Box3 | null, planes: ClipPlanes): void {
    const u = this.u;
    const { environment, sun, studio, background, depthOfField } = settings;
    u.envIntensity.value = environment.intensity;
    this.scene.environmentIntensity = environment.intensity;
    const [sx, sy, sz] = sunDirection(sun.azimuth, sun.elevation);
    const on = sun.enabled && sun.intensity > 0;
    u.sunDir.value.set(sx, sy, sz);
    const [r, g, b] = studioSunColor(environment);
    u.sunColor.value.setRGB(r, g, b);
    // Radiance of the disc as in the path tracer (irradiance / solid angle), limited so it only blooms.
    const radius = Math.max(0.25, sun.softness) * DEG;
    const solidAngle = 2 * Math.PI * (1 - Math.cos(radius));
    u.sunDisc.value = on ? Math.min(sun.intensity / solidAngle, 60) : 0;
    u.sunCos.value = Math.cos(radius);
    u.sunEdge.value = Math.max(1e-5, Math.cos(radius) - Math.cos(radius * 1.25));
    u.cloudSun.value.setRGB(r, g, b).multiplyScalar(on ? sun.intensity * 0.12 * Math.max(0.15, sy) : 0.02);
    u.haze.value = studio.haze;
    u.hazeSun.value.setRGB(r, g, b).multiplyScalar(on ? sun.intensity * 0.17 * Math.max(0.2, Math.sqrt(Math.max(0, sy))) * environment.intensity : 0);
    const plain = !studio.sky && (background.type === 'color' || background.type === 'gradient');
    u.clouds.value = plain ? 0 : studio.clouds;
    u.cloudHeight.value = studio.cloudHeight;
    u.fogDistance.value = studio.fogDistance;
    u.bgMode.value = !plain ? 0 : background.type === 'color' ? 1 : 2;
    u.bgColor.value.set(background.color);
    u.bgTop.value.set(background.topColor);
    if (studio.fogColor) {
      u.fogColor.value.set(studio.fogColor);
      u.fogCustom.value = 1;
    } else if (plain) {
      // Without a sky the fog melts into the background colour.
      u.fogColor.value.set(background.color);
      u.fogCustom.value = 1;
    } else {
      u.fogCustom.value = 0;
    }
    u.aoStrength.value = studio.aoStrength;
    u.bloom.value = studio.bloom;
    u.motion.value = studio.motionBlur;
    const toTarget = this.camera.position.distanceTo(target);
    const focus = depthOfField.focusDistance ?? toTarget;
    u.dofFocus.value = focus;
    u.dofRange.value = Math.max(0.05, focus * Math.min(4, Math.max(0.05, depthOfField.fStop / 8)));
    u.dofBokeh.value = Math.min(6, Math.max(0.5, 5.6 / depthOfField.fStop));

    // The sun and its shadow cascades.
    const blur = shadowBlurRadius(sun.softness);
    const rig = this.ensureSun(effects, blur);
    const sphere = bounds && !bounds.isEmpty() ? bounds.getBoundingSphere(new Sphere()) : null;
    const centre = sphere?.center ?? target;
    rig.light.intensity = on ? sun.intensity : 0;
    rig.light.color.setRGB(r, g, b);
    rig.light.target.position.copy(centre);
    rig.light.position.copy(centre).addScaledVector(u.sunDir.value, Math.max(100, (sphere?.radius ?? 10) * 2));
    rig.light.updateMatrixWorld();
    rig.light.target.updateMatrixWorld();
    const csm = rig.csm;
    csm.maxFar = Math.min(planes.far, shadowDistance(this.camera.position.distanceTo(centre), sphere?.radius ?? 10, effects));
    applyCascadeShadows(csm, blur, effects.shadowMapSize);
  }

  /** Places the ground plane under the scene (or hides it). Returns the box of the scene including it. */
  private placeGround(settings: RenderSettings, bounds: Box3 | null): Box3 | null {
    const ground = this.ground;
    if (settings.ground.type !== 'plane' || !bounds || bounds.isEmpty()) {
      ground.visible = false;
      // Without a ground the haze sits around the scene, at nine times its size as the ground would.
      const around = bounds && !bounds.isEmpty() ? bounds.getBoundingSphere(new Sphere()) : null;
      const radius = around ? Math.max(around.radius, 0.5) * 9 : 1e9;
      if (around) this.u.hazeCentre.value.copy(around.center);
      this.u.hazeNear.value = radius * 0.3;
      this.u.hazeFar.value = radius * 0.95;
      return bounds;
    }
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(sphere.radius, 0.5) * 9;
    this.u.hazeCentre.value.copy(sphere.center);
    this.u.hazeNear.value = radius * 0.3;
    this.u.hazeFar.value = radius * 0.95;
    ground.visible = true;
    ground.position.set(sphere.center.x, bounds.min.y - Math.max(sphere.radius, 0.5) * 2e-4, sphere.center.z);
    ground.scale.setScalar(radius);
    ground.updateMatrixWorld();
    ground.material.color.set(settings.ground.color);
    ground.material.roughness = 1 - 0.92 * settings.ground.reflectivity;
    ground.material.metalness = 0;
    return bounds.clone().union(new Box3(new Vector3(ground.position.x - radius, ground.position.y, ground.position.z - radius), new Vector3(ground.position.x + radius, ground.position.y, ground.position.z + radius)));
  }

  /**
   * Draws `content` (moved into the studio scene for the duration) as seen by `source`, which looks at
   * `target`, into the renderer's canvas at its current size.
   */
  draw(content: Object3D, source: PerspectiveCamera, target: Vector3, options: StudioDrawOptions): void {
    const { settings } = options;
    const effects = studioEffects(settings.studio, settings.depthOfField);
    const camera = this.camera;
    camera.position.copy(source.position);
    camera.quaternion.copy(source.quaternion);
    camera.fov = source.fov;
    camera.aspect = source.aspect;
    camera.zoom = 1;
    camera.clearViewOffset();
    camera.updateMatrixWorld();
    this.applySky(settings);
    const everything = this.placeGround(settings, options.bounds);
    const forward = new Vector3();
    camera.getWorldDirection(forward);
    const box = everything && !everything.isEmpty() ? { min: everything.min.toArray() as Vec3, max: everything.max.toArray() as Vec3 } : null;
    const planes = computeClipPlanes({
      position: camera.position.toArray() as Vec3,
      forward: forward.toArray() as Vec3,
      bounds: box,
      focusDistance: camera.position.distanceTo(target),
      reversed: this.renderer.reversedDepthBuffer === true,
    });
    camera.near = planes.near;
    camera.far = planes.far;
    camera.updateProjectionMatrix();
    this.applySettings(settings, effects, target, options.bounds, planes);

    const pipeline = this.pipelineFor(effects);
    const moved = [content, ...(options.overlays ?? [])].map((object) => ({ object, parent: object.parent }));
    for (const { object } of moved) this.scene.add(object);
    // The ground is see-through at its edge: it has to come before blended surfaces, and only then.
    this.ground.renderOrder = groundOrder(orderBlended(content, camera));
    const renderer = this.renderer;
    const toneMapping = renderer.toneMapping;
    const exposure = renderer.toneMappingExposure;
    renderer.toneMapping = toneMappingOf[settings.output.toneMapping];
    renderer.toneMappingExposure = 2 ** settings.output.exposure;
    try {
      const times = Math.max(1, Math.round(options.accumulate));
      for (let i = 0; i < times; i++) {
        this.nextFrame();
        pipeline.render();
      }
    } finally {
      renderer.toneMapping = toneMapping;
      renderer.toneMappingExposure = exposure;
      for (const { object, parent } of moved) {
        if (parent) parent.add(object);
        else this.scene.remove(object);
      }
    }
  }

  /** How many times a still picture is rendered to settle temporal anti-aliasing with these settings. */
  accumulationOf(settings: RenderSettings): number {
    return studioEffects(settings.studio, settings.depthOfField).accumulate;
  }

  /** Whether the settings use temporal anti-aliasing (the viewport then refines a still view over a few frames). */
  isTemporal(settings: RenderSettings): boolean {
    return studioEffects(settings.studio, settings.depthOfField).taa;
  }

  dispose(): void {
    this.pipeline?.dispose();
    this.pipeline = null;
    if (this.sun) disposeSunRig(this.sun);
    this.sun = null;
    this.environment?.dispose();
    this.pmrem.dispose();
    this.sky.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
  }
}
