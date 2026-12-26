// Deutsche Texte der Objekt-Hierarchie (Eltern und Kinder): Outliner, Eigenschaften, Aktionen. Die englischen stehen in parenting.en.ts.
export const parentingDe = {
  emptyName: 'Leerobjekt',
  actions: {
    parentToActive: 'Mit aktivem Objekt verknüpfen',
    parentToActiveLocal: 'Mit aktivem Objekt verknüpfen (lokale Werte behalten)',
    clearParent: 'Verknüpfung lösen',
    selectChildren: 'Kinder auswählen',
    addEmpty: 'Leerobjekt',
  },
  toasts: {
    needChildren: 'Zu wenig ausgewählt',
    needChildrenHint: 'Wähle erst die Kinder und zuletzt das Eltern-Objekt, das dann das aktive ist.',
    noParent: 'Keine Verknüpfung',
    noParentHint: 'Keines der ausgewählten Objekte hat ein übergeordnetes Objekt.',
    noChildren: 'Keine Kinder',
    noChildrenHint: 'Die ausgewählten Objekte haben keine untergeordneten Objekte.',
    notesTitle: 'Hinweis zur Verknüpfung',
  },
  outliner: {
    expandChildren: (name: string) => `Kinder von ${name} einblenden`,
    collapseChildren: (name: string) => `Kinder von ${name} ausblenden`,
    otherGroup: (group: string) => `In der Gruppe „${group}“ (nicht in der des Eltern-Objekts)`,
    noGroup: 'Oberste Ebene (nicht in der Gruppe des Eltern-Objekts)',
    rowLabel: (name: string, parent: string) => `${name}, Kind von ${parent}`,
  },
  properties: {
    section: 'Hierarchie',
    parent: 'Übergeordnet',
    noParent: 'Keines',
    clearParent: 'Verknüpfung lösen',
    inheritScale: 'Skalierung erben',
    space: 'Bezugssystem',
    world: 'Welt',
    local: 'Lokal',
  },
};
