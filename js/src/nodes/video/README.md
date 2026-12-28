# nodes/video/ - Video Domain Nodes

Node definitions for the video domain (tracking: #410).

> **Planned redesign - #453 (read before touching proxy/bake/export).**
> Proxies will feed ALL downstream consumers, and the Exporter gains a "Use
> Original Quality" toggle (default ON). Reviewed pre-implementation; #453 has
> the verified blockers (Windows proxy rotation, the native export
> `useProxies` lever) and a phased plan. The bullets below describe CURRENT
> behavior.

- **video/** - source node for a video held inside the document (a pasted
  file or address): one `assets/<id>`, played from the OS cache. Body: the
  Video Proxy's (`node-graph/video/VideoNode.tsx`), no Relink.
- **videoProxy/** - source node for dropped video files. External path + GUID,
  never embedded; outputs a single-clip `VideoCompositionDesc`. Custom body:
  `node-graph/video/VideoProxyNode.tsx` (poster, meta chip, missing-file state, and
  an in-place bin preview (#560): play button on hover/selection spins up a
  lazy looping session from the node's OWN pipeline descriptor - so Optimize-on
  previews decode the proxy file - torn down on stop/deselect/unmount; thin
  scrub strip + timecode, no transport params). The
  pill row carries an **Optimize** badge (user-facing name for the proxy):
  click to open a settings panel (resolution segments 240/360/540/720p +
  Optimize action, or a "Use optimized" toggle once a proxy exists). Cache is
  keyed per `proxyHeight`. Panel lives in `VideoProxyNode.tsx`.
- **audioSource/** - source node for dropped audio files (`.mp3/.m4a/.wav/.aac`).
  Unlike video (referenced by external path), audio is small so the bytes are
  **EMBEDDED** in the `.mage` as an asset ref (`assetRef = assets/<id>`, per the
  asset-ref invariant). The executor extracts the bytes to a temp file on first
  use (`ensureAssetExtracted`) and emits ONE audio-kind clip on a tiny 2x2 raster.
  Custom body: `node-graph/video/AudioSourceNode.tsx` (waveform glyph + name + duration;
  no Optimize, no thumbnail). Alt-drags onto the Timeline like a Video Proxy.
- **videoMonitor/** - preview player; owns a native playback session
  (`magerie.video.*`) and passes its input composition through. Custom body:
  `node-graph/video/VideoMonitorNode.tsx` (full-body texture preview + a floating
  transport pill that fades in on hover/selection).
- **videoTimeline/** - multi-track editor (category BLEND). 6 fixed video
  inputs (`in-video-1..6`), 6 still-image inputs (`in-image-1..6`) and 3
  signal inputs (`in-signal-1..3`; dynamic port arrays deferred) -> one
  composition; see its README for stills and signal bindings. Clips live in params (`tracks`) and reference sources by GUID;
  the executor resolves each guid against the connected inputs at execute time
  (later ports win, unresolved clips are dropped). Pure edit ops live in the
  `js/src/video/timelineOps.ts` leaf module. Editing UI:
  `node-graph/video/VideoTimelineNode.tsx` (time ruler + draggable playhead over track
  lanes with clip select / drag-move / edge-trim). Clips arrive by alt-dragging a
  Video Proxy OR an Audio node onto the node; right-click drives per-clip (Split /
  Merge / Delete; Speed is in the Inspector) and per-lane (Add / Remove Track,
  Snap, Fit) actions. Every mutation goes through timelineOps and commits via
  onParamChange; the playhead is local. **Tracks are UNIVERSAL (#415 rev):** any
  clip kind on any lane (`track.kind` retired). Video clips composite by lane
  order (highest index = topmost layer); audio clips always mix. A lane's
  `muted`/`solo` are audio controls - they silence that lane's AUDIO clips only.
- **videoExporter/** - encodes its input composition to a file (Phase 4).
  Category OUTPUT, in-video -> out-video pass-through (chainable). STANDARD
  auto-generated param UI - no custom TSX: `preset` (fills the rows below via
  `alsoSet`, never locks them), `resolution` (short-side tiers keep the
  composition aspect; `customWidth`/`customHeight`), `fps`, `container`
  (MP4/MOV/GIF/PNG Sequence on Mac; no MOV on Windows, `videoExporterContainerOptions`),
  `codec` (H.264/HEVC, plus HEVC Alpha on Mac, `videoExporterCodecOptions`), `quality`, `bitrateKbps` (collapsed **Advanced**
  group), an Export button, and a persisted `filePath`.
  The button press routes to `app/useVideoExport.ts`, which reads the node's
  composed descriptor from the playback store and calls
  `magerie.video.exportComposition`. Export ALWAYS uses ORIGINAL media (the
  native `useProxies=false` switch ignores any proxy paths in the descriptor);
  #453 adds a "Use Original Quality" toggle (default ON) to opt into fast
  proxy-quality draft exports.
- **videoRender/** (Image to Video, #419 V2) - bakes the upstream IMAGE graph
  over Duration seconds at FPS into an IN-DOC video asset, then behaves as a
  video source (single-clip descriptor from the embedded asset, like
  videoProxy). Optional Alpha bakes a color + luma-matte asset pair so our
  compositors reconstruct transparency. The bake is app-side
  (`app/useVideoRender.ts` drives the native frameExport loop); the executor is
  pure. Asynchronous: params `assetRef`/`bakeDurationSec`/`lastBakeAt` update on
  finish. Custom body: `node-graph/video/VideoRenderNode.tsx`.
- **videoTimelapse/** (Timelapse, #458 / #461) - bakes the connected Image
  node's paint history (undo stack + the full-session recording log) into an
  in-doc video, then behaves as a video source. Pacing `fit` (resample onto
  `targetDurationSec`) or `asDrawn` (realtime replay, `maxGapSec` trims pauses),
  `holdLastSec` at the end. Bake is app-side (`app/useTimelapseBake.ts`);
  custom body `node-graph/video/VideoTimelapseNode.tsx`.
- **flipbook/** (Flipbook, #469) - frame-by-frame hand-drawn animation; one
  native Canvas per frame, `out-frames` imageArray + baked `out-video`. See its
  README.
- **framesToVideo/** (Frames to Video, category FILTERS) - assembles an
  `imageArray` (Frame Baker output, Flipbook frames) into an in-doc H.264 video.
  See its README.

Every baker (Render / Timelapse / Frames to Video / Flipbook) follows
the same shape: a pure executor that serves a single-clip descriptor over the
embedded `assetRef`, an app-side hook driving the native frame-export writer,
and `lastBakeAt` as the async completion signal for MCP `awaitCompletion`.

Shared helper `proxyExtract.ts` (`ensureAssetExtracted`, `ensureProxyExtracted`):
the native engine only takes file paths, so embedded asset bytes (proxies, audio,
baked videos) are extracted to a transient temp file on first use; the temp path
is NEVER stored in params (asset-ref invariant).

`index.ts` registers all ten nodes and is the module's only entry point (it
re-exports the ten node definitions, the exporter option helpers,
`ensureAssetExtracted`, and the flipbook frame helpers).

Shared descriptor types and math live in `js/src/video/` (the domain leaf
module); the native engine is `src/core/video/`.

Executors here must stay pure and instant: assemble/pass descriptors only,
no decode, no per-frame work (see `js/src/video/README.md` invariants).
