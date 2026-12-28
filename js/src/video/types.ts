// Video domain — shape file
//
// The node param shapes and the timeline track / clip model are data-model
// types in node-types/types/paramsVideo.ts; video/index.ts re-exports them.
//
// The `video` port type carries a VideoCompositionDesc: a small, pure-JSON
// description of "which source media, which time ranges, in what arrangement".
// It never carries frames or native handles. Executors that produce video
// outputs assemble descriptors (pure + instant); all decode/playback/encode
// work happens in native sessions (magerie.video.*) keyed off the descriptor.
//
// This keeps pipeline cache hashing, undo, and .mage serialization working
// for free, and keeps every JS executor off the per-frame hot path.

import type { TrackKind, ClipFitMode, ClipTransform, TransitionOut, VolumeRampPoint, TransformKey } from "../node-types"
import type { SignalChannel } from "../signal"
import type { NativeRegionBinding, NativeRegionProbe } from "../magerie"

/** Reference to a source media file on the user's filesystem.
 *  Video bytes are NEVER embedded into the .mage document. */
export interface VideoSourceRef {
    /** Absolute path to the original media file. */
    path: string
    /** Stable identity that survives the file moving; used for relinking. */
    guid: string
    /** Optional low-res editing proxy: the temp file a Video Proxy's embedded
     *  proxyRef extracts to. Playback sessions prefer it; export never uses it. */
    proxyPath?: string
    /** Two-stream alpha (#419 V2b): a LUMA-MATTE companion asset. matteRef is the
     *  in-doc ref (assets/<id>); mattePath is the temp file it extracts to at
     *  execute time (like proxyPath). Both ordinary opaque H.264 (the alpha spike:
     *  no codec carries alpha portably, so OUR compositors reconstruct it from the
     *  matte's luma). ABSENT everywhere = opaque (pre-alpha docs byte-identical). */
    matteRef?: string
    mattePath?: string
    /** Whether the source has an audio track (from probe). Absent = TRUE
     *  (unknown sources are treated as audible so the Inspector's Audio controls
     *  are not hidden on an audible clip). Rides the descriptor so the Video
     *  Timeline's Inspector can gate the Audio section (#415). An additive v2
     *  field native parsers ignore. */
    hasAudio?: boolean
}

/** One clip on a timeline track.
 *  Time semantics (all seconds):
 *  - occupies [timelineStart, timelineStart + duration) on the timeline
 *  - consumes source range [sourceIn, sourceIn + duration * speed)
 *  - speed = source-seconds consumed per timeline-second (1 = realtime,
 *    2 = double speed, 0.5 = half speed) */
export interface VideoClip {
    sourceRef: VideoSourceRef
    timelineStart: number
    duration: number
    sourceIn: number
    speed: number
    /** Same-lane transition at this clip's OUT junction (#446). Absent
     *  everywhere = byte-identical pre-#446 descriptors. */
    transitionOut?: TransitionOut
    // Transforms / fit / fades (#419 V1 schema, additive). All optional so
    // pre-V1 docs emit byte-identical descriptors.
    /** Fit mode (absent = "fit"). */
    fit?: ClipFitMode
    /** Transform composed onto the fitted position. IGNORED when
     *  transformKeys is present (the keys replace the static transform). */
    transform?: ClipTransform
    /** Transform keyframes (#448 L1b): clip-relative full snapshots, sorted.
     *  Replace the static transform; the fit mode still frames the base.
     *  Engines interpolate per frame. Absent = pre-#448, byte-identical. */
    transformKeys?: TransformKey[]
    /** A filtered video's region steps (#1060), applied per frame by the
     *  main-thread frame service. Engines never interpret refs; they join
     *  enabled ones and call back into JS. */
    filters?: Array<{ ref: string; enabled?: boolean }>
    /** Fade in / out seconds (>= 0; combined <= duration). VIDEO clips fade
     *  opacity, AUDIO clips fade gain (native converts to a volume ramp). */
    fadeInSec?: number
    fadeOutSec?: number
    // Audio (#415 schema v2). All optional so pre-audio docs are unchanged.
    /** "video" (absent) or "audio". Must match its track's kind. */
    kind?: TrackKind
    /** LINEAR gain 0..2 (absent = 1). What AVAudioMix consumes; UI displays %.
     *  IGNORED when volumeRamps is present (the envelope replaces the flat
     *  gain). */
    volume?: number
    /** Volume envelope (#448 L1a): clip-relative (t seconds, v linear gain
     *  0..2) points, sorted by t. Between points the gain lerps; before the
     *  first / after the last it HOLDS. Replaces the flat `volume`; fades
     *  still MULTIPLY on top and `muted` still hard-silences. Absent = the
     *  pre-#448 flat-gain behavior, byte-identical. */
    volumeRamps?: VolumeRampPoint[]
    /** Silence this clip's audio (absent = false). */
    muted?: boolean
    /** VIDEO clips only: whether the clip's implicit embedded audio plays
     *  (absent = TRUE, so every pre-audio document plays unchanged). Forced
     *  false for a clip carrying a legacy linkId (videoTimeline executor). */
    audioEnabled?: boolean
    /** Unused on the descriptor: linked A/V pairs were dropped, and a legacy
     *  link only turns audioEnabled off. Future grouping gets its own field. */
    linkId?: string
}

/** A horizontal lane of non-overlapping clips (gaps are transparent). Video
 *  tracks composite top-wins; audio tracks MIX (sum). Array invariant: all
 *  video tracks precede all audio tracks (see js/src/video/timelineOps.ts). */
export interface VideoTrack {
    clips: VideoClip[]
    /** "video" (absent) or "audio". */
    kind?: TrackKind
    /** Audio tracks: silence the whole track (absent = false). */
    muted?: boolean
    /** Audio tracks: solo. When ANY audio track solos, all non-solo audio
     *  tracks are silenced (union). */
    solo?: boolean
}

/** The payload of a `video` port: a complete, self-contained composition.
 *  A Video Proxy node outputs a single-clip composition; a Video Timeline
 *  outputs a multi-track one. Track order: index 0 is the bottom layer;
 *  where clips overlap in time, the highest video track wins. */
export interface VideoCompositionDesc {
    /** Descriptor schema version (absent = 1; audio schema = 2). Native parsers
     *  ignore unknown fields; JS migrations key on this (#415). */
    schemaVersion?: number
    /** Composition raster size in pixels (before any downstream scaling). */
    width: number
    height: number
    /** Frame sampling rate for display and export. */
    fps: number
    /** Total timeline length in seconds. */
    duration: number
    tracks: VideoTrack[]
    /** The video's own filter steps (#1060, videoFilters.ts): a filter fed
     *  this video added each one. They run on every video clip, after the
     *  clip's own `filters`. Absent = none. */
    filters?: Array<{ ref: string; enabled?: boolean }>
    /** Made by compositing clips (a Video Timeline). A filter can't take it
     *  yet (#1060 P3): filtering each clip is a different picture from
     *  filtering the composite. */
    composite?: true
    /** Nothing to play yet (#1060): the node that makes
     *  this video has not rendered it, so it has no tracks. A Monitor offers
     *  that node's Render. Absent = a video as made. */
    pending?: { nodeId: string; nodeType: string }
    /** The picture a Flipbook's video stands for while paused: its selected
     *  frame over its paper. A filter fed this video previews it live, so a
     *  paused preview never waits for a render. Absent = decode the video. */
    still?: VideoStill
}

/** A Flipbook's selected frame, as its Render draws it (#1060). `revision`
 *  is the Flipbook's content revision, so a paint commit re-keys it. */
export interface VideoStill {
    nodeId: string
    frameId: string
    width: number
    height: number
    /** The paper under the frame: "#rrggbb" at `paperOpacity`. */
    paper: string
    paperOpacity: number
    revision: number
}

/** A region step of a filtered video (#1060, videoFilters.ts): in graph `g`,
 *  the frame is bound at each `in` port and the result read at `out`. Port
 *  ids are short (no node-id prefix). */
export interface VideoRegionRef {
    g: string
    in: Array<[string, string]>
    out: [string, string]
}

/** One video input of a fed filter: its wire and what it carries. */
export interface FedVideoInput {
    toPortId: string
    fromNodeId: string
    fromPortId: string
    descriptor: VideoCompositionDesc
}

/** A fed filter's video outputs, or why it has none. */
/** One image output of a filter fed a video, as the video it plays live. */
export interface FedVideoOutput {
    portId: string
    descriptor: VideoCompositionDesc
}

/** A fed filter's live video from its sources, never a render above it
 *  (#1060): what its preview and its next Render read. `played`: its output
 *  plays something else, a render of its own or one above it. */
export interface FedLiveVideo {
    outputs: FedVideoOutput[]
    played: boolean
}

export type FedFilterLowering =
    | { outputs: FedVideoOutput[] }
    | { error: string }

/** A filter fed a video, rendered (#1060 P2c): its embedded asset and what it
 *  was rendered from. Rides the node's `renderedVideo` param; the node then
 *  plays the asset, and a `computeFedRenderHash` other than `graphHash` is
 *  the stale cue, as on Image to Video. */
export interface FedVideoRender {
    /** The image output it renders; another plays live. */
    portId: string
    assetRef: string
    /** The luma-matte companion; "" = opaque. */
    matteRef: string
    /** Node-stable, so a Render again keeps placed Timeline clips. */
    sourceGuid: string
    width: number
    height: number
    fps: number
    duration: number
    graphHash: string
    /** What it was made from, as its lowering reads it (fedFeedHash): it
     *  plays only while that still matches. A render made before this field
     *  is read against graphHash instead. */
    feedHash?: string
}

/** The pipeline's runRegion: one frame of a board region, the output
 *  retained for the caller; undefined when it could not run. */
export type RegionRunner = (graphId: string, bindings: NativeRegionBinding[], exitNodeId: string, exitPortId: string,
    width: number, height: number, time: number) => string | undefined

/** A region run's output and what entered each probed input (an input
 *  readout's picture, #1060), each retained for the caller; undefined
 *  where nothing did. */
export interface ProbedRegionRun {
    textureId: string | undefined
    probes: (string | undefined)[]
}

/** The pipeline's runRegionProbed: "" where nothing came, null without a
 *  pipeline. */
export type ProbedRegionRunner = (graphId: string, bindings: NativeRegionBinding[], exitNodeId: string, exitPortId: string,
    width: number, height: number, time: number, probes: NativeRegionProbe[]) => { textureId: string; probes: string[] } | null

/** Where a filtered video's kept frame comes from (videoFilters.ts): its
 *  one video clip, the source time to decode, and the clip's own time the
 *  steps run at. */
export interface FedFrameSource {
    clip: VideoClip
    sourceTime: number
    clipTime: number
}

/** Which moment a filter fed a video shows (fedPosition.ts): "" the board
 *  clock; `at:<seconds>` a fixed time in its video (a Flipbook's selected
 *  frame); `monitor:<id>` / `timeline:<id>` that node's playhead. */
export type FedPosition = "" | `at:${number}` | `monitor:${string}` | `timeline:${string}`

/** An encoded still, as the app hands it to a Video Timeline (still.ts): a
 *  temp-dir CACHE of one image output, never stored in the document. */
export interface TimelineStillSource {
    /** The two-frame H.264 cache of the picture (straight color). */
    path: string
    /** Its luma-matte sibling (the picture's alpha), like a baked render's. */
    mattePath?: string
    width: number
    height: number
    /** Bumped per encode; rides the source guid so sessions reopen the file. */
    revision: number
}

/** Result of probing a media file (native magerie.video.probe). */
export interface VideoSourceInfo {
    duration: number
    fps: number
    width: number
    height: number
    /** Display rotation in degrees (0/90/180/270) from container metadata. */
    rotation: number
    hasAudio: boolean
    codec: string
}

/** Composition-raster px. `width`/`height` are pre-rotation; `rotationDeg`
 *  rotates about (cx, cy). */
export interface ClipRasterRect {
    cx: number
    cy: number
    width: number
    height: number
    rotationDeg: number
}

/** The exporter params that drive the rewrite (all optional; absent = off). */
export interface VideoExportOverrides {
    /** "comp" (default) / "2160" / "1080" / "720" (short side) / "custom". */
    resolution?: string
    customWidth?: number
    customHeight?: number
    /** "comp" (default) or a frame rate as a string ("24".."60"). */
    fps?: string
    /** Compose over a TRANSPARENT background instead of opaque black (#449
     *  leg 2: PNG sequence / HEVC-alpha). Rides the descriptor as the same
     *  __previewTransparent flag the Monitor's checkerboard preview uses. */
    transparent?: boolean
}

/** Zoom-adaptive density ladder (#426): a heavily zoomed clip re-samples its
 *  source at a quantized multiple of the base count so tiles stop repeating
 *  across many cells. Quantized so a continuous pinch maps to at most two
 *  fetches per source, ever. */
export type FilmstripDensityMul = 1 | 2 | 4

/** One thumbnail cell inside a clip pill. The cell clips (overflow hidden) an
 *  inner Image of the WHOLE strip scaled so one tile exactly fills the cell,
 *  shifted so `tileIndex` is the visible one. */
export interface FilmstripCell {
    /** Cell index (stable key / testID suffix). */
    index: number
    /** Cell left edge in clip-local px. */
    left: number
    /** Cell width (aspect-correct; the pill's overflow crops the last one). */
    width: number
    /** Which strip tile this cell shows. */
    tileIndex: number
    /** Inner strip-Image left (cell-local; = -tileIndex * width). */
    imageLeft: number
    /** Inner strip-Image width (= tileCount * width). */
    imageWidth: number
}

/** Minimal node shape (id + type + semantic params, and a Subgraph's
 *  interior sidecar when it has one). */
export interface GraphHashNode {
    id: string
    type: string
    params?: Record<string, unknown>
    subgraph?: unknown
}

/** The id a stored hash signs a wire end by, for a node's port id. Production
 *  passes nodes' signingPortId: a port renamed since (PortDefinition.formerIds)
 *  signs by its first id, so a rename is not an edit and a bake saved before it
 *  stays fresh. A function, so graphHash stays free of the node registry. */
export type PortSigner = (node: { id: string; type?: string }, portId: string) => string

/** Minimal connection shape. */
export interface GraphHashConn {
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
}

/** Minimal filter-node shape: id + its subgraph interior. `subgraph` is `unknown`
 *  to match GraphNode's field; narrowed at runtime below. */
export interface FilterChainNode {
    id: string
    subgraph?: unknown
    /** Non-subgraph chain entries (addon model nodes, A1) hash by type +
     *  params instead of interior content. */
    type?: string
    params?: unknown
}

/** One contribution to a channel, already placed on the timeline's clock. */
export interface ChannelContribution {
    name: string
    channel: SignalChannel
}

/** Everything the timeline knows about one clip's signal subgraph, resolved
 *  from the board by the app (the executor cannot reach the child-graph
 *  registry, so it reads this from instance state - the same route the Image
 *  executor's `filterGraphId:<layerId>` takes). */
export interface ResolvedSignalGraph {
    /** Mirrored child GraphCore id, for `runSignalChildGraph`. */
    childGraphId: string
    /** Interior node whose first input receives the clip's media. */
    inNodeId: string
    /** Interior node whose output carries the channel. */
    outNodeId: string
    /** The channel name: the output primitive's port label. */
    name: string
    /** CONTENT hash of the subgraph's interior. The pipeline sync diffs this
     *  map to decide whether to invalidate, and the four fields above are IDS,
     *  stable across an edit: without it, tuning the Gate's threshold returns a
     *  byte-identical map, nothing invalidates, and the graphic keeps following
     *  the old settings. Reuses the interior hash the Frame Baker's stale cue
     *  uses (#440). */
    token: string
}

/** ref -> resolved interface, pushed onto the timeline node's instance state. */
export type ResolvedSignalGraphs = Record<string, ResolvedSignalGraph>

/** The OUTPUT slot's label in portSlots names the signal channel. */
export interface SignalGraphNodeShape {
    id: string
    params?: unknown
}

/**
 * `sources > 1` is a MERGE (max of the contributors at each time): wanted for
 * split pieces of one narration, a surprise when a rename lands on a wired
 * port's name. Same mechanism, so the picker prints the count.
 */
export interface SignalChannelOption {
    name: string
    sources: number
}

/** Options for snap-candidate collection. */
export interface SnapCandidateOptions {
    /** Extra times to include (e.g. the current playhead position). */
    extra?: number[]
    /** Clips whose own edges are left out: the clip being dragged. Snapping
     *  to its own start edge pulled every trim or nudge under the snap radius
     *  back to where it began, so a small adjustment could not be made. */
    excludeClipIds?: readonly string[]
}

/** Timeline-seconds of source material the clip's guid resolves to, or
 *  undefined when unknown (source not probed yet). Unknown treats the
 *  outgoing tail handle as unlimited: the engine freezes the last frame
 *  past the source end, a graceful degrade. */
export type GetSourceDuration = (sourceGuid: string) => number | undefined

/** Flattened from an upstream video output; clip guids resolve against it. */
export interface VideoSourceEntry {
    guid: string
    nodeId: string
    /** An image held for the clip's length (video/still.ts). */
    still?: boolean
    path: string
    proxyPath?: string
    label: string
    /** Seconds. */
    durationSec: number
    /** Absent sourceRef.hasAudio counts as true. */
    hasAudio: boolean
    kind: TrackKind
    /** px; 0 until resolved. */
    width: number
    height: number
}

/** The interior nodes an engine-requested transition run binds. Slot
 *  ORDER is the contract (top to bottom on the wrapper):
 *  first image input = OUTGOING frame, second = INCOMING frame, first
 *  number input = progress in [0,1]. Additional number inputs are left
 *  to their own param defaults (deliberate: exported tuning knobs must
 *  not be clobbered by progress). */
export interface TransitionGraphInterface {
    outNodeId: string
    inNodeId: string
    progressNodeId: string
}

/** A node as the walk reads it: a Subgraph carries its interior sidecar. */
export interface WalkNode {
    id: string
    type: string
    params?: Record<string, unknown>
    subgraph?: unknown
}

export interface WalkConn {
    fromNodeId: string
    fromPortId?: string
    toNodeId: string
    toPortId?: string
}

/** Finds a node by id in the graph the visited node lives in (the board, or
 *  the interior it sits in). */
export type WalkLookup = (id: string) => WalkNode | undefined

/** For a node inside a Subgraph: the board Subgraph the walk entered, and the
 *  output port it came through. What a board-level wire reaches it by; null
 *  for a node on the board. */
export type WalkEntry = { nodeId: string; portId?: string } | null

export interface WalkOptions {
    /** Which wires into a node the walk follows (all when absent): a question
     *  about one kind of signal follows only its own wires. */
    follow?: (conn: WalkConn, to: WalkNode) => boolean
}

/** What a Timelapse bake reads, from the source canvas's counts. */
export interface TimelapseSourceCounts {
    /** Recorded frames (0 with no recording) and the log's bytes. */
    recFrames: number
    recBytes: number
    /** Paused, then the canvas changed: the bake jump-cuts to the canvas. */
    recStale: boolean
    historySize: number
    historyCursor: number
    /** The newest undo entry's serial (CanvasHandle.historyTopSerial). */
    historyTopSerial: number
}

export interface TimelapseSource {
    useRecording: boolean
    /** A stale recording, bridged by one jump-cut to the canvas. */
    bridge: boolean
    /** The last state the plan ends on (0 = nothing to bake). */
    lastState: number
    /** Changes whenever the piece would: the bake stores it, the node
     *  compares it for the stale cue. */
    key: string
}

/** Where an embedded asset is (DocumentHandle.locateAsset): the store file,
 *  its id there, its SHA-256. */
export interface EmbeddedMediaLocation {
    path: string
    id: string
    hash: string
}
