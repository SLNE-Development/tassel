import { describe, expect, it } from 'vitest';
import { minecraftApp, testApp } from './minecraft/testing';
import { workspaces, type AppState } from './types';
import { showsScene, withWorkspace, workspaceAvailable, workspaceFallback } from './workspace';
import { createAppState } from './state';

describe('work areas', () => {
  it('lists animation and render at the end', () => {
    expect(workspaces).toEqual(['modeling', 'uv', 'paint', 'display', 'animation', 'render']);
  });

  it('show the scene in modelling, animation and render', () => {
    expect(workspaces.filter(showsScene)).toEqual(['modeling', 'animation', 'render']);
  });

  it('exist per document format', () => {
    expect(workspaces.filter((w) => workspaceAvailable(w, 'free'))).toEqual(['modeling', 'uv', 'paint', 'animation', 'render']);
    expect(workspaces.filter((w) => workspaceAvailable(w, 'minecraft_java'))).toEqual(['modeling', 'uv', 'paint', 'display']);
    expect(workspaceFallback('animation', 'minecraft_java')).toBe('modeling');
    expect(workspaceFallback('display', 'free')).toBe('modeling');
    expect(workspaceFallback('uv', 'minecraft_java')).toBe('uv');
  });
});

describe('withWorkspace', () => {
  it('starts the Render area in the studio renderer and gives modelling back what it had', () => {
    const modeling = createAppState();
    const render = withWorkspace(modeling, 'render');
    expect(render.workspace).toBe('render');
    expect(render.renderer).toBe('studio');
    const back = withWorkspace(render, 'modeling');
    // Modelling was on the editor look: it is again.
    expect(back.renderer).toBe('viewport');
  });

  it('remembers the renderer of every area that shows the scene', () => {
    let app: AppState = { ...createAppState(), renderer: 'studio' };
    app = withWorkspace(app, 'animation');
    // The animation area starts with the renderer modelling had.
    expect(app.renderer).toBe('studio');
    app = { ...app, renderer: 'viewport' };
    app = withWorkspace(app, 'render');
    expect(app.renderer).toBe('studio');
    app = withWorkspace(app, 'modeling');
    expect(app.renderer).toBe('studio');
    app = withWorkspace(app, 'animation');
    expect(app.renderer).toBe('viewport');
  });

  it('starts Animation with the renderer modelling had, not the one of the area before', () => {
    let app: AppState = { ...createAppState(), renderer: 'viewport' };
    app = withWorkspace(app, 'render');
    expect(app.renderer).toBe('studio');
    app = withWorkspace(app, 'animation');
    expect(app.renderer).toBe('viewport');
  });

  it('keeps the renderer across areas that do not show the scene', () => {
    let app: AppState = { ...createAppState(), renderer: 'studio' };
    app = withWorkspace(app, 'uv');
    expect(app.renderer).toBe('studio');
    app = withWorkspace(app, 'modeling');
    expect(app.renderer).toBe('studio');
  });

  it('is the same state for the same area', () => {
    const app = createAppState();
    expect(withWorkspace(app, 'modeling')).toBe(app);
  });
});

describe('app.set_workspace', () => {
  it('switches to animation and render in free documents without a document change', async () => {
    const t = testApp();
    const before = t.app().docs[t.app().activeDocId];
    await t.run('app.set_workspace', { workspace: 'animation' });
    expect(t.app().workspace).toBe('animation');
    await t.run('app.set_workspace', { workspace: 'render' });
    expect(t.app().workspace).toBe('render');
    expect(t.app().renderer).toBe('studio');
    // No undo step, no change of the document.
    expect(t.app().docs[t.app().activeDocId]).toBe(before);
  });

  it('is refused for animation and render in Minecraft documents', async () => {
    const t = await minecraftApp();
    await expect(t.run('app.set_workspace', { workspace: 'animation' })).rejects.toThrow(/only available in general 3D/);
    await expect(t.run('app.set_workspace', { workspace: 'render' })).rejects.toThrow(/only available in general 3D/);
    expect(t.app().workspace).toBe('modeling');
  });
});
