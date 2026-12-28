# MCP Server

Built-in [Model Context Protocol](https://modelcontextprotocol.io) server for Magerie. One server per window, each on its own port (`w1`, `w2`, ... in the process; a Windows window is its own process); the `magerie` shell command reaches each by its board name through `magerie-route` (docs/design/driving-magerie.md).

## Architecture

```
Claude Code / Cursor / other MCP client
    ↕ transport (Streamable HTTP on 127.0.0.1)
MCPServer (in-process, transport-agnostic)
    ↕ MCPContext interface
App (app/useMCPServer.ts: createMCPContext over the app's live graph/pipeline/window state)
    ├── Window A (App + Document A)
    ├── Window B (App + Document B)
    └── Window C (App + Document C)
```

Server is transport-agnostic: processes `JSONRPCMessage` objects, returns responses. Transport layer (native HTTP server + `transport.ts`) handles serialization and I/O.

## Quick Start

```typescript
import { createMCPServer, MCPContext } from "./mcp"

// Implement MCPContext with real app state
const context: MCPContext = { /* ... */ }

// Create server with all tools and resources registered
const server = createMCPServer(context)

// Transport layer feeds messages in:
const response = server.handleMessage(incomingMessage)

// Server -> client notifications (subscription updates) are pushed over the
// SSE stream via the onPushSSE option, not returned from handleMessage.
```

## Tools (14 board + 17 UI)

| Tool | Description |
|------|-------------|
| `graph_action` | Batch graph mutations: add/remove nodes, connect ports, change params, move/rename/resize/duplicate nodes, turn a node's export badge on or off (`setExported`), select nodes, trigger buttons, frame the viewport (`zoomToFit`). Code writes on script nodes auto-sync directive ports, report `codeSync` |
| `read_output` | Read a node's cached output: image thumbnail, number, color, text, renderer2d visual, video summary + frame capture at `time`, a Flipbook's frames as one contact sheet (`imageArray`, portId `out-frames`). Scope below |
| `transport` | Drive the board's playback clock: play / pause / seek / step / status. Seeks re-execute the pipeline deterministically at t, park live Video Monitor sessions at the same t |
| `search_nodes` | Search the node type catalog by keyword, category, or port type. Entries list `parameters` (schema + custom-body params via `agentSurface`) and `buttons` (valid `triggerButton` keys) |
| `paint` | Brush/eraser/smudge strokes on an Image node or Flipbook frame through the REAL brush pipeline (canvas-pixel coords, per-point pressure, one undo entry per stroke, refreshed thumbnail in the result). See `magerie://docs/paint-api` and [Painting](#painting-paint) below |
| `import_images` | Import picture, video, audio, model and table files from disk onto the board (`importTool.ts`). A `.glb` becomes one Scene node holding its objects, meshes and pictures (`importModel`: the drop's worker import, and no node until the scene is in); a `.csv`, `.tsv`, `.tab` or `.xlsx` a Spreadsheet node (`importTable`). Pinned by `js/tests/mcp-import-model-table.test.tsx`. A picture becomes an Image node; a video (.mp4, .mov, .m4v, .mkv) a Video node holding the file, copied in as a paste copies it, or with `video: "link"` a Video Proxy on the file, as the drop's Link to File (`magerie import [--link]`). An item may give a video's `url` instead: downloaded and copied in, as Cmd+V of one. A call with a video answers once every video is in. A file left out (the read jail, the same for a video as for a picture; no such file; not a picture or video) makes the result an error naming it and why, and the nodes that did land, so `magerie import` exits 22 (#1342; `js/tests/mcp-import-refusals.test.tsx`, `mcp-import-video.test.tsx`) |
| `undo_redo` | Undo or redo the last graph operation |
| `export_image` | Export a node's image output to a file. `nodeId` as `picture` takes it (`nodeArg.ts`). A script's `exportImage({ width, height, rgba }, file)` sends its pixels as bytes in place of a node (`exportPixels` in `exportFormat.ts`), encoded straight by `magerie.imaging.encodeStraightRGBA8` |
| `save_document` | Save the board as a `.mage`, no dialog (the Cmd+S save). Paths below |
| `new_document` | A fresh untitled board in place. Unsaved changes refuse unless `discard` |
| `open_document` | A `.mage` from any readable folder (jailed), in place, no dialog. Unsaved changes refuse unless `discard` |
| `quit_app` | A headless instance, or a window from `magerie start --window`, quits cleanly; a person's window refuses. Unsaved changes refuse unless `save` or `discard` |
| `recover_document` | Answers Recover Document (`restore` / `dismiss`) on a headless instance; a person's window refuses: a person answers it there (#1254). A headless crash check offers only headless sessions, so the work is never a person's |
| `picture_board` | A PNG of the board itself, without the chrome: every node framed (default), `nodeIds` framed, or `viewport` (the view as it is). Framing hides the chrome, moves the view, waits two frames and puts both back, so it runs only headless; the windowed app takes `viewport` alone (`pictureBoard.ts`, native crop and shrink in `magerie.window.pictureRegion`). Longest edge at most 1024, never upscaled |
| (every reader) | `picture`, `export_image`, the mesh `export` and `read_output` first bring the node they read up to date: the board's pass run to its end inside the call (`bringUpToDate`, `createContext.ts`), so the answer is the board as it stands, in a script too. An embedded picture is decoded in that pass, and in the mesh `import` that adds one (`setBlockingAssetLoads`), so import then export works in one script. A node upstream that answers later (a video decode, a download, a retried read) refuses the call by name; `wait` is for that. Pinned by `js/tests/mcp-mesh-picture.test.tsx`. After a stroke, an agent's or a person's, that is the picture with the stroke, on the Image and what reads it, even in the pass the pen lifts (a read first finishes what an ended stroke still owes; a stroke being drawn is left alone); pinned by `js/tests/mcp-picture-after-paint.test.tsx`. Not yet in a paused replay (#1509) |
| `wait` | Returns once the board has caught up: no pipeline pass scheduled or running, no node executing, parked or due a transient-read retry, no long job (video export, render, proxy, add-on download: `magerie.power.longJobs()`), no paint call; quiet 200 ms in a row (`waitIdle.ts`). Names what it waited on and the nodes left with errors; past `timeoutSeconds` (default 120, max 1700) a tool error naming what is still busy |
| `extension_list`, `extension_check`, `extension_new`, `extension_run` | `magerie extension list \| check \| new \| run` (`extensionTools.ts`): the person's extensions over `MCPContext.extensions()`, which the App fills from its host (`extensions/agent.ts` answers; `app/ExtensionsBridge.tsx`). `list`: each one loaded or broken with the file and line, its commands, args and keys, and a default key another command holds. `check`: the folder read afresh in a throwaway runtime, registering nothing. `new`: a starter folder that loads at once. `run`: as its key runs it, answered and never carded; a shell's text args read as numbers or switches by the command's specs. A refusal is a tool error (exit 22). Pinned by `js/tests/extension-app.test.tsx` |
| `library` | `magerie library` (`libraryTool.ts`): what the brush picker and the Library offer as the app loaded them: In Document (the root's exported assets), the Magerie Library and each User Library file, each item's kind, name and file (a real path), and whether the brush picker shows it (the board's and the Magerie Library's brushes). Also asset nodes left unexported, and a User Library file the app has not loaded (it reads the folder at start). Pinned by `js/tests/mcp-library.test.tsx` |
| `logs` | The instance's recent log, oldest first: native stderr, the JS console, each tool call with its outcome and ms (`toolLog.ts`; `logs` itself is not logged), dialogs. `since` follows from a seq, `kinds` filters, `lines` caps (default 200); says how many lines the ring dropped. `magerie logs [-n N] [-f] [--kind K]`; `-f` polls twice a second from the last seq (`logsTool.ts`, `magerie.agentLog`) |
| `conform_skeleton` | A Mesh node's body put on a skeleton template (`conformTool.ts`, over `mesh/conformAgent.ts`): no map, one proposed and written to `writeMap`; `dryRun` conforms a copy; the answer is the proposal, the card, the faults by joint and the checks. The recipe: `assets/skeleton-templates/README.md`, "Conform, by an agent" |
| `export_replay` | A headless instance opened on a take (`.mgr`) writes the take's video, a frame a step (`replayTool.ts`, docs/design/record-mode.md "Headless export"); `magerie export-take` starts the instance at the take's size and calls it. A person's window refuses and points at the replay card. Pinned by `js/tests/record-export-stepped.test.tsx` |
| `picture` | `nodeId` is an id, or a label one node on the person's level has (two with it: refused with their ids; none: "No node has the id or label", not a reason about outputs or meshes; #1342). A Scene node is refused first, by picture, export_image and a sheet cell alike, as one that cannot be pictured yet, naming the Mesh nodes wired into it (`noPictureOf`, `nodeArg.ts`; pinned by `js/tests/mcp-picture-scene.test.tsx`). One lookup, `resolveNodeArg` (`nodeArg.ts`), for `picture`, `export_image` and the mesh resource's `{nodeId}` (a label there may be URL-encoded); pinned by `js/tests/mcp-picture-node-arg.test.tsx`. A lossless PNG of a node's output (read_output's resolution: image, renderer2d, video frame, image array), longest edge 1024 by default, never upscaled; inline or to `filePath`. A Mesh node: its mesh as a square of `size`, from `view` (`iso` by default, `front`, `back`, `left`, `right`, `top`, `bottom`, or a camera, whose `frame` box fits a part of the mesh, its outline as that view sees it, straight on; `uv` is its UV layout over the material's picture), drawn `oversample` times the size and averaged down (2, 4, 8 or 16: a small picture with clean edges), with `wire` (every edge as a line) and `checker` (a UV checker in the picture's place), posed at `time` of `clip` when a clip of its rig is named |
| `mesh` | Run ops on a Mesh node's 3D mesh (`primitive`, `transform`, `select`, `clear` in phase 1; docs/design/3d-mesh.md section 15). One call is one undo step in the document's log (`MCPAppRefs.meshOps`, node-graph `meshStep`); it stops at the first op the engine refuses and keeps the ones before it. Returns new ids by kind and the mesh after. Pinned by `js/tests/mcp-mesh.test.tsx` File out: `{op:"export", filePath}` writes the mesh as a `.glb` (binary glTF 2.0: positions, normals, one plain material; `MCPContext.exportMesh`, the path policy with the `glb` extension); exports come last in a call, after its edits, and are not undo steps |
| `sheet` | Read or fill a Spreadsheet node (`sheetTool.ts`): ops `write` (rows of values from a cell, typed as a person types them, formulas included), `style`, `width`, `freeze` and `clear`, as one undo step; a refused op leaves the workbook as it was and names its index. Answers every sheet as CSV. Pinned by `js/tests/sheet-mcp-tool.test.tsx` |
| `scene` | Run ops on a Scene node's scene (`sceneTool.ts`; the native op surface of `src/core/scene/SceneOps.h`, the records the Scene editor makes: set, add Effect or Light, effect, light, parent, key, play, fire, mark, renameClip, time, dump). One call is one undo step in the document's log through the editor's own path (`MCPAppRefs.sceneOps`, scene-editor `sceneOpsWithResults`), so the person's Cmd+Z takes it back; all or nothing: a refused op names its index and the native reason, and nothing changes. Returns each op's result (an added object's id) and the scene after. Pinned by `js/tests/scene-mcp-tool.test.tsx` |
| `picture_sheet` | A contact sheet: several pictures in ONE PNG (a Mesh node or a Modifier drawn as a mesh; any other node as its picture, a texture or a drawing, fitted into its square, which takes no view or look), a cell naming its node by id or label as `picture` does (`resolveNodeArg`), `cells` the rows of `{nodeId, view?, label?, oversample?, wire?, checker?, clip?, time?}` (null an empty place), square cells of `size` (default 256) `gap` apart on `background`, each drawn as `picture` draws it with its label under it (text, or a list of lines each text or `{text, colour}`; `labelAlign` `left` or `centre` for every label; a long line runs on to the next label in its row); at most 4096 px a side; inline or to `filePath`, and `cells` says where each landed. In a script: `picture.sheet({ nodes, views, labels })` (a row a node, a column a view) or `picture.sheet({ cells })`. |
| `add_picture` | A new Image node from pixels: `rgba` is the base64 of `width * height * 4` straight RGBA bytes, row 0 the top; the PNG is embedded as a dropped file is (`pngFromRGBA` in `bakeMaps.ts`, the bytes encoded straight, never premultiplied). A script's `board.addPicture` sends the same bytes as an ArrayBuffer through the script bridge instead (`rgba` filled by `callTool`, never base64). The mesh resource's `?bake` answers a Mesh node's bake maps as base64 float32s the same way (`bakeMeshMaps`); a script's `mesh.bake` gets them as one buffer beside the JSON, each map an offset and a length in it (`bakeMapsAsBytes`). Pinned by `js/tests/run-script.test.tsx` |
| `run_script` | A whole JS build script against the board (docs/design/3d-pipeline.md section 5): `source` is a function body that sees `board`, `picture`, `exportImage`, `save`, `readFile` (a file's text, inside the script's folder only: `access` in `pathPolicy.ts`, as the run asks), `listFolder` (one level of a folder under the same rule, `access`'s `"list"` mode: name order, hidden entries left out, each path the form `readFile` takes back), `pixels` (a node's picture as straight RGBA8 through the bytes channel: `pixelsRead.ts` reads an image output, a drawing or a drawn Mesh with `magerie.gpu.readStraightRGBA8`, at most 4096 a side and half a capped run's room), `writeFile` (a .json, .txt, .csv, .md, .xml, .cube, .gpl, .hex or .pal file under the export rule, the text rows of `pathPolicy.ts`'s one endings table, replacing one of that name: `access`'s `replaces: "text"`; in an extension's run a file there goes to the Trash first; a plain write, as an export's, so the file gets the folder's usual permissions), `args`, `console` and nothing else, or, with an `import` or `export` statement, an ES module that imports files of its folder (`dir`) by a relative path under the same rule (`access`), its default export the result. It runs in a JS context of its own (`magerie.script.run`); each call it makes is `graph_action`, `mesh`, `picture`, `add_picture`, `export_image` or `save_document` under its own rules, answered at once. `board.node(idOrName, { direction }?)` and `board.nodes({ type, name, direction })` find the nodes already at the level the person views (an exported proxy carries `direction` `"in"` or `"out"`, from `classifyExportedPrimitive`: an input and an output proxy may share a name, as a node's ports do) (the host's `nodes` call), so a script works on a board it did not make; a found node's `set` checks its keys as a made one's does. One undo step named "Run <name>" across the graph's scope and each mesh's (`runAsOneStepOrNone`), or none: an uncaught error puts the board and its history back and the answer names the script's line and the refused call. Limits: `timeoutSec`, `maxCalls`. The CLI's `magerie run`. Pinned by `js/tests/run-script.test.tsx` |

- **`read_output` scope:** any node on the level the user views or inside a subgraph below it (the interior table, #874). A node on a level not running returns `type: "error"` saying why (#894).
- **Headless Magerie** (docs/design/headless.md): `--headless` outside `--test` runs the app with no window (`src/platform/apple/macos/HeadlessHost.mm`, macOS). The runtime file says `kind=headless` and `name=`; `magerie.window.isHeadless()` / `quitApp()` feed `quit_app`. New and Open here are the app's own (`useDocumentNew.newDocumentNow`, `useDocumentOpen.openDocumentNow`) with the unsaved-changes gate lifted, because the context asked first. A headless app adds no recents. Pinned by `js/tests/mcp-headless-documents.test.tsx` and golden-path step 10c.
- **`save_document` paths:** `filePath` saves there; the window's document becomes that file (Save As). Omitted: current file (an untitled board needs one). Replaces an existing file only when it is this document's own.
- **Edits wait on an unanswered dialog (#710):** while the app shows Recover Document after an unclean exit, every tool marked `changesBoard` (`graph_action`, `paint`, `import_images`, `undo_redo`, `save_document`, `new_document`, `open_document`, `mesh`) refuses before it runs and names the dialog. Restore replaces the board, so an edit made behind it would be lost or mixed in. Reads and the UI group still run. Source: `MCPContext.getBlockingPrompt`, which App.tsx feeds; pinned by `js/tests/mcp-recovery-blocks-edits.test.tsx`.

**UI control group** (`uiTools.ts`):

- Registered only when the native injection surface exists: the test host, or a `./run.sh --dev-ui` / `MAGERIE_DEV_UI=1` launch of a development build.
- Never in a shipped build, which refuses the flag: CMake `MAGERIE_DEV_BUILD`, ON from run/test scripts, OFF in every release lane (agent plan item 20).
- Tools:
  - `ui_tree`: element tree with testIDs, rects, text, flags.
  - `ui_element`, `ui_click`, `ui_drag`, `ui_type`, `ui_key`.
  - `ui_click` takes an element or window point `x`, `y`, and `button: 2` for the right button: a node's, a wire's or the board's context menu (Render lives in a node's).
  - `ui_hover`: move the pointer, no button down (enter / leave, cursor styles, the brush ring).
  - `ui_cursor`: the OS cursor the window shows there (`custom WxH` for the brush ring, or a style). Read via the platform's cursor probe: real pointer need not be over the window (#912).
  - `ui_path`: one continuous press-move-release through window points (lasso loop, or a drag starting away from an element's centre).
  - `ui_wheel`: one mouse wheel turn (or trackpad scroll) at a window point, through the app's scroll path; between `ui_pointer` calls it lands mid-drag (`os: true`: between frames).
  - `ui_screenshot`: PNG path; `window: true` captures the window as the OS composites it, system frame and titlebar drawing included (macOS).
  - `ui_pixel`: RGBA; `device: true` reads a physical framebuffer pixel.
  - `ui_window_pixel`: RGBA of a device pixel of that composited window: what the framebuffer never sees, e.g. AppKit's titlebar line.
  - `ui_window_coverage`: device pixels of that window showing what is behind it outside the rounded corners; 0 = app paints all of it.
  - `ui_activity`: cumulative counts since start (timer callbacks run, rAF callbacks run, frames rendered, stale frames found) + the timers waiting to fire. Read twice over a quiet stretch: an idle board adds nothing; every timer that fires repaints the whole board (#760).
  - `ui_memory`: live allocations after a collection, `heapBytes` and `gpuBytes` (the #1276 probe). Not a footprint: freed blocks malloc keeps and the GPU's compressed textures do not move it. Read before and after a step to see what it keeps (#1279).
  - `ui_stale_check`: the stale-frame check (#760). `enable: true` reads back every rendered frame (each waits on the GPU; `false` turns it off); no argument compares the frame on screen with the scene redrawn now: `stale` (changed, nothing marked a redraw), `pending`, `baseline` false, `resident` (screen differs with nothing drawn: GPU or driver, not drawing code). Box in physical pixels.
  - `ui_drop`: drop absolute file paths on an element's centre (default the board, `node-graph`) through the platform drop entry point, then everything a real drop runs.
  - `ui_close_prompt`: the "save changes?" prompt a close of an edited document brings up (#711): whether it is up, or press `save` / `dont-save` / `cancel`; `close: true` closes the window first. The app keeps running under it on both platforms. macOS asks an untitled document with the Save panel, whose Delete is out of reach.
  - `ui_menu`: File > Save (`save`), Save As to a path (`save-as`) through the platform's own document path (macOS: NSDocument; Windows: the title bar's File menu), Open Recent (`open-recent`, path must be in recents), New Window (`new-window`, macOS only). Asynchronous: poll the board. Save As first on an untitled document.
- From a shell: `magerie ui tree`, `magerie ui click <testId>`, `magerie ui rightclick <testId>` (or `<x> <y>`), `magerie ui hover <testId>` (or `<x> <y>`), `magerie ui cursor`, `magerie ui type <testId> <text>`, `magerie ui key Enter` (a chord too: `ui key Cmd+Alt+1` is `ui key 1 cmd,alt`, the parts before the last named as modifiers, #1340; `ui key Backquote down`, later `up`, holds it, in a windowless app too), `magerie ui oskey KeyA cmd` (runs right after the call returns; `cmd` is Ctrl on Windows, `meta` the Windows key, #1067) and `magerie ui osfocus off` (the OS key path, docs/testing-api.md), `magerie ui drag <testId> <dx> <dy>`, `magerie ui path <x,y> <x,y> ...`, `magerie ui pointer <down|move|up> <x> <y> [--right] [--os]` (one event a call, so a drag has a person's timing; `--os` runs it from the OS's main queue between frames, where a person's event arrives: a ui_* event otherwise runs inside the request's frame and its layout follows at once, which hid a menu that measured itself before layout), `magerie ui screenshot [--window]`, `magerie ui pixel [--device] <x> <y>`, `magerie ui window-pixel <px> <py>`, `magerie ui window-coverage` (`mapUiArgv` maps positional args server-side).
- Agent's live loop: look (`ui tree` / `ui screenshot`), act (`ui click`), check (`ui pixel` / `ui element`). Tens of milliseconds against the running app vs a test cycle per look.
- `ui_click` hit-tests its point first: press would land on something else on top -> refuses and names it (`covered: ...` in `ui_element`), never reports a click that went elsewhere. A press stopping at the element's own container (click-through element, e.g. the Monitor gizmo's rect) is not covered.
- `ui tree` caps output at 400 lines: grep a subtree (`ui tree <testId>`), not the whole window, before concluding something is absent.
- Pinned by `js/tests/mcp-ui-cli.test.tsx`.

Removed: earlier `send_message` tool + `magerie://mailbox` resource. Why: no in-app surface ever consumed the mailbox; agent messages went nowhere. Re-add only with a real consumer (chat surface or notification UI).

### graph_action: Batch Operations

**The workhorse: an array of actions, executed in order.**

- Each action = its own undo step (a `setParams` or `moveNodes` touching several keys/nodes collapses into one).
- `addConnection` validated (port type, direction, single-input, cycles); an invalid wire fails with an error on its result row.
- `setExported { nodeIds, exported }` is the export badge on a node's title, the board's own `setNodeExported`: a brush then shows in the picker, an image or subgraph under Library, and a document saved into the user library shows them in every project. Only the types that draw the badge take it (`hasExportBadge` in `graphVerbs.ts`); the graph read's `exported` says it is on. Pinned by `js/tests/mcp-graph-verbs.test.tsx`.
- `zoomToFit` frames the viewport on given `nodeIds` (or current selection / all nodes when omitted): brings what you built into the user's view. Viewport only: no undo entry, nothing marked dirty.
- Board renders once per request, not per action (#712): native runs each agent request as one React batch (`InputDispatch::AgentRequest`, the #784 rule). Why: each action's history append would otherwise re-render the whole board synchronously, cost growing with the board. Pinned by `js/tests/mcp-graph-action-one-render.test.tsx`.
- Forward references (`$0`, `$1`): add, connect, frame in one call:

```json
{
    "actions": [
        { "action": "addNode", "type": "noise", "position": { "x": 0, "y": 0 } },
        { "action": "addNode", "type": "blur", "position": { "x": 300, "y": 0 } },
        { "action": "addConnection", "fromNode": "$0", "fromPort": "out-image", "toNode": "$1", "toPort": "in-image" },
        { "action": "setParams", "nodeId": "$1", "params": { "radius": 15 } },
        { "action": "zoomToFit", "nodeIds": ["$0", "$1"] }
    ]
}
```

### Script nodes (JavaScript / Plot)

**Agents read `magerie://docs/script-api` before writing script code.** Generated, authoritative reference (the `graph_action` tool description points there too):

- directive system: `//@input number speed 1 0 10` creates a tweakable slider wired as a port (how users tune a script without editing code); `//@output` / `//@resolution` / `//@duration`;
- canvas2d surface; `magerie.anim`.

Edit-run-inspect loop:

1. **Write code**: `setParams` with a `code` value (or `addNode` with `params: { code }`).
   - Context auto-syncs directive ports (`//@input` / `//@output`) and compile-checks the source, exactly like the in-app editor's debounced sync.
   - Result carries `codeSync = { error, inputs, outputs }`: non-null `error` = compile/directive failure (also persisted as `params._error`); `inputs`/`outputs` = rebuilt ports.
   - Connections to removed ports pruned automatically.
2. **Run**: JavaScript nodes execute manually: `triggerButton` with buttonKey `"run"` (`awaitCompletion: true` blocks until the pipeline settles). Plot and Shader nodes re-execute on param changes.
3. **Inspect**: `read_output` on the node.
   - `renderer2d` output (script draw recipe) renders offscreen at its declared `//@resolution` and requested `time` (default 0): dimensions + base64 thumbnail. No Renderer 2D node needed on the board.
   - Animated recipes are pure functions of the clock: pass `time` to capture any moment deterministically.

`syncManifest` button still available via `triggerButton`: re-sync without a code write.

### Shader nodes (SL)

**Shader node (type `sl`) runs SL, the OneJS shader language.**

- Reference: `magerie://docs/sl`, generated from the pinned `onejs-sl` package's tables by `sl/docs.ts`: lists exactly the built-ins that compile.
- Script-node loop:
  - `setParams` on `code` returns `codeSync` (uniforms and `texture2D` declarations = `inputs`; non-null `error` names the line);
  - node re-runs on every param change;
  - `read_output` on `out-image` shows the picture.
- Unwired uniform values: `inputValues` param, keyed by uniform name.

### Painting (`paint`)

**Agent strokes drive the SAME `usePainting` path pointer input drives (issue #524):** `beginPaintStroke` / `continuePaintStroke` / `endPaintStroke` on the `GraphCommandBridge`, with an explicit per-stroke `BrushSettings` override.

- Why the override: app tool state doesn't flush synchronously inside an MCP handler; the override is the deterministic path. Pointer strokes never pass it.
- **Complete when it returns.**
  - Running app: strokes draw live over frames; call resolves after the last (see [Paced painting](#paced-painting-live-drawing)).
  - Tests and headless: `endStroke` drains every queued sample in one dab batch; call is synchronous.
  - Point cap (agent plan item 22): instant call at most 2000 points, fill expansion counted (`MAX_PAINT_POINTS`, the freeze guard). Paced call counts only the agent's own points, at most 10000 (`MAX_PACED_INPUT_POINTS`): its work spreads over frames.
- **Canvas-pixel coordinates.** Context inverts the blessed contain transform (`computeContainTransform`, never-upscale cap) + node rotation + viewport, via `bridge.getPaintTarget(nodeId)`. Same helpers as the stamp plan: mapping can never drift from where dabs land.
- **Real-flow semantics.** Lasso masks, layer locks, alpha locks, upstream-driven gating, per-stroke undo: exactly as a human stroke. Fails cleanly while the user is mid-stroke (`isStroking`).
- **Feedback in the result.** Refreshed thumbnail of the painted node rides back on the tool result (canvas texture painted in place): iterate without extra `read_output` calls.
- **Tools:** brush / eraser / smudge on Image nodes.
  - #524 v1.5 added two shape-level strokes so drawing is not "coordinate golf":
    - `{ points, fill: true }`: points = a CLOSED polygon; expands to outline + scan lines through the real stroke pipeline (`paintFill.ts`; every fill = one undo entry, however many engine strokes).
    - `{ flood: { x, y }, threshold? }`: Color Drop flood fill from a canvas-pixel seed.
  - Flipbook frames are targets too (`frame: "new"` or an index, agent plan item 12).
  - Clone / heal / spot still open.

### Paced painting (live drawing)

**Why.** An agent's strokes should be SEEN being drawn: fast is fine, instant is not.

- Before: `executePaintRequest` ran every stroke's begin / continue × N / end inside one synchronous handler; `endStroke` drained the whole sample queue in one dab batch. Every stroke of a call appeared together on the first frame after it.

**Measured (2026-09-23, Mac, test harness: real `NodeGraph` + the production `GraphCommandBridge` + `createMCPContext`).**

- Setup: one call, three 60-point strokes, 420 px Image node; sent as `magerie call paint` (the real `/cli` transport handler) and as MCP `tools/call`.
- Handler ran 39-44 ms; first rendered frame after it had ALL THREE strokes on screen together; frame before showed nothing.
- So the user sees nothing for the model's thinking time plus ~40 ms, then the whole drawing in one frame.
- Prototype on branch `proto/paced-paint-measure`: the SAME bridge fed one 60-point stroke 4 points per frame; line grew across 15 frames (visible coverage 1, 2, 2, 3, ... 10 of 10 probes, a quarter second at 60 fps). The app's own stroke loop does the drawing.
- Not measured: a live app window driven over HTTP (harness runs the same handler, bridge and loop, minus the socket).

**How it works.** `MCPAppRefs.schedulePaintFrame` is the switch.

- Running app wires it (`useMCPServer` with `pacePaint`, set in `app/App.tsx`): next display frame, 100 ms timer floor so a hidden window still finishes the call.
- Test refs and `MAGERIE_HEADLESS=1` don't: every test and headless run stays instant and deterministic.
- With it, `executePaintRequest` validates everything up front as before, then `runPaced` feeds each stroke's points into `continuePaintStroke` as they fall due, frame by frame; `endPaintStroke` on the last.
- Draws nothing itself: `continueStroke` only queues a sample; `usePainting`'s own `requestAnimationFrame` loop (#488 P2a) drains the queue and grows the stroke on screen, exactly as for a pen.
- Tool returns a Promise: transport defers the HTTP response; call resolves after the last stroke with the final thumbnail.

**The rules.**

1. **Speed:** constant along the path, `DEFAULT_PAINT_SPEED` = 1200 canvas px/s; each entry of `strokes` takes at least `MIN_STROKE_SECONDS` = 0.15 s. Per-call `speed` overrides (clamped 50-20000).
2. **The call waits:** resolves after the last stroke, so thumbnail and next read are true. One paced call draws at a time; a second call meanwhile fails with "still drawing".
3. **Interactive vs tests:** paced wherever the app wires the scheduler, instant elsewhere; `pace: "instant"` opts a call out.
4. **The user wins:** three routes, one interrupt (`setAgentPaintInterrupt` on the bridge).
   - Press on the board: fires first thing in `useNodeGraphPointerHandlers`' `onPointerDown`, except a pan press (middle button, or Space + left: view gestures stop nothing since agent plan item 15).
   - Press on a node: fires from `NodeGraph`'s `handleNodeDragStart` (the node's drag hook stops propagation).
   - Both run BEFORE the press can begin its own stroke.
   - Everything else (design-tool input layer, panel slider): caught next frame by polling `magerie.window.isPointerCaptured()` (`MCPAppRefs.isUserPointerActive`; agent strokes never capture), skipped while the bridge's `isViewGestureActive()` says the held pointer is a pan or zoom.
   - Effect: stroke in flight ends where it is (lands, one undo entry), nothing more starts, result carries `interrupted: true` and `landed`.
   - A user stroke already running when the agent would begin its next stroke interrupts the same way.
   - Found live: in the running app the pointer tool is the design pointer, whose full-board input layers take a press before board or node sees it; the harness never had that tool on.
5. **`graph_action` stays instant** for now.
6. **Fills sweep** in the time tracing their OUTLINE would take (perimeter / speed), spread over the scan path, one undo entry. Why: timed on the scan path itself, a sky-sized fill took about 30 s. **Floods stay instant.**

Pinned by `js/tests/mcp-paint-paced.test.tsx`: exact frame timing on a mock bridge with an injected clock; `createMCPContext` wiring; on the real board, a stroke growing frame by frame + a real pointer-down interrupting a call.

### Transport control & video frame capture (P5)

**`transport` drives the board's playback clock**: the clock Time nodes and time-driven executors sample; the transport the titlebar play button controls.

- `play`: arm JavaScript onFrame nodes (production togglePlayback path), start the loop.
- `pause`: stop the loop; cached outputs freeze at the paused time. Every live Video Monitor session paused, parked at board time.
- `seek { time }` / `step { frames?, fps? }`: pause, then re-execute the pipeline **deterministically at t**.
  - Seek raises the playing signal for one execute so Time nodes sample `context.time` (paused, they output manual `params.value`; same pattern as the video bake), then restores the paused signal without re-executing.
  - Resolves when the pipeline settles. Monitors parked at the same t.
  - `step` advances `frames` (default 1, negative steps back) at `fps` (default 30) from current time.
- `status`: pure read.

Every action returns `{ isPlaying, time, monitors }`; `monitors` = each live Video Monitor session's own playhead. Native monitor seeks coalesce and apply on the engine tick: a reading right after a seek may briefly lag board time.

**Verifying video output:**

- `read_output` on a `video` port decodes a real frame at the requested `time` (async; transport defers the HTTP response), returns a thumbnail alongside the composition summary; `video.frameTime` = captured time.
- Frame = the **topmost video clip's source frame** at that time (timeline time mapped through `sourceIn`/`speed`). No multi-track compositing, no clip transforms.
- Intended flow: `transport seek t` (user's Monitors now show t), then `read_output` with `time: t`; the two agree.

**Determinism caveat:** onFrame-stateful JavaScript nodes accumulate state per tick, not pure functions of the clock. A seek re-runs them at the new time; can't replay their tick history.

## Resources (9 handlers, 10 URI forms)

| URI | Description | Subscribable |
|-----|-------------|-------------|
| `magerie://windows` | Which app this is (`instance`: `app`, `version`, `pid`), then all open windows with document info, viewport state, `userGraphPath` (where the user has navigated), and per-window `graphUri` / `pipelineUri` discovery pointers | Yes |
| `magerie://window/{id}/graph` | The ROOT graph: nodes, connections, params, viewport, visibility. Always the root, regardless of user navigation | Yes |
| `magerie://window/{id}/graph/{sgId}[/{sgId}...]` | A subgraph node's interior (nested chains supported). Connection ids are deterministic across reads | No |
| `magerie://window/{id}/node/{nodeId}` | One node's snapshot (params, ports, position, `graphPath`); searches the root and all subgraph interiors | No |
| `magerie://window/{id}/scene/{nodeId}[?full]` | A Scene node's live scene (`sceneTool.ts`): info (sources, placements, bounds) and the dump's text; `?full` adds every object (place, world, parent) as a row. The person's edits show at once | No |
| `magerie://window/{id}/mesh/{nodeId}[?full]` | A Mesh node's mesh: counts, bounds, content hash, selection, origin; `?full` adds every vertex, edge and face by id. A node never shown reads as its starting Cube | No |
| `magerie://window/{id}/pipeline` | Pipeline execution state and errors (the user's current level) | Yes |
| `magerie://nodes/catalog` | All available node types by category | No |
| `magerie://docs/script-api` | Script-node reference: //@input directive controls, //@output / //@resolution / //@duration, canvas2d surface, magerie.anim helpers. Read before writing script code | No |
| `magerie://docs/sl` | Shader-node (SL) reference, generated from the pinned `onejs-sl` package by `sl/docs.ts` (see [Shader nodes](#shader-nodes-sl)) | No |
| `magerie://docs/paint-api` | Paint-tool reference: canvas-pixel coordinate contract, tools + defaults, pressure dynamics, worked example, caveats. Read before the first paint call | No |
| `magerie://docs/graph-actions` | Exact per-action field shapes for `graph_action` (addNode, setParams, addConnection, renameNode, ...) plus forward-ref and batching rules | No |
| `magerie://docs/extensions` | The extensions guide (`extensionsGuide.ts`): the folder, `setup` and `commands.add`, args, limits, the folder grant, keys and slots, and Stories A and B as worked examples, which `js/tests/extension-guide.test.tsx` loads and runs as written | No |
| `magerie://docs/voice-notes` | What to do on "connect to Magerie" and "disconnect from Magerie": the magerie-voice skill's own words (`VOICE_SKILL_MD`), for an agent without the skill. Listed only where Voice Notes can run | No |

**Frame members.** In both graph resources a Frame (`vectorFrame`) node carries `members`: each path, image and text tagged into it, with id, kind, FRAME-LOCAL `bounds` / `center` (the pivot a first transform key records) and, for a path, its stored `style`. Members are board annotations, not params: here an agent finds the ids `keyframes.tracks` and `states` key by.

**Discoverability:** `{id}`-templated rows are URI templates; many MCP clients never enumerate them (call `resources/list` but not `resources/templates/list`). Three redundant paths keep the graph findable:

1. `resources/list` also emits one CONCRETE graph + pipeline resource per open window (`ResourceHandler.dynamicResources`).
2. Each window entry in `magerie://windows` carries `graphUri` / `pipelineUri`.
3. `graph_action` / `read_output` / `export_image` tool descriptions name the graph resource near the top (some clients truncate long descriptions: front-load pointers).

### Graph addressing (`graphPath`)

**Agents anchor on the ROOT board:** reads default to it wherever the user has navigated (live subgraph edits folded in).

- Why: kills the old race where MCP silently retargeted to whatever level the user was viewing.
- Subgraph interiors addressed explicitly: `graphPath` on `graph_action` (or a `/sg1/sg2` suffix on the graph resource) = chain of subgraph node ids descending from the root.
- A path, never a query: `.../graph?graphPath=<id>` (4 of 4 cold agents' first guess) matches no handler; the error names the path form with the id filled in (`ResourceHandler.hint`, agent plan item 6). Any other unmatched URI lists the URI forms that exist.
- Tool calls do the same for arguments:
  - missing required argument: names the sent key it resembles (`path` -> `filePath`, `node_id` -> `nodeId`), or lists what the tool takes (`withArgumentHint` in `server.ts`);
  - sent key the tool doesn't take that names one it does (`path` for `save_document`'s `filePath`): refused before the handler runs (`misspelledArgument`). Why: an optional argument read as absent once saved over the open file instead of where the agent asked;
  - key resembling nothing: left alone.

**Mutations route two ways:**

- Level the user is viewing (root at root, or exactly the subgraph they're inside): live action path, per-action undo steps as usual.
- STORED interior (user at root): batch applied with the same pure reducer (`applyGraphAction`) to the loaded interior, then committed up the subgraph chain (`commitSubgraph` reconciles boundary ports, prunes stale parent wires) as ONE undoable `setGraph`.
- User inside a subgraph: mutations to any other level fail loudly with the user's location.
- View/async actions (`setSelection`, `zoomToFit`, `triggerButton`, `duplicateNodes`) and `read_output` need the user's current level.

### Awaitable operations

**Buttons starting async work declare a completion contract on their `agentSurface` entry (`completion`):**

- Bakes persist a param when done (`param-change` on `lastBakeAt`).
- Video Exporter's `exportButton` and a Frame's `exportLottieButton` report into a transient result param (`exportResult` / `lottieExportResult`: `{ at, path }` or `{ at, error }`).
- Script runs settle when the pipeline returns to idle (`pipeline-idle`).
- genStatus generate buttons get `pipeline-idle` implicitly.
- `awaitCompletion: true` on a `triggerButton` action blocks the tool call until the contract fires (or `timeoutSec`, default 120, max 300); result row carries `completion` with the outcome.
- On timeout the operation keeps running: re-read the node resource later.

**Transport-level:** a tool returning a Promise makes the handler return `{ deferred: true }` to the native HTTP server; it parks the socket (bounded at 32, swept after 10 min as a leak backstop) until `magerie.mcp.completeRequest(requestId, response)` writes the real response. Everything else fully synchronous.

### Node buttons (`agentSurface`)

**Custom-body nodes (Image to Video, Frame Baker, JavaScript, ...) declare buttons and non-schema params in the definition's `agentSurface` field (`nodes/types.ts`).**

- Catalog merges these with the `parameters` schema: `search_nodes` lists every param an agent may set and every `buttons[].key` it may trigger.
- `triggerButton` validates against that same set: unknown key fails with an error, never dispatches a press nothing handles.
- `resetButton`: the one universal key; resets any library-managed node to its source params.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | MCP protocol types, MCPContext interface, snapshot types, `PaintRequest` / `PaintResult`, `GraphMutationAction` |
| `server.ts` | MCPServer class: JSON-RPC routing, subscriptions |
| `createServer.ts` | `createMCPServer(context, options)`: server with every built-in tool + resource registered |
| `tools.ts` | Tool definitions and handlers (`getAllTools`, `MAX_BATCH_ACTIONS`) |
| `importTool.ts` | `import_images`: pictures, videos, sounds, models and tables onto the board, one item at a time through `importImage` / `importVideo` / `importAudio` / `importModel` / `importTable` |
| `sheetTool.ts` | The `sheet` tool: a Spreadsheet node's cells, looks, widths and frozen rows as one undo step through `MCPAppRefs.sheetStep` (spreadsheet `commitSheetChange`), all or nothing, answered with every sheet as CSV (`sheetContext` gives MCPContext's `editSheet`) |
| `boardImports.ts` | The context's `importImage` / `importVideo` / `importAudio`: the read jail, the node a drop or paste would make, and where it lands |
| `documentTools.ts` | The document tools: `save_document`, `new_document`, `rename_board`, `working_size`, `open_document` |
| `toolResults.ts` | `jsonResult`, `errorResult`, `resolveWindowId`, `requireString`: the result shapes and window choice every tool shares, for `tools.ts` and the tools kept with their feature |
| `waitIdle.ts` | `wait`: the idle loop (`waitUntilIdle`, what counts as busy) and `waitTool` |
| `boardShort.ts` | `magerie board`'s short form (#1355): the windows, one line per node of the active graph (id, type, name, selected / hidden / error, a Subgraph's inside), what feeds each input by name (an id when the name is not unique), and where the full form is |
| `exportFormat.ts` | `exportFormatFor`: the format export_image writes, the file's extension (or a `format` that agrees with it); any other ending is refused, never written as PNG. `exportPixels`: a script's pixels written as given (.png .jpg .webp .tif), never premultiplied |
| `layerAction.ts` | graph_action `layerAction`: an Image node's layer edit by the board's own LayerAction (`GraphCommandBridge.imageLayerAction`), checked first (the layer exists, the mode, a Merge Down that would change the picture) and answered with the undo steps it made |
| `frameMembers.ts` | `frameMembersOf`: a Frame node's members in `get_graph`, frame-local boxes from the annotations (re-exported by `createContext.ts`) |
| `pictureBoard.ts` | `picture_board`: framing (`nodeBounds`), the headless-only rule and `pictureBoardTool` |
| `bakeMaps.ts` | A Mesh node's bake maps as numbers (`bakeMeshMaps`: the Bake node's kernels on the node's mesh, read back as float32s, freed before it answers) and a PNG from straight RGBA bytes (`pngFromRGBA`), for a script that paints by rule |
| `pictureSheet.ts` | `picture_sheet`: the cells drawn by `drawMesh` (pictureMesh.ts) or, for a node that is no mesh, its picture fitted into the cell (`SheetBoard`: what the sheet reads from the board, a drawing rendered and released after), laid on one texture with their labels (`renderTextToTexture`), encoded once. |
| `searchNodes.ts` | `search_nodes`: the registry filtered by words, category and port types, each node with its ports, params and buttons (`searchNodeCatalog`) |
| `pictureMesh.ts` | `picture` of a Mesh node: the named views (`MESH_VIEWS`, the view cube's angles, and `uv`, the UV layout) or a camera, `wire` and `checker` (`MeshPictureLook`), the mesh drawn by `magerie.mesh.render` and encoded as PNG; a read |
| `pixelsRead.ts` | `pixels()` for a script (design v2 section 2): a node's picture as straight RGBA8, read natively by `magerie.gpu.readStraightRGBA8` (which borrows the texture): an image output, a renderer2d drawing at its clock, or a Mesh node drawn by `drawMesh`. `size` scales down only, at most 4096 a side, and `maxBytes` (half a capped run's room) refuses with the size that fits. A read |
| `runScript.ts`, `scriptPrelude.ts` | `run_script`: the host that answers a build script's calls (the short tool list, resource reads, the nodes at the person's level, console, node placement), the limits, the error's line (`scriptFrame`), the result; and the JS text that builds the script's names inside its own context. A read of a node a JavaScript node feeds presses that node's Run first when it never ran or the script made or changed it (`codeRun.ts` `runCodeFor`), and an empty output's refusal names the node that has not run and the press that runs it (`whyEmpty`, in `picture`, `pixels` and `export_image` too). `scriptOps.ts`: `magerie.ops` / `magerie.generators`, the JavaScript node's calls (nodes/scriptapi) spelled the same, each making its node with the params it named and wiring the nodes it takes. `stats(node)` (the prelude, over `pixels`) gives a picture's numbers: cover, mean colour, alpha, value quantiles, seam. Bytes cross the bridge as bytes (design v2): the prelude's `askBytes(kind, payload, bytes?)` sends an ArrayBuffer or a view as `host`'s third argument and reads `{ json, bytes }` back, which the host answers for a `withBytes` value; each way is one native copy (`ScriptRunBindings.cpp`), counted against an extension's 64 MB cap. With `SandboxSpec.writes` (an extension's run) each write is checked at its call and staged, then made only when the run succeeds. The staging folder is the run's own, under the temp folder, held by the path policy while the run lasts (`holdStagingRoot`): a temp folder under a hidden one (an app started from an agent's shell) still stages |
| `extensionTools.ts`, `extensionsGuide.ts` | The `extension_*` tools over `MCPContext.extensions()` (the `MCPExtensions` interface: this module asks, `extensions/` answers), and the guide resource |
| `libraryTool.ts` | `library`: the Library's sources read from `mal/`, `user-library/` (`getUserLibraryDir`, the folder the singleton reads) and the root graph (`MCPContext.documentBoard()`) |
| `undoRedoTool.ts` | `undo_redo`: steps through the shared history, each named as the board has it (`undone` / `redone`, the next `undoLabel` / `redoLabel`, #1343), optionally kept to one node |
| `logsTool.ts`, `toolLog.ts` | `logs`, and each tool call recorded in the instance log with any dialog suppressed during it named in its result |
| `conformTool.ts`, `conformRequest.ts` | `conform_skeleton`, and its request read into a template, a map and a writeMap path under the path policy |
| `uiTools.ts` | UI control group (`ui_tree`, `ui_click`, ...; `getUiTools`, `mapUiArgv`), registered only when the native injection surface exists |
| `paint.ts` | Paint orchestration: validation, settings override, canvas-px to container mapping |
| `paintFill.ts` | Polygon fill synthesis for `paint` (`fill: true` strokes expand to outline + scan-line polylines) |
| `resources.ts` | Resource definitions and handlers (`getAllResourceHandlers`), incl. the four `magerie://docs/*` markdown resources |
| `sceneTool.ts` | The `scene` tool and the Scene resource: a Scene node's ops as one undo step through `MCPAppRefs.sceneOps`, and its live scene read back (`sceneContext` gives MCPContext's `editScene` and `readScene`) |
| `personAnswers.ts` | Why an agent may not answer Recover Document in a person's window (#1254), for `recover_document` and the server's refusals |
| `instructions.ts` | `boardInstructions`: what `initialize` returns as `instructions`: the Voice Notes line where it can run, then `BOARD_INSTRUCTIONS`, the orientation text (#618) |
| `voiceNotesGuide.ts` | "Connect to Magerie" without the magerie-voice skill: the orientation's first sentence and `magerie://docs/voice-notes`, both only where Voice Notes can run |
| `transport.ts` | HTTP transport: bridges the native HTTP server to MCPServer; origin / host / bearer gates, sessions, SSE, `/cli` (`handleCliRequest`), auth-helper script |
| `instance.ts` | `currentInstance` / `instanceLabel`: which app answered (name, version, pid) for `GET /` and `magerie://windows` (item 24) |
| `clientRegistration.ts` | Zero-config Claude Code self-registration + status surface + manual-config builder |
| `codexConnection.ts` | Codex's entry: Magerie's `[mcp_servers.magerie]` table in its `config.toml`, written natively (`magerie.mcp.connectCodex`, `src/core/codexconfig/`), one write at a time, + status surface |
| `pathPolicy.ts` | `access(path, mode)`: the one rule every path anyone opens, lists or writes goes through (design v2): the forbidden places (hidden, system, `~/Library`, AppData), then what the caller reaches. `asCaller(caller, fn)` names who asks: a run hands its caller to every tool it calls, so a build script opens only its own folder and an extension writes only where the person allowed, its run's staging folder aside. An agent's own tool asks as the agent |
| `paramGuard.ts` | `agentParamWrite`: setParams refusals (`readOnly` params, a hand-written Flipbook `frames` list) and the one path an agent may propose, an Image Exporter's `filePath` (the export path policy and the node's format; stored as the policy resolves it; the person's next press asks on it, #1317), shared by live and stored-interior paths (agent plan item 7). Pinned by `js/tests/mcp-refuse-what-cannot-work.test.tsx` and `mcp-export-path-proposal.test.tsx` |
| `strokesFile.ts` | `loadStrokesFile`: `paint`'s `strokesFile`, strokes read from a jailed .json (agent plan item 23) |
| `actionShape.ts` | `validateActionShape`: graph_action's per-action keys, required fields (addNode `type`), finite coordinates (addNode's optional `position`, moveNodes `positions`, duplicateNodes `offset`, #913), and "did you mean" hints for common wrong names (`nodeType` -> `type`). Runs before any handler reads a field |
| `createContext.ts` | MCPContext factory: builds context from app refs (`MCPAppRefs`) and hooks |
| `agentSession.ts` | `agentSession`: whether an agent started this Magerie (headless, or `magerie start --window`), and who made each history step, undo and redo, for `changes`: the input it answers (`inputDispatchOrigin`, reconciler), else whether an agent board call is open. A journal per log at module scope, so a server restart keeps it (docs/agent-edit-session.md). Also the agent sign's state (`agentWorking`, a 3 s tail only while a sign watches) and each side's own-steps redo list. Pinned by `js/tests/mcp-agent-edit-session.test.tsx`, `js/tests/agent-sign.test.tsx` |
| `ownSteps.ts` | Own-steps undo (docs/design/agent-sign-and-own-undo.md): `ownUndo` / `ownRedo` take back the caller's own newest step (the person's Cmd+Z, the agent's `undo_redo`), out of turn when the other's steps are on top, and refuse with a short note (`ownStepNote`) when the other built on it. `ownCan` / `ownPeek` answer the Edit menu and `undo_redo`. With no journal (no agent ever called) every one is the plain walk. Pinned by `js/tests/own-steps-undo.test.tsx` |
| `changesTool.ts` | `changes`: the board's history after a cursor, each step by person or agent with the fields it changed (old, new), the undos and redos since, each touched mesh with its parts; `wait` holds the answer until the next step |
| `graphDiff.ts` | `diffStep`: what one graph step changed, field by field, from the before and after graphs it keeps for undo (`Action.retainedGraphs`); Subgraph interiors with their graphPath |
| `graphVerbs.ts` | graph_action's eleven graph verbs, decided in ONE place (`planGraphVerb`, below). Add or change a verb here, never in a path |
| `automaticPlacement.ts` | Adds without coordinates use the node's full bounds to find a spot on the visible board, clear of the board chrome and other nodes. The app supplies live view and chrome rectangles in board coordinates. When the visible board has no room, the add can use the row to the right of existing nodes |
| `placeBeside.ts` | `import_images` with `beside` (`magerie import --beside <node>`): the new picture or video right of a node named by label or id, level with its top, clear of the rest. An agent's answer to a voice note lands beside what it answers |
| `subgraphVerbs.ts` | graph_action's `convertToSubgraph` / `exportOpenPorts` (agent plan item 13), below |
| `pictureBoard.ts` | `pictureBoard`: the `picture_board` sequence (refuse framing outside headless, hide chrome, frame, two frames, read back, restore); `nodeBounds` (also `frameNodes`) |
| `waitIdle.ts` | `waitUntilIdle`: the `wait` tool's loop over a busy probe (quiet window, timeout), and the probe's pipeline and long-job parts |
| `pipelineRefs.ts` | `createMCPPipelineRefs`: native GPU / video half of `MCPAppRefs.pipeline` (export, thumbnails, video frame capture, renderer2d readback) |

- **`graphVerbs.ts`:** `planGraphVerb` turns a verb into the board's own `NodeGraphAction`s under the board's rules (`node-graph/editRules.ts`: managed satellites, managed wires, wirable ports). Live level dispatches the plan (`createContext` `applyGraphVerb`); a stored subgraph interior folds it through the same reducer (`applyActionsToInterior`), `createContext` commits it as one undoable setGraph.
- **`subgraphVerbs.ts`:** error text shared by both levels; stored-interior twin of the bridge calls (`convertNodesToSubgraph` / `exportOpenPortsOf`, the UI's Cmd+G / Cmd+Shift+G path). To give a wrapper outputs, export open ports INSIDE it.

## Transport Layer

**Streamable HTTP transport (MCP spec 2025-11-25) over a local TCP server.**

- **Endpoint:** `POST http://127.0.0.1:7896/mcp`.
  - Every published URL uses the address, never `localhost` (`MCP_LOOPBACK_HOST`).
  - Listens on BOTH loopbacks, 127.0.0.1 and [::1], on its port. Why: macOS resolves `localhost` to ::1 first; an unowned [::1]:<port> would receive the bearer token of any client still holding a `localhost` URL (H1, docs/agent-access-research.md).
  - A port whose ::1 side is taken counts as taken.
- **Protocol:** JSON-RPC 2.0 over HTTP. Requests `POST`; notifications return `202 Accepted`; session termination via `DELETE`.
- **Session management:** each response includes an `Mcp-Session-Id` header. Sessions reset on `DELETE /mcp`.
- **Runtime file (H2):** each running Magerie process publishes `~/.magerie/run/<pid>.info`.
  - Flat `key=value`: `pid`, `app` (`Magerie`), `version`, `started`, `focused` (ms, last time one of its windows gained focus; absent until one does), `server=on|off`; when on, `port` + `url=http://127.0.0.1:<port>/mcp`; `shells=on` with no port or url while shell-only (A0, below); `bin` = the bundle's CLI dir.
  - Written natively (`src/core/runtime/AgentRuntimeFile.h`) at `0600` in a `0700` dir; removed on clean exit; pruned when its pid is dead.
  - A write a reader blocks (Windows, #857) is retried until it lands; an empty `<pid>.info.pending` beside the file says it is behind meanwhile.
  - Replaces `~/.magerie/mcp.json` as where a URL is read from. Why: that file was shared by every instance, never removed, clobbered by the last to start. `mcp.json` now keeps only the Claude Code registration memory (`registeredWith`); stale connection fields stripped on start.
  - Token: `~/.magerie/mcp-token`, one shared by every instance (item 24 kept it single: two instances side by side are the same user).
  - No MCP client auto-discovers either file: an MCP client still needs the server registered (below).
  - An agent with a shell usually needs nothing: finds the port, and `GET /` names the `magerie` command (P1; 3 of 3 on the Mac; AGENTS.txt next to Magerie.exe on Windows; measured on main outside a Terminal node on both platforms, A4 in docs/agent-review.md).

### Connecting from Claude Code (zero-config, #531)

**Two switches in Settings > Integrations:** **Agent Server** (on by default since D1) runs the server; **Register with Claude Code** (off by default, M1) writes Magerie into Claude Code's user config. Turn the second on: that's the whole setup.

1. Server already running on port 7896 (Agent Server switch is live: no restart), falling back through the next few ports if a foreign process holds it.
2. Magerie self-registers with Claude Code at **user scope**: `claude mcp remove` + `claude mcp add-json magerie --scope user ...` via a narrow native binding (`magerie.mcp.registerClaudeCode`). JS supplies only the port; CLI resolution, argv, config JSON all built natively (`src/core/os/README.md`: why no generic exec binding exists).
3. Registered config contains **no secret**.
   - Points Claude Code at `~/.magerie/mcp-auth-helper.sh` (`.cmd` on Windows) via `headersHelper`. Claude Code runs it fresh on every connection (re-runs on 401); script emits the Authorization header from the `~/.magerie/mcp-token` side-file (0600).
   - Token rotation and app restarts never invalidate the registration: once per machine (remembered in `~/.magerie/mcp.json` `registeredWith`; re-run from Settings via the Re-register button, or automatically when the port changes).
4. Turning **Register with Claude Code** off removes the entry again (#695).
   - `magerie.mcp.unregisterClaudeCode` runs `claude mcp remove magerie --scope user` (argv fixed natively, JS supplies only the callback); `registeredWith` memory cleared; Claude Code row says Removed.
   - Only the setting's on-to-off change does this; the agent server switching off leaves the entry.
   - CLI runs only when a registration is known; one Claude CLI job at a time (a remove racing a re-register on the multi-worker task queue could land in either order).
   - Pinned by `js/tests/agent-access-settings.test.tsx`.
5. The Mac app menu's **Connect Claude Code to Magerie** / **Disconnect Claude Code from Magerie** write the same setting (`js/src/app/AgentConnect.tsx`), so the menu and Settings are two doors to one switch; the card names the URL it added or says it removed it.
   - Only Magerie's own entry is touched (Codex review high 1): exactly `{type: "http", url: <loopback>/mcp, headersHelper: <this agent dir's helper>}`. Before each `claude mcp remove`, the native worker reads `~/.claude.json` again and goes on only while the entry is still that one (`StillOurs`); a person's entry, or one changed since, is named and left. A rollback that cannot put the old entry back says so, with the `claude mcp add-json` command that does.
   - **The window left** (re-review high 1): from that last read through the Claude CLI's own read-modify-write of `~/.claude.json`. The CLI removes by name, so an entry the person writes in that window (after Magerie's read, before the CLI reads) is removed with it. Closing it needs the CLI's cooperation (a compare on remove), which it does not offer.
6. A launch with `MAGERIE_MCP_PORT` (the developer override) never registers or removes: the entry is per machine, and that launch's port dies with it. The Claude Code row and the menu card say "Off for this launch: MAGERIE_MCP_PORT is set. Start Magerie without it to connect."

After toggling:

- New Claude Code sessions see the `magerie` server automatically; sessions already open need a new session (or the `/mcp` panel).
- Settings live status rows: server running state + port; Claude Code registration state (Retry button when the CLI is missing); Copy Config button for other clients (Cursor, VS Code, ...).
- That copy uses the PORTABLE static-`headers` shape carrying the token. Why: `headersHelper` is a Claude Code extension other clients ignore.

Manual fallback (no CLI, or a client without `headersHelper`): token in `~/.magerie/mcp-token`; pass `Authorization: Bearer <token>` as a static header. Without valid auth every request returns `401`.

**`GET /`** (no auth, behind origin / host gates, no secrets) answers in plain text: what the server is, which app answered (`This is the agent server of Magerie 0.1.31 (pid 4242)`; item 24), the `magerie` command by full path, the MCP header helper.

- `401` and `404` carry the same text as `help`.
- Why (P1, docs/agent-access-research.md): cold agents not told about the command found the port with `lsof` and probed `/` first.
- `~/.magerie/README` says the same where an agent hunting for the token lands.

Also serves `GET /.well-known/mcp/server-card.json` (SEP-1649 draft server card, metadata only, no auth): discovery-capable clients find the endpoint automatically as the ecosystem adopts it.

### From a Terminal node (zero setup, #618)

**The shell is the universal surface.** Every harness and every human can run a command: the `magerie` CLI is how a Terminal-node agent drives the board, no per-harness knowledge.

- Commands: `magerie board` (the windows, then each node of the active graph by id, type and name with what feeds its inputs: a few KB, `boardShort.ts`, #1355; `--full` gives the graph JSON, as a bare `{"op":"board"}` does), `magerie tools`, `magerie call <tool> '<json>'` (exit 22 on a tool error or an unknown tool), `magerie read <uri>`, `magerie resources`, `magerie ui <verb>` (the screen, when the app was launched with `--dev-ui`), `magerie help` (written for agents: what Magerie is, the read-then-act loop).
- Document verbs: `magerie new`, `open <file>`, `save [file]`, `export <node> <file>`, `picture <node> [-o file]` (relative paths made absolute from the shell's folder), `wait [--timeout S]` (exit 22 past it, naming what is busy).
- Headless (macOS): `magerie start [file] [--name N] [--viewport WxH]` launches `--headless` (agent server from port 7970 up, `MAGERIE_HEADLESS_PORT`), waits until it answers and prints `name= pid= port= url= log=`; `stop [--save|--discard]` quits it and waits for the process; `list` shows every instance; `-i <name|pid>` or `MAGERIE_INSTANCE` picks one. A bare command reaches a headless instance only when it is the only Magerie running; several headless ones with no `-i` is exit 2, listing them.
- CLI = dumb curl / Invoke-WebRequest pipe: `POST /cli` on the same server does the JSON-RPC framing (`handleCliRequest`), answers plain text. Why: jq / python not guaranteed on a user's machine.
- Same bearer + origin gates, same tools and resources as `/mcp`: one board API.
- Images described, not dumped (`picture -o` or `export_image` for pixels); `read_output`'s text leaves its base64 out (the image block carries it).
- One story everywhere (the Handbook, `magerie help`, the Terminal banner, this file): ask your agent and it finds Magerie; from a shell, `magerie help`; an MCP client connects by registering (Settings > Integrations); inside a Terminal node `magerie claude` / `magerie codex` attach it for you.

**Outside a Terminal node (D2, docs/agent-access-research.md).** No `MAGERIE_MCP_URL` in its environment: the CLI reads the running app's runtime file (`~/.magerie/run/<pid>.info`, see Runtime file above):

- skips a file whose pid is gone or now belongs to another program;
- takes the server-on instance the user touched last (later of `focused` and `started`, item 24); says on stderr which one when more than one was running;
- uses that file's `url` and `bin` (the auth helper in the running app's own bundle, so a symlink onto PATH never misleads it).
- Four distinct errors, exit 3 for the first three:
  - Magerie not running;
  - running with the Agent Server off (names the switch);
  - runtime file behind the app (a `.pending` marker beside it, #857: run it again in a moment);
  - server did not answer (exit 1).
- PowerShell launcher is the twin (`Find-Magerie`). Pinned by `js/tests/terminal-cli-discovery.test.tsx`.

**Busy, and how long a call may wait (A8, agent plan item 21).**

- A native modal dialog (save prompt on close) holds the app's main thread: server accepts a connection, then says nothing.
- Before each call both CLIs ask `GET /` with a 5 s limit; no answer = "Magerie is running but not answering ... a dialog may be open", exit 3.
- The call itself capped at 1800 s (a paced paint or an `awaitCompletion` bake legitimately runs minutes; the Windows launcher used to give up at 300 s, the POSIX one never).
- `MAGERIE_CLI_BUSY_SECONDS` / `MAGERIE_CLI_MAX_SECONDS` lower either limit.
- Non-JSON body (inline tool arguments after cmd, PowerShell or Git Bash quoting): answer names `@file` and `-`.
- Pinned by `js/tests/terminal-cli-busy.test.tsx` and `mcp-server.test.tsx`.

**Inside a Terminal node, after a port change (#694).**

- A shell's environment is fixed at spawn: one opened before the server moved port holds a dead `MAGERIE_MCP_URL`.
- Shell also carries `MAGERIE_MCP_PID` (the app's pid). CLI reads that app's runtime file first, uses its live `url` and `bin`; falls back to the environment when the file is absent or says `shells=on` (`own_app` / `Use-OwnApp`).
- Plain `server=off` = exit 3, "Agent Server is off" (A1).
- Pinned by the same suite.

**Nothing to enable.**

- A running Terminal-node shell holds demand on the `board-control` store; app keeps the server up while any shell runs (`useMCPServer`: `agentServerEnabled || demand`).
- PTY environment carries `MAGERIE_MCP_URL`, `MAGERIE_MCP_HELPER`, `MAGERIE_MCP_SHELL_TOKEN` and the bundle's `Resources/bin` on PATH.

**Shell-only while the switch is off (A0, agent plan item 16).** Agent Server off: a server kept up only by that demand serves this app's own shells, nobody else.

- Each launch mints a shell credential natively (`src/core/runtime/AgentShellToken.h`); reaches shells only via their environment (`MAGERIE_MCP_SHELL_TOKEN`), never touches disk or JS.
- Transport asks `magerie.mcp.isShellAuthorization(header)` per request:
  - public: accepted beside the shared `mcp-token`;
  - shell-only: the only credential; every other request, `GET /` and the server card included, gets a bare 404.
- Runtime file says `server=off` plus `shells=on` (no port, no url): the CLI outside Magerie reports the switch as off.
- Bundle helpers (`magerie-mcp-auth`, `.cmd`) send the shell credential when the shell carries one; `discover` / `Find-Magerie` drop it before talking to any other app.
- Flipping the switch changes mode in place (`setMCPTransportPublic`), no restart: open shells keep their port.
- Going shell-only closes every open SSE stream (`magerie.mcp.closeSSEConnections`, #714). Why: one opened while public would otherwise keep receiving notifications. A shell's own client reconnects with its credential.
- A port setting changed while shell-only waits (#715). Why: the file names no URL then; a moved server would strand open shells. Applies when the switch goes on (file names the live URL, which the CLI follows, #694) or when the last shell ends.
- Pinned by `js/tests/agent-server-shell-only.test.tsx`.

In that shell:

- `magerie claude [args]` runs Claude Code with `--mcp-config` (inline JSON, secret-free `headersHelper`; never `--strict-mcp-config`, so the user's own servers stay).
- `magerie codex [args]` runs Codex with `-c mcp_servers.magerie.url` + `http_headers_helper`.
- `magerie env` prints the variables for any other MCP client.

Launcher rules:

- User arguments pass through untouched; launcher adds no permission flags (yolo modes are the user's choice in their own harness).
- A start owed only to terminal demand does NOT run the Claude Code user-scope registration; that stays tied to the Register with Claude Code switch (sessions outside Magerie).
- `initialize` response carries `instructions` (`instructions.ts`): a freshly connected agent knows to read `magerie://windows`, the graph resource and the docs resources before acting.

## Settings

Three settings in **Settings > Integrations**:

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `agentServerEnabled` | `boolean` | `true` | The **Agent Server** switch: whether the server runs. LIVE: starts / stops the server, no restart. Off-state below |
| `registerWithClaudeCode` | `boolean` | `false` | The **Register with Claude Code** switch (M1): writes Magerie into Claude Code's user-scope config while the server runs; turning it off removes the entry (#695). |
| `mcpServerPort` | `number` | `7896` | TCP port for the HTTP transport (falls back through the next few when taken; runtime file and registration always carry the bound port) |

- **`agentServerEnabled`:** on by default since D1 (old `mcpServerEnabled` migrated, then removed). Registers nothing. Off: Terminal-node shells still keep a server up for themselves (#618), shell-only (A0): Status row reads "Terminal nodes only", runtime file says `server=off`, nothing outside the app can use it.

## Security posture

**Loopback only; on by default (D1).**

- Agent Server switch turns it off, except while a Terminal node's shell runs: server then stays up shell-only, answering this app's own Terminal-node shells (their per-launch credential), a bare 404 for everyone else (A0 and agent plan item 16 in docs/agent-review.md).
- Any web page the user visits can issue `fetch()` to `localhost`, so enabling it adds these guards (`transport.ts`, `HTTPServer.cpp`).

Guards:

- **No browser clients.** Any request carrying an `Origin` header rejected with `403` (#693 L2). Every supported client (Claude Code, Codex, the `magerie` CLI, scripts) is non-browser and sends none; every browser request does. Covers DNS rebinding and other localhost apps alike.
- **Host allowlist.** A `Host` whose hostname is not loopback rejected with `403`: second DNS-rebinding guard (a rebound page sends its own hostname).
- **No CORS surface.** No `Access-Control-*` header ever sent; `OPTIONS` not a public preflight.
- **File-path bounds.** Jailed paths:
  - read: `import_images` (a video's endings for a video, a sound's for a sound, a model's or a table's for those, a picture's otherwise); `paint`'s `strokesFile` (.json for the strokes file); `open_document` (`.mage`);
  - write: `export_image` plus a Frame's `exportLottieButton` `args.path` (`.json`, only over an existing Lottie); Video Exporter's `exportButton` `args.path` (the container's extension, only over this exporter's own last export); `save_document`'s `filePath` (`.mage`, only over this document's own file); `picture`'s `filePath` (`.png`).
  - Rules: absolute only, known image extension, symlink-resolved; rejected on a hidden component (`~/.ssh`, `~/.aws`, `~/.magerie`, ...), a system root (`/etc`, `/usr`, `/System`, ...), or `~/Library`. A hidden component above the caller's own folder does not count: an extension reads in its folder under `~/.magerie`, and a build script reads and saves in its folder under an agent's (`~/.claude/...`); a hidden name inside the folder is refused still. A refusal names what it refused (the hidden component, the folder) and where to write instead. See `pathPolicy.ts`.
- **Bearer auth.** Every request needs `Authorization: Bearer <token>` (constant-time check; else `401` + `WWW-Authenticate: Bearer`; only `GET /` and the server card public).
  - Token: 24 CSPRNG bytes as 48 hex characters (anything else stored is replaced), persisted in `~/.magerie/mcp-token` across launches (R2, docs/agent-access-research.md: helper-based clients re-read it per connection; static-header clients keep working until the user rotates it).
  - Every file under `~/.magerie` naming or reading it written with `writeFileAtomic` at its final mode (token `0600`, helper `0755`), never in place; `~/.magerie` itself `0700` (owner + SYSTEM DACL on Windows).
  - First mint is exclusive: two first launches agree on one token.
  - A web attacker bypassing the origin gate still can't read the token file, so can't forge the header. See "Connecting from Claude Code".
- **Sessions.** `initialize` mints a CSPRNG session id (`Mcp-Session-Id`); client echoes it on later requests.
  - Present-but-unknown id (e.g. after a server restart) gets `404`: client re-initializes instead of wedging.
  - Unsupported `MCP-Protocol-Version` = `400`; a GET whose `Accept` excludes `text/event-stream` = `406`.
- **SSE delivery.** Resource notifications fire only for subscribed URIs, exactly once: over SSE when a stream is open; dropped with none open (client re-reads resources). Never piggybacked onto POST responses.
- **Transport hardening.**
  - Bounded worker pool reads each request: a slow client can't stall the accept thread (slowloris); total-read deadline drops a trickling connection.
  - SSE/response writes = full-write loops bounded by `SO_SNDTIMEO`: a stalled consumer can't freeze the editor.
  - Bodies without `Content-Length` drained (not truncated); `Transfer-Encoding: chunked` rejected (`400`).
- **Resource caps.** Concurrent SSE streams (8), accept queue (64), a single `graph_action` batch (500 actions) bounded: a client can't exhaust sockets, memory, or the main thread.

Not covered: per-connection SSE routing in a multi-client setup (`HTTPServer.cpp` writes each notification to every open SSE stream, not just the subscriber's; non-issue for single-client Claude Code). Hardening tracker #357 closed; this remainder unfiled.

## MCPContext Implementation

- `createContext.ts` exports `createMCPContext(refs: MCPAppRefs)`: builds a full `MCPContext` from the app's runtime state.
- `MCPAppRefs` = interface the app provides: graph access, action dispatch, pipeline operations, undo/redo, document metadata.
- Factory wires these into the `MCPContext` methods the server calls, incl. an event emitter for change notifications.

## MCPContext Interface

Bridge between MCP server and Magerie app: app implements it; server calls it to read state and apply mutations. Full interface: `types.ts`.

Key methods:

- `listWindows()`: all open windows
- `getGraph(windowId)`: graph snapshot with viewport visibility
- `applyGraphVerb()`: one graph verb on the user's level (`graphVerbs.ts` decides it)
- `applyStoredGraphActions()`: a batch on a stored interior (resolved + committed via node-graph's `resolveStoredInterior` / `commitStoredInterior`, which a Render inside a Subgraph shares)
- `triggerNodeButton()`: trigger async operations (Generate, Compile)
- `getNodeOutput()`: read cached pipeline output
- `searchNodes()`: query node catalog
- `on(event, callback)`: event subscriptions for change notifications

## Adding a New Tool

1. Create a `ToolHandler` in `tools.ts` with `definition` (schema + description) and `handle` function; set `changesBoard: true` when it changes the board or its document
2. Add it to the `getAllTools()` array
3. Handler receives `(args, context: MCPContext)`, returns `ToolCallResult`

## Adding a New Resource

1. Create a `ResourceHandler` in `resources.ts` with `resources`/`templates`, `matches()`, `read()` methods
2. Add it to the `getAllResourceHandlers()` array
3. Subscribable resources: fire events from MCPContext; server forwards them as notifications
