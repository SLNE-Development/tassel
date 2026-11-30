import { agentSceneCommands } from './agentScene';
import { createScriptCommands } from './agentScript';
import { agentViewCommands } from './agentView';
import { animCommands } from './anim';
import { animPoseCommands } from './animPose';
import { animToolCommands } from './animTools';
import { bakeCommands } from './bake';
import { clipboardCommands } from './clipboard';
import { cuboidCommands } from './cuboid';
import { displayCommands } from './display';
import { documentCommands } from './document';
import { factoryCommands } from './factory';
import { fileCommands } from './files';
import { fontCommands } from './font';
import { groupCommands } from './group';
import { itemCommands } from './item';
import { jobCommands } from './jobs';
import { libraryCommands } from './library';
import { materialCommands } from './material';
import { minecraftCommands } from './minecraft';
import { minecraftParentCommands } from './minecraftParents';
import { modelImportCommands } from './modelImport';
import { meshCommands } from './mesh';
import { modifierCommands } from './modifier';
import { paintCommands } from './paint';
import { pixelPaintCommands } from './pixelPaint';
import { preferencesCommands } from './preferences';
import { previewCommands } from './preview';
import type { AnyCommand } from './registry';
import { renderCommands } from './render';
import { sceneCommands } from './scene';
import { sceneOpsCommands } from './sceneOps';
import { shapeCommands } from './shapes';
import { shotCommands } from './shots';
import { studioRenderCommands } from './studioRender';
import { textureCommands } from './texture';
import { transactionCommands } from './transaction';
import { appInfoCommands } from './appInfo';
import { uvCommands } from './uv';
import { createValidateCommands } from './validate';
import { videoCommands } from './video';
import { viewCommands } from './view';
import { worldCommands } from './world';
import { setCommands } from './sets';
import { mapCommands } from './map';
import { particleCommands } from './particles';
import { studioCommands } from './studio';
import { figureCommands } from './figure';
import { metaCommands } from './meta';
import { assetCommands } from './assets';
import { instanceCommands } from './instances';
import { areaCommands } from './scatter';

export const commands: readonly AnyCommand[] = [
  ...viewCommands,
  ...previewCommands,
  ...documentCommands,
  ...fileCommands,
  ...sceneCommands,
  ...sceneOpsCommands,
  ...shapeCommands,
  ...cuboidCommands,
  ...minecraftCommands,
  ...minecraftParentCommands,
  ...modelImportCommands,
  ...factoryCommands,
  ...displayCommands,
  ...itemCommands,
  ...fontCommands,
  ...groupCommands,
  ...materialCommands,
  ...textureCommands,
  ...libraryCommands,
  ...paintCommands,
  ...pixelPaintCommands,
  ...meshCommands,
  ...uvCommands,
  ...modifierCommands,
  ...preferencesCommands,
  ...bakeCommands,
  ...renderCommands,
  ...animCommands,
  ...animPoseCommands,
  ...animToolCommands,
  ...shotCommands,
  ...videoCommands,
  ...studioRenderCommands,
  ...jobCommands,
  ...clipboardCommands,
  ...transactionCommands,
  ...appInfoCommands,
  ...studioCommands,
  ...figureCommands,
  ...createValidateCommands(() => commands),
  // Agent tools (Tessel v2 5.3-5.8): bulk meshes, sync, queries, checks, contact sheets, survey, scripts.
  ...agentSceneCommands,
  ...agentViewCommands,
  ...createScriptCommands(() => commands),
  ...worldCommands,
  // Sets, maps and particles (core/sets, core/map, core/particles).
  ...setCommands,
  ...mapCommands,
  ...particleCommands,
  // Metadata, assets (prefabs), instance sets, areas and scatter.
  ...metaCommands,
  ...assetCommands,
  ...instanceCommands,
  ...areaCommands,
];

export const commandsById: ReadonlyMap<string, AnyCommand> = new Map(commands.map((c) => [c.id, c]));
