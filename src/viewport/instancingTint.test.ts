import { BoxGeometry, InstancedMesh, MeshStandardMaterial } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import type { InstanceSet } from '../core/types';
import { tintInstances } from './instancing';

describe('tintInstances', () => {
  it('writes only the colours, and nothing for a set without a selection', () => {
    const mesh = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 2);
    const matrices = vi.spyOn(mesh, 'setMatrixAt');
    const colors = vi.spyOn(mesh, 'setColorAt');
    const bounds = vi.spyOn(mesh, 'computeBoundingBox');
    const items = [{ id: 'a' }, { id: 'b' }] as unknown as InstanceSet['items'];

    tintInstances(mesh, { items } as InstanceSet);
    expect(colors).not.toHaveBeenCalled();

    tintInstances(mesh, { items, selected: ['b'] } as InstanceSet);
    expect(colors).toHaveBeenCalledTimes(2);
    expect(matrices).not.toHaveBeenCalled();
    expect(bounds).not.toHaveBeenCalled();
  });
});
