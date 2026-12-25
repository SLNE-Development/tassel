// German messages of the 3D viewport (drags, lost graphics device). Spread into `de` as `viewportNotices`;
// `viewportNotices.en.ts` has to provide the same keys.

export const viewportNoticesDe = {
  dragTargetGone: 'Das gezogene Objekt gibt es nicht mehr.',
  dragTargetsGone: 'Eines der gezogenen Objekte gibt es nicht mehr.',
  keyDragGone: 'Den gezogenen Keyframe gibt es nicht mehr.',
  dragLeftEditMode: 'Der Bearbeitungsmodus wurde während des Ziehens verlassen; es wurde nichts geändert.',
  dragMeshChanged: 'Das Mesh wurde während des Ziehens geändert; es wurde nichts geändert.',
  deviceLost: (detail: string) => `Die Verbindung zur Grafikkarte ist verloren gegangen (${detail}).`,
  unknownReason: 'Grund unbekannt',
  initFailed: (detail: string) => `Die 3D-Ansicht konnte nicht gestartet werden: ${detail}`,
  restartHint: 'Starte Tessel neu.',
  rebuilding: 'Die 3D-Ansicht wird neu aufgebaut.',
  givenUp: (times: number) => `Die 3D-Ansicht wurde schon ${times}-mal neu aufgebaut und bleibt jetzt aus. Starte Tessel neu.`,
};
