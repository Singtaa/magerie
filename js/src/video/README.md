# video/ - Video Domain Shared Types + Descriptor Math

**Tier:** execution, a domain engine with no UI (`ENGINES` in `scripts/check-module-dag.mjs`, docs/architecture.md). Its UI lives in node-graph.

The `video` port type carries a **composition descriptor** (`VideoCompositionDesc`):
pure JSON describing sources (by external path + GUID), clips (timeline range to
source range + speed), and tracks. No frames, no native handles.

- **Producers:** Video Proxy (single-clip descriptor), Audio (single audio-kind
  clip, bytes EMBEDDED as an asset ref), Video Timeline (multi-track), and the
  bake-then-source nodes (Video Render, Timelapse, Flipbook,
  Frames to Video): each bakes an IN-DOC H.264 asset and then serves a
  single-clip descriptor over it.
- **Consumers:** Video Monitor (native playback session), Video Exporter (native encode).
- **Audio (#415):** clips carry `kind` ("video" absent | "audio"), `volume`
  (linear 0..2), `muted`; `sourceRef.hasAudio` rides the descriptor. Tracks are
  UNIVERSAL (any clip kind on any lane; `track.kind` retired). The timeline
  executor bakes per-lane mute/solo onto that lane's AUDIO clips; native builds
  one `AVAudioMix` from per-clip volume/mute for both preview and export.
- **Native counterpart:** `src/core/video/` (`IVideoEngine`) evaluates descriptors;
  the JS surface is `magerie.video.*`.
- **Clip loop (#477):** `TimelineClip.loop` is a PARAMS-side flag only. The
  timeline executor lowers a looped clip into plain contiguous segments
  (`expandLoopedTimelineClip` in `timelineOps.ts`; fades/transitions ride the
  boundary segments, envelopes are window-sliced), so descriptors and both
  native engines never see the flag. Keep it that way: new descriptor fields
  cost a schema note + two native parsers.
- **Still clips:** an image wired into a Timeline `in-image-*` port is a clip
  with `speed: 0` whose guid names the port (`still:in-image-N`, `still.ts`).
  Speed 0 is what makes the edit ops right for free (every trim clamp is
  `speed > 0`-gated). The app encodes each wired image into a two-frame
  temp-dir H.264 + matte (`app/useTimelineStills.ts`, a CACHE regenerated
  after every open, never stored), and the executor lowers the clip onto it
  with `descriptorClipTiming`: one cache frame stretched over the clip, the
  freeze-frame construction both engines already play and export.

Design invariants:

1. **Descriptors are pure data.** Executors assemble them synchronously; the
   pipeline cache hashes them via `valueJson` like any scalar output. All
   decode/playback/encode runs in native sessions (worker threads), never in JS.
   This is also why clip-pill thumbnails are NOT carried by the descriptor:
   `filmstrip.ts` (leaf math here) maps a clip's source window onto a
   per-SOURCE strip texture, and the strip itself lives in the view-layer
   cache (`node-graph/video/videoFilmstrip.ts`) keyed by source path.
2. **A Video Proxy's bytes stay outside the `.mage`; a Video node's are
   inside it.** A Video Proxy links to an external path + stable GUID
   (relinking matches on GUID). A Video node (a pasted video)
   holds the whole file as one `assets/<id>`, copied in by a worker a
   chunk at a time; the engines play only paths, so `embeddedMedia.ts` has a
   worker write it out of the `.mage` into the OS cache as `e-<sha256>.mp4`
   (`ProxyCache.h` `ExtractEmbedded`), once per machine, trimmed with the
   proxies and kept while an open document holds it. JS never holds the
   bytes. Audio files and the bake outputs above live in-doc as
   `assets/<id>` refs too. A low-res editing proxy is neither
   (#1086): it is derived from a source the document points at, so it lives
   in the OS cache (`src/core/video/ProxyCache.h`) under a key of the source,
   and the node keeps only the key (`VideoProxyParams.proxyKey`).
   `proxyCache.ts` runs the jobs (one per source and height, joined), finds
   an entry by key (`findCachedProxy`: "" when missing, or stale: a source
   changed in place, or a proxy an older recipe made, #1536), and trims the cache to 20 GB keeping the open
   document's keys; `app/useProxyCache.ts` re-runs the nodes naming a key
   that lands. A missing or stale proxy is rebuilt from the source, and
   playback reads the original meanwhile; with the source gone the cached
   proxy plays, and with neither the node is empty. A proxy an older
   document embedded (`proxyRef`) still plays, extracted to a temp file
   (`nodes/video/proxyExtract.ts`, as `matteRef` -> `mattePath`), and moves
   to the cache on open when its source is here. Where the recipe has moved
   past those (Windows) it plays only without its source: beside it the
   original plays while the node builds a new one. The descriptor carries the
   proxy as `sourceRef.proxyPath`; it is used for playback only when the
   node's `proxyEnabled` is on. Export always reads originals.
   **(Planned change - #453, still open:** proxies will feed all
   downstream consumers including bake/export, gated by an Exporter "Use
   Original Quality" toggle. Reviewed, not yet implemented.**)**
3. This module is a **leaf**: no imports from pipeline/nodes/node-graph, so
   `pipeline/types.ts` can type-import the descriptor shape without DAG cycles.
   Its only module imports are the leaves `pipeline-core` (the shared
   envelope evaluator `sampleEnvelope`) and `signal` (`SignalChannel`,
   `sampleChannelInSpan`, `pruneCollinearFlat`, `AudioLevelMode`).

Custom transition graphs (#456 / #419 V3b): `transitionGraph.ts` holds the
subgraph-shape contract for junction transitions - the qualifying predicate
(2 image inputs + >=1 number input + 1 image output), the interior-id
resolution in slot order (first image in = outgoing, second = incoming,
first number in = progress), and the wedge-menu board scan. Purely
structural over a portSlots-like manifest, so the module stays leaf. The
descriptor carries `transitionOut: { type: "custom", durationSec, graphRef }`
next to the #446 dissolve; engines lower both identically (a serve miss IS
the dissolve fallback).

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: `VideoCompositionDesc` / `VideoTrack` / `VideoClip` / `VideoSourceRef` / `VideoSourceInfo`, `TimelineStillSource` (a still's cache encode), `VideoCompositionDesc.pending` and `.still` / `VideoStill` (#1060: an unrendered Flipbook's video has no tracks and names the node to render; every Flipbook video carries its selected frame over the paper, which a fed preview shows live), and the types of every file below (walk, graph hash, signal channel, filmstrip, transition graph, export override, raster and timeline shapes). The node params, the clip model's `TransitionOut` / `TrackKind` / `ClipFitMode` / `ClipTransform` / `TransformKey` / `VolumeRampPoint`, and `TimelineClip` / `TimelineTrack` / `SignalBinding` live in `node-types/types/paramsVideo.ts` (data model, #926 A3); `index.ts` re-exports them |
| `videoFilters.ts` | Filters on video (#1060): `lowerFedFilter` (a filter fed a video outputs it plus one region step on the root `filters`; a chain extends the last step; a Timeline's composite is refused with `COMPOSITE_INTO_FILTER` until P3, and its wire is refused first by node-graph's `compositeWireCheck`), `encodeRegionRef` / `decodeRegionRef` (the step's ref, JSON `{g, in, out}`), `filteredSourceGuid` (a filtered video's own guid in a Timeline's pool), `resolveClipGuid` (a placed clip finds its source after a filter goes in above it), `runRegionStep` (one step on one frame, for the frame service and the board preview), `runRegionStepsProbed` (the steps, also handing back what entered named inputs in the last one: an input readout's picture), `videoRegionSteps` and `fedFrameSource` (the kept frame a fed filter's preview decodes); Render (P2c): `RENDER_VIDEO_BUTTON` (the press, any node type), `RENDERED_VIDEO_PARAM` (the node's `FedVideoRender`), `renderedFedVideo` (the render's picture with the source's sound, as the lowering plays it), `computeFedRenderHash` (the stale cue: the node less its render, plus everything feeding it), `fedFeedHash` (the same hash read off the native graph a lowering runs on: a render plays only while it matches) |
| `fedPosition.ts` | Which moment a filter fed a video shows (#1060): `fedPositionOf` (a `FedPosition` string from the graph: up the chain to a Flipbook's selected frame or a Monitor's playhead, else the Monitor or Timeline the chain plays into, else the board clock; from the chain's top, so a chain shows one moment), `flipbookFrameTime` (a Flipbook frame's start in its render), `timelineSourceTimeAt` (a source's time at a Timeline's playhead) |
| `descriptor.ts` | `pendingVideo(nodeId, nodeType, fps, raster?, still?)` (#1060: what every node that makes video by its Render gives before it has, no tracks, the node named), `makeSingleClipDescriptor(source, info)` (rotation swaps raster dims; audio-only sources get an audio-kind clip), `clipSourceTimeAt` |
| `timelineOps.ts` | Every pure timeline edit op over `TimelineClip` / `TimelineTrack` (`placeClip`, `moveClip`, `trimClip*`, `splitClipAt`, `mergeClips`, `rippleTrimClipEnd`, `rollEdit`, `nudgeClip`, speed / volume / mute / solo / fit / transform / fades, `detachAudio`, track insert/remove, snapping via `collectSnapCandidates` + `snapTime`), volume envelopes (#448 L1a), transform keys (#448 L1b), transitions (#446, `normalizeTransitions`), loop lowering (#477). `normalizeKind` maps absent kind to `"video"`; `EPS` is the shared time epsilon. The signal-binding edit ops live in `signalChannels.ts` |
| `transitionGraph.ts` | Custom transition subgraph contract (`transitionGraphInterface`, `isValidTransitionSubgraph`, `listTransitionGraphsFromNodes`, `TransitionGraphInterface`), see above |
| `filmstrip.ts` | Clip-pill filmstrip math: `filmstripTileCount[At]`, `filmstripDensityMul`, `filmstripCells`, `FILMSTRIP_TILE_HEIGHT` |
| `signalBinding.ts` | `lowerSignalBindings(clip, channels, fps)`: turns a clip's `signalBindings` into plain `transformKeys` over the clip window, sampled at the comp fps and pruned of collinear keys (the ceiling applies AFTER pruning, so a long clip keeps its rate). Pure. Called by the Video Timeline executor, so the descriptor and both native engines never see a signal (docs/signal-design.md) |
| `still.ts` | Still clips: `stillGuidForPort` / `isStillGuid` / `timelineImagePortId`, `stillSourceRef` (the cache as a source ref, guid salted per encode), `descriptorClipTiming` (the one place a clip's descriptor timing is decided), the cache-encode constants and `TIMELINE_STILLS_STATE_KEY` |
| `signalChannels.ts` | What a CHANNEL is: `mergeChannels` (same-named contributions combined by max, gaps reading zero), `placeChannelAt` (a clip-local channel onto the timeline's clock), `setClipSignalGraph` / `clearClipSignalGraph` / `setTrackSignalGraph` / `trackSignalGraphTargets` (applying a subgraph to a clip or a whole track, and what a drop would touch), `isValidSignalSubgraph` (a clip subgraph's `video` in + `signal` out contract), `wiredPortChannelName` / `channelNames`, and the two instance-state keys the timeline executor and the app exchange through (`SIGNAL_GRAPHS_STATE_KEY`, `SIGNAL_CHANNELS_STATE_KEY`; readout published at `SIGNAL_READOUT_HZ`). Also the BINDING edits - `setClipSignalBinding` / `clearClipSignalBinding`, and `renameClipSignalChannel`, the track half of the rename transaction: a channel is named by string, so renaming the Signal node has to carry every binding that named it (docs/signal-design.md) |
| `audioReads.ts` | The SYNCHRONOUS face of the async native audio decodes, envelopes and waveform peaks, one cache mechanism for both. `getAudioEnvelope(...)` / `getAudioPeaks(path, bins)` return samples, `null` while a decode is in flight or a failed one waits to retry, or `[]` for a file with no audio track; a failure is never stored as `[]` and is asked again after 250 ms, 1 s and 4 s, then on the next lookup (#901; the waits are `utils/readRetry`'s, the one retry policy); `subscribeAudioEnvelopes` / `subscribeAudioPeaks` fire when one lands and when a retry wait ends; `hasPendingAudioEnvelopes` is the UI's "still listening" cue. Audio Level cannot await - a child-graph interior runs synchronously, so a parked node produces nothing forever - so it reads this and the landing re-dirties the consumer |
| `graphHash.ts` | `computeUpstreamGraphHash` / `computeFilterChainHash` / `computeFilterBakeHash` (the Frame Baker's): order-invariant content hash of the transitive upstream feed (bake staleness, #419 V2 leg 2); `GraphHashNode` / `GraphHashConn` / `FilterChainNode`. All three sign a node through `nodeContentSignature` (type, semantic params, and a Subgraph's interior at any depth), so an edit inside a Subgraph stales the bake it feeds; a node with no interior signs as it did before #867, so older bakes stay fresh. A new stale cue that signs a graph builds on it, never on params alone. Each takes a `PortSigner` (production: nodes' `signingPortId`): a wire signs each end by its port's first id, so a renamed port (`formerIds`) signs as it did and a bake saved before the rename stays fresh |
| `upstreamWalk.ts` | `walkUpstream`: THE walk for what feeds a node, nearest first in sorted order, continuing inside a Subgraph from the exported node a wire reads (`<wrapperId>-out-<innerId>`), at any depth (#870). A wire into a Subgraph (`<wrapperId>-in-<innerId>`) is reached only from the node inside it feeds, so another input of the Subgraph never counts as upstream of this output (#873). `follow` limits the walk to one kind of wire; each visit gets its `WalkEntry`, the board Subgraph and output it entered through, and the chain of Subgraph ids down to its level (where a Timeline drop presses a Render inside, #874). The Timeline drop's time walk (`timeDrivenUpstream`, which an Image to Video's Duration chip asks too, through `bakeFeedNaturalSec`) and the drop's video holder (`resolveVideoDropSource`, both node-graph) ask it; a new question about what feeds a node should too, never a board-only BFS. `WalkNode` / `WalkConn` / `WalkLookup` / `WalkEntry` / `WalkOptions` |
| `bakeRaster.ts` | `bakeRaster(width, height, padded)`: a bake's writer size, even sides and at least 48 (H.264). Under the floor, `padded` (the picture carries alpha) keeps the size in a transparent margin, else the picture scales up with its shape kept (#1060 item 15). The app's `bakeFit` fits the frames; the Flipbook's executor recomputes its raster with it |
| `exportOverrides.ts` | `computeExportRaster` / `computeExportFps` / `applyExportOverrides` (`VideoExportOverrides`): resolution + fps overrides as a pure descriptor rewrite (#449 leg 1) |
| `timelapsePlan.ts` | Timelapse frame planning (`planTimelapseFrames`, `planTimelapseFrameCount`, `planTimelapseFramesAsDrawn`, `planAsDrawnDurationSec`, `hasTimelapseTiming`, `TIMELAPSE_FPS` = 30): exact-duration model, hold carved out of the total (#458, #554) |
| `timelineWiring.ts` | The board's timeline wiring rules (#926 A10 step 1a, from node-graph's `videoNodeShared.ts`): `isTimelineMediaPort` / `isUnplacedTimelinePort` / `timelineLeftEdgePortIds` (which ports a Timeline mounts), `timelineWireGuid`, `collectDownstreamVideoMonitors`, `upstreamVideoSources` / `resolveUpstreamVideoSources` (`VideoSourceEntry`), `videoSourceDropDurationSec`, `timelineCompositionEndSec`, `shouldSuffixAudioLabel`, `timelineSourceMap` (by guid, plus each clip's guid that plays another source). The drop plan and the stale-wire check stay in node-graph: they ask the node registry |
| `signalRenames.ts` | A signal channel rename across a board: `connectedSignalPortIds`, `signalGraphInterface` (`SignalGraphNodeShape`), `signalChannelRenames` (`SignalChannelOption`), `renameSignalChannelInNodes` (#926 A10 step 1a) |
| `clipRaster.ts` | Where a clip lands in the raster: `clipRectInRaster` / `pointInRasterRect` (`ClipRasterRect`) (#926 A10 step 1a) |
| `media.ts` | `VIDEO_FILE_EXTENSIONS` / `AUDIO_FILE_EXTENSIONS` (what a board drop takes), `probeVideoParams` (over `magerie.video.probe`), `formatVideoTime`, `parseVideoTime` (typed time), `posterBucketFor` (#926 A10 step 1a) |
| `alphaSplit.ts` | `unpremultiplyColor` / `alphaToMatte`: REFERENCE-ONLY byte-exact spec of the two-stream alpha split (#419 V2b). The Render bake uses native `magerie.video.appendFrameExportSplit` instead; these stay as the spec the native `EncodeSplitFrame` mirrors |

Dependencies: `pipeline-core` and `signal` (both leaves). Tracking issue: #410.
