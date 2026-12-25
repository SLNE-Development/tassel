// German texts of the asset generator. Spread into `de` as `studio`; `studio.en.ts` has
// to provide the same keys.

export const studioDe = {
  asset: {
    title: 'Asset-Generator',
    kind: 'Modell',
    generate: 'Erzeugen',
    reset: 'Zurücksetzen',
    generated: (n: number) => `${n} Objekte erzeugt`,
    kinds: { einfamilienhaus: 'Einfamilienhaus', mehrfamilienhaus: 'Mehrfamilienhaus', kirche: 'Kirche', auto: 'Auto' },
    params: {
      width: 'Breite (m)',
      depth: 'Tiefe (m)',
      floors: 'Geschosse',
      floorHeight: 'Geschosshöhe (m)',
      roofPitch: 'Dachneigung (°)',
      overhang: 'Dachüberstand (m)',
      windows: 'Fenster',
      chimney: 'Schornstein',
      balconies: 'Balkone',
      parapet: 'Attika (m)',
      length: 'Länge (m)',
      height: 'Höhe (m)',
      towerHeight: 'Turmhöhe (m)',
      towerWidth: 'Turmbreite (m)',
      spire: 'Turmspitze (m)',
      cabin: 'Kabine (Anteil)',
      wheelRadius: 'Radradius (m)',
      wall: 'Wand',
      roof: 'Dach',
      trim: 'Fenster/Tür',
      body: 'Lack',
      glass: 'Glas',
      tire: 'Reifen',
    } as Record<string, string>,
  },
};
