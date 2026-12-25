// English texts of the object hierarchy (parents and children): outliner, properties, actions (same keys as parenting.de.ts).
import type { parentingDe } from './parenting.de';

export const parentingEn: typeof parentingDe = {
  emptyName: 'Empty',
  actions: {
    parentToActive: 'Parent to Active',
    parentToActiveLocal: 'Parent to Active (Keep Local Values)',
    clearParent: 'Clear Parent',
    selectChildren: 'Select Children',
    addEmpty: 'Empty',
  },
  toasts: {
    needChildren: 'Not enough selected',
    needChildrenHint: 'Select the children first and the future parent last: it becomes the active object.',
    noParent: 'No parent',
    noParentHint: 'None of the selected objects has a parent.',
    noChildren: 'No children',
    noChildrenHint: 'The selected objects have nothing attached to them.',
    notesTitle: 'Note on parenting',
  },
  outliner: {
    expandChildren: (name) => `Show children of ${name}`,
    collapseChildren: (name) => `Hide children of ${name}`,
    otherGroup: (group) => `In group “${group}” (not the group of its parent)`,
    noGroup: 'At top level (not in the group of its parent)',
    rowLabel: (name, parent) => `${name}, child of ${parent}`,
  },
  properties: {
    section: 'Hierarchy',
    parent: 'Parent',
    noParent: 'None',
    clearParent: 'Clear parent',
    inheritScale: 'Inherit scale',
    space: 'Space',
    world: 'World',
    local: 'Local',
  },
};
