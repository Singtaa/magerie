// Video node parameter shapes, and the timeline track / clip model the Video
// Timeline node stores (#926 A3: data-model types live in the data model; the
// edit ops over them stay in video/timelineOps.ts). Re-exported through
// index.ts; SIGNAL_BINDABLE_PARAMS is ../constants.ts.

import type { SIGNAL_BINDABLE_PARAMS } from "../constants"

/** Track/clip kind. ABSENT everywhere means "video" (tolerance over migration:
 *  every pre-audio document parses unchanged). Normalize with normalizeKind. */
export type TrackKind = "video" | "audio"

/** How a clip's source raster maps into the composition frame (#419 V1). Absent
 *  = "fit" (today's aspect-fit letterbox). fill = aspect-fill + crop; stretch =
 *  non-uniform to the frame; source = 1:1 centered (no scaling). */
export type ClipFitMode = "fit" | "fill" | "stretch" | "source"

/** Per-clip transform composed ONTO the fitted position (#419 V1). All optional;
 *  an absent/identity value is pruned so descriptors stay minimal. */
export interface ClipTransform {
    /** Raster-fraction offset from the fitted position (0 = centered). */
    x?: number
    y?: number
    /** Scale relative to the fitted size (1 = fitted). */
    scale?: number
    /** Rotation in degrees, clockwise (0 = none). */
    rotation?: number
    /** Opacity 0..1 (1 = opaque). */
    opacity?: number
}

/** One volume-envelope point (#448 L1a): clip-relative seconds + linear gain. */
export interface VolumeRampPoint {
    t: number
    v: number
}

/** One transform keyframe (#448 L1b): a FULL snapshot at clip-relative t.
 *  Between keys every field lerps; before the first / after the last it
 *  HOLDS. Full snapshots (not partials) keep interpolation trivial. */
export interface TransformKey {
    t: number
    x: number
    y: number
    scale: number
    rotation: number
    opacity: number
}

/** Same-lane transition at a clip's OUT junction (#446). Junction METADATA:
 *  the non-overlap invariant is unchanged; the engine lowers it into two
 *  overlapping render intervals. The transition STARTS at the cut: the
 *  incoming clip plays its placed content unchanged while ramping opacity
 *  0..1 ON TOP of the outgoing clip, which stays opaque and keeps playing
 *  PAST its out point (consuming source tail handle) for durationSec. Audio
 *  is an equal-power-ish crossfade: incoming gain rides its opacity ramp;
 *  the outgoing extension's audio fades out (audio-only - its video must
 *  NOT fade or the mix dips toward the background). Engines IGNORE a
 *  transition whose next-adjacency does not hold (defense in depth; the UI
 *  commit path prunes via normalizeTransitions).
 *
 *  "custom" (#456 / #419 V3b): a transition authored as a board subgraph
 *  (two image inputs + a progress number input + one image output).
 *  `graphRef` is the subgraph NODE id (canonical: instanceOf ?? id) —
 *  engines never interpret it; per frame inside the window they request a
 *  2-input evaluation from the main-thread frame service (outgoing frame,
 *  incoming frame, progress in [0,1]) and composite the returned image.
 *  The lowering is IDENTICAL to dissolve (opaque tail + incoming fade-in),
 *  so a serve miss / dangling graphRef degrades to the plain dissolve by
 *  construction. Audio crossfade is unchanged from dissolve (transition
 *  graphs are image-space). */
export type TransitionOut =
    | { type: "dissolve"; durationSec: number }
    | { type: "custom"; durationSec: number; graphRef: string }

/** Video Proxy node (source). References the file by external path + stable
 *  GUID; bytes are never embedded in the document. Probed metadata is cached
 *  in params so saved documents render badges without touching the file. */
export interface VideoProxyParams {
    sourcePath: string
    sourceGuid: string
    /** Probed metadata; 0/"" until the async probe lands. */
    duration: number
    fps: number
    width: number
    height: number
    rotation: number
    hasAudio: boolean
    codec: string
    /** The low-res editing proxy's key in the OS cache (#1086), or "" when not
     *  optimized: "<size>-<modified seconds>-<32 hex>" of the source at
     *  proxyHeight (the video module's proxyCache). A missing or stale entry is
     *  rebuilt from the source; the proxy is never in the document. */
    proxyKey: string
    /** LEGACY: a proxy embedded IN the .mage (#410 round 4 to #1086), an asset
     *  ref, or "". Read as before; the next save with the source present moves
     *  it into the cache (proxyKey) and clears this. */
    proxyRef: string
    /** Use the proxy for playback when one exists. Export never uses it. */
    proxyEnabled: boolean
    /** Target height for optimized media (a re-optimize replaces proxyKey). */
    proxyHeight: number
}

/** Video node (source): the whole video held inside the document, as asset
 *  `assetRef` ("assets/<id>"). Plays from the OS video cache, written out of
 *  the .mage by a worker (the video module's embeddedMedia). The rest is the
 *  Video Proxy's: the probed metadata and the Optimize proxy. */
export interface VideoParams extends Omit<VideoProxyParams, "sourcePath" | "proxyRef"> {
    assetRef: string
}

/** Video Monitor node (preview player). Transport state lives in the native
 *  session, not in params. */
export interface VideoMonitorParams {
    /** Restart playback when the composition ends. */
    loop: boolean
    /** Preview output volume 0..1 (absent = 1). Playback-only (#415 A3). */
    volume?: number
    /** Mute the preview (absent = false). Playback-only (#415 A3). */
    muted?: boolean
    /** Show a transparency checkerboard behind the preview (#419 V2s). Opt-in,
     *  preview-only: the session copy gains __previewTransparent so the compositor
     *  clears transparent instead of the default opaque black. Export is unaffected.
     *  Only meaningful (and only surfaced) when the comp carries an alpha clip. */
    transparencyGrid?: boolean
}

/** Audio Source node (#415 rev). Unlike video (referenced by external path),
 *  audio files are small enough to EMBED in the .mage: assetRef is an
 *  assets/<id> asset ref, extracted to a temp file for native playback (the
 *  asset-ref invariant - only the ref persists). */
export interface AudioSourceParams {
    /** Embedded asset ref (assets/<id>). "" until the drop embeds the bytes. */
    assetRef: string
    /** Stable identity for clip resolution + relinking. */
    sourceGuid: string
    /** Probed metadata (0/"" until the drop's probe lands). */
    duration: number
    codec: string
}

/** Video Render node (#419 V2). Bakes its upstream IMAGE input over a duration
 *  into an IN-DOC video asset, then behaves as a video SOURCE (guid + poster +
 *  alt-drag to a Timeline). durationSec/fps are the render settings; assetRef +
 *  the baked raster (width/height) + sourceGuid + lastBakeAt are written by the
 *  bake. Un-baked = assetRef "" (empty state, "Render to create video"). */
export interface VideoRenderParams {
    /** Bake length in seconds (render setting; default 3). */
    durationSec: number
    /** Bake frame rate (render setting; default 30). */
    fps: number
    /** Embedded baked video ref (assets/<id>). "" until the first Render. */
    assetRef: string
    /** Stable identity for clip resolution + relinking (set at bake). */
    sourceGuid: string
    /** Baked raster (the upstream image's size, even-clamped). 0 until baked. */
    width: number
    height: number
    /** The duration/fps ACTUALLY baked (persisted at bake time). The descriptor
     *  uses these (not the pending durationSec/fps) so editing the render settings
     *  does not misrepresent the still-playable baked video; when they diverge
     *  from durationSec/fps the node shows the cheap staleness cue. 0 until baked. */
    bakeDurationSec: number
    bakeFps: number
    /** The upstream image node id feeding in-image AT bake time. When the current
     *  connection points at a different node, the node is stale (a cheap
     *  connection-changed cue beside bakeGraphHash). "" until baked. */
    bakeUpstreamId: string
    /** Content hash of the transitive upstream feed AT bake time (#419 V2 leg 2).
     *  When the current upstream graph content diverges, the node is stale. "" until baked. */
    bakeGraphHash: string
    /** Two-stream alpha bake (#419 V2b): a bake with any frame that is not
     *  opaque emits a LUMA-MATTE asset (alpha as grayscale) beside the COLOR one
     *  (assetRef, straight RGB), detected per frame (#1066); the executor wires
     *  the matte onto the clip's sourceRef so OUR compositors can reconstruct
     *  alpha. "" when every frame of the last bake was opaque. */
    bakeMatteRef?: string
    /** Wall-clock ms of the last successful bake. */
    lastBakeAt: number
}

/** Timelapse frame pacing (#554 Phase B). */
export type TimelapsePacing = "fit" | "asDrawn"

/** Timelapse node (#458 Phase 1). Bakes the connected Image node's paint
 *  history into an IN-DOC video asset - each history state becomes a frame,
 *  rendered read-only via the native `renderHistoryFrame` (the cursor never
 *  moves). After the bake it behaves as a video SOURCE exactly like Image to
 *  Video: the executor assembles a single-clip descriptor from the baked
 *  asset, so Monitors / Timelines / the Exporter consume it as any source.
 *
 *  Exact-duration UX: the picked length IS the video length (frame-rounded
 *  at the fixed 30fps timelapse clock); history states are resampled onto
 *  the frame timeline and the final-frame hold is carved out of the total
 *  (capped at 25%). Phase 1 coverage is bounded by the undo stack (the
 *  history tiers' shared budget, #766); the recording log (#461) extends
 *  it to the full session. */
export interface VideoTimelapseParams {
    /** Exact video length in seconds (render setting; default 30). Fit
     *  pacing only — As drawn derives its duration from the recording. */
    targetDurationSec: number
    /** Seconds holding the final frame at the end. Fit: carved out of the
     *  duration, capped at 25% of it. As drawn: additive (default 2). */
    holdLastSec: number
    /** Frame pacing (#554 Phase B). "fit" (default): history states are
     *  resampled onto the picked duration. "asDrawn": the recording's own
     *  timestamps drive the clock — realtime replay, duration derived,
     *  pauses over maxGapSec trimmed. Requires the recording log with
     *  timing data; bakes as "fit" otherwise (see bakePacing). */
    pacing: TimelapsePacing
    /** As-drawn only: inter-event pauses are clamped to this many seconds
     *  (default 3, floor 0.1). */
    maxGapSec: number
    /** Embedded baked video ref (assets/<id>). "" until the first Render. */
    assetRef: string
    /** Stable identity for clip resolution + relinking (minted on first bake,
     *  REUSED across re-bakes so placed Timeline clips update in place). */
    sourceGuid: string
    /** Baked raster (the source canvas dims, even-clamped). 0 until baked. */
    width: number
    height: number
    /** The values ACTUALLY baked (descriptor reads these; divergence from the
     *  live settings/history shows the staleness cue). 0/"" until baked. */
    bakeDurationSec: number
    bakeFps: number
    bakeFrameCount: number
    /** The pacing ACTUALLY baked — the EFFECTIVE one: an "asDrawn" pick
     *  without timing data bakes as "fit". A mismatch with the live
     *  effective pacing shows the staleness cue; maxGapSec edits alone do
     *  NOT (they are duration-like retiming knobs — the baked asset still
     *  honestly plays at its own pacing). */
    bakePacing: TimelapsePacing
    /** The pause clamp actually baked (0 when bakePacing is "fit"). */
    bakeMaxGapSec: number
    /** Upstream Image node id at bake time (connection-changed stale cue). */
    bakeUpstreamId: string
    /** What the bake read (video/timelapsePlan.ts timelapseSource): the
     *  recording's shape, or `${historySize}:${historyCursor}:${topSerial}`
     *  of the native canvas. New strokes, an undo, or undo then paint since =
     *  stale. */
    bakeHistoryHash: string
    /** Wall-clock ms of the last successful bake. */
    lastBakeAt: number
}

/** One frame of a Flipbook node (#469). Pixels live in a native
 *  per-frame Canvas (persisted as a `flipbook-<nodeId>-<frameId>.png`
 *  document asset); the params carry only identity + timing. */
export interface FlipbookFrame {
    /** Unique within the node; also names the frame's document asset. */
    id: string
    /** Playback hold in frames (>= 1). x2 = frame shows for 2/fps seconds. */
    hold: number
}

/** Flipbook node (#469). Frame-by-frame
 *  hand-drawn animation: an ordered list of paintable frames (one native
 *  Canvas each), the classic drawing loop (flip / onion skin / holds /
 *  in-node preview), and a video out port. Phase 3 bakes the frames into
 *  an IN-DOC H.264 asset (the Timelapse pattern) and the executor emits a
 *  single-clip descriptor over it; until baked the video out has nothing
 *  to play and names the Flipbook (pending, #1060). */
export interface FlipbookParams {
    /** Playback frame rate (default 12 — the classic drawing-on-twos base). */
    fps: number
    /** Loop preview playback (default true). */
    loop: boolean
    /** Frame canvas dims, shared by every frame (Image-node defaults). */
    width: number
    height: number
    /** Source-content marker of the last Frames-input import (the wired
     *  producer's descriptor revision, e.g. the baker's lastBakeAt). The
     *  on-node Import cue hides while the source still matches. */
    importedSourceRevision?: number
    /** Background input display opacity, 0-1 (edit-only; never in output).
     *  1 = pass-through (a wired white Image reads as pure white paper);
     *  rotoscopers dial it down. Slider lives in the gear popover.
     *  Absent on pre-P1 docs -> treat as 1. */
    backgroundOpacity?: number
    /** Canvas-area paper color, white by default (the dark node bg reads
     *  poorly); set via the node's right-click "Background Color". A wired Background input renders over it in the
     *  EDITOR only; in the baked video the paper fills the empty pixels.
     *  Absent -> "#ffffff". */
    backgroundColor?: string
    /** Paper opacity 0-1 (#476 alpha paper). Below 1 the paper renders
     *  translucent over a checkerboard while drawing, and Render Video
     *  bakes a two-stream alpha pair (color + luma-matte, the #419 V2b
     *  format) so the clip composites with transparency in Timelines /
     *  Monitors / exports. Absent -> 1 (opaque, single-stream bake). */
    paperOpacity?: number
    /** When true, the "+" button / N shortcut DUPLICATE the current frame
     *  instead of adding a blank one. Blank is the default since onion
     *  skinning covers the reference need; the context menu always offers
     *  both explicitly. Absent -> false. */
    newFrameDuplicates?: boolean
    /** Onion skinning master toggle (edit-only; never in output). */
    onionEnabled: boolean
    /** Ghost frames shown before/after the active frame. */
    onionBefore: number
    onionAfter: number
    /** Peak ghost opacity at distance 1; falls off per step. */
    onionOpacity: number
    /** Index of the active (edited) frame; persisted so a reopened doc
     *  lands where the user left off. */
    activeFrame: number
    /** Ordered frame list (index 0 plays first). */
    frames: FlipbookFrame[]
    // Phase 3 bake metadata (mirrors VideoTimelapseParams)
    /** Embedded baked video ref (assets/<id>). "" until the first bake. */
    assetRef: string
    /** Stable identity for clip resolution + relinking (minted on first bake,
     *  REUSED across re-bakes so placed Timeline clips update in place). */
    sourceGuid: string
    /** The values ACTUALLY baked (descriptor reads these; divergence from
     *  live params shows the staleness cue). 0 until baked. */
    bakeFps: number
    bakeFrameCount: number
    bakeDurationSec: number
    /** Content revision AT bake time. The live revision counter (bumped on
     *  every frame pixel mutation or frame-list op) is compared against this
     *  for the stale badge. */
    bakeRevision: number
    /** Two-stream alpha bake (#476): luma-matte companion asset written when
     *  the paper was translucent at bake time (the videoRender bakeMatteRef
     *  shape — see docs/archive/reviews/alpha-spike-419.md). "" / absent = opaque
     *  single-stream bake. */
    bakeMatteRef?: string
    /** Wall-clock ms of the last successful bake. */
    lastBakeAt: number
}

/** Frames to Video node (imageArray Phase 3). Assembles an input image array
 *  into an in-document H.264 video: Render materializes each entry, composites
 *  it over the background color, appends it (times its hold) to the native
 *  frame-export writer, then embeds the result; the pure executor serves a
 *  single-clip descriptor over it (the Flipbook source shape). */
export interface FramesToVideoParams {
    /** Playback frame rate (holds multiply per-frame duration). */
    fps: number
    /** Paper color composited under each (possibly transparent) frame. */
    backgroundColor: string
    // Bake metadata (written by useFramesToVideo, mirrors VideoRenderParams)
    /** Embedded baked video ref (assets/<id>). "" until the first Render. */
    assetRef: string
    /** Stable clip identity (minted on first render, reused across re-renders). */
    sourceGuid: string
    /** Baked raster (even-clamped). 0 until baked. */
    width: number
    height: number
    /** The values ACTUALLY baked (the descriptor reads these). 0 until baked. */
    bakeFps: number
    bakeFrameCount: number
    bakeDurationSec: number
    /** Input descriptor revision at bake time (stale cue vs the live feed). */
    bakeSourceRevision: number
    /** The upstream node feeding in-frames AT bake time. "" until baked. */
    bakeUpstreamId: string
    /** Wall-clock ms of the last successful render. */
    lastBakeAt: number
}

/** Video Exporter node. Encodes its input composition to a self-contained file
 *  (originals only, never proxies). Standard auto-generated param UI; the
 *  Export button drives the native export via useVideoExport. */
export interface VideoExporterParams {
    /** Output format. mp4/mov encode video; gif + png-seq are image formats
     *  (#449 leg 2). */
    container: "mp4" | "mov" | "gif" | "png-seq"
    /** Video codec. hevc-alpha (Mac-only) preserves transparency and forces
     *  the MOV container at export. Ignored by image containers. */
    codec: "h264" | "hevc" | "hevc-alpha"
    /** Encode quality (maps to a bits-per-pixel ladder natively). */
    quality: "low" | "medium" | "high"
    /** Destination path; the export flow writes it back (undoable), like the
     *  image Export node. "" until the first successful export. */
    filePath: string
    // Output overrides (#449 leg 1). All optional: pre-#449 docs are
    // unchanged and absent = "composition" (no override).
    /** Output resolution: "comp" / tier short-side ("2160"/"1080"/"720") /
     *  "custom". Applied as a descriptor rewrite at export time. */
    resolution?: string
    /** Custom output raster (even-clamped); used when resolution = "custom". */
    customWidth?: number
    customHeight?: number
    /** Output frame rate: "comp" or "24"/"25"/"30"/"50"/"60". */
    fps?: string
    /** Advanced: explicit average video bitrate in kbps. 0/absent = the
     *  automatic quality ladder. */
    bitrateKbps?: number
    /** Delivery preset select. Purely a fill trigger (alsoSet writes the
     *  fields); the export flow never reads it. */
    preset?: string
    /** An agent's export outcome (MCP triggerButton with args.path): { at,
     *  path } once written, { at, error } when refused or failed. The
     *  exportButton completion contract watches it. A person's export never
     *  writes it. */
    exportResult?: { at: number; path?: string; error?: string }
}

/** Video Timeline node. Clips live in params (undo + serialization for free)
 *  and reference their source by GUID; the executor resolves each guid against
 *  the node's video inputs at execute time. */
export interface VideoTimelineParams {
    tracks: TimelineTrack[]
    /** Composition raster + frame rate for the output descriptor. */
    width: number
    height: number
    fps: number
    /** Clip-pill text labels. OFF by default: they cover keyframe ticks and
     *  envelope chrome (#444 feedback). Toggled from the clip context menu. */
    showClipLabels?: boolean
}

export type SignalBindableParam = typeof SIGNAL_BINDABLE_PARAMS[number]

/** One clip field driven by a named channel on this timeline. It names a
 *  CHANNEL, not a port: a channel can come from a clip's own subgraph rather
 *  than a wire, and naming it is what lets three split pieces of one narration
 *  feed one driver (docs/signal-design.md). */
export interface SignalBinding {
    param: SignalBindableParam
    /** Channel name: a subgraph's signal output port label, or "Signal N" for
     *  a wired input port. */
    channel: string
}

/** One clip on a timeline track. Sources by GUID (resolved at execute). */
export interface TimelineClip {
    id: string
    sourceGuid: string
    timelineStart: number
    duration: number
    sourceIn: number
    speed: number
    // Audio (#415). All optional; absent = the pre-audio default.
    /** "video" (absent) or "audio"; must match the track kind. */
    kind?: TrackKind
    /** LINEAR gain 0..2 (absent = 1). */
    volume?: number
    /** Silence this clip (absent = false). */
    muted?: boolean
    /** VIDEO clips: whether the implicit embedded audio plays (absent = TRUE). */
    audioEnabled?: boolean
    /** Legacy A/V link (linked pairs were dropped; never written). A VIDEO
     *  clip carrying one keeps its embedded audio off at execute. */
    linkId?: string
    // Transforms / fit / fades (#419 V1). All optional; absent = default.
    /** Fit mode (absent = "fit"). VIDEO-clip concept. */
    fit?: ClipFitMode
    /** Transform composed onto the fitted position. VIDEO-clip concept. */
    transform?: ClipTransform
    /** Fade in / out seconds (>= 0; combined <= duration). Video opacity + audio gain. */
    fadeInSec?: number
    fadeOutSec?: number
    /** Volume envelope (#448 L1a): clip-relative (t, v) points, sorted.
     *  Replaces the flat `volume`; fades multiply; muted silences. */
    volumeRamps?: VolumeRampPoint[]
    /** Transform keyframes (#448 L1b): clip-relative full snapshots, sorted.
     *  Replace the static transform. VIDEO-clip concept. */
    transformKeys?: TransformKey[]
    /** Same-lane dissolve at this clip's OUT junction (#446). Valid only while
     *  a next clip sits flush against this clip's end on the same lane; the
     *  commit path prunes/re-clamps via normalizeTransitions and engines
     *  ignore invalid entries. VIDEO clips only. */
    transitionOut?: TransitionOut
    /** Signal subgraph carried by this clip (docs/signal-design.md): a REF to a
     *  board subgraph node whose input is this clip's media and whose output is
     *  a named signal channel. A shared reference: editing the subgraph
     *  changes every clip that uses it, and Make Unique is the exception.
     *
     *  It runs over THIS clip's source window, placed at THIS clip's
     *  timelineStart, which is what makes trim / split / move / delete / speed
     *  need no correction. Absent = pre-signal, byte-identical. */
    signalGraph?: { ref: string }
    /** Signal bindings (docs/signal-design.md): a named channel on the Video
     *  Timeline drives one transform field of this clip. The
     *  timeline EXECUTOR lowers each bound channel into `transformKeys` over
     *  the clip window, so the descriptor, the schema and both native engines
     *  never see a binding - which is what makes preview equal export here by
     *  construction rather than by a second implementation.
     *
     *  Bound fields OVERRIDE; unbound fields of each generated key come from
     *  `transformAtTime`, so a manual keyframe and a bound field compose
     *  instead of fighting. Absent = pre-signal, byte-identical. */
    signalBindings?: SignalBinding[]
    /** Loop (#477): the clip's right edge may extend past the source length;
     *  the source wraps (full-source wrap from sourceIn, then from 0). The
     *  timeline EXECUTOR lowers a looped clip into plain contiguous segments
     *  (expandLoopedTimelineClip) so the descriptor and both native engines
     *  never see the flag. Absent = false. */
    loop?: boolean
}

/** A horizontal lane of non-overlapping clips, sorted by timelineStart. Video
 *  tracks composite top-wins; audio tracks MIX. */
export interface TimelineTrack {
    clips: TimelineClip[]
    /** "video" (absent) or "audio". */
    kind?: TrackKind
    /** Audio tracks: mute the whole track (absent = false). */
    muted?: boolean
    /** Audio tracks: solo (any solo -> non-solo audio tracks silent). */
    solo?: boolean
    /** Lane enabled (absent = true). A DISABLED lane's clips are dropped entirely
     *  from the baked descriptor - layer visibility (#419 V1e). */
    enabled?: boolean
}
