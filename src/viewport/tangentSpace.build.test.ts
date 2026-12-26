// The real node, built the way three builds a material for a render object, headless: the generated GLSL and WGSL.
// tangentSpace.test.ts runs the CPU twin of the node; these tests keep the node itself honest (a change that drops the
// determinant from the sign, or the guard, or moves the texture sample into a branch, shows up in the shader text).
import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DataTexture, DoubleSide, FrontSide, InstancedMesh, Mesh, PerspectiveCamera, Scene } from 'three';
import { context, diffuseColor, normalView, vec4 } from 'three/tsl';
import { GLSLNodeBuilder, MeshNormalNodeMaterial, WGSLNodeBuilder } from 'three/webgpu';
import { surfaceNormal } from './tangentSpace';

/** The few things a node builder asks of a renderer when it only builds code. */
const renderer = {
  getRenderTarget: () => null,
  getMRT: () => null,
  contextNode: context({}),
  lighting: { enabled: false },
  debug: { diagnostics: { keywords: false } },
  library: { fromMaterial: (material: unknown) => material },
  nodes: {},
  backend: { utils: { getTextureSampleData: () => ({ primarySamples: 1 }) }, hasFeature: () => true, capabilities: { getUniformBufferLimit: () => 65536 } },
  coordinateSystem: 2000,
  getOutputRenderTarget: () => null,
  outputColorSpace: 'srgb',
  toneMapping: 0,
  isWebGPURenderer: true,
};

/**
 * A material that shows `normalView`, which is where `normalNode` ends up in every node material (the surface's
 * shading normal). Unlike MeshNormalNodeMaterial it does no colour space conversion, which the WGSL builder cannot
 * parse without a device.
 */
class ShowNormal extends MeshNormalNodeMaterial {
  normalMap: DataTexture | null = null;

  setupDiffuseColor(): void {
    diffuseColor.assign(vec4(normalView, 1));
  }
}

interface Shaders {
  vertex: string;
  fragment: string;
}

interface Builder extends Shaders {
  scene: Scene;
  camera: PerspectiveCamera;
  material: unknown;
  build(): void;
  vertexShader: string;
  fragmentShader: string;
}

function build(language: 'glsl' | 'wgsl', options: { tangent?: boolean; instanced?: boolean; doubleSided?: boolean } = {}): Shaders {
  const { tangent = true, instanced = false, doubleSided = false } = options;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
  if (tangent) geometry.setAttribute('tangent', new BufferAttribute(new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]), 4));
  const material = new ShowNormal({ side: doubleSided ? DoubleSide : FrontSide });
  material.normalMap = new DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  material.normalNode = surfaceNormal();
  const object = instanced ? new InstancedMesh(geometry, material, 2) : new Mesh(geometry, material);
  const Class = (language === 'glsl' ? GLSLNodeBuilder : WGSLNodeBuilder) as unknown as new (object: unknown, renderer: unknown) => Builder;
  const builder = new Class(object, renderer);
  builder.scene = new Scene();
  builder.camera = new PerspectiveCamera();
  builder.material = material;
  builder.build();
  return { vertex: builder.vertexShader, fragment: builder.fragmentShader };
}

const languages = ['glsl', 'wgsl'] as const;
/** The statement that gives the varying its value. */
const handedness = (vertex: string) => vertex.split('\n').find((line) => /v_surfaceHandedness\s*=/.test(line)) ?? '';
const count = (text: string, part: string) => text.split(part).length - 1;

describe.each(languages)('the normal map node built for %s', (language) => {
  it('multiplies the sign w of the tangent by the sign of the determinant of the object matrix', () => {
    const line = handedness(build(language).vertex);
    expect(line).toMatch(/tangent\.w \* sign\( determinant\(/);
    expect(count(line, 'determinant(')).toBe(1);
  });

  it('takes the determinant of the instance matrix in as well for an instanced mesh', () => {
    const line = handedness(build(language, { instanced: true }).vertex);
    expect(line).toMatch(/tangent\.w \* sign\(/);
    expect(count(line, 'determinant(')).toBe(2);
  });

  it('builds the frame from the tangent attribute, without three\'s derivative frame', () => {
    const { vertex, fragment } = build(language);
    expect(vertex).toMatch(/v_surfaceTangent\s*=\s*\( modelViewMatrix \* /);
    expect(fragment).toContain('v_surfaceHandedness');
    expect(fragment).not.toMatch(/dFdx|dpdx/);
    // T, B = cross(N, T) * w and N, as columns of the matrix the map is multiplied with.
    expect(fragment).toMatch(/cross\( /);
  });

  it('turns the frame round on the back of a face', () => {
    expect(build(language).fragment).not.toMatch(/gl_FrontFacing|frontFacing|front_facing/);
    expect(build(language, { doubleSided: true }).fragment).toMatch(/gl_FrontFacing|frontFacing|front_facing/);
  });

  it('leaves the normal alone where the tangent lies along it, and samples the map before that branch', () => {
    const { fragment } = build(language);
    expect(fragment).toMatch(/dot\( (\w+), \1 \) > 0\.000001/);
    expect(fragment).toMatch(/else/);
    const sample = fragment.search(/texture\(|textureLoad\(|textureSample/);
    expect(sample).toBeGreaterThan(-1);
    expect(sample).toBeLessThan(fragment.search(/dot\( (\w+), \1 \) > 0\.000001/));
  });

  it('is three\'s derivative frame for a geometry without tangents', () => {
    const { vertex, fragment } = build(language, { tangent: false });
    expect(vertex).not.toContain('v_surfaceHandedness');
    expect(fragment).not.toContain('v_surfaceHandedness');
    expect(fragment).toMatch(/dFdx|dpdx/);
  });
});
