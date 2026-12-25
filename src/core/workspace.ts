import { isMinecraftFormat } from './formats';
import type { AppState, DocFormat, Workspace } from './types';

// What the work areas (workspaces) mean for the views, apart from the views.

/**
 * Whether the work area shows the scene the way modelling does: the full 3D view with objects, shading
 * and renderers. Animation and Render are modelling with other panels, so they count; UV, paint and
 * display draw their own views.
 */
export const showsScene = (workspace: Workspace): boolean => workspace === 'modeling' || workspace === 'animation' || workspace === 'render';

/** Whether the work area exists in documents of that format: Display only in Minecraft ones, Animation and Render only in free ones. */
export function workspaceAvailable(workspace: Workspace, format: DocFormat): boolean {
  const minecraft = isMinecraftFormat(format);
  if (workspace === 'display') return minecraft;
  if (workspace === 'animation' || workspace === 'render') return !minecraft;
  return true;
}

/**
 * The app state after switching to another work area. The areas that show the scene each remember the
 * renderer they were left with (going back to modelling shows what was there); the Render area starts
 * in the Studio renderer, Animation with the one modelling had, then the one on screen. Nothing of any
 * document changes.
 */
export function withWorkspace(app: AppState, workspace: Workspace): AppState {
  if (workspace === app.workspace) return app;
  if (!showsScene(app.workspace) && !showsScene(workspace)) return { ...app, workspace };
  const current = app.renderer ?? 'viewport';
  const remembered = { ...app.areaRenderers, ...(showsScene(app.workspace) ? { [app.workspace]: current } : undefined) };
  const renderer = showsScene(workspace) ? (remembered[workspace] ?? (workspace === 'render' ? 'studio' : (remembered.modeling ?? current))) : current;
  return { ...app, workspace, areaRenderers: remembered, renderer: renderer === current ? app.renderer : renderer };
}

/** The work area that takes over when the document on screen has none of its own for `workspace`. */
export const workspaceFallback = (workspace: Workspace, format: DocFormat): Workspace => (workspaceAvailable(workspace, format) ? workspace : 'modeling');
