# app/ - The App and Its Hooks

The App itself and the hooks it wires together. `App.tsx` holds the `App()`
component (moved out of `js/src/index.tsx`, #922 H9) and exports `AppRoot`,
the tree the binary boots: `index.tsx` only registers icons and calls
`createApp(<AppRoot />)`, and tests mount the same root with
`mountProductionApp` (`js/tests/test-helpers`). Each hook owns one App-level
concern (#315 monolith reduction).

## Contents

- `App.tsx` - `App()` (document lifecycle, panels, overlays, the menu bridge)
  and `AppRoot` (with its ErrorBoundary and SettingsProvider).
- `GraphContentArea` - the board under the App: NodeGraph with the app's
  per-node menu items, the toolbars and paint wiring. Tests reach it through
  `testing.ts`.
- `menuCommands` - the native menu bridge: `routeMenuCommand` (the menu's own
  items) and `runMenuCommand` (those, else the registered command), which
  returns whether it routed the type; native passes that back to
  `magerie.injectMenuCommand`. `menuCommandEnabled` is the menu's validator:
  a command's `enabled`, then its `menuEnabled` (Undo / Redo with the
  history).
- `useImageExport` - texture export to disk (Export node button + the
  right-click "Export Image..." modal) and "Copy Image" to the system
  clipboard. Each brings the node up to date first (`bringUpToDate`,
  pipeline) and reads the picture from the pipeline, never the board's
  display store, which lags a frame (#1362). A press an agent made (MCP
  `triggerButton`) reports what it did through the action's `report`:
  wrote, asks a person (a dialog, nothing written yet), or refused.
- `useSubgraphNavigation` - subgraph descent/ascent: the frame stack
  (parent graph + viewport + that level's Action Bar per frame),
  enter/exit transitions, root-graph reconstruction for saves, the
  breadcrumb popover state, `openSubgraphPath` (document open goes
  back into the saved subgraph path, each level at its saved view), and
  `goToLevel` (undo / redo going to a step's level, a rendered hop at a
  time, #823). Before the swap into a Subgraph it calls
  `seedEnteredInside` (the App passes `seedEnteredInputs` with
  `enteredBoard`, #885): each
  exported-input Image proxy keeps what the board's last pass fed it, read
  from the interior table, and runs on it rather than hitting an earlier
  visit's entry. A Subgraph fed a video has no rows (#1060): its seed
  decodes the frame entering it at the moment its board preview shows
  (`enteredBoard`: its fed position, the paused Monitor or Timeline it
  plays into, read through pipeline `readFedPosition`) and returns a promise the
  step in waits on, dropped when any navigation comes first; `goToLevel`
  enters at once. `updateFrameGraphs` edits a level above or aside the one
  on screen in its frame, as a rename does (#894).
- `useRecoveryPrompt` - the Recover Document question after a crash: its
  dialog, only answered by its buttons, Dismiss asked twice, and the answer
  kept while the crashed app's lock is still taken (#1525)
- `useSessionTracking` - the open document in the crash-recovery session
  (`useSession`): tracked once the session is ready, its dirty flag, path
  and name kept current.
- `recoveryArchive` - `writeRecoveryArchive`: a crash backup's archive (graph,
  board position, every asset the bake writes) in one transaction, as
  `<archive>.part` renamed once whole. `standalone` makes a file that
  needs nothing of the session (layers and staged assets copied in,
  recordings whole), a take's board; `beginStandaloneArchive` begins one at
  Record (the graph and the layers' readbacks queued, the autosave's layer
  files, #317) and writes it from `poll()` once they land.
- `boardPosition` - where the user is, saved with the document and restored
  on open: the Main Board's view (`workspace.view`) and the subgraph path
  with each level's view (`workspace.subgraphPath`); `restoreSubgraphFrames`
  rebuilds the frames a descent would have pushed, stopping at the deepest
  level that still exists. `writeBackupBoardPosition` gives the crash
  backup's fresh archive the open document's position where no board can
  tell: App drops the bridge on every board-key bump, so between a document
  swap and the new board's mount nothing reads the outgoing board (#1029).
- `penEraserEnd` - the pen's eraser end (#899): `usePenEraserEnd` holds
  `magerie.onPenEndChange`, and `penEndChanged` is the rule. Flipping the
  pen selects the Eraser and the tip returns to the tool it had, unless a
  tool was picked while flipped; with no brush preset nothing switches.
- `useLassoTransformMode` - App-side state for the lasso Transform
  sub-mode: the active flag, the selection-exists mirror the Transform
  button and Cmd+T gate on, and the exit-intent handshake NodeGraph reads
  on the falling edge. Also owns the paste entry point, which has to
  batch tool + selection + flag together (see the comment there), and
  hands back the tool the paste switched away from once it commits or
  cancels.
- `useToolDefaultsUndo` - the next shape's style and the text defaults a
  committed style edit writes ride its undo entry (#992).
- `usePaintRecall` - Action Bar recall into the paint tools: a color,
  brush or Omni Library brush slot loads into the active paint tool and
  keeps it (Brush when none is active), and the active-brush highlight.
- `useBrushShapeTextures` - each Brush node's shape texture for the paint
  toolbar, from the playback store. Its owner re-renders only when a
  brush's id changes, so a pipeline flush (up to ~31 Hz during Play) never
  re-renders the App.
- `useGraphPipelineSync` - graph-to-pipeline synchronization: the
  wrapped `setPipelineGraph` (instance shared-state sync + phantom
  connections + filter-graph cache push), the NodeGraph `handleAction`
  switch, and the code-source-node helpers (Run nonce, directive sync).
- `useUndoRedoGraphReset` - Cmd+Z / Cmd+Shift+Z follow-up: when an undo or
  redo walk changes the graph (a graph-snapshot restore bypasses onAction),
  the walk itself runs the full pipeline reset to the restored graph
  (`getGraph()`) and the dirty re-sync against the log's save point, once it
  returns; nothing waits for a render or an effect (#825). A walk that leaves
  the graph alone (a paint stroke) resets nothing (#745). Given the log, a
  failed run's take-back of a graph step (the log's `takenBack`) resets the
  same way, so an agent's board read and the pipeline lose the run's nodes
  with the screen.
- `boardCommandContext` - the board's half of the app command context, read
  from the graph bridge per command run; App and the test board share it.
- `boardKeys` - the board's two swap keys as one state (`boardKeysReducer`):
  `documentKey` moves on every swap ("navigate", "open", "new", "recovery"),
  `documentSwitchKey` only on a document switch. One reducer, so no render
  sees one key move without the other (two setStates render apart under the
  legacy root, #823).
- `menuCommands` - `routeMenuCommand`: the macOS menu's items that are not
  app commands (Open Recent's path, Clear Menu, and About Magerie, which opens
  the app's About dialog where Check for Updates lives).
- `AgentConnect` - Magerie > Connect Claude Code to Magerie / Disconnect
  Claude Code from Magerie: the Settings > Integrations > Claude Code switch
  from the menu (one setting, so one state), one card saying what changed.
  A MAGERIE_MCP_PORT launch changes nothing and says so, in the card and the
  Settings row: the entry is per machine and a dev launch's port dies with it.
- `useBoardGraphSwap` - the board's graph on a documentKey bump (subgraph
  navigation, document open / new / recovery): the swap frame mounts the
  incoming graph, then the history takes it (a layout effect). Only a
  document switch (`documentSwitchKey`) empties the history; navigation
  keeps it (#823).
- `useHistoryWalk` - Cmd+Z / Cmd+Shift+Z / MCP undo_redo: goes to the next
  step's level first (`goToLevel`), then walks it. A step whose level is
  gone is dropped with a warning, and the walk goes on (#823).
- `usePublishNode` - the Publish node's button handler (#566): resolves the
  `source` asset, bakes, calls `share.publish()`, and writes `status` /
  `url` / `published` back onto the node. Maps the Category picker onto
  `visibility` + `presentation` (Unlisted / Private keep the retained
  presentation).
- `publishBake` - `bakeCover` (brush stroke preview at `BRUSH_COVER_SIZE`,
  images via the node's own renderer) and `bakeBundle` (NodePackage with
  every referenced texture uploaded to the SHARE bucket and rewritten to
  `{ $asset: hash }`). Pure functions over injected `BakeDeps`, so
  `publish-bake.test.tsx` runs them headless.
- `ExportModal` - the export-image dialog `useImageExport` opens: format and
  quality over the Export node's format list. An app page, out of the kit
  (#926 A9), like the next four.
- `AboutDialog` - the About page (name, version, Check for Updates where the
  build self-updates).
- `DocumentTrustDialog` - asks before a document's JavaScript nodes may run.
- `MainBoardPopover` / `SubgraphPopover` - rename the Main Board (titlebar
  name) and the current subgraph (breadcrumbs); the Main Board's also sets
  the board's Working Size (Full, Half, Quarter, Eighth).
- `boardPathTitleBar` - the title bar's board path: the breadcrumbs inside a
  subgraph and the two rename popovers, as props App spreads into it;
  `workingSizeStatus` puts "Half size" beside the name below Full.
- `useWorkingSize` - the board's Working Size (pipeline/workingSize.ts): read
  from the document at each open, pushed to the pipeline, saved as
  `workspace.workingScale`.
- `SettingsOverlay` - `SettingsPage` (settings/) wired to app settings, plus the
  sections `settings/` cannot build itself (Account needs `license/`,
  MCP status needs `mcp/`, Pen and Pressure opens a sibling overlay).
  It also owns the calibration wizard's open state: rendering the wizard
  as a sibling on top means closing it restores Settings by construction.
- `PenCalibrationWizard` - the R1d-2 pen-pressure calibration surface
  (#399): sample raw pen pressure, fit a percentile curve, test it with
  Lighter / Firmer nudges, persist to `AppSettings`. Pen-class input only
  (design §2); mouse still paints but contributes no samples.
- `PressureScratchCanvas` - the wizard's live drawing surface. Its own
  native session + `StrokeCoordinator`, deliberately NOT routed through
  `usePainting`, which would apply the very calibration being fitted.
  Sampling is independent of painting, so the flow still works (and
  stays testable) when the surface cannot render. While the user is down
  it sets `setLowLatencyInput`, as a paint stroke does, so the fit sees
  every device sample, not one per frame (#965).

### Document lifecycle

- `useDocumentOpen` - "Open..." dialog + Open Recent; both share the
  handle swap -> `applyOpenedDocument` sequence.
- `useDocumentSave` - `saveToPath` core + Save / Save As (root-graph
  reconstruction from inside a subgraph, blobstore copy on path change:
  the new file is opened first and the old handle, and a draft's file, go
  only after the save succeeds, #821).
  A person's save waits off the main thread for each dirty layer's file
  (`prepareSaveLayerFiles`) and writes those bytes: it encodes no layer
  inside the keypress (#317).
- `useDocumentNew` - reset to the built-in default graph; two-step
  gesture when the doc has unsaved changes.
- `useDocumentOwner` - the owner file beside the document
  (`src/core/storage/DocumentOwner.h`): Open, Open Recent, the launch file
  and a save onto another file claim it first, and another machine (or
  Magerie window) with it open is asked about, Cancel the default. Any
  other path the app moves to (a Restore, an agent's save) is claimed after,
  with a notice when someone else has it. The file goes when the path moves
  off it; a heartbeat that finds another machine took it shows one notice.
- `useDocumentTrust` - #281 trust gate: decides per loaded `.mage`
  whether JavaScript nodes may arm, drives the "run code?" prompt. Once
  per document (`documentSwitchKey`), from every level (`getRootGraph`):
  JavaScript inside a Subgraph runs on the board's pass too (#894).
- `useMissingMediaPrompt` - open-time missing-media prompt + one-folder
  relink (matches by basename); called from `applyOpenedDocument` only when
  something is unresolvable. A proxy is relinked wherever it sits (#894):
  the App plans the edits by path (`planDocumentParamEdits`), the level on
  screen and below as one setGraph, a level above or aside through
  `updateFrameGraphs`.
- `applyOpenedDocument` / `buildGraphFromMageDoc` - shared post-open
  document -> runtime-graph -> pipeline wiring (lives here per #316 so
  `document/` stays below `node-graph` / `pipeline`). `adoptBakedBoard`
  is its variant for a board baked whole: crash recovery's Restore and a
  dev reload's hand-off, which stay dirty and leave recents alone. A
  Restore opens the backup through `openRecoveredSource`, so a fall back
  to its JSON is logged and counted (#948).
- `openTakeReplay` - a replay window's first open (Record Mode,
  `record/replay.ts`): the take's board cloned to a scratch file and
  adopted through `applyOpenedDocument`; recents, saves and the modified
  dot stay out (`useDocumentLifecycle`'s `replayOf`).
- `reloadHandoff` - the board across a dev hot reload (#1028). As
  `App::ReloadJavaScript` begins, `magerie.document.onBeforeReload` bakes a
  dirty board as a backup of its session (the autosave bake, unbudgeted;
  `useSession.backupForReload`) and hands over where, with the dirty state,
  the file and the native session; the next script takes it once
  (`takeReloadHandoff`), adopts the archive and takes the old session over
  (`takeOverSession`): its backup stays the one a crash is offered until the
  new session holds a backup with its archive, then it goes, so a crash at
  no point after a reload loses the board (#1035). A clean board hands over no
  archive: `getInitialFilePath` names the document open then, and the boot
  reopens it. `magerie ui reload` (dev builds) runs the same reload.
- `clipboardPaint` - the paint a copy put on the clipboard (#894). On
  the board's `clipboardCopy` action the sync hook keeps every layer and
  Flipbook frame of the copied nodes, at any depth: a GPU copy while the
  copies fit `CLIPBOARD_PAINT_GPU_BUDGET` (256 MB), PNG bytes in CPU
  memory past it, encoded off the main thread; pixels not loaded yet keep
  their saved bytes. A paste of that package (`clonePaintedTextures`'
  `source`) reads only these, so a copy is a snapshot and survives a
  document switch; a copy still encoding is waited for
  (`canvas.waitPngResult`). The next copy replaces it.
  `clipboardPaintStats` reports what it holds.
- `evictedPaint` - undo past the board's zombie cap (#804): a deleted
  Image node's paint session pushed out of the cap is written into the
  document (every layer, its recording) in idle slices, then released; an
  undo before that takes the session back, one after gets the layers staged
  as a document open stages them. `installEvictedPaintPersister` (App.tsx),
  `evictedPaintNodeIds`. The save's sweep keeps those layers while the
  history holds the node (#821). An evicted flipbook's frames, encoded by
  the paint-session directory, are written the same way under their frame
  asset ids and leave memory; an undo's hydration reads them back from the
  document (#844).
- `sheetPersistence` - a Spreadsheet node's workbook as the `spreadsheet` asset `sheet-<nodeId>.ironcalc` (#1088): `sheetNodeBaker` (the save's bake, from `bakeDocumentAssets`; skips a workbook unchanged since the last write through the same handle, and one whose saved bytes did not load), `restoreSheets` (on open: parks the bytes for the node's first use)
- `paintPersistence` - save/load of Image-node paint canvases as
  `canvasData` blobs (`bakePaintedTextures`, `restoreCanvasData`,
  `createBakeLayerCache`, timelapse + flipbook bake/restore). A save and an
  autosave archive bake through `bakeDocumentAssets`: paint layers,
  recordings and flipbook frames in one walk of the root graph (#821). Each
  Image layer's and flipbook frame's PNG lives in the session's layer folder
  (`writeLayerFiles`: readback, encode, hash and write off the main thread,
  #317): an autosave archive names it (the bake's `layerRefs`, a
  `canvasDataRef` asset holding the hash, #778) and a person's save imports
  it natively (`fromLayerFiles`). No PNG stays in the JS heap (#922 M7):
  without a current file the bake encodes and writes, and keeps nothing. A timelapse write that
  fails on the user's save is tracked (`getTimelapseSaveFailures`,
  `subscribeTimelapseSaveFailures`) and retried by the next save (#766).
- `embedFileToHandle` - embed an external file via a live
  `DocumentHandle` ref for callers above the DocumentProvider.

### Bakes, renders, exports

- `embedCeiling` - the embed ceiling during a video bake (#766 P2-13):
  every bake checks `magerie.video.frameExportBytes` after each append and
  stops the moment the file passes `MAX_ASSET_BYTES` (`EMBED_TOO_LARGE`),
  never on a projection; `_setEmbedCeilingForTests` lowers it.
- `bakeFit` - every bake's writer size and frames (#1060,
  usability item 15): `video`'s `bakeRaster` for the size, and `fit` for
  each frame. Under H.264's 48 px floor a picture with alpha keeps its size
  in a transparent margin, the writer padding it (Image to Video's Text,
  a Frame or Flipbook over a clear background, a Timeline still); an opaque
  one scales up with its shape kept, a copy per frame released after its
  append. A fed filter's Render always scales: it stands in for the live
  picture.
- `frameExportRoom` - a bake waits for its writer between frames, never
  inside an append (#845): `waitForFrameExportRoom` asks
  `magerie.video.frameExportRoom` before each frame and yields while the
  encoder is behind, so the UI and Cancel keep running; it ends "stopped"
  (`ENCODER_STOPPED`) when the engine fails a writer that took no frame for
  its stall limit.
- `exportPathConfirm` - an exporter's stored File is a proposal until this
  person picks it in the save dialog on this computer (per board file, node
  and path, in settings; a copy of the board or a duplicated node asks again): `useImageExport` and `useVideoExport` ask on a path that came
  with the document (#1317).
- `useVideoExport` - Video Exporter node's Export button
  (`magerie.video.exportComposition`); always exports original media,
  proxy paths ignored natively. Like the image export, it reads the exporter's composition
  from the pipeline after `bringUpToDate`, never the display store (#1362).
- `pendingVideo` - a video with nothing to play yet (#1060: an unrendered
  Flipbook names itself as `pending`): `pendingVideoMessage` is what Export
  and a fed Render say instead, "Render the Flipbook first".
- `sheetFile.ts` - a Spreadsheet node's right-click Save as CSV... (#1088): the shown sheet's used range from A1, cells as shown
- `ojplayCode.ts` - Copy as OJPlay Code (any node's menu: the selection, or
  the node, and what feeds it; the board's menu: the whole board) and the
  Image Exporter's Code option: `ojplayCodeFor` runs `emitOJPlay` with the
  pipeline's outputs for Edges Auto, wired params and the canvas size;
  `ojplayCodePath` puts `<name>.ts` beside the picture. `useImageExport`
  owns both presses (`handleRequestCopyOJPlayCode`, `writeCodeBeside`).
- `shaderSourceFile.ts` - a Shader node's right-click Copy as .sl / Save as
  .sl... / Paste GLSL (`shaderSourceMenuItems`, placed after Export Image...
  by GraphContentArea): Copy and Save hand over the source exactly, no
  byte-order mark, the OS's folder; Paste GLSL converts the clipboard with
  `sl/slFromGLSL` and commits it through the board's onAction as one code
  change, disabled while the clipboard holds no text.
- `useFedFilterRender` - Render on a filter fed a video (#1060 P2c), any
  node type (`renderVideoButton`): records the engine's live video for it
  (`fedFilterLiveVideo`), frame by frame from the source in order, the
  region steps at the video's own clock, the source's matte after. A matte
  stream starts at the first frame that is not opaque (`renderMatte`, the
  GPU alpha histogram), white before it. Lands as the node's
  `renderedVideo` through `bakeTarget`.
- `useVideoRender` - Video Render node: drives playback time
  frame-by-frame, writes H.264, embeds it, node becomes a video source.
  Its matte is found the same way (`renderMatte`, #1066): no switch.
  A press with a `graphPath` renders the node where it lives inside a
  Subgraph (#874): frames from the engine's interior table, the bake
  committed into the stored inside as one setGraph (`bakeTarget` persist,
  through `withNodeParamsAt`).
  A Render whose level the person leaves (`subgraphPathRef`) stops with an
  alert and keeps nothing, flat or inside. `bakeTarget.ts` holds that for
  this Render, Flipbook's, Timelapse's and Frames to Video's: the node's
  level, the write-back (a quiet one stays quiet inside: a transient
  setGraph that dirties) and the stop. A Frame's Render takes no path: a
  Subgraph's inside keeps no Frame members.
- `useTimelapseBake` - Timelapse node: frames from the source Image
  node's read-only paint history (`renderHistoryFrame`), undo cursor never moves.
- `useFlipbookBake` - Flipbook "Render".
  Reads each frame as the board does (`materializeImageArrayFrame`: the
  live canvas, else the saved frame asset), so a Flipbook whose board has
  not been shown since the open (inside a Subgraph a drop renders) renders
  too.
- `useFrameBake` - Frame Baker over an imageArray descriptor.
- `useFrameStatesBake` - Frame States panel "Render" (#539);
  internal to `useNodeBakeHandlers`, not exported.
- `useFlipbookImport` - "Import Frames" from a wired imageArray input
  (parks bytes in the doc-load hydration seam, one undoable paramChange).
- `useFramesToVideo` - Frames to Video node render.
- `useLottieExport` - Frame node's "Export Lottie" button (#634): samples
  Keyframes / States tracks, writes the JSON; an agent press carries its
  path in the button args (MCP file jail), a person's press gets the dialog.
- `useTimelineSignalGraphs` + `resolveSignalGraphs` - clip signal subgraphs
  (docs/signal-design.md): resolves each clip's `signalGraph.ref` onto the
  timeline's instance state (called from `useGraphPipelineSync`), re-dirties
  timelines and Audio Levels when an audio decode lands, at every level: one
  inside a Subgraph re-runs by its path (`invalidateInteriorNode`, #894).
- `mirrorLayerFilterGraphs` (`filterGraphMirror.ts`) - mirrors each Image
  layer filter's interior onto the Image node's instance state (called from
  `useGraphPipelineSync`) and re-runs the node when a filter changed, by value
  (#777: instance state is outside the cache key).
  Each push mirrors every Subgraph inside too, at any depth
  (`forEachInteriorLevel`), as it does a Timeline's signal graphs: the
  board's pass runs an inside nobody entered since the open, and each
  resolves against its own level (#894).
- `useNodeContentOutputs` (`nodeContentOutputs.ts`) - App's one call for the
  two below: nodes whose content lives outside their params.
- `useFlipbookFramesLanded` (`flipbookFramesLanded.ts`,
  `invalidateFlipbookWhenFramesLand`) - when a reopened document's Flipbook
  frame lands (its worker read, after the board's first pass), invalidates
  that Flipbook's output on every level, so a Frame Grid or any consumer
  that read the frame before runs again (#1327; the pass before it reads the
  frame's saved asset, `image-array/materialize.ts`).
- `useSheetOutputs` (`sheetOutputs.ts`, `invalidateSheetOutputs`) - when a
  Spreadsheet's workbook changes (`sheet`'s `onSheetChange`: an edit, its undo,
  an import), invalidates that node's Table output on every level, so a Chart
  wired from it draws again.
- `useRemovedModels` (in `GraphContentArea`) - frees the mesh, scene or effect
  of a removed node once nothing can bring it back (#1490): not on any level
  of the document, not in a graph an undo or redo step holds
  (`Action.retainedGraphs`), not in the node clipboard's package, not open in
  an editor. Checked at most twice a second, after a change to the history or
  a copy. The node's own edit steps leave the history with its model, and its
  cached outputs leave the pipeline (`engine.dropNodeOutputs`): a Mesh's hold
  the same mesh. A model
  whose node was never in the document (an import makes it first) stays.
- `useTimelineStills` - encodes each image wired into a Timeline into the
  temp-dir cache its still clips play (`video/still.ts`), on the engine's
  nodeComplete events, into this process's own folder
  (`magerie.fs.processCacheDir`); deletes a cache with its wire, and a
  dead process's folder is swept by the next one. Every level (#894): a
  Timeline inside a Subgraph is fed by path (`getInteriorOutput`) and
  re-run by `invalidateInteriorNode`; a Timeline on a level not running
  keeps its still until it leaves the document (`getDocumentGraph`). An
  encode that finishes with no file is logged and encoded again, up to
  three in a row with a doubling wait, then waits for the picture to
  change (#895).
- `useNodeBakeHandlers` - composite over the per-domain bake hooks above;
  its return spreads straight into `useGraphPipelineSync` options.
- `useLiveFrameService` + `liveFrameProvider` (`serveLiveFrame`,
  `serveTransitionFrame`, `conformToFrame`, `runFilterChain`) - the
  main-thread half of the live-filtered-clip frame service (#455): one
  provider per process. A filtered video's region step (#1060,
  video/videoFilters.ts) runs through the pipeline's `runRegion` with the
  frame bound at every entry port.
- `pipelineTextureId` - `makePipelineTextureIdGetter`: live pipeline
  output texture lookup. Returning a CPU handle's id yields a texture the
  GPU cannot encode, so use this rather than re-deriving.

### Runtime wiring

- `useMCPServer` / `MCPServerBridge` - built-in MCP server lifecycle
  (Settings toggle or `MAGERIE_MCP_PORT`), keeps it up while
  `board-control` demand > 0, shell-only when the toggle is off (A0); a
  port setting changed while shell-only waits for the switch (#715). Its
  context's refs come from `mcpAppRefs` (`mcpAppRefs.ts`, over
  `AppBoardRefs`), which an extension's run builds from too.
- `ExtensionsBridge` - the person's extensions: scan and watch, keys in the
  app registry, runs on the board `mcpAppRefs` reaches (the Agent Server may
  be off), the Action Bar's `SlotCommandsProvider`, load-failure cards, the
  folder grant dialog, and `AppBoardRefs.extensionsRef`, the answerer the
  `extension_*` tools reach ([extensions/README.md](../extensions/README.md)).
- `FeedbackBridge` - the feedback card: one at
  a time, asked through `AppBoardRefs.feedbackRef` by the `feedback` tool and
  by Send Feedback… (`personDraft`); the sent and failed notifications.
- `useAppMeshEditor` - the 3D editor's App wiring: the board's history
  and, on leaving, the editor's camera kept on the node.
- `MCPServerStatusRows` - Settings > Integrations status rows; lives here
  because `components/` cannot import `mcp/` (module DAG).
- `VoiceNotesSettingsRow` - Settings > Integrations, Voice Notes' switch, only
  where it can run; here because `voice/` reads `settings/`. `folderUrl` is
  the link its Open folder opens, for either system.
- `AgentLineTip` - the first-run "Use with your AI agent" card, off unless
  `agentLineTipOn` is true in settings, then once per installation
  (`agentLineTipShown`); its Copy puts mcp's `agentPromptLine()`
  on the clipboard, as Settings > Integrations does.
- `AppBridges` - `ThemeResolver`, `ThemedRoot`, `SignInNudgeBridge`,
  `SettingsKeybindingsProvider` (the keybinding overrides kept in settings),
  `RecentsTitleBar`, `RecentDocumentsMenuSync` (the recents list is
  `settings.recentDocuments`, read where it shows, #278) and
  `MenuShortcutsSync` (Undo and Redo's live chords to the native menu, #1031):
  context-reading wrappers extracted under the #315 ratchet.
- `TimelapseSaveNotifier` - the "Timelapse not saved" card while a
  recording is unwritten (#766); mounted beside `UpdateReadyNotifier`.
- `RecoveryGapsNotifier` - "Board recovered" card after a Restore that
  lost layers or recordings (their files gone); none for a whole one.
- `WearNotifier` - a Skeleton wire's card: the body's own clips left
  behind, a joint gone with its weights, a cut wire keeping the rig; none
  for a wear that lost nothing.
- `boardFile` - Show in Finder (Explorer on Windows) for the open board:
  `showBoardInFolder` selects its .mage in its folder, and a file gone since
  is kept as a miss; `BoardFileNotifier` shows the "Board file not found"
  card for it, with Save As. The title bar menu row and the Omni command
  both call it. `BoardNotifiers` mounts the notifiers above for App.
- `openDraft` (`DraftFailureNotifier.tsx`) - every untitled draft (New,
  launch, crash recovery); with `DraftFailureNotifier`, the "Board not protected" card while no draft could be
  made and no document is in hand (#949).
- `useGenerationStatuses` - per-node status sink -> React state for
  button labels (the `jsRuntimeErrors` pattern).
- `designTool` - `selectedDesignToolFor` / `effectiveDesignToolFor`: the
  design tool NodeGraph gets, derived from the workspace tool (shared by
  every host, including the demo recorder).
- `gestureFastLane` - drops the pipeline debounce to 0 during interim
  gestures (#428) and holds the pipeline's gesture flag (#1314), both
  cleared however the gesture ends; internal to `useGraphPipelineSync`,
  not exported.

`App.tsx` is under the #315 line ratchet: extract into this folder
rather than growing it.

## Dependencies

- `../nodes` (format helpers), `../pipeline` (PlaybackStore types),
  `../node-graph` (Graph / action types), `../utils` (platform checks),
  `../document`, `../license`, `../mcp`, `../board-control`.

## Usage

```tsx
const { handleExportFromNode, handleRequestExport, handleRequestCopyImage } =
    useImageExport({ documentName, graphRef, dispatchGraphActionRef, getNodeOutput, documentPathRef, pipeline: pipelineEngine })
```
