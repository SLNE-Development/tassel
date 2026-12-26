import type { Shading } from '../core/types';

// What the shading buttons of the viewport head mean, apart from the buttons. Pure.
//
// Solid, wireframe and material are the editor look (renderer "viewport") with that shading. Studio is the
// studio renderer, which draws in its own material look whatever the shading is, so the shading that was
// set stays for when it is left. Where the studio renderer is not on screen (UV, Minecraft) the three
// shadings apply as they are and there is no studio button.

export type Renderer = 'viewport' | 'studio';
export type ShadingChoiceId = Shading | 'studio';

/** Whether the choice shows as on. `studio`: the studio renderer exists here. */
export function shadingActive(id: ShadingChoiceId, state: { shading: Shading; renderer: Renderer; studio: boolean }): boolean {
  const studioOn = state.studio && state.renderer === 'studio';
  return id === 'studio' ? studioOn : !studioOn && state.shading === id;
}

export type ShadingStep = { kind: 'renderer'; renderer: Renderer } | { kind: 'shading'; shading: Shading };

/** What a click does, in order: leaving the studio renderer first, then the shading; for Studio only the renderer. */
export function shadingSteps(id: ShadingChoiceId, state: { renderer: Renderer; studio: boolean }): ShadingStep[] {
  if (id === 'studio') return [{ kind: 'renderer', renderer: 'studio' }];
  const steps: ShadingStep[] = [];
  if (state.studio && state.renderer === 'studio') steps.push({ kind: 'renderer', renderer: 'viewport' });
  steps.push({ kind: 'shading', shading: id });
  return steps;
}
