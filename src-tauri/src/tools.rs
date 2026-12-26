//! Tool dispatch: frontend commands plus the native tools that touch the file system.

use std::path::Path;
use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::batch;
use crate::bridge::{CALL_TIMEOUT, Frontend, NO_ANSWER};
use crate::files;
use crate::workspace_tools;

pub struct NativeTool {
  pub name: &'static str,
  pub description: &'static str,
  pub input_schema: Value,
}

/// An image a tool returned: `(base64, mimeType)`.
pub type Image = (String, String);

/// What a tool call produced. `is_error` results still carry a useful value (e.g. a partial batch).
pub struct ToolOutput {
  pub value: Value,
  pub is_error: bool,
  /// Images collected from the calls of a batch, in order; they become MCP image content.
  pub images: Vec<Image>,
}

impl ToolOutput {
  pub fn error(message: impl Into<String>) -> Self {
    Self { value: Value::String(message.into()), is_error: true, images: Vec::new() }
  }
}

const EXPORT_FORMATS: &str = ".glb (binary glTF, one self-contained file), .gltf (glTF JSON, everything embedded), \
  .obj (Wavefront OBJ with .mtl and texture images next to it), .stl, .ply, .usdz and .json (a Minecraft Java \
  block/item model, from Minecraft Java documents only)";
const IMPORT_FORMATS: &str =
  ".glb, .gltf, .obj, .stl, .ply and .fbx (3D models), or .png, .jpg and .webp (an image as a texture)";
const PLACE_FORMATS: &str = ".tessel (a Tessel project), .glb, .gltf, .obj, .stl, .ply and .fbx";
/// Parsing or writing a large file in the editor can take a while.
pub const FILE_TIMEOUT: Duration = Duration::from_secs(180);

const NATIVE_NAMES: [&str; 8] =
  ["file_save", "file_open", "file_export", "file_import", "scene_place_model", "material_import", "render_image", "batch"];

pub fn is_native(tool: &str) -> bool {
  NATIVE_NAMES.contains(&tool) || workspace_tools::is_workspace_tool(tool)
}

fn document_id_schema() -> Value {
  json!({
    "type": "string",
    "description": "Id of an open document (see document_list) to work on instead of the active one, without switching tabs."
  })
}

pub fn native_tools() -> Vec<NativeTool> {
  let vec3 = |description: &str| {
    json!({ "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3, "description": description })
  };
  let mut tools = vec![
    NativeTool {
      name: "file_save",
      description: "Save a document as a Tessel project file (.tessel: compact JSON with meshes as base64 arrays, \
        gzip-compressed from 1 MB on; file_open reads every form) on disk and mark it as saved. \
        Pass an absolute path ending in .tessel to save to a new location (\"save as\"); omit path to save to the \
        file the document was opened from or last saved to (see activeDocument.filePath in app_get_state). \
        Missing parent folders are created; an existing file is overwritten. The document is renamed to the file \
        name. Returns { saved, path, id, name, bytes, objectCount } and, if the document name changed, renamedFrom \
        (its previous name). unsavedChanges: true means the file is written but the document still has changes it \
        does not hold. Without unsavedTextures these were made while saving: save again. unsavedTextures \
        [{ textureId, location, code }] lists linked textures whose painting was skipped (see library; code is the same \
        as in skipped): saving again does not help, every later save keeps the document unsaved too, and the library \
        file would replace the painting the next time the file is opened; write it with library_save_texture or take \
        the library version. Exception, code \"sourceUnavailable\": reconnect the library source and save again; do not \
        use library_save_texture for it, that would write the image into the project instead of the library file. \
        library { written, failed, skipped } lists the linked textures \
        written to their texture library files; skipped ones were not written because that file has newer pixels. \
        Other open tabs of the written file are detached from it, keeping their content as unsaved \
        (listed in detached), and the user is told. \
        Refused while git_pull or git_switch_branch is rewriting the project the file is in. Also refused when \
        the document's own file was changed on disk (by a pull, another program or another window) since the \
        document was opened or last saved, because saving would replace that newer version: look at what \
        changed, then pass overwrite: true to replace it anyway.",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Absolute path of the project file, ending in .tessel. Optional if the document already has a file path."
          },
          "overwrite": {
            "type": "boolean",
            "description": "true: write even if the file changed on disk since the document was opened or last saved. Default false: refused then."
          },
          "documentId": document_id_schema()
        },
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "file_open",
      description: "Open a Tessel project file (.tessel), a Minecraft Java block/item model (.json) or a Blockbench \
        project (.bbmodel) from disk in a new document tab. A .tessel project that is open in a tab already is \
        not loaded a second time: that tab is shown (unless activate is false) and the result says \
        activated: true, opened: false and gives its id; its content is what the tab holds (the user may have \
        unsaved changes), and changedOnDisk: true says that the file on disk was changed since the tab read or \
        wrote it. Such a tab is not locked by locked: true (the result says lockSkipped: true). A .json model becomes a Minecraft Java document; its \
        textures are read from the resource pack it is in (assets/<namespace>/textures/...), from next to the file, \
        the active project or the vanilla assets, and textures that are not found get a placeholder (listed in \
        warnings). Its parent model chain is found the same way and shown read-only (see minecraft_get_parent, \
        minecraft_merge_parent, minecraft_hide_parent). A .bbmodel becomes a Minecraft Java document (Java \
        Block/Item projects) or a free document; what could not be imported (animations, locators, ...) is listed \
        in dropped. Data of features Tessel no longer supports is dropped when a .tessel file is opened and \
        listed in warnings; saving the document then removes it from the file for good. Item model definitions (assets/<namespace>/items/<id>.json) and factory sidecars \
        (<name>.factory.json) are not supported; to open a model that has a sidecar next to it, pass the model \
        itself. Returns \
        { opened, path, id, name, active } (plus activated: true for a project that was open already): id is the \
        document's id, to be passed as documentId to other \
        tools. By default the visible tab switches to it; with activate: false it opens in the background and \
        the user keeps looking at their current tab, while you can still work in it and take screenshots of it \
        through its documentId. Other open documents are not affected. To add the content of a project to the \
        current document instead, use scene_place_model.",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": { "type": "string", "description": "Absolute path of the project file (.tessel), Minecraft Java model (.json) or Blockbench project (.bbmodel)." },
          "activate": {
            "type": "boolean",
            "description": "true (default): switch the visible tab to the opened document. false: open it as a tab in the background and leave the user where they are."
          },
          "locked": {
            "type": "boolean",
            "description": "true: lock the document for you while you work in it (tab shows a lock; closing it in the editor asks the user first). Unlock with document_lock { locked: false }. Not applied to a project that was open in a tab already (lockSkipped: true): lock it with document_lock if you want that."
          },
          "documentId": { "type": "string", "description": "Accepted for uniformity and ignored: opening never works in an existing document." }
        },
        "required": ["path"],
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "file_export",
      description: "Export a document to a 3D file on disk for use in other tools and game engines. \
        The file extension chooses the format: .glb (binary glTF 2.0, one self-contained file with materials, \
        textures, UVs, the groups and the parents of objects as a node hierarchy, and empties as nodes - usually what \
        you want), .gltf (the same as JSON text with everything \
        embedded as base64), .obj (Wavefront OBJ: polygons stay polygons; the material library <name>.mtl and the \
        texture images <name>_<texture>.png are written into the same folder, for transparent materials also \
        greyscale alpha images <name>_<texture>_alpha.png), .stl (binary, triangles only, for 3D \
        printing), .ply (binary, triangles with normals and UVs), .usdz (USD archive for AR viewers) or .json (a \
        Minecraft Java block/item model; only from Minecraft Java documents, written for their target version with \
        every element whose export flag is on; texture images are not written; names ending in .factory.json are \
        refused). Exported are the visible objects as they look after their modifiers; .obj, .stl and .ply have no transforms, so they are \
        written in world space. Set selectionOnly to export just the selected objects. .glb and .gltf contain the \
        keyframe animation of the document as one glTF animation per clip, named after the clip (position, rotation, \
        scale and visibility of objects, the duration of a clip is frameCount / fps); clips limits them to the given \
        clip names or ids; animations false writes the static pose only. Armatures become a glTF skin in .glb and \
        .gltf: bone nodes in their pose, bound meshes in their rest shape with JOINTS_0 / WEIGHTS_0 and inverse \
        bind matrices, bone keys as channels on the bone nodes; a clip with rootMotion remove takes the horizontal \
        movement of the root bone or root object out and notes it in the animation's extras. .obj, .stl, .ply and \
        .usdz contain the posed mesh. Missing parent \
        folders are created; existing files are overwritten. Returns { exported, path, format, bytes, files, \
        selectionOnly } and, if something could not be written (camera keys, animation of single instances, \
        visibility keys of empties, an animation in which nothing visible moves, any animation in .obj, .stl, \
        .ply or .usdz; for skins a non-uniform armature scale, a posed bone with a non-uniform scale above other \
        bones, objects attached to a bone, keys on a bound mesh itself, an armature with scale 0, root motion that \
        cannot be removed), warnings (a list of sentences); files lists the absolute path of \
        every file written (the main file first). This does not save the project - use file_save for that. \
        Writing a .json over a file another open document belongs to detaches that document from it (listed in \
        detached), and the user is told. Writing a .json is refused while git_pull or git_switch_branch is \
        rewriting the project the file is in.",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Absolute path of the exported file, ending in .glb, .gltf, .obj, .stl, .ply, .usdz or .json (Minecraft Java model)."
          },
          "selectionOnly": {
            "type": "boolean",
            "default": false,
            "description": "Export only the selected objects instead of the whole document."
          },
          "animations": {
            "type": "boolean",
            "default": true,
            "description": "Only for .glb and .gltf: write the keyframe animation as glTF animations, one per clip. false = the static pose only."
          },
          "clips": {
            "type": "array",
            "items": { "type": "string" },
            "description": "Only for .glb and .gltf: which animation clips to write, by id or name (clip_list), e.g. [\"Walk\", \"Run\"]; at least one. Default: all clips, in their order. Ignored when animations is false."
          },
          "documentId": document_id_schema()
        },
        "required": ["path"],
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "file_import",
      description: "Import a file from disk into the document. A 3D model (.glb, .gltf, .obj, .stl, .ply, .fbx) \
        adds its meshes as new objects, with materials, embedded textures and the node hierarchy where the format \
        has them (nodes become groups or parent objects, see hierarchy), as one undo step; the new objects are \
        selected. Only the one file is read: an .obj comes in without its .mtl (materials are created by name with default values), and a .gltf must be \
        self-contained (use .glb otherwise). Triangle formats arrive as triangle meshes; FBX files are converted \
        to Y up and meters. An image (.png, .jpg, .jpeg, .webp) is added as a texture; put it on a material with \
        material_update { id, maps: { baseColor: textureId } }. Files up to 192 MB. Returns the ids and names of \
        what was added, and warnings about anything that was skipped. To put a model at a position as one group \
        (also a .tessel project), use scene_place_model.",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Absolute path of the file to import: .glb, .gltf, .obj, .stl, .ply, .fbx, or an image (.png, .jpg, .jpeg, .webp)."
          },
          "hierarchy": hierarchy_schema(),
          "documentId": document_id_schema()
        },
        "required": ["path"],
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "scene_place_model",
      description: "Place a model file from disk into the document as ONE unit: everything in the file is added \
        (one undo step) inside a single new group, positioned, rotated and scaled as given. Use it to assemble a \
        scene from parts you built or saved earlier - e.g. save a chair as chair.tessel once, then place it six \
        times. Formats: .tessel (merges that project's objects, groups, materials and textures), .glb, .gltf, \
        .obj, .stl, .ply, .fbx (see file_import for what each format carries), up to 192 MB. The model's own \
        origin is put at position (world space, meters, Y up); rotation is Euler XYZ in degrees about that point; \
        scale is uniform or per axis. Materials equal to ones the document already has are reused instead of \
        duplicated (reuseMaterials). Returns { placed, path, format, bytes, id and groupId (the new group), \
        objects, groups, materials, textures (each { id, name }), bounds: { min, max } (world), warnings }. \
        In a batch, label the call with \"as\" and refer to the group as \"$label\".",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Absolute path of the model: .tessel, .glb, .gltf, .obj, .stl, .ply or .fbx."
          },
          "position": vec3("World position [x, y, z] in meters where the model's origin is placed. Default [0, 0, 0]."),
          "rotation": vec3("Rotation [x, y, z] as Euler XYZ angles in degrees, about the placement point. Default [0, 0, 0]."),
          "scale": {
            "description": "Scale factor: one number (uniform) or [x, y, z]. Default 1.",
            "anyOf": [
              { "type": "number" },
              { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 }
            ]
          },
          "groupId": {
            "type": ["string", "null"],
            "description": "Parent group (id or name) that the new group is put into. Default: top level."
          },
          "name": { "type": "string", "description": "Name of the new group. Default: the file name without extension." },
          "reuseMaterials": {
            "type": "boolean",
            "default": true,
            "description": "Reuse materials of the document that are equal to imported ones (same name and values) instead of adding copies."
          },
          "hierarchy": hierarchy_schema(),
          "documentId": document_id_schema()
        },
        "required": ["path"],
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "material_import",
      description: "Copy materials (with the textures they use) from another Tessel project file (.tessel) on \
        disk into the document, as one undo step, so that models share one material library. names picks the \
        materials by name; without it all are copied. A material equal to an existing one (same name and same \
        values and maps) is reused instead of duplicated. Returns { imported, path, materials: [{ id, name, \
        reused }] } and, when exactly one material came back, its id as id (so \"$label\" works in a batch).",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": { "type": "string", "description": "Absolute path of the project file to take materials from, ending in .tessel." },
          "names": {
            "type": "array",
            "items": { "type": "string" },
            "description": "Names of the materials to copy. Default: all materials of that project."
          },
          "documentId": document_id_schema()
        },
        "required": ["path"],
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "batch",
      description: "Run many tool calls in order with ONE request - the fast way to build anything bigger than a \
        few objects. Recommended workflow: write a script that generates a JSON file with the commands, then call \
        batch { \"file\": \"C:\\\\work\\\\build.json\" }; nothing has to be typed into the conversation and hundreds of \
        commands run in about a second. A .json file contains an array of commands or { \"commands\": [...] }; a \
        .ndjson / .jsonl file one command per line; any of them may be gzipped (.json.gz, .ndjson.gz). At most \
        64 MB per file (1 GB unpacked) and 200000 commands. \"files\": [...] runs several files in order as ONE \
        batch (labels work across them). Alternatively pass the commands inline. \
        transaction: true = all or nothing: if any command fails (or the batch is cancelled) every change of the \
        batch is undone, and on success the whole batch is ONE undo step. The result's \"transaction\" says rolledBack, \
        committed or \"not rolled back: reason\"; transactionNotRestored lists documents the batch changed or closed that are closed now, closed by the batch itself or by somebody else (closedBy: batch or other); they are not brought back. \
        RESUME: a file batch writes a checkpoint (<file>.checkpoint.json) as it goes; when it stops at command n \
        the result has resumeFrom: n - fix the cause and run it again with \"resumeFrom\": n; earlier results for \
        $label references are taken from the checkpoint. Commands the checkpoint says succeeded are never run \
        again, also after resumeFrom (the result lists them as notRepeated); to repeat them delete the checkpoint and run from the start (without it, resumeFrom loses the earlier results). \
        async: true returns { jobId } at once and runs in the background (progress in the editor's activity \
        list; poll job_status { jobId }, stop with job_cancel). Every batch shows up in the activity list, and the \
        user can cancel it there (the result then has cancelled: reason). \
        A command is { tool, params?, as? }. Any tool except batch can be used. \
        References instead of copying ids: give a command a label with \"as\": \"leg\", and use the string \
        \"$leg\" anywhere inside the params of a LATER command; it is replaced by the id field of that command's \
        result. \"$leg.path\" reads another field by dot path, numbers index arrays (\"$grp.objects.0.id\", \
        \"$box.bounds.max.1\"); the value keeps its JSON type. \"$3\" refers to the command with 0-based index 3, \
        \"$prev\" to the command directly before. Only whole strings are references (no interpolation); write \
        \"$$...\" for a literal string starting with $. Objects, groups and materials can also be referenced by \
        name where an id is expected, so known names need no reference at all. \
        The batch is checked before anything runs (shape, tool names, labels, references); such problems execute \
        nothing. Then execution stops at the first failing command (earlier ones stay applied, each is its own \
        undo step) unless continueOnError is true. validateOnly runs nothing and additionally checks every \
        command's params against its schema - use it first for big files. \
        resultMode: \"full\" = every result (default for inline commands); \"ids\" = only identifying fields per \
        command: id, name, ids, objectId, objectIds, groupId, materialId, textureId, layerId, modifierId and \
        objects/groups/materials/textures as { id, name } (default for file); \"summary\" = counts, errors and \
        labels only. Every result has total, completed, failed, errors: [{ index, tool, as, message }], labels: \
        { label: id }, objectCount and document: { id, name } after the batch. Screenshots (view_screenshot) come \
        back as images in every mode (summary: only the last), so end a batch with one to see the result. \
        documentId runs the whole batch against that open document without switching tabs.",
      input_schema: json!({
        "type": "object",
        "properties": {
          "commands": {
            "type": "array",
            "minItems": 1,
            "description": "The tool calls to run, in order. Pass either commands or file.",
            "items": {
              "type": "object",
              "properties": {
                "tool": { "type": "string", "description": "Tool name, e.g. scene_add_primitive." },
                "params": {
                  "type": "object",
                  "description": "Arguments of that tool. Defaults to {}. String values of the form \"$label\", \"$label.path\", \"$<index>\" or \"$prev\" are replaced by results of earlier commands."
                },
                "as": {
                  "type": "string",
                  "description": "Label for this command's result (letters, digits, _ and -; unique; not only digits and not \"prev\"), referenced by later commands as \"$label\"."
                }
              },
              "required": ["tool"],
              "additionalProperties": false
            }
          },
          "file": {
            "type": "string",
            "description": "Absolute path of a commands file: .json (an array, or an object { \"commands\": [...] }), .ndjson / .jsonl (one command per line), optionally gzipped (.gz). Pass one of commands, file, files."
          },
          "files": {
            "type": "array",
            "items": { "type": "string" },
            "minItems": 1,
            "description": "Several commands files, run in this order as one batch; labels and $index references count across all of them."
          },
          "transaction": {
            "type": "boolean",
            "default": false,
            "description": "All or nothing: any failure undoes every change of the batch; on success the batch is one undo step."
          },
          "resumeFrom": {
            "type": "integer",
            "minimum": 0,
            "description": "Index (0-based, across all files) of the first command to run; earlier commands count as done and their results come from the checkpoint file of an earlier run. Commands from this index on that the checkpoint says succeeded are NOT run again (the result lists them as notRepeated); to repeat them, delete the checkpoint file and run from the start (without it, resumeFrom loses the earlier results)."
          },
          "async": {
            "type": "boolean",
            "default": false,
            "description": "Return { jobId } at once and run in the background; poll job_status { jobId }."
          },
          "resultMode": {
            "type": "string",
            "enum": ["full", "ids", "summary"],
            "description": "How much of the results to return. Default: full for commands, ids for file."
          },
          "continueOnError": {
            "type": "boolean",
            "default": false,
            "description": "Keep going after a failed command and report all errors. A command that references a failed one fails too."
          },
          "validateOnly": {
            "type": "boolean",
            "default": false,
            "description": "Run nothing; check the file, tool names, labels, references and every command's params. Returns { valid, commands, errors, warnings?, paramsValidated }."
          },
          "documentId": document_id_schema()
        },
        "additionalProperties": false
      }),
    },
    NativeTool {
      name: "render_image",
      description: "Render a presentation-quality picture of a document by path tracing: physically based light with \
        soft shadows, light bouncing between surfaces, reflections in metals, emissive materials that light their \
        surroundings. Use this for pictures that are shown to someone, and view_screenshot (instant, editor look) for \
        quick checks while modelling. Rendered are the visible objects as displayed, with their materials and textures, \
        without grid or selection; nothing in the document or in what the user sees changes. The look (lighting \
        environment, sun, background, ground, camera, image size, quality) comes from the render settings of the \
        document - see render_get_settings for all of them and their meaning, render_set_settings to store them - and \
        every parameter here overrides them for this one picture. With path the image is also written to that file \
        (absolute; .png, .jpg / .jpeg or .webp, which chooses the format; missing folders are created, an existing \
        file is overwritten). The picture is refined until samples is reached or maxSeconds of sampling are over; \
        preparing the scene comes on top, and the first render after the app starts compiles the renderer, which \
        can take up to a minute once per computer. On integrated graphics 1280 x 720 gets about 3-5 samples per \
        second; a draft needs about 30 samples, a clean picture 150-500. Other tool calls are not blocked while a \
        render runs. Returns the image and { rendered, path?, bytes?, width, height, samples, seconds, converged, \
        camera: { position, target, fov, direction, imageRight, imageUp } }; converged false means the time ran out \
        before the sample count was reached (raise maxSeconds or lower the size if it looks grainy). An image \
        written to path that is larger than about 4 MB is not also returned inline unless returnImage is true. \
        quality \"studio\" draws the picture with the real-time studio renderer instead (with the studio settings of the \
        document, see render_set_studio) in well under a second, with preset draft / standard / high.",
      input_schema: json!({
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Optional absolute path to also write the image to, ending in .png, .jpg, .jpeg or .webp."
          },
          "returnImage": {
            "type": "boolean",
            "description": "Return the image inline as well. Default: true, except for an image larger than about 4 MB that was written to path."
          },
          "width": { "type": "integer", "minimum": 16, "maximum": 4096, "description": "Image width in pixels. Default: the setting of the document (1280)." },
          "height": { "type": "integer", "minimum": 16, "maximum": 4096, "description": "Image height in pixels. Default: the setting of the document (720)." },
          "samples": { "type": "integer", "minimum": 1, "maximum": 100000, "description": "Samples per pixel to aim for. Default: the setting of the document (128)." },
          "maxSeconds": { "type": "number", "minimum": 1, "maximum": 600, "description": "Time budget for sampling in seconds. Default: the setting of the document (30)." },
          "view": {
            "type": "string",
            "enum": ["current", "front", "back", "left", "right", "top", "bottom", "iso"],
            "description": "\"current\" = the camera of the viewport of that document; a preset names the side the camera is on (front = on +Z, right = on +X, top = on +Y, iso = on the (+X, +Y, +Z) side) and always frames the scene. Default: the setting of the document (current)."
          },
          "camera": {
            "type": "object",
            "description": "Render from this camera instead of view: { position: [x, y, z], target: [x, y, z], fov?: vertical degrees }. World coordinates, Y up.",
            "properties": { "position": vec3("Where the camera is."), "target": vec3("The point it looks at."), "fov": { "type": "number", "minimum": 5, "maximum": 120 } },
            "required": ["position", "target"]
          },
          "fit": {
            "description": "true: move the camera along its viewing direction until everything rendered is in frame. A list of object ids or names frames just those.",
            "anyOf": [{ "type": "boolean" }, { "type": "array", "items": { "type": "string" } }]
          },
          "hideIds": { "type": "array", "items": { "type": "string" }, "description": "Objects (ids or names, * and ? globs) left out of this picture only." },
          "focusOn": { "type": "string", "description": "For depth of field: the object (id or name) that is in focus." },
          "frame": { "type": "number", "minimum": 0, "description": "Animation frame to render (fractional allowed; time = frame / fps): the document as its animation shows it at that frame, and - if it has camera keys and neither view nor camera is given - through its animated camera. Default: the static pose." },
          "useAnimationCamera": { "type": "boolean", "description": "With frame: false keeps the normal camera although there are camera keys; true insists on the animated camera." },
          "format": { "type": "string", "enum": ["png", "jpeg", "webp"], "description": "Image format; with path it follows from the file extension. Default: the setting of the document (png)." },
          "environment": { "type": "object", "description": "{ preset?: outdoor | studio | sunset | night | neutral, intensity?, rotation? (degrees) } - the surroundings that light the scene." },
          "sun": { "type": "object", "description": "{ enabled?, azimuth? (degrees: 0 = towards +Z, 90 = towards +X), elevation? (degrees above the horizon), intensity? (4 = sunny day), softness? (degrees, 0.5 = hard shadows, 10 = very soft) }. Shadows fall away from the sun." },
          "background": { "type": "object", "description": "{ type?: environment | color | gradient | transparent, color? (#rrggbb; flat colour or bottom of the gradient), topColor? }. transparent needs png or webp." },
          "ground": { "type": "object", "description": "{ type?: plane | none, color? (#rrggbb), reflectivity? (0..1) } - a ground at the lowest point that catches the shadows." },
          "depthOfField": { "type": "object", "description": "{ enabled?, fStop?, focusDistance? (meters, null = distance to the camera target) }." },
          "output": { "type": "object", "description": "{ bounces? (1..16), denoise? (0..1), toneMapping?: aces | agx | neutral, exposure? (stops), quality? (jpeg / webp, 0.1..1) }." },
          "quality": { "type": "string", "enum": ["render", "studio"], "description": "render (default): path traced. studio: drawn by the real-time studio renderer in well under a second (sun shadows, sky light, AO, fog, bloom) with the document's studio settings; samples, maxSeconds, bounces and denoise do not apply." },
          "preset": { "type": "string", "enum": ["draft", "standard", "high"], "description": "Studio quality only: draft, standard or high. Default: the document's studio preset." },
          "studio": { "type": "object", "description": "Studio quality only: studio settings for this picture only (see render_set_studio), e.g. { fogDistance: 500, clouds: 0.4 }." },
          "documentId": document_id_schema()
        },
        "additionalProperties": false
      }),
    },
  ];
  tools.extend(workspace_tools::tools());
  tools
}

/// Runs any tool by its MCP name.
pub async fn call<F: Frontend>(frontend: &F, tool: &str, mut args: Value) -> ToolOutput {
  // Only a transaction batch labels its commands as its own (batch::TRANSACTION_FIELD): never take a client's value.
  if let Value::Object(map) = &mut args {
    map.remove(batch::TRANSACTION_FIELD);
  }
  if tool == "batch" {
    return batch::run(frontend, args).await;
  }
  match call_single(frontend, tool, args).await {
    Ok(value) => ToolOutput { value, is_error: false, images: Vec::new() },
    Err(message) => ToolOutput::error(message),
  }
}

pub const NESTED_BATCH: &str = "batch cannot be nested inside batch";

/// Runs any tool except `batch`.
pub async fn call_single<F: Frontend>(frontend: &F, tool: &str, args: Value) -> Result<Value, String> {
  match tool {
    "file_save" => file_save(frontend, &args).await,
    "file_open" => file_open(frontend, &args).await,
    "file_export" => file_export(frontend, &args).await,
    "file_import" => file_import(frontend, &args).await,
    "scene_place_model" => scene_place_model(frontend, &args).await,
    "material_import" => material_import(frontend, &args).await,
    "render_image" => render_image(frontend, &args).await,
    "batch" => Err(NESTED_BATCH.into()),
    _ if workspace_tools::is_workspace_tool(tool) => workspace_tools::call(frontend, tool, args).await,
    _ => match frontend.command_id(tool) {
      Some(command) => frontend.call(&command, args, crate::agent_tools::frontend_timeout(tool)).await,
      None => Err(unknown_tool(frontend, tool)),
    },
  }
}

pub fn unknown_tool<F: Frontend>(frontend: &F, tool: &str) -> String {
  let tool = short(tool);
  if !frontend.is_ready() {
    format!("Unknown tool \"{tool}\". The Tessel editor window has not registered its commands yet - try again in a moment.")
  } else if tool.contains('.') {
    format!(
      "Unknown tool \"{tool}\". Tool names use underscores, e.g. \"{}\"; use tools/list to see the available tools.",
      tool.replace('.', "_")
    )
  } else {
    format!("Unknown tool \"{tool}\". Use tools/list to see the available tools.")
  }
}

/// Checks the arguments of a native tool as far as that is possible without touching the disk or the
/// editor (used by `batch { validateOnly }`). Tools that are not native pass.
pub fn check_native(tool: &str, args: &Value) -> Result<(), String> {
  match tool {
    "file_save" => SaveArgs::parse(args).map(drop),
    "file_open" => OpenArgs::parse(args).map(drop),
    "file_export" => ExportArgs::parse(args).map(drop),
    "file_import" => ImportArgs::parse(args).map(drop),
    "scene_place_model" => PlaceArgs::parse(args).map(drop),
    "material_import" => MaterialImportArgs::parse(args).map(drop),
    "render_image" => RenderArgs::parse(args).map(drop),
    _ if workspace_tools::is_workspace_tool(tool) => workspace_tools::check(tool, args),
    _ => Ok(()),
  }
}

/// Removes and returns `(base64, mimeType)` if `value` is an object with a well-formed `image` field.
pub fn take_image(value: &mut Value) -> Option<Image> {
  let object = value.as_object_mut()?;
  let image = object.get("image")?;
  let base64 = image.get("base64")?.as_str()?.to_string();
  let mime_type = image.get("mimeType")?.as_str()?.to_string();
  object.remove("image");
  Some((base64, mime_type))
}

/// Id, name and object count of an open document, from `document.list`.
pub struct DocumentInfo {
  pub id: Value,
  pub name: Value,
  pub object_count: Value,
}

/// Looks up an open document: the one with `id`, or the active one without.
pub async fn document_info<F: Frontend>(frontend: &F, id: Option<&str>) -> Option<DocumentInfo> {
  let list = frontend.call("document.list", json!({}), CALL_TIMEOUT).await.ok()?;
  let document = list.get("documents")?.as_array()?.iter().find(|document| match id {
    Some(id) => document.get("id").and_then(Value::as_str) == Some(id),
    None => document.get("active").and_then(Value::as_bool) == Some(true),
  })?;
  let field = |key: &str| document.get(key).cloned().unwrap_or(Value::Null);
  Some(DocumentInfo { id: field("id"), name: field("name"), object_count: field("objectCount") })
}

/// Shortens untrusted text for an error message.
pub fn short(text: &str) -> String {
  const MAX: usize = 80;
  if text.chars().count() <= MAX {
    text.to_string()
  } else {
    format!("{}...", text.chars().take(MAX).collect::<String>())
  }
}

// ---- argument checks -------------------------------------------------------------------------

fn object<'a>(args: &'a Value, tool: &str, allowed: &[&str]) -> Result<&'a Map<String, Value>, String> {
  let Some(map) = args.as_object() else {
    return Err(format!("The arguments of {tool} must be an object"));
  };
  match map.keys().find(|key| !allowed.contains(&key.as_str())) {
    Some(key) => Err(format!("Unknown parameter \"{}\" for {tool}. Parameters: {}.", short(key), allowed.join(", "))),
    None => Ok(map),
  }
}

/// An optional string parameter: absent or null is None; anything but a non-empty string is an error.
fn opt_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, String> {
  match map.get(key) {
    None | Some(Value::Null) => Ok(None),
    Some(Value::String(text)) if !text.trim().is_empty() => Ok(Some(text.trim())),
    Some(_) => Err(format!("\"{key}\" must be a non-empty string")),
  }
}

fn req_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
  opt_str(map, key)?.ok_or_else(|| format!("\"{key}\" is required"))
}

fn opt_bool(map: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
  match map.get(key) {
    None | Some(Value::Null) => Ok(None),
    Some(Value::Bool(flag)) => Ok(Some(*flag)),
    Some(_) => Err(format!("\"{key}\" must be true or false")),
  }
}

/// An optional list of non-empty strings: absent or null is None.
fn opt_str_list(map: &Map<String, Value>, key: &str) -> Result<Option<Vec<String>>, String> {
  match map.get(key) {
    None | Some(Value::Null) => Ok(None),
    Some(Value::Array(items)) if items.is_empty() => Err(format!("\"{key}\" must be a list of non-empty strings (at least one)")),
    Some(Value::Array(items)) => items
      .iter()
      .map(|item| match item {
        Value::String(text) if !text.trim().is_empty() => Ok(text.trim().to_string()),
        _ => Err(format!("\"{key}\" must be a list of non-empty strings")),
      })
      .collect::<Result<Vec<_>, _>>()
      .map(Some),
    Some(_) => Err(format!("\"{key}\" must be a list of non-empty strings")),
  }
}

fn is_vec3(value: &Value) -> bool {
  value.as_array().is_some_and(|items| items.len() == 3 && items.iter().all(Value::is_number))
}

fn require_absolute(path: &str) -> Result<(), String> {
  if Path::new(path).is_absolute() {
    Ok(())
  } else {
    let extension = Some(files::extension(path)).filter(|e| !e.is_empty()).unwrap_or_else(|| "tessel".into());
    Err(format!(
      "\"{}\" is not an absolute path. Pass a full path such as C:\\Models\\chair.{}.",
      short(path),
      short(&extension)
    ))
  }
}

fn require_tessel(path: &str) -> Result<(), String> {
  require_absolute(path)?;
  if files::extension(path) == "tessel" {
    Ok(())
  } else {
    Err(format!("\"{path}\" is not a Tessel project file: the path must end in .tessel"))
  }
}

fn file_stem(path: &str) -> String {
  Path::new(path)
    .file_stem()
    .map(|s| s.to_string_lossy().into_owned())
    .unwrap_or_default()
}

fn file_name(path: &str) -> String {
  Path::new(path)
    .file_name()
    .map(|s| s.to_string_lossy().into_owned())
    .unwrap_or_default()
}

fn field<'a>(value: &'a Value, key: &str, command: &str) -> Result<&'a str, String> {
  value
    .get(key)
    .and_then(Value::as_str)
    .ok_or_else(|| format!("The editor returned no \"{key}\" from {command}"))
}

/// Adds the optional `documentId` to the params of a forwarded command.
fn with_document(mut params: Value, document_id: Option<&str>) -> Value {
  if let (Some(id), Some(map)) = (document_id, params.as_object_mut()) {
    map.insert("documentId".into(), json!(id));
  }
  params
}

/// `base` plus every field of `extra` (an object the editor returned); `base` wins on a clash.
fn merged(mut base: Value, extra: &Value) -> Value {
  if let (Some(base), Some(extra)) = (base.as_object_mut(), extra.as_object()) {
    for (key, value) in extra {
      base.entry(key.clone()).or_insert_with(|| value.clone());
    }
  }
  base
}

struct SaveArgs<'a> {
  path: Option<&'a str>,
  /// Write although the file changed on disk since the document last read or wrote it.
  overwrite: bool,
  document_id: Option<&'a str>,
}

impl<'a> SaveArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    let map = object(args, "file_save", &["path", "overwrite", "documentId"])?;
    let path = opt_str(map, "path")?;
    // Validate an explicit path before bothering the frontend.
    if let Some(path) = path {
      require_tessel(path)?;
    }
    Ok(Self { path, overwrite: opt_bool(map, "overwrite")?.unwrap_or(false), document_id: opt_str(map, "documentId")? })
  }
}

struct OpenArgs<'a> {
  path: &'a str,
  /// Whether the visible tab switches to the opened document; None leaves that to the editor (it does).
  activate: Option<bool>,
  /// Lock the document for the agent (document.lock).
  locked: Option<bool>,
  document_id: Option<&'a str>,
}

impl<'a> OpenArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    let map = object(args, "file_open", &["path", "activate", "locked", "documentId"])?;
    let path = req_str(map, "path")?;
    if matches!(files::extension(path).as_str(), "json" | "bbmodel") {
      require_absolute(path)?;
    } else {
      require_tessel(path)?;
    }
    Ok(Self {
      path,
      activate: opt_bool(map, "activate")?,
      locked: opt_bool(map, "locked")?,
      document_id: opt_str(map, "documentId")?,
    })
  }
}

struct ExportArgs<'a> {
  path: &'a str,
  format: String,
  selection_only: bool,
  animations: Option<bool>,
  clips: Option<Vec<String>>,
  document_id: Option<&'a str>,
}

impl<'a> ExportArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    let map = object(args, "file_export", &["path", "selectionOnly", "animations", "clips", "documentId"])?;
    let path = req_str(map, "path")?;
    require_absolute(path)?;
    let format = files::extension(path);
    if format.is_empty() {
      return Err(format!("\"{path}\" has no file extension. Supported export formats: {EXPORT_FORMATS}."));
    }
    if !files::EXPORT_EXTENSIONS.contains(&format.as_str()) {
      return Err(format!("Cannot export to .{format}. Supported export formats: {EXPORT_FORMATS}."));
    }
    if let Some(model) = files::factory_model_name(path) {
      return Err(format!(
        "Cannot export to \"{path}\": .factory.json files hold the machine data of factory models, which Tessel no longer supports and does not overwrite. Export to \"{model}\" instead."
      ));
    }
    Ok(Self {
      path,
      format,
      selection_only: opt_bool(map, "selectionOnly")?.unwrap_or(false),
      animations: opt_bool(map, "animations")?,
      clips: opt_str_list(map, "clips")?,
      document_id: opt_str(map, "documentId")?,
    })
  }
}

/// What the nodes of a glTF file become (`importHierarchies` in src/core/types.ts).
const HIERARCHIES: [&str; 3] = ["auto", "objects", "groups"];

fn hierarchy_schema() -> Value {
  json!({
    "type": "string",
    "enum": HIERARCHIES,
    "default": "auto",
    "description": "Only for .glb and .gltf: what the nodes become. objects: objects with parents (scene_set_parent), nodes without a mesh as empties. groups: parent nodes as groups. auto (default): objects if Tessel wrote the file with parents or empties, or if it has skins or animations, else groups. With objects and auto, skins become armatures with bones and weights; with groups they are left out. Cameras and lights are left out. Minecraft documents always use groups."
  })
}

fn opt_hierarchy(map: &Map<String, Value>) -> Result<Option<&str>, String> {
  match map.get("hierarchy") {
    None | Some(Value::Null) => Ok(None),
    Some(Value::String(value)) if HIERARCHIES.contains(&value.as_str()) => Ok(Some(value)),
    Some(_) => Err("\"hierarchy\" must be \"auto\", \"objects\" or \"groups\"".into()),
  }
}

struct ImportArgs<'a> {
  path: &'a str,
  format: String,
  is_image: bool,
  hierarchy: Option<&'a str>,
  document_id: Option<&'a str>,
}

impl<'a> ImportArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    let map = object(args, "file_import", &["path", "hierarchy", "documentId"])?;
    let path = req_str(map, "path")?;
    require_absolute(path)?;
    let format = files::extension(path);
    let is_image = files::IMAGE_EXTENSIONS.contains(&format.as_str());
    if format.is_empty() {
      return Err(format!("\"{path}\" has no file extension. Supported import formats: {IMPORT_FORMATS}."));
    }
    if !is_image && !files::IMPORT_EXTENSIONS.contains(&format.as_str()) {
      let hint = if format == "tessel" {
        " Use file_open to open a .tessel project in a new tab, or scene_place_model to add its content to this document."
      } else {
        ""
      };
      return Err(format!("Cannot import .{format} files. Supported import formats: {IMPORT_FORMATS}.{hint}"));
    }
    Ok(Self { path, format, is_image, hierarchy: opt_hierarchy(map)?, document_id: opt_str(map, "documentId")? })
  }
}

struct PlaceArgs<'a> {
  path: &'a str,
  format: String,
  /// Placement params as `import.file` takes them (without the file itself).
  placement: Map<String, Value>,
  document_id: Option<&'a str>,
}

impl<'a> PlaceArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    const KEYS: [&str; 9] =
      ["path", "position", "rotation", "scale", "groupId", "name", "reuseMaterials", "hierarchy", "documentId"];
    let map = object(args, "scene_place_model", &KEYS)?;
    let path = req_str(map, "path")?;
    require_absolute(path)?;
    let format = files::extension(path);
    if format.is_empty() {
      return Err(format!("\"{path}\" has no file extension. scene_place_model reads {PLACE_FORMATS}."));
    }
    if format != "tessel" && !files::IMPORT_EXTENSIONS.contains(&format.as_str()) {
      let hint = if files::IMAGE_EXTENSIONS.contains(&format.as_str()) {
        " Use file_import to add an image as a texture."
      } else {
        ""
      };
      return Err(format!("Cannot place .{format} files. scene_place_model reads {PLACE_FORMATS}.{hint}"));
    }

    let mut placement = Map::new();
    for key in ["position", "rotation"] {
      match map.get(key) {
        None | Some(Value::Null) => {}
        Some(value) if is_vec3(value) => {
          placement.insert(key.into(), value.clone());
        }
        Some(_) => return Err(format!("\"{key}\" must be an array of three numbers [x, y, z]")),
      }
    }
    match map.get("scale") {
      None | Some(Value::Null) => {}
      Some(value) if value.is_number() || is_vec3(value) => {
        placement.insert("scale".into(), value.clone());
      }
      Some(_) => return Err("\"scale\" must be a number or an array of three numbers [x, y, z]".into()),
    }
    match map.get("groupId") {
      None => {}
      Some(Value::Null) => {
        placement.insert("groupId".into(), Value::Null);
      }
      Some(Value::String(group)) if !group.is_empty() => {
        placement.insert("groupId".into(), json!(group));
      }
      Some(_) => return Err("\"groupId\" must be a group id or name, or null for the top level".into()),
    }
    let name = match opt_str(map, "name")? {
      Some(name) => name.to_string(),
      None => Some(file_stem(path).trim().to_string())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "Model".into()),
    };
    placement.insert("groupName".into(), json!(name));
    if let Some(reuse) = opt_bool(map, "reuseMaterials")? {
      placement.insert("reuseMaterials".into(), json!(reuse));
    }
    if let Some(hierarchy) = opt_hierarchy(map)? {
      placement.insert("hierarchy".into(), json!(hierarchy));
    }
    Ok(Self { path, format, placement, document_id: opt_str(map, "documentId")? })
  }
}

struct MaterialImportArgs<'a> {
  path: &'a str,
  names: Option<&'a Value>,
  document_id: Option<&'a str>,
}

impl<'a> MaterialImportArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    let map = object(args, "material_import", &["path", "names", "documentId"])?;
    let path = req_str(map, "path")?;
    require_tessel(path)?;
    let names = match map.get("names") {
      None | Some(Value::Null) => None,
      Some(names) => {
        let valid = names
          .as_array()
          .is_some_and(|items| items.iter().all(|name| name.as_str().is_some_and(|name| !name.is_empty())));
        if !valid {
          return Err("\"names\" must be an array of material names".into());
        }
        Some(names)
      }
    };
    Ok(Self { path, names, document_id: opt_str(map, "documentId")? })
  }
}

// ---- the tools -------------------------------------------------------------------------------

pub(crate) async fn file_save<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let args = SaveArgs::parse(args)?;
  // Saved files use the compact encoding (meshes as base64 typed arrays; large files gzip-compressed below).
  let target = match args.document_id {
    Some(id) => json!({ "id": id, "compact": true }),
    None => json!({ "compact": true }),
  };
  let doc = frontend.call("document.serialize", target, CALL_TIMEOUT).await?;
  let path = match args.path.or_else(|| doc.get("filePath").and_then(Value::as_str)) {
    Some(path) => path.to_string(),
    None => {
      return Err(
        "This document has never been saved, so a path is required: pass an absolute path ending in .tessel.".into(),
      );
    }
  };
  require_tessel(&path)?;

  let json = field(&doc, "json", "document.serialize")?;
  let bytes = files::encode_project(json);
  let id = doc.get("id").and_then(Value::as_str).or(args.document_id);
  before_write(frontend, &path).await?;
  if !args.overwrite {
    before_save(frontend, &path, id).await?;
  }
  files::write_bytes(&path, &bytes).await?;

  let replaced = files_replaced(frontend, &path, id).await;
  let name = file_stem(&path);
  let mut mark = Map::new();
  if let Some(id) = id {
    mark.insert("id".into(), json!(id));
  }
  mark.insert("filePath".into(), json!(path));
  mark.insert("name".into(), json!(name));
  // Which state was written: what changed in the meantime stays unsaved.
  if let Some(revision) = doc.get("revision") {
    mark.insert("revision".into(), revision.clone());
  }
  let marked = frontend.call("document.mark_saved", Value::Object(mark), CALL_TIMEOUT).await?;

  let mut result = json!({ "saved": true, "path": path, "name": name, "bytes": bytes.len() });
  // What the editor says about the save: still unsaved changes, texture library files.
  for key in ["unsavedChanges", "unsavedTextures", "library"] {
    if let Some(value) = marked.get(key) {
      result[key] = value.clone();
    }
  }
  if bytes.len() != json.len() {
    // Written gzip-compressed: say how large the JSON was.
    result["uncompressedBytes"] = json!(json.len());
  }
  if let Some(id) = id {
    result["id"] = json!(id);
  }
  // The document takes the name of its file; say so when that changed it.
  if let Some(previous) = doc.get("name").and_then(Value::as_str).filter(|previous| *previous != name) {
    result["renamedFrom"] = json!(previous);
  }
  if let Some(info) = document_info(frontend, id).await {
    result["objectCount"] = info.object_count;
  }
  add_replaced(&mut result, replaced);
  // The editor notes the time of the file it now holds; if that fails, the next save may be refused for nothing.
  let mut noted = json!({ "path": path });
  if let Some(id) = id {
    noted["id"] = json!(id);
  }
  if let Err(e) = frontend.call("files.saved", noted, CALL_TIMEOUT).await {
    let reason = if e.contains(NO_ANSWER) { EDITOR_BUSY.to_string() } else { e };
    let note = format!(
      "The editor could not note the time of the written file ({reason}); the next file_save of this document may be refused as changed on disk. Pass overwrite: true then."
    );
    result["warning"] = match result["warning"].as_str() {
      Some(warning) => json!(format!("{warning} {note}")),
      None => json!(note),
    };
  }
  Ok(result)
}

const EDITOR_BUSY: &str = "the editor did not respond in time. Try again in a moment.";

/// Refused by the editor while a pull or branch switch is rewriting the project `path` is in.
async fn before_write<F: Frontend>(frontend: &F, path: &str) -> Result<(), String> {
  let reply = frontend.call("projects.before_write", json!({ "paths": [path] }), CALL_TIMEOUT).await;
  reply.map(drop).map_err(|e| if e.contains(NO_ANSWER) { format!("Nothing was written: {EDITOR_BUSY}") } else { e })
}

/// Refused by the editor if the document's own file `path` was changed on disk since the document read or wrote it.
async fn before_save<F: Frontend>(frontend: &F, path: &str, document: Option<&str>) -> Result<(), String> {
  let mut params = json!({ "path": path });
  if let Some(id) = document {
    params["id"] = json!(id);
  }
  let reply = frontend.call("files.before_save", params, CALL_TIMEOUT).await;
  reply.map(drop).map_err(|e| if e.contains(NO_ANSWER) { format!("Nothing was written: {EDITOR_BUSY}") } else { e })
}

/// Tells the editor that `path` was just written: other open tabs of that file are detached from it, as
/// after a save in the Projects panel. `writer` is the document that was written (None: the active one).
async fn files_replaced<F: Frontend>(frontend: &F, path: &str, writer: Option<&str>) -> Result<Value, String> {
  let mut params = json!({ "paths": [path] });
  if let Some(writer) = writer {
    params["writerId"] = json!(writer);
  }
  frontend.call("projects.files_replaced", params, CALL_TIMEOUT).await
}

/// Puts the documents `files_replaced` detached into a tool result. The file is written in any case, so a
/// failure is a warning and not an error.
fn add_replaced(result: &mut Value, replaced: Result<Value, String>) {
  match replaced {
    Ok(mut reply) => {
      if reply["detached"].as_array().is_some_and(|detached| !detached.is_empty()) {
        result["detached"] = reply["detached"].take();
      }
    }
    Err(e) => {
      let reason = if e.contains(NO_ANSWER) { EDITOR_BUSY.to_string() } else { e };
      result["warning"] = json!(format!("The file was written, but open tabs of it could not be checked: {reason}"));
    }
  }
}

pub(crate) async fn file_open<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let args = OpenArgs::parse(args)?;
  let path = args.path;
  if files::extension(path) == "json" {
    // A Minecraft Java model: a new Minecraft document, with the texture images that can be found.
    let read = files::read_java_model(path).await?;
    let stem = file_stem(path);
    // sourcePath finds parent models.
    let mut params = json!({ "json": read["json"], "images": read["images"], "name": stem, "fileName": stem, "sourcePath": path });
    if let Some(activate) = args.activate {
      params["activate"] = json!(activate);
    }
    let opened = frontend.call("document.import_java", with_document(params, args.document_id), FILE_TIMEOUT).await?;
    return finish_open(frontend, path, args.locked, opened).await;
  }
  if files::extension(path) == "bbmodel" {
    // A Blockbench project: a Minecraft Java document (Java Block/Item projects) or a free document.
    let read = crate::model_files::read_bbmodel(path).await?;
    let mut params = json!({ "text": read["text"], "images": read["images"], "name": file_stem(path) });
    if let Some(activate) = args.activate {
      params["activate"] = json!(activate);
    }
    let opened = frontend.call("document.import_bbmodel", with_document(params, args.document_id), FILE_TIMEOUT).await?;
    return finish_open(frontend, path, args.locked, opened).await;
  }
  let json = files::read_text(path).await?;
  // The editor shows the tab of this file if it is open already, and loads the text otherwise.
  let mut params = json!({ "json": json, "path": path, "name": file_stem(path) });
  if let Some(activate) = args.activate {
    params["activate"] = json!(activate);
  }
  let opened = frontend.call("files.open_project", params, CALL_TIMEOUT).await?;
  finish_open(frontend, path, args.locked, opened).await
}

/// The answer of file_open; with `locked: true` the opened document is locked for the agent first.
async fn finish_open<F: Frontend>(frontend: &F, path: &str, locked: Option<bool>, opened: Value) -> Result<Value, String> {
  // A project that was open already is shown, not loaded again: nothing was opened.
  let activated = opened.get("activated").and_then(Value::as_bool) == Some(true);
  let mut result = merged(json!({ "opened": !activated, "path": path }), &opened);
  if locked == Some(true) && activated {
    // The tab was somebody's before: it is not locked for the agent behind the user's back.
    result["lockSkipped"] = json!(true);
  } else if locked == Some(true)
    && let Some(id) = opened.get("id").and_then(Value::as_str)
  {
    frontend.call("document.lock", json!({ "id": id, "locked": true }), CALL_TIMEOUT).await?;
    result["locked"] = json!(true);
  }
  Ok(result)
}

async fn file_export<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let ExportArgs { path, format, selection_only, animations, clips, document_id } = ExportArgs::parse(args)?;

  // A Minecraft model may be open as a document. Which one is exported is fixed now: the visible tab may change.
  let active = match document_id {
    None if format == "json" => document_info(frontend, None).await.and_then(|info| info.id.as_str().map(str::to_string)),
    _ => None,
  };
  let document_id = document_id.or(active.as_deref());
  let mut params = json!({ "format": format, "selectionOnly": selection_only, "name": file_stem(path) });
  if let Some(animations) = animations {
    params["animations"] = json!(animations);
  }
  if let Some(clips) = clips {
    params["clips"] = json!(clips);
  }
  let exported = frontend.call("export.file", with_document(params, document_id), FILE_TIMEOUT).await?;
  if format == "json" {
    before_write(frontend, path).await?;
  }

  let mut written = vec![path.to_string()];
  let bytes = if format == "obj" {
    let text = field(&exported, "text", "export.file")?;
    let side_files: Vec<files::SideFile> = match exported.get("files") {
      Some(list) => serde_json::from_value(list.clone())
        .map_err(|e| format!("The editor returned invalid side files from export.file: {e}"))?,
      None => Vec::new(),
    };
    let names = files::write_obj_bundle(
      path,
      text,
      field(&exported, "mtlName", "export.file")?,
      field(&exported, "mtl", "export.file")?,
      &side_files,
    )
    .await?;
    // The side files are next to the .obj; report every file with its full path.
    let folder = Path::new(path).parent().unwrap_or(Path::new(""));
    written.extend(names.iter().skip(1).map(|name| folder.join(name).to_string_lossy().into_owned()));
    text.len()
  } else if let Some(text) = exported.get("text").and_then(Value::as_str) {
    files::write_bytes(path, text.as_bytes()).await?;
    text.len()
  } else {
    let bytes = files::decode_base64(field(&exported, "base64", "export.file")?)?;
    files::write_bytes(path, &bytes).await?;
    bytes.len()
  };

  let mut result = json!({
    "exported": true,
    "path": path,
    "format": format,
    "bytes": bytes,
    "files": written,
    "selectionOnly": selection_only
  });
  // What the file could not hold (e.g. an animation in a format that has none).
  if let Some(warnings) = exported.get("warnings").filter(|list| list.as_array().is_some_and(|items| !items.is_empty())) {
    result["warnings"] = warnings.clone();
  }
  if format == "json" {
    add_replaced(&mut result, files_replaced(frontend, path, document_id).await);
  }
  Ok(result)
}

async fn file_import<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let ImportArgs { path, format, is_image, hierarchy, document_id } = ImportArgs::parse(args)?;
  let bytes = files::read_bytes_limited(path).await?;
  if bytes.is_empty() {
    return Err(format!("\"{path}\" is empty"));
  }

  let imported = if is_image {
    let (mime_type, width, height) = files::image_info(&bytes)
      .ok_or_else(|| format!("\"{path}\" is not a PNG, JPEG or WebP image (its content does not match)"))?;
    let params = json!({
      "name": file_name(path),
      "mimeType": mime_type,
      "data": files::encode_base64(&bytes),
      "width": width,
      "height": height
    });
    let texture = frontend.call("texture.add", with_document(params, document_id), FILE_TIMEOUT).await?;
    json!({ "texture": texture, "width": width, "height": height })
  } else {
    let mut params = json!({ "format": format, "name": file_name(path), "base64": files::encode_base64(&bytes) });
    if let Some(hierarchy) = hierarchy {
      params["hierarchy"] = json!(hierarchy);
    }
    frontend.call("import.file", with_document(params, document_id), FILE_TIMEOUT).await?
  };

  Ok(merged(json!({ "imported": true, "path": path, "format": format, "bytes": bytes.len() }), &imported))
}

async fn scene_place_model<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let PlaceArgs { path, format, placement, document_id } = PlaceArgs::parse(args)?;
  let bytes = files::read_bytes_limited(path).await?;
  if bytes.is_empty() {
    return Err(format!("\"{path}\" is empty"));
  }

  let mut params = placement;
  params.insert("format".into(), json!(format));
  params.insert("name".into(), json!(file_name(path)));
  if format == "tessel" {
    let text =
      files::decode_text(&bytes).map_err(|problem| format!("\"{path}\" is not a Tessel project file: {problem}"))?;
    params.insert("text".into(), json!(text));
  } else {
    params.insert("base64".into(), json!(files::encode_base64(&bytes)));
  }
  let placed = frontend
    .call("import.file", with_document(Value::Object(params), document_id), FILE_TIMEOUT)
    .await?;

  let mut result = json!({ "placed": true, "path": path, "format": format, "bytes": bytes.len() });
  // The new group is what was placed, so its id is the id of this result ("$label" in a batch).
  if let Some(group) = placed.get("groupId").filter(|group| group.is_string()) {
    result["id"] = group.clone();
  }
  Ok(merged(result, &placed))
}

async fn material_import<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let MaterialImportArgs { path, names, document_id } = MaterialImportArgs::parse(args)?;
  let bytes = files::read_bytes_limited(path).await?;
  let json =
    files::decode_text(&bytes).map_err(|problem| format!("\"{path}\" is not a Tessel project file: {problem}"))?;
  if json.trim().is_empty() {
    return Err(format!("\"{path}\" is empty"));
  }

  let mut params = json!({ "json": json });
  if let Some(names) = names {
    params["names"] = names.clone();
  }
  let imported = frontend.call("material.import", with_document(params, document_id), FILE_TIMEOUT).await?;

  let mut result = json!({ "imported": true, "path": path });
  if let Some([only]) = imported.get("materials").and_then(Value::as_array).map(Vec::as_slice)
    && let Some(id) = only.get("id").filter(|id| id.is_string())
  {
    result["id"] = id.clone();
  }
  Ok(merged(result, &imported))
}

const STUDIO_PRESETS: [&str; 3] = ["draft", "standard", "high"];
const RENDER_PARAMS: [&str; 24] = [
  "path", "returnImage", "width", "height", "samples", "maxSeconds", "view", "camera", "fit", "hideIds", "focusOn",
  "format", "environment", "sun", "background", "ground", "depthOfField", "output", "documentId",
  "frame", "useAnimationCamera", "quality", "preset", "studio",
];
/// Longest sampling time `render.image` accepts, in seconds.
const RENDER_MAX_SECONDS: f64 = 600.0;
/// Time a render may take on top of its sampling budget: preparing the scene, compiling the renderer
/// the first time, waiting for a render that is already running, encoding the image.
const RENDER_MARGIN: Duration = Duration::from_secs(240);
/// Above this much base64, an image that was written to a file is not also returned inline.
const RENDER_INLINE_LIMIT: usize = 4 * 1024 * 1024;

/// How long to wait for a render with the given sampling budget (None: the one of the document, at most the maximum).
pub fn render_timeout(max_seconds: Option<f64>) -> Duration {
  Duration::from_secs_f64(max_seconds.unwrap_or(RENDER_MAX_SECONDS).clamp(1.0, RENDER_MAX_SECONDS)) + RENDER_MARGIN
}

struct RenderArgs<'a> {
  path: Option<&'a str>,
  return_image: Option<bool>,
  /// The arguments for `render.image`: everything but `path` and `returnImage`, with `format` set from the path.
  params: Value,
  timeout: Duration,
}

impl<'a> RenderArgs<'a> {
  fn parse(args: &'a Value) -> Result<Self, String> {
    let map = object(args, "render_image", &RENDER_PARAMS)?;
    let path = opt_str(map, "path")?;
    let format = opt_str(map, "format")?;
    if let Some(format) = format
      && !["png", "jpeg", "webp"].contains(&format)
    {
      return Err(format!("\"format\" must be png, jpeg or webp, not \"{}\"", short(format)));
    }
    let quality = opt_str(map, "quality")?.unwrap_or("render");
    if !["render", "studio"].contains(&quality) {
      return Err(format!("\"quality\" must be render or studio, not \"{}\"", short(quality)));
    }
    if let Some(preset) = opt_str(map, "preset")? {
      if quality != "studio" {
        return Err("\"preset\" belongs to quality \"studio\".".into());
      }
      if !STUDIO_PRESETS.contains(&preset) {
        return Err(format!("\"preset\" must be draft, standard or high, not \"{}\"", short(preset)));
      }
    }
    let return_image = opt_bool(map, "returnImage")?;
    if path.is_none() && return_image == Some(false) {
      return Err("returnImage: false without a path would throw the picture away: give a path to write it to.".into());
    }
    let mut params = map.clone();
    params.remove("path");
    params.remove("returnImage");
    if let Some(path) = path {
      require_absolute(path)?;
      let extension = files::extension(path);
      if !files::IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Err(if extension.is_empty() {
          format!("\"{path}\" has no file extension. A rendered image is written as .png, .jpg, .jpeg or .webp.")
        } else {
          format!("Cannot write a rendered image as .{extension}. Use .png, .jpg, .jpeg or .webp.")
        });
      }
      let from_path = if extension == "jpg" { "jpeg" } else { extension.as_str() };
      if let Some(format) = format
        && format != from_path
      {
        return Err(format!("\"format\" is {format} but the path ends in .{extension}: leave format out or make them agree."));
      }
      params.insert("format".into(), json!(from_path));
    }
    let max_seconds = match map.get("maxSeconds") {
      None | Some(Value::Null) => None,
      Some(value) => match value.as_f64() {
        Some(seconds) if (1.0..=RENDER_MAX_SECONDS).contains(&seconds) => Some(seconds),
        _ => return Err(format!("\"maxSeconds\" must be a number from 1 to {RENDER_MAX_SECONDS}")),
      },
    };
    Ok(Self { path, return_image, params: Value::Object(params), timeout: render_timeout(max_seconds) })
  }
}

async fn render_image<F: Frontend>(frontend: &F, args: &Value) -> Result<Value, String> {
  let RenderArgs { path, return_image, params, timeout } = RenderArgs::parse(args)?;
  let mut rendered = frontend.call("render.image", params, timeout).await?;
  let mut result = json!({ "rendered": true });
  if let Some(path) = path {
    let image = rendered.get("image").ok_or("The editor returned no image from render.image")?;
    let base64 = field(image, "base64", "render.image")?;
    let bytes = files::decode_base64(base64)?;
    files::write_bytes(path, &bytes).await?;
    let inline = return_image.unwrap_or(base64.len() <= RENDER_INLINE_LIMIT);
    result["path"] = json!(path);
    result["bytes"] = json!(bytes.len());
    if !inline && let Some(map) = rendered.as_object_mut() {
      map.remove("image");
      result["image"] = json!("not returned inline (written to path); pass returnImage: true to get it anyway");
    }
  }
  Ok(merged(result, &rendered))
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
