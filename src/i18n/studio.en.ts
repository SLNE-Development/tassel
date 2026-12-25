// English texts of the asset generator (same keys as studio.de.ts).
import type { studioDe } from './studio.de';

export const studioEn: typeof studioDe = {
  asset: {
    title: 'Asset generator',
    kind: 'Model',
    generate: 'Generate',
    reset: 'Reset',
    generated: (n: number) => `${n} objects generated`,
    kinds: { einfamilienhaus: 'Detached house', mehrfamilienhaus: 'Apartment block', kirche: 'Church', auto: 'Car' },
    params: {
      width: 'Width (m)',
      depth: 'Depth (m)',
      floors: 'Floors',
      floorHeight: 'Floor height (m)',
      roofPitch: 'Roof pitch (°)',
      overhang: 'Roof overhang (m)',
      windows: 'Windows',
      chimney: 'Chimney',
      balconies: 'Balconies',
      parapet: 'Parapet (m)',
      length: 'Length (m)',
      height: 'Height (m)',
      towerHeight: 'Tower height (m)',
      towerWidth: 'Tower width (m)',
      spire: 'Spire (m)',
      cabin: 'Cabin (share)',
      wheelRadius: 'Wheel radius (m)',
      wall: 'Wall',
      roof: 'Roof',
      trim: 'Windows/door',
      body: 'Paint',
      glass: 'Glass',
      tire: 'Tyres',
    },
  },
};

/** English titles of the asset commands (spread into `commandTitles`). */
export const studioCommandTitles: Record<string, string> = {
  'asset.list_generators': 'List Generators',
  'asset.generate': 'Generate Asset',
};
