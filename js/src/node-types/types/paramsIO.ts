// Input / Output node parameter shapes
//
// Type-only, no runtime imports, so the document <-> nodes cycle stays broken
// (#434). Re-exported through index.ts.

import type { Layer } from "./index"

/** Here so node-param types needn't reach into `nodes/io/export/`; the
 *  `EXPORT_FORMATS` runtime array lives in `nodes/io/export/formats.ts`.
 *  Re-exported by index.ts. */
export type ExportFormat = "png" | "jpeg" | "webp" | "tiff" | "exr"
import type { TrimValue, VectorAnchor, EllipseArc } from "../../graph-model"
import type { MeshCamera } from "../../magerie"

export interface ImageParams {
    assetRef: string
    /** Blank images (no assetRef) */
    canvasWidth?: number
    canvasHeight?: number
    /** Bumped per stroke, to force a pipeline re-run */
    paintVersion?: number
    /** Ignores upstream input: the canvas keeps its current state */
    locked?: boolean
    /** Bottom to top; undefined = a single layer. */
    layers?: Layer[]
    activeLayerId?: string
    /** Retired and ignored (#461, #766): saved documents may still carry it. */
    historyRetentionCap?: number | null
    /** The full-session composite-space log the Timelapse node bakes from
     *  (#461). undefined/true = record (default); false = off. Applied at
     *  session creation and live from the History popover. */
    timelapseRecording?: boolean
    /** "Record brush motion" (#554): the log also captures the stroke forming
     *  (frame-paced DabDelta events, up to 30/sec) so an As-drawn bake replays
     *  smooth motion. Off by default: ~0.1-1 MB per pen-down second. Needs
     *  timelapseRecording. */
    timelapseDabRecording?: boolean
    /** Bumped when the node starts a fresh paint session (on disconnect-bake of
     *  an upstream wire), so the History scrubber reads fresh while pre-bake
     *  strokes stay undoable. The ActionLog scope is `node:<id>` at epoch 0,
     *  `node:<id>:<epoch>` after (`imagePaintScope`). */
    historyEpoch?: number
}

export interface ExportParams {
    format?: ExportFormat
    /** "pictureCode" also writes the chain behind it as OJPlay code, a .ts
     *  beside the picture (app/ojplayCode.ts). */
    code?: "picture" | "pictureCode"
    /** Lossy formats, 1-100 */
    quality?: number
    /** Suffix convention for a Material export's per-channel files (#587).
     *  Ignored for a plain image export. */
    channelNaming?: "substance" | "unreal" | "plain"
    /** Set: Export writes without prompting. Empty: the first export asks and
     *  stores the path here. For a Material export it is the BASE path, each
     *  channel adding its suffix, so a stored `brass_basecolor.png` re-exports
     *  the set rather than compounding suffixes. */
    filePath?: string
    /** The last export's note when the Alpha input is wired (resampled, or
     *  ignored by JPEG). Written by the Export button. */
    status?: string
}

/**
 * TRS for a state override in FRAME-LOCAL coordinates (world minus the frame
 * origin, as `_members` anchors are), so overrides survive frame moves. A
 * structural copy of `PathTransform` (js/src/vector/types.ts) on purpose: this
 * module is a type-only leaf. M = T(translate).T(pivot).R.S.T(-pivot).
 */
export interface FrameStateTransform {
    pivot: { x: number; y: number }
    translate: { x: number; y: number }
    scale: { x: number; y: number }
    rotation: number
}

/** One element's override in a frame state; an absent field, or no entry,
 *  means the base value. */
export interface FrameStateOverride {
    transform?: FrameStateTransform
    /** Resolved trim (Keyframes only; States never write it). Carried on the
     *  render-data record so the board and the raster cut the same arc. */
    trim?: TrimValue
    /** Resolved paint (Keyframes only). */
    style?: StyleOverride
    /** Resolved morph delta (Keyframes only, #636); applied to the base
     *  anchors BEFORE the transform and the trim. */
    anchors?: VectorAnchor[]
    /** Resolved arc (Keyframes only): the anchors are made again from it,
     *  in place of the morph (vector/arc.ts posedAnchors). */
    arc?: EllipseArc
    /** 0..1 multiplier over the element's painted alpha. Default 1. */
    opacity?: number
    /** false hides the element in this state (exit/enter across states). */
    visible?: boolean
}

/**
 * One arrangement of the frame's elements
 * (docs/archive/design/frame-states-design.md). State 0 is the BASE: geometry
 * is edited only there, and its overrides stay empty by construction, so the
 * uniform type keeps evaluation branch-free.
 */
export interface FrameState {
    id: string
    /** The UI shows "State <n>" when absent. */
    name?: string
    /** Seconds this arrangement holds before the next transition. */
    holdSec: number
    overrides: Record<string, FrameStateOverride>
}

/** The transition states[i] -> states[i+1]. */
export interface FrameStateTransition {
    /** Perceptual spring duration, seconds. */
    duration: number
    /** -1..1; 0 = smooth settle, >0 springs past the target. */
    bounce: number
    /** TOTAL seconds distributed across elements (GSAP "amount" semantics). */
    stagger: number
    staggerFrom: "start" | "end" | "center" | "edges" | "random"
    /** Minted at creation: random stagger must never call Math.random at eval. */
    staggerSeed: number
    /** Default animation for unmatched / visibility-flipped elements. */
    enterExit: "fade" | "fadeScale" | "slideUp" | "slideDown" | "slideLeft" | "slideRight"
}

// Frame Keyframes (docs/frame-keyframes-design.md, #631)
// The Frame's second animation mode: per member and channel, keys over
// continuous seconds. Values are overrides of base as a state override's are
// (translate delta, scale and opacity multipliers, rotation delta), about the
// bbox-centre pivot recorded on the track.

export type KeyChannel = "translate" | "scale" | "rotation" | "opacity" | "visible" | "trim" | "fill" | "stroke" | "strokeWidth" | "anchors" | "arc"

/** Resolved paint overrides (#635). ABSOLUTE (a key holds the colour, not a
 *  delta): a keyed field beats the member's style, unkeyed ones follow base
 *  restyling. */
export interface StyleOverride {
    /** "#rrggbb" / "#rrggbbaa" / "none". */
    fill?: string
    stroke?: string
    /** World units. */
    strokeWidth?: number
}

/** Easing of the segment LEAVING a key (AE convention). Absent = ease-in-out.
 *  Bezier handles are the CSS cubic-bezier form; y is unclamped so overshoot
 *  (bounce, anticipation) is expressible. */
export type KeyEase =
    | { kind: "linear" }
    | { kind: "hold" }
    | { kind: "bezier"; x1: number; y1: number; x2: number; y2: number }

export interface Keyframe<V> {
    /** Seconds. */
    t: number
    v: V
    ease?: KeyEase
}

export interface MemberKeyTracks {
    /** Frame-local bbox centre the transform channels pivot about; recorded
     *  on the first transform key so readers need no member geometry. */
    pivot?: { x: number; y: number }
    translate?: Keyframe<{ x: number; y: number }>[]
    scale?: Keyframe<{ x: number; y: number }>[]
    rotation?: Keyframe<number>[]
    opacity?: Keyframe<number>[]
    /** Hold semantics always (a boolean never tweens). */
    visible?: Keyframe<boolean>[]
    /** #635: start / end fractions + offset turns. */
    trim?: Keyframe<TrimValue>[]
    /** Path morph (#636): per-anchor DELTAS from the member's base anchors
     *  (vector/morph.ts). Empty = identity. Paths only. */
    anchors?: Keyframe<VectorAnchor[]>[]
    /** Paint channels (#635), absolute values. */
    fill?: Keyframe<string>[]
    stroke?: Keyframe<string>[]
    strokeWidth?: Keyframe<number>[]
    /** An ellipse's arc (vector/arc.ts), absolute as stored: each value
     *  lerps, and the pose makes the anchors again from it. Paths only. */
    arc?: Keyframe<EllipseArc>[]
}

export interface FrameKeyframes {
    /** Display + snap grid only; the bake rate is the bake constant. Default 30. */
    fps?: number
    /** Seconds; absent = auto (the last key). */
    duration?: number
    /** Default true. */
    loop?: boolean
    /** The authoring playhead, seconds. Written FINAL + TRANSIENT like
     *  `activeState` (reaches the UI, never undo history): THE RULE's write
     *  target, and what the idle raster and board render. Default 0. */
    playhead?: number
    tracks: Record<string, MemberKeyTracks>
}

/** One ruler guide: axis "x" is a vertical line at x = `at` (Frame-local). */
export interface FrameGuide {
    id: string
    axis: "x" | "y"
    at: number
}

export interface VectorFrameParams {
    /** World units: the on-board body and the base raster width. */
    width: number
    /** World units. */
    height: number
    /** CSS colour for the body and the raster bg. Default "#ffffff". */
    backgroundColor?: string
    /** Clip members and the raster to the frame rect. Default true. */
    clipContents?: boolean
    /** Smart-alignment choices (⋮ settings); absent keys are on. */
    snap?: { shapes?: boolean; frame?: boolean; pixels?: boolean; distances?: boolean }
    /** Ruler guides, Frame-local; members snap to them while rulers show,
     *  under `snap.frame`. Absent: none. */
    guides?: FrameGuide[]
    /** "fitContent" tracks the members' bounds. Default "fixed". */
    sizeMode?: "fixed" | "fitContent"
    /** Raster scale (default 2) for documents with no `outputWidth` /
     *  `outputHeight`. Never user-facing. */
    pixelRatio?: number
    /**
     * Output resolution in PIXELS (as Image's `canvasWidth/Height`);
     * `width`/`height` stay the world size. Absent = `width * pixelRatio`.
     * The corner Scale gesture leaves these alone; a window resize
     * (`setVectorFrameSize`) scales them proportionally, keeping the pixel
     * ratio.
     */
    outputWidth?: number
    outputHeight?: number
    /** Bottom to top: the pill list and paint order. */
    memberOrder?: string[]
    /** Absent or empty = a plain frame, no states UI. Index 0 is the base;
     *  `activeState` picks the rendered one. */
    states?: FrameState[]
    /** transitions[i] animates states[i] -> states[i+1]. */
    transitions?: FrameStateTransition[]
    /** Index into `states`. Default 0. */
    activeState?: number
    /** Default true. */
    loop?: boolean
    /** Absent until the first animation action sets it. The modes are
     *  exclusive: executor, board preview and bake dispatch on this and
     *  consume one resolved-member map either way. */
    animationMode?: "states" | "keyframes"
    /** #631. Absent until the mode is set. */
    keyframes?: FrameKeyframes
    /** The bake's embedded H.264 ref (#539); absent = un-baked. */
    assetRef?: string
    /** Minted on the first bake and REUSED on re-bakes, so placed Timeline
     *  clips resolve the new asset in place. */
    sourceGuid?: string
    bakeFps?: number
    /** Seconds; also the Timeline drop contract's duration key
     *  (resolveVideoDropSource). */
    bakeDurationSec?: number
    /** The MP4's ACTUAL pixel size. Recomputing it from the frame's current
     *  size would declare the wrong resolution after any size or pixelRatio
     *  change (#573 doubled every older bake). Older bakes get it stamped by
     *  the migration from the pre-#573 formula. */
    bakeWidth?: number
    bakeHeight?: number
    /** Content hash (states + transitions + base members) at bake time. */
    bakeRevision?: string
    /** The luma-matte companion of a bake whose background wasn't opaque
     *  (frameBakesAlpha); "" or absent = opaque single stream. */
    bakeMatteRef?: string
    lastBakeAt?: number
    /** Outcome of the last agent Export Lottie press (the path rides on the
     *  press, never the node): the written path plus a loss note for dropped
     *  text or image members, or the refusal. */
    lottieExportResult?: { at: number; path?: string; error?: string; note?: string }
}

export interface TextNodeParams { text: string }

// The source text lives on an upstream Text node.
export type MarkdownNodeParams = Record<string, never>

/** Webpage (#1089): the last render, written quietly (no undo entry, but
 *  content: it dirties the document) when one lands. */
export interface WebpageRender {
    /** The last good render, embedded (an asset ref). */
    asset: string
    /** The address and CSS size it shows. */
    url: string
    width: number
    height: number
    /** When it was taken (ms since the epoch). */
    at: number
    title: string
    /** The cap was hit: the page was still loading. */
    timedOut: boolean
    /** Why the latest attempt failed ("" when it rendered); the asset stays
     *  the last good one. */
    error: string
    /** The whole page (height = the page's, up to the cap); absent before P2. */
    fullPage?: boolean
    /** The full page stopped at the cap: the page goes on below. */
    capped?: boolean
}

/** Webpage video mode: the card's poster as the board last fetched it, kept
 *  so an offline open still shows it, on boards too.
 *  Written quietly: no undo entry, and it does not dirty the document (it
 *  rides the next save). A live fetch replaces it. */
export interface WebpagePoster {
    /** The video it belongs to (`<host>-<id>`); another video's is ignored. */
    key: string
    title: string
    author: string
    thumbnailUrl: string
    width: number
    height: number
    durationSec?: number
    /** The thumbnail's bytes, embedded (an asset ref); "" when there were none. */
    thumbnail: string
}

/** Webpage (#1089): the address the person set, and its last render. */
export interface WebpageNodeParams {
    url: string
    render: WebpageRender | null
    /** Video mode: the poster last fetched (absent before any fetch). */
    poster?: WebpagePoster
    /** Render the whole page, not just the node's height (P2). */
    fullPage?: boolean
}

// Shell sessions are never serialized (#561), and nothing saved starts one:
// only the person's add does, through an ask held in the session (#1384).
export interface TerminalNodeParams {
    fontSize: number
}

// The workbook is native, one per node (sheet/sheetDirectory.ts), not
// a param (#1088).
export interface SpreadsheetNodeParams {
    fontSize: number
}

// A Mesh node (docs/design/3d-mesh.md section 3.3). The mesh itself is
// native, one per node (mesh/meshDirectory.ts), saved as an asset, its
// origin with it; params hold what is not the mesh.

/** An image plane of a Mesh node (docs/design/3d-character-workflow.md,
 *  Set A 1): an Image node's picture standing behind the mesh in the 3D
 *  editor's view along one axis. */
export interface MeshImagePlane {
    /** The Image node (or any node with a picture output) by id. */
    image: string
    /** Metres tall, at the picture's aspect. */
    height: number
    /** Metres along the picture's right from the middle. */
    across?: number
    /** Metres from the ground to its bottom edge (Top: its centre). */
    up?: number
    /** 0 to 1; default 0.5. */
    opacity?: number
    /** Flipped left to right. */
    flip?: boolean
}

export interface MeshNodeParams {
    /** The preview's orbit camera; absent members frame the mesh. */
    camera?: Partial<MeshCamera>
    /** Image planes for the 3D editor, one an axis at most. */
    planes?: { front?: MeshImagePlane; side?: MeshImagePlane; top?: MeshImagePlane }
    /** The mesh's material slot count, 1 to 32 (docs/design/3d-material-slots.md
     *  section 2): which Material inputs show. The mesh holds the slots; the
     *  slots op and the import keep this in step. Absent: 1. */
    materialSlots?: number
}

/** The Skeleton node (nodes/3d/skeleton): its joints live in the engine by
 *  node id, not in params. */
export interface SkeletonNodeParams {
    /** The editor's orbit camera; absent members frame the joints. */
    camera?: Partial<MeshCamera>
    /** Mesh inputs shown: one past the highest wired (absent: 1). */
    meshes?: number
}

/** The Scene node (nodes/3d/scene): objects over held meshes, the scene
 *  native by node id (js/src/scene), not a param. */
export interface SceneNodeParams {
    /** The preview's orbit camera; absent members frame the scene. */
    camera?: Partial<MeshCamera>
    /** Objects inputs shown: one past the highest wired (absent: 1). */
    objects?: number
}

/** The Effect node (nodes/3d/effect, docs/design/effect-node.md): the
 *  effect native by node id (js/src/effect), not a param. */
export interface EffectNodeParams {
    /** Texture inputs shown: one past the highest wired (absent: 1). */
    textures?: number
    /** Frames inputs shown, the same way. */
    frames?: number
}

/** The Torso node (nodes/3d/body/torso, docs/design/3d-body-parts.md
 *  section 4): its dials, read by the native bodyPart op as they are, the
 *  three counts as text for their menus. */
export interface BodyTorsoParams {
    base: "0" | "1" | "2"  // the mesh: 0 Auto (by Sex: the classic man below 50%, the reference woman from 50%), 1 the reference man, 2 the reference woman
    /** Body Type preset. Purely a fill trigger (alsoSet writes the dials,
     *  which stay editable); the bodyPart op never reads it. */
    bodyType: "standard" | "buff" | "skinny" | "fat"
    /** No control since v3: Base decides it (the Man's 0, the Woman's 1).
     *  Written by a Base pick; kept only from a board saved with an
     *  in-between value, which builds as it was saved. */
    sex?: number
    weight: number
    muscle: number
    length: number
    age: number
    hipHeight: number
    shoulders: number
    chest: number
    waist: number
    hips: number
    depth: number
    belly: number
    bust: number
    slope: number
    neck: number
    waistHeight: number
    roundness: number
    spine: number
    /** Arm inputs shown: 2 (Arm R too) once Arm is wired (absent: 1). */
    arms?: number
    /** Leg inputs shown: 2 (Leg R too) once Leg is wired (absent: 1). */
    legs?: number
}

/** The Arm node (nodes/3d/body/arm, docs/design/3d-body-parts.md DESIGN
 *  section 2): a standalone part's dials, read by the native bodyPart op,
 *  the choices as text for their menus. */
export interface BodyArmParams {
    /** The Body section (nodes/3d/body/dials.ts): the part's own body.
     *  bodyType is a fill trigger only (alsoSet writes Weight and Muscle). */
    base: "1" | "2"  // 1 the reference man, 2 the reference woman
    bodyType: "standard" | "buff" | "skinny" | "fat"
    weight: number
    muscle: number
    age: number
    length: number
    elbow: number
    thickness: number
    bulge: number
    wrist: number
    angle: number
    bend: number
}

/** The Leg node (nodes/3d/body/leg, docs/design/3d-body-parts.md DESIGN
 *  section 2): a leg standing alone. Its Body section (base, bodyType,
 *  weight, muscle, age; ../dials.ts) and its own dials, read by the native
 *  bodyPart op, the choices as text for their menus. */
export interface BodyLegParams {
    base: "1" | "2"  // 1 the reference man, 2 the reference woman
    bodyType: "standard" | "buff" | "skinny" | "fat"  // the node's: fills weight and muscle
    weight: number
    muscle: number
    age: number
    length: number
    knee: number
    thickness: number
    bulge: number
    ankle: number
    angle: number
    bend: number
}

/** The Hand node (nodes/3d/body/hand, docs/design/3d-body-parts.md DESIGN
 *  section 2): a standalone part's dials, read by the native bodyPart op,
 *  the choices as text for their menus. */
export interface BodyHandParams {
    /** The Body section (nodes/3d/body/dials.ts): the part's own body.
     *  bodyType is a fill trigger only (alsoSet writes Weight and Muscle). */
    base: "1" | "2"  // 1 the reference man, 2 the reference woman
    bodyType: "standard" | "buff" | "skinny" | "fat"
    weight: number
    muscle: number
    age: number
    wrist: number
    length: number
    width: number
    thickness: number
    palm: number
    curl: number
    spread: number
    thumb: number
}

/** The Foot node (nodes/3d/body/foot, docs/design/3d-body-parts.md section 11):
 *  its dials, read by the native bodyPart op, the choices as text for their
 *  menus. */
export interface BodyFootParams {
    base: "1" | "2"  // the Body section (../dials.ts): 1 the reference man, 2 the reference woman
    bodyType: "standard" | "buff" | "skinny" | "fat"  // the node's: fills weight and muscle
    weight: number
    muscle: number
    age: number
    ankle: number  // the ankle rim's size, the Leg's Ankle twin
    length: number
    width: number
    height: number
    ball: number
    toeOut: number
}

/** The Head node (nodes/3d/body/head, docs/design/3d-body-parts.md, DESIGN
 *  section 2): standalone, its Body section (the Torso's keys) and its own
 *  dials, read by the native bodyPart op. */
export interface BodyHeadParams {
    base: "1" | "2"  // 1 the reference man, 2 the reference woman
    bodyType: "standard" | "buff" | "skinny" | "fat"
    weight: number
    muscle: number
    age: number
    size: number
    width: number
    jaw: number
    brow: number
    neck: number
}

/** The Weapon node (nodes/3d/weapon, docs/design/3d-body-parts.md, the
 *  Weapon section): standalone, read by the native bodyPart op. */
export interface BodyWeaponParams {
    kind: "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8"  // Greatsword, Ladle, Wand, Spellbook, Shield, Sword, Dagger, Staff, Bow
    length: number
    width: number
    grip: number
}

/** The Bake node (nodes/3d/bake): maps of a mesh's surface in its UVs. */
/** A Bake node's slot: a material slot, 0-based, or every face. */
export type BakeSlot = "all" | `${number}`

export interface BakeNodeParams {
    /** The maps' width and height in pixels. */
    size: "256" | "512" | "1024" | "2048" | "4096"
    /** Pixels an island's values carry past its edge. */
    bleed: number
    /** Occlusion rays a pixel. */
    samples: number
    /** An occlusion ray's reach in metres; 0 is past the whole mesh. */
    distance: number
    /** How far in or out of the mesh the High is looked for, metres; 0 a
     *  twentieth of the mesh's size. Absent reads as 0. */
    reach?: number
    /** Whose picture the maps are for: one material slot's parts (0-based),
     *  or "all", every face in one layout. Absent reads as "all" (a node
     *  saved before the param); a new node takes the first slot. */
    slot?: BakeSlot
}

export interface NumberNodeParams {
    mode: "scalar" | "vec2" | "vec3" | "vec4"
    /** Scalar mode */
    value: number
    /** The vector modes use the components they have */
    x: number
    y: number
    z: number
    w: number
    /** Scalar mode: Value shows as a slider from min to max (soft limits:
     *  a typed value may pass them). Off, it drags at its step. */
    range?: boolean
    min?: number
    max?: number
}

export interface ColorNodeParams {
    /** Hex */
    color: string
}

/** The subgraph INPUT primitive that becomes a `video` port
 *  (docs/signal-design.md). What it carries comes from the clip carrying the
 *  subgraph, or from the wire on the board. */
export type ClipMediaParams = Record<string, never>

/** The subgraph OUTPUT primitive that becomes a `signal` port. The channel
 *  name is the node's label, so there is no second naming surface. */
export type SignalNodeParams = Record<string, never>

export interface BooleanNodeParams {
    value: boolean
}

/** Seed node: a word, turned into the seed number it outputs. */
export interface SeedNodeParams {
    text: string
}

/**
 * Publish node (#566): pushes one of the document's exported assets to
 * magerie.com/share. `source` is a node id from the document asset registry;
 * `status` and `url` are read-only rows the node writes itself.
 */
export interface PublishParams {
    /** Node id of the exported asset to publish; "" = nothing chosen. */
    source: string
    /** Read-only status line ("Publishing: Brush \"Dry Chalk\""). */
    status: string
    /** Item title. Empty = fall back to the asset's own label. */
    title: string
    description: string
    /** Comma-separated; normalized at publish time. */
    tags: string
    /** "unlisted" | "public" - author intent, not index membership. */
    visibility: string
    license: string
    /** Retired; a valid key because saved documents carry it. */
    allowFork: boolean
    /** Retired for `category` (#602); a valid key because saved documents
     *  carry it. */
    disableDownload: boolean
    /** The author's ONE choice: portfolio | supplies | unlisted | private.
     *  Maps onto `presentation` + `visibility` (#602). */
    category: string
    /** portfolio | supplies. Retained, not rendered: `category` writes it only
     *  when the author picks Portfolio or Supplies, so choosing Unlisted or
     *  Private cannot silently strip copyability. */
    presentation: string
    /** Live page URL, written after a successful publish. */
    url: string
    /** Drives the Sign in button's visibility. Set when a publish is refused
     *  for want of a session, cleared on any other outcome. */
    needsSignIn?: boolean
    /** The last published item's short id, for Manage: the OWNER page
     *  (/s/{id}/edit), where `url` is the PUBLIC one (/s/{id}). */
    manageShortId: string
    /** Manage fallback for an item published before short ids
     *  (/account/share/{slug} still redirects). */
    manageSlug: string
    /** Gates Manage. Its own boolean because `visibleWhen` matches exact
     *  values and cannot test "non-empty" (as with `needsSignIn`). */
    published: boolean
}
