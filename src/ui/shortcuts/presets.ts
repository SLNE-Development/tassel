// Sets of default shortcuts. A preset only lists what differs from the actions' own `keys`; the user's
// overrides win over both.

export const presetIds = ['lowpo', 'blender'] as const;
export type PresetId = (typeof presetIds)[number];

export const presets: Record<PresetId, Readonly<Record<string, readonly string[]>>> = {
  lowpo: {},
  // Blender's habits where this editor has the same function.
  blender: {
    'palette.open': ['F3', 'Ctrl+K'],
    'tool.select': ['W'],
    'edit.duplicate': ['Shift+D', 'Ctrl+D'],
    'render.open': ['F12'],
    'view.frame': ['NumpadDecimal', 'Home'],
    'shading.wireframe': ['Shift+Z'],
    'mesh.select_linked': ['L', 'Ctrl+L'],
    'timeline.set_key': ['I'],
    'timeline.delete_key': ['Alt+I'],
    'timeline.start': ['Shift+ArrowLeft'],
    'timeline.end': ['Shift+ArrowRight'],
    'timeline.back_second': [],
    'timeline.forward_second': [],
  },
};
