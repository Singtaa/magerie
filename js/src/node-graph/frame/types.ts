// node-graph/frame: the module's public types (#926 A8).

import type { PointEdit, ResolvedMask, vectorStyleToPathStyle } from "../../vector"
import type { FrameClipGroup, FrameImageRender, FrameTextRender, PathGradients, PathTransform } from "./frameRenderItems"
import type { FrameStateOverride, FrameStateTransform, VectorFrameParams } from "../../node-types"
import type { JointLive } from "./jointLive"
import type { UseMemberClipboardResult } from "./useMemberClipboard"
import type { UseMemberDuplicateResult } from "./useMemberDuplicate"
import type { KeyboardEvent, MagnifyEvent, PointerEvent, ScrollEvent } from "../../styles"
import type { Dispatch, MutableRefObject, ReactElement, SetStateAction } from "react"
import type { PropMirror, TextStylePatch } from "../hooks/types"
import type { NodeGraphAction, TextToolDefaults, VectorMemberAction } from "../types"
import type { Connection, EllipseArc, FrameImageElement, FrameImageSource, GraphNode, TextObject, VectorAnchor, VectorGroup, VectorGroupTransform, VectorPath, VectorPathStyle } from "../../graph-model"
import type { AlignMode, Box, DistributeAxis, SnapAxes } from "../../frame-snap"
import type { AnchorSnapSession, FrameGuides, GroupDragMembers, HandleSnapSession, MoveSnapSession, SettleShow } from "./useFrameSnap"
import type { FrameHover } from "./frameHover"
import type { FrameSpacing } from "./useMemberAlign"
import type { ChangePhase, PressTime } from "../../utils"
import type { ArcTarget, MemberFieldsPatch, MemberFieldsSnapshot } from "./useMemberFields"
import type { Affine, Bounds } from "../../frame-hierarchy"
import type { GroupMoveMember } from "./vectorGroupMove"
import type { MemberTransformHandle } from "./useMemberTransform"
import type { UseVectorStyleBarResult } from "./useVectorStyleBar"
import type { FrameMeasureHandlers } from "./useFrameMeasure"
import type { FrameAction } from "./frameActionPolicy"
import type { NodeLiveRect } from "../interactionStore"

export interface CommittedVectorPath {
    id: string
    d: string
    /** Line-end heads (#847), filled in the stroke's paint beside `d`, which
     *  is cut back under them. Present whenever the style asks for heads, ""
     *  when none draws at this tick, so the playback lane always has the
     *  element to write. */
    heads?: string
    style: ReturnType<typeof vectorStyleToPathStyle>
    /** Gradient paints, when either is a ramp rather than a colour (#639 A4). */
    grad?: PathGradients
    /** Override TRS applied NATIVELY (playback fast lane):
     *  the path keeps its cached tessellation and a zero-size wrapper carries
     *  M(x) = RS(x - pivot) + pivot + t as a transform about the pivot. Only
     *  a trim (geometry change) rebuilds `d`. Coordinates are in the item's
     *  own space (frame-local inside a clip box, world otherwise). */
    xf?: PathTransform
}

/** One paintable member on the board, in tree order. `maskGroupId` (#638) is
 *  the innermost masked ancestor group: adjacent items sharing it render inside
 *  one masked wrapper View, so a mask clips the GROUP, which is what makes a
 *  partial-alpha mask correct where the group's members overlap.
 *  `laneManaged` marks a member the native playback lane rewrites per tick: it
 *  mounts even when hidden, so the lane has an element to bring back (#640). */
export type FrameRenderItem = { maskGroupId?: string; laneManaged?: boolean } & (
    | { path: CommittedVectorPath }
    | { image: FrameImageRender }
    | { text: FrameTextRender }
)

export interface FrameRenderLists {
    /** Wild paths (no frame), document order. */
    flat: FrameRenderItem[]
    clipGroups: FrameClipGroup[]
    flatFrames: Array<{ frameId: string; items: FrameRenderItem[] }>
    /** frameId -> (masked group id -> masks resolved at this tick). */
    frameMasks: Map<string, Map<string, ResolvedMask[]>>
}

/**
 * Overrides are FRAME-LOCAL, so world rendering rebases around the frame's
 * origin. Every frame with a NON-BASE active state gets an entry, even with no
 * overrides.
 */
export interface FrameStateRenderData {
    origin: { x: number; y: number }
    overrides: Record<string, FrameStateOverride>
    /** No ANCHOR editing for this frame's members: a non-base state is
     *  selected (THE STATES RULE) or the frame is playing. Named for the effect:
     *  an animating member handed to the edit overlay renders at its BASE
     *  position and drops out of the animation. Map presence proves nothing
     *  (the base can carry presentation overrides); read this. */
    suppressAnchorEdit: boolean
    /** Members that KEEP anchor editing under `suppressAnchorEdit`: no
     *  transform / trim keys, so they draw at base geometry (+ morph) where the
     *  edit overlay does, and an anchor drag past playhead 0 is a morph key.
     *  Absent = every member. */
    anchorEditMembers?: ReadonlySet<string>
    /** Playback / scrub: transform overrides apply NATIVELY (a wrapper about
     *  the pivot, tessellation cached) instead of rewriting anchors per tick.
     *  Idle authoring rewrites geometry so getPathBounds (which ignores ancestor
     *  transforms) stays truthful. */
    liveTransforms?: boolean
    /** This frame is PLAYING through the native lane (hooks/useFramePlaybackLane):
     *  React renders its members once, and every tick after that is an
     *  imperative write on the native elements. The render lists are built
     *  structurally complete for it - invisible and trimmed-away members are
     *  emitted with an empty `d` rather than culled, since the lane cannot
     *  create an element React never made - and never carry an `xf` wrapper,
     *  because the lane writes absolute geometry. */
    nativeLane?: boolean
    /** Bumped at every play start and stop. Folded into the board's mask
     *  coverage cache key so the STOP render always rebuilds a playing frame's
     *  coverage: the lane may own the texture the element is showing, and it
     *  releases it on stop. */
    laneEpoch?: number
}

export interface JointLiveChannel {
    get: () => JointLive | null
    set: (next: JointLive | null) => void
    subscribe: (listener: () => void) => () => void
}

/** The Frame member selection, one set per kind, and the text in inline
 *  edit. A new object whenever one changes, so it is a useSyncExternalStore
 *  snapshot as it stands. */
export interface FrameMemberSelection {
    readonly paths: Set<string>
    readonly images: Set<string>
    readonly groups: Set<string>
    readonly texts: Set<string>
    /** Its static Text is hidden while the editor is up. */
    readonly editingText: string | null
}

export type FrameMemberKind = "paths" | "images" | "groups" | "texts"

/** Ids per member kind, for one write of several kinds. */
export type FrameMemberIds = { readonly [K in FrameMemberKind]?: Iterable<string> }

/** One Frame's member layer offset while the Frame drags (dx, dy), or while
 *  its scale previews about its origin (scale, ox, oy). */
export interface FrameDragOffset { dx: number; dy: number; scale?: number; ox?: number; oy?: number }
/** Frame id to offset; null while none is in flight. */
export type FrameDragOffsets = Map<string, FrameDragOffset> | null

/** A value outside React, set as a useState value is; the components that
 *  show it subscribe (valueChannel.ts). */
export interface ValueChannel<T> {
    get: () => T
    set: Dispatch<SetStateAction<T>>
    subscribe: (listener: () => void) => () => void
}

export type FrameDragOffsetsChannel = ValueChannel<FrameDragOffsets>

/** Each Frame's member stamp (frameSlotStamp.ts): a count that moves when
 *  the Frame's own members change. The host publishes after its render; a
 *  Frame body subscribes with its id. */
export interface FrameMemberStamps {
    get: (frameId: string) => number
    publish: () => void
    subscribe: (listener: () => void) => () => void
}

/** The text members' laid-out rects, world units, by id: what the box, the
 *  snap and the marquee measure a text by. */
export interface FrameTextRects {
    /** A ref, so the gesture code that holds one reads the map as it stands. */
    readonly ref: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    /** Bumped on a change that should recompute what reads the rects. */
    version: ValueChannel<number>
    bump: () => void
}

/** The members a Frame drag carried, by kind: its move action names them. */
export interface FrameCarriedIds { paths: string[]; images: string[]; texts: string[]; groups: string[] }

/** A Frame drag's members (frameDragCarry.ts). */
export interface FrameDragCarry {
    /** The drag's first move: snapshots the members of the Frames in `frameIds`. */
    begin: (frameIds: ReadonlySet<string>) => void
    /** Each move: the carried Frames' member layers shift by the drag's delta. */
    move: (dx: number, dy: number) => void
    /** Release: the delta lands on the lists once. */
    end: (dx: number, dy: number) => FrameCarriedIds
    /** Cancel: the members go back where they were. */
    cancel: () => void
    /** An arrange (#852), no gesture: each listed Frame's members move by
     *  its own delta, at once, as a drag's release lands them. */
    shift: (byFrame: ReadonlyMap<string, { dx: number; dy: number }>) => void
}

/**
 * The frame domain's member state, one per NodeGraph as interactionStore is
 * (docs/frame-member-store-design.md), read through useSyncExternalStore.
 */
export interface FrameMemberStore {
    /** The member lists the board shows, each mirroring the graph's own with
     *  usePropMirror's contract (hooks/propMirror.ts). */
    lists: {
        paths: PropMirror<VectorPath[]>
        groups: PropMirror<VectorGroup[]>
        images: PropMirror<FrameImageElement[]>
        texts: PropMirror<TextObject[]>
    }
    getSelection: () => FrameMemberSelection
    /** A pick. Plain, the whole member selection becomes this one member
     *  (none for ""), groups included; additive (Shift, or a Hierarchy row's
     *  Cmd), it toggles in its kind and the rest stays, so kinds mix. */
    select: (kind: FrameMemberKind, id: string, additive?: boolean) => void
    /** Several kinds in one write. Plain, the selection becomes `ids` and a
     *  kind left out empties; additive, each kind gains its ids. */
    replace: (ids: FrameMemberIds, additive?: boolean) => void
    /** The board's own clear (an empty click, deselect all): every kind. */
    clear: () => void
    /** Any member of any kind selected. */
    hasSelection: () => boolean
    /** The removals' writes (a deleted member leaves its kind). Each takes a
     *  set or an updater, as a useState setter does; a write that leaves the
     *  same set notifies no one. */
    setSelectedPaths: Dispatch<SetStateAction<Set<string>>>
    setSelectedImages: Dispatch<SetStateAction<Set<string>>>
    setSelectedGroups: Dispatch<SetStateAction<Set<string>>>
    setSelectedTexts: Dispatch<SetStateAction<Set<string>>>
    setEditingText: Dispatch<SetStateAction<string | null>>
    /** Drops the selected ids the lists do not hold, so a member an undo took
     *  away leaves the selection. */
    pruneSelection: (lists: { [K in FrameMemberKind]: readonly { id: string }[] }) => void
    subscribe: (listener: () => void) => () => void
    /** The joint box's gesture in flight (jointLive.ts). */
    jointLive: JointLiveChannel
    /** The Frame member layers' offsets in flight: a Frame drag, a scale preview. */
    dragOffsets: FrameDragOffsetsChannel
    /** A member gesture's override in flight (interim writes never reach the
     *  params): the member's own drawing, the overlay and the chrome read it
     *  until the commit lands. Read after a set in the same step, it is that set. */
    liveTransform: ValueChannel<LiveMemberTransform | null>
    /** A Frame's params mid-gesture (the port's paramWritten): an interim
     *  write skips setNodes and the graph's sync, yet a Frame's states and keys
     *  place its members, so the board's frame state reads these over the
     *  nodes. A release's value stays (done) until the nodes come. */
    liveParams: ValueChannel<LiveFrameParams | null>
    /** The membership version: moved by every member write that can change
     *  which members a Frame holds (bumpMembership). The host renders on it
     *  and publishes the member stamps. */
    membership: ValueChannel<number>
    bumpMembership: () => void
    /** Each Frame's member stamp, which its body subscribes to. */
    memberStamps: FrameMemberStamps
    textRects: FrameTextRects
    /** What a dragged Frame does with its members (frameDragCarry.ts). */
    dragCarry: FrameDragCarry
    /** The selection as refs, for the code that reads it at event time:
     *  each `current` is the store's selection now, written earlier in the
     *  same dispatch included. Read-only, and stable per store. */
    selectionRefs: {
        readonly paths: { readonly current: Set<string> }
        readonly images: { readonly current: Set<string> }
        readonly groups: { readonly current: ReadonlySet<string> }
        readonly texts: { readonly current: Set<string> }
        readonly editingText: { readonly current: string | null }
    }
    /** Made late in the board's render, read by its earlier code at event
     *  time: the member commands, the resolved state data, a member transform
     *  box being up, the image members' textures by asset ref. useFrameBoard
     *  writes each once per render. */
    commands: MutableRefObject<UseFrameMemberCommandsResult | null>
    stateData: MutableRefObject<Map<string, FrameStateRenderData> | undefined>
    transformUp: MutableRefObject<boolean>
    imageTextures: MutableRefObject<Map<string, { textureId: string }>>
    /** The host's board handlers (useFrameBoard writes them once per
     *  render), read at event time through the Frame port (FrameBoardPort). */
    host: MutableRefObject<FrameBoardHostHandlers | null>
    /** The image members' add and snapshot (useFrameImageMembers writes them
     *  once per render), read at drop time through the Frame port. */
    imageDrop: MutableRefObject<FrameImageDrop | null>
}

export interface LiveFrameParams {
    nodeId: string
    params: Record<string, unknown>
    /** The release's value: cleared when the nodes come. */
    done: boolean
}

/** What an image dropped onto a Frame needs from the image members. */
export interface FrameImageDrop {
    add: (element: FrameImageElement) => void
    /** COPY semantics: the node's current pixels as an embedded asset, or its
     *  own embedded assetRef; null when it has neither. */
    snapshot: (sourceId: string) => { source: FrameImageSource; natW?: number; natH?: number } | null
}

export interface UseFrameMemberCommandsResult {
    memberAlign: UseMemberAlignResult
    memberClipboard: UseMemberClipboardResult
    beginCopyFor: UseMemberDuplicateResult["beginCopyFor"]
    selectMembersInBox: SelectMembersInBox
    handleKeyDown: (e: KeyboardEvent) => void
    handleKeyUp: (e: KeyboardEvent) => void
    /** The selected point's mover (VectorEditOverlay registers it): with a
     *  point selected the arrows move the point, not its path. */
    pointNudge: MutableRefObject<NudgeTarget | null>
    /** Holds Cmd+G and Cmd+Shift+G: render it once on the board. */
    groupKeys: ReactElement
    /** The drawing overlays' path commit. */
    finishShape: (path: VectorPath) => void
    /** The Text tool's placement. */
    placeText: (text: TextObject) => void
}

/** The board's aids, from the user's settings. */
export interface BoardAids {
    /** The rulers, and with them the Frames' guides. */
    rulers?: boolean
    pixelGrid?: boolean
}

/** The selection's size under its box (Figma's W x H label), or its angle
 *  while it turns. WORLD space, unlike the guides: `box` is where it is
 *  drawn (screen-aligned), `w` x `h` its own size, rotation aside. */
export interface SizeLabel {
    box: Box
    w: number
    h: number
    /** Degrees, as the Rotation field shows them: shown instead of the size. */
    angle?: number
}

export interface PointSnapSession {
    /** World point in, snapped world point out. `quiet`: no guides (a press).
     *  `axes.along`: the point moves only on that line (a world direction). */
    snap(wx: number, wy: number, ctrl: boolean, axes?: SnapAxes, quiet?: boolean): { x: number; y: number }
    /** The box the last snapped point produced (a resize, a draw), world:
     *  the last guides again, with what `show` asks for. */
    settle(box: Box, show: SettleShow): void
    end(): void
}

export interface FrameSnapApi {
    /** Null: the members aren't in one Frame. */
    beginMove(ids: readonly string[], showBox?: boolean): MoveSnapSession | null
    /** A drag led by `leadId`: the whole selection when the lead is in it.
     *  `showBox`: draw the moving box (callers without their own chrome). */
    beginMoveFor(leadId: string, showBox?: boolean): MoveSnapSession | null
    /** Snap points inside `frameId` against its members (minus `exclude`).
     *  `pivotOf`: the group whose pivot dot this is; its own nine points
     *  join the targets. */
    beginPoint(frameId: string, exclude?: readonly string[], pivotOf?: string): PointSnapSession | null
    /** An anchor drag in a path's edit mode: the Frame, the other members'
     *  edges and centres, and every anchor but the `moving` ones (the
     *  dragged point and the others selected with it), its own path's
     *  included. */
    beginAnchor(pathId: string, moving: readonly number[]): AnchorSnapSession | null
    /** A Bezier handle drag: the same targets, every anchor included (a
     *  handle lines up with its own anchor too). */
    beginHandle(pathId: string): HandleSnapSession | null
    /** Points of a member's own edit (resize): its Frame, minus itself. */
    beginPointForMember(id: string): PointSnapSession | null
    /** Alt held, pointer at a world point: measure the selection to the
     *  member under it, or to the Frame (over the selection or empty Frame).
     *  Nothing when the selection is not members of one Frame or the point is
     *  off that Frame. `viewMoved`: a pan or zoom, so the same target is
     *  published again (screen marks are placed at render). */
    measureAt(wx: number, wy: number, viewMoved?: boolean): void
    /** Alt let go, a press, or the pointer left: drop the measure. */
    endMeasure(): void
    /** Frame containing a world point (topmost), for draws. */
    frameAt(wx: number, wy: number): string | null
    /** The selected members' drawn box and size, when they are in one
     *  Frame; built again only when the selection or the scene changes (a
     *  live point edit does, so it follows the drag). */
    selectionLabel(): SizeLabel | null
    subscribeGuides(listener: () => void): () => void
    guides(): FrameGuides | null
    /** Alt at a body drag's start: a copy of what the drag moves stays put
     *  (useMemberDuplicate). Null: nothing copied. */
    beginCopyFor(leadId: string, deep: boolean): { end(): void } | null
    /** The selection's Frame and joint box (Frame space), when the selection
     *  is members of one Frame. */
    selectionBox(): { frame: GraphNode; box: Box } | null
}

export interface UseMemberAlignResult {
    alignMembers: (mode: AlignMode) => void
    distributeMembers: (axis: DistributeAxis) => void
    /** Tidy up: a messy row, column or grid made even. */
    tidyMembers: () => void
    /** The selection's even spacing, or null (smart selection). */
    spacing: () => FrameSpacing | null
    /** Every gap of the spacing at once: "live" previews, "commit" writes
     *  one undo entry. Null keeps that axis. */
    respaceMembers: (gapX: number | null, gapY: number | null, phase: ChangePhase) => void
    /** Swap: `id` dragged by (dx, dy), Frame space; "live" follows the
     *  pointer, "commit" settles into its slot (one undo entry). */
    swapMember: (id: string, dx: number, dy: number, phase: ChangePhase) => void
    /** The member a swap drag holds: the board draws it on top meanwhile. */
    lifted: string | null
}

export interface MemberFieldsChannel {
    get: () => MemberFieldsSnapshot | null
    subscribe: (listener: () => void) => () => void
    /** "live" previews a field's drag on the board, each step from where the
     *  drag started; "commit" (the default: a typed value, a step, the
     *  release) is the one entry. */
    set: (patch: MemberFieldsPatch, phase?: ChangePhase) => void
    /** The arc's handles read the same target as its fields. */
    arc: () => ArcTarget | null
    /** As stored (no mirror). "live" previews a drag; "commit" is the entry. */
    setArc: (arc: EllipseArc, phase: ChangePhase) => void
}

/** World `rect`; `deep` (Cmd): grouped members themselves. True when it hit any. */
export type SelectMembersInBox = (rect: Bounds, additive: boolean, deep: boolean) => boolean

/** What a nudge moves: a TOTAL delta, "live" then "commit"; false when it
 *  has nothing to move (the next target gets the key). */
export type NudgeTarget = (dx: number, dy: number, phase: ChangePhase) => boolean

/** Published every move so the overlay AND the member redraw mid-drag. */
export interface LiveMemberTransform {
    /** "" for a WILD text rotate gesture: no frame, nothing matches it. */
    frameId: string
    elementId: string
    transform: FrameStateTransform
    /** A BASE image gesture: `transform` is WORLD-space and the display rides
     *  this patch on `displayFrameImages`, not the override merge. */
    baseRect?: { x: number; y: number; width: number; height: number; rotation: number; flipX: boolean }
    /** A BASE text gesture's start origin and metrics: text patches its raw
     *  state live, so the write anchors on this snapshot. `transform` is
     *  WORLD-space. */
    textBase?: { x: number; y: number; fontSize: number; maxWidth?: number; boxHeight?: number }
    /** A BASE path gesture's start: the path patches its raw state live, so
     *  the box and the write anchor on this snapshot. `transform` is the
     *  box's, in stored units. */
    pathBase?: VectorPath
}

/** An Alt press on Frame `frameId`'s empty area: true when the open points
 *  took it as the start of a point box (docs/frame-multi-point-design.md). */
export type PointBoxStart = (frameId: string, e: PointerEvent) => boolean

export interface PathPointsMode {
    /** The path whose points are open, or null. */
    pathId: string | null
    open: (pathId: string) => void
    close: () => void
    /** The Frame body asks this (VectorFrameNode); the point editor
     *  registers it (VectorEditOverlay). */
    box: MutableRefObject<PointBoxStart | null>
}

/** What a copy took. Values, never edited: a paste reads, the clipboard and
 *  the paste action share it. */
export interface MemberClip {
    /** The copied roots; anything inside a root comes along. */
    ids: string[]
    /** The source Frames, params (keys, states) included. */
    frames: GraphNode[]
    /** The copied elements and their chain. */
    paths: VectorPath[]
    groups: VectorGroup[]
    images: FrameImageElement[]
    texts: TextObject[]
}

export interface VectorAnnoState {
    paths: VectorPath[]
    groups: VectorGroup[]
    /** Present on every result; ops that never touch images pass it through. */
    images?: FrameImageElement[]
    texts?: TextObject[]
}

/** What a structural edit re-expresses. Rides the action, so the board and
 *  the reducer apply the same numbers and undo restores them exactly. */
export interface Reexpression {
    /** Stored (world) anchors. */
    paths?: Record<string, VectorAnchor[]>
    /** A path's rest rotation where the move turns it (null clears it): the
     *  turn goes into its angle, so its anchors keep their own axes. */
    pathRotations?: Record<string, number | null>
    images?: Record<string, { x: number; y: number; width: number; height: number; rotation: number; flipX: boolean }>
    texts?: Record<string, { x: number; y: number; rotation: number; fontSize: number; maxWidth?: number; flipX: boolean }>
    /** Rest transforms. */
    groups?: Record<string, VectorGroupTransform>
    /** Members' rest opacity (#998); 1 is stored as absent. */
    opacities?: Record<string, number>
    /** The Frame's params with keys re-expressed, pinned or dropped. */
    frameParams?: VectorFrameParams
    /** A move between Frames (#997): every Frame it touched, by id, with the
     *  keys it left, carried or pinned. */
    frameParamsById?: Record<string, VectorFrameParams>
    /** The edit dropped keys: ungroup of an animated group, or a move between
     *  Frames that aren't both in Keyframes. */
    droppedKeys?: boolean
    /** Carried keys past the new Frame's end, kept as they are (#997). */
    keysPastEnd?: number
}

export interface GroupMoveSnapshot {
    leadId: string
    /** A path's first anchor or an image/text origin; the delta measures
     *  against it. */
    leadBase: { x: number; y: number }
    members: GroupMoveMember[]
    frameParams: Map<string, VectorFrameParams>
}

export type VectorToolbarPanel = "fill" | "stroke" | "stamp" | "align" | "point" | null

/**
 * The board's Frame state and actions, for the Frame's own body
 * (FrameBoardContext). Kept out of slotCtx, which every node slot is memoised
 * on, so a change here renders the Frames that read it and no other node.
 */
export interface FrameBoard {
    /** A frame's member paths (all paths tagged with its id). */
    getVectorFrameMembers: (frameNodeId: string) => VectorPath[]
    /** A frame's groups (nesting containers). */
    getVectorFrameGroups: (frameNodeId: string) => VectorGroup[]
    /** A Contents row's ✕ on a path: delete it, as Delete does (#987). */
    onDeleteVectorPath: (pathId: string) => void
    /** Select a vector path on the board. */
    onSelectVectorPath: (pathId: string) => void
    /** A Contents group row: the group becomes the board selection (#993). */
    onSelectFrameGroup: (groupId: string, additive?: boolean) => void
    /** Resize a frame: node rect + Size params together (one undo entry). */
    onSetVectorFrameSize: (nodeId: string, width: number, height: number, live?: boolean) => void
    onScaleVectorFrame: (nodeId: string, scale: number) => void
    onFrameScalePreview: (nodeId: string, scale: number | null) => void
    onSetVectorFrameOutputSize: (nodeId: string, outputWidth: number, outputHeight: number) => void
    onVectorMemberAction: (action: VectorMemberAction) => void
    /** Raster members (#541): frame images + hierarchy-panel callbacks. */
    getVectorFrameImages: (frameNodeId: string) => FrameImageElement[]
    /** Text members of a frame (#542). */
    getVectorFrameTexts: (frameNodeId: string) => TextObject[]
    onSelectFrameText: (textId: string) => void
    /** A Contents row's ✕ on a text member: delete it (#987). */
    onDeleteFrameText: (textId: string) => void
    /** Typed Transform fields for the selected member (stable; subscribe). */
    memberFields?: MemberFieldsChannel
    /** Points mode's point box: an Alt press on a Frame's empty area asks it
     *  first (stable; docs/frame-multi-point-design.md). */
    pointBox?: MutableRefObject<PointBoxStart | null>
    /** Display texture for an image member (asset cache or live node output),
     *  so the States strip can render true mini-previews (#541). */
    getFrameImageTextureId?: (el: FrameImageElement) => string | null
    onSelectFrameImage?: (elementId: string) => void
    onRemoveFrameImage?: (elementId: string) => void
    /** Frame animation (#538 / #632): toggle the board-local play preview; live-scrub the Keyframes playhead. */
    onToggleStatePreview?: (nodeId: string) => void; onScrubPlayhead?: (nodeId: string, t: number | null) => void
    /** The Frame whose play preview runs, or null. */
    statePreviewFrameId: string | null
    /** The member store: a Frame body reads its selected member from it. */
    store: FrameMemberStore
}

/**
 * The board's Frame values and actions for its layers in DesignToolOverlays
 * (FrameOverlaysContext): the tool layers, the member layers and the rulers.
 * They read the member selection from `store`; the lists ride here, as a
 * graph handed down does not notify the store's mirrors.
 */
export interface FrameOverlays {
    store: FrameMemberStore
    paths: VectorPath[]
    /** Only the rulers' selection extent reads them (through the snap). */
    groups: VectorGroup[]
    /** The displayed images (a live member transform merged in). */
    images: readonly FrameImageElement[]
    texts: TextObject[]
    /** Members render the SELECTED state's arrangement. */
    frameStateData?: Map<string, FrameStateRenderData>
    /** When exactly one member is selected and the box applies (non-base
     *  overrides for any kind; base geometry for images and text rotate), or
     *  a group or a joint selection's box. `write` routes to the right store;
     *  `kind` + `mode` drive sibling chrome and the handle set. */
    box: MemberTransformHandle | undefined
    /** Whose points are open (a path in a Frame shows its box until then). */
    pathPoints: PathPointsMode
    /** The path the edit chrome is on (useMemberTransform's boardEditPathId,
     *  the one the committed layer skips). */
    editPathId: string | null
    /** The edit path's group chain (world units), when a group moves it:
     *  its anchor chrome draws through it (#993). */
    editPathChain: Affine | null
    /** THE STATES RULE: a frame-member text with a NON-base state active
     *  gets no 8-handle geometry resize. */
    textGeometryLocked: boolean
    /** Smart alignment: guides + the member box's resize snap. */
    snap: FrameSnapApi
    /** Align, distribute, tidy up and the spacing handles' even spacing. */
    align: UseMemberAlignResult
    /** The arrow nudge's selected-point mover (useFrameMemberCommands). */
    pointNudge: MutableRefObject<NudgeTarget | null>
    /** The Transform fields' channel: an ellipse's arc handles read it. */
    fields: MemberFieldsChannel
    /** The selected path's style bar: bake, mask, stamp. */
    bar: UseVectorStyleBarResult
    /** The shape tools' style. */
    pathStyle: VectorPath["style"]
    textDefaults: TextToolDefaults
    /** Rulers (Shift+R), the Frames' guides and the pixel grid: see
     *  useFrameRulers. */
    aids: BoardAids | undefined
    nodes: readonly GraphNode[]
    /** A guide edit is one "guides" param write on its Frame. */
    onParamChange: (nodeId: string, key: string, value: unknown) => void
    /** Container px the titlebar covers; the top ruler sits under it. */
    topInset: number
    path: {
        /** A shape tool's or the Pen's finished path. */
        commit: (path: VectorPath) => void
        select: (pathId: string) => void
        edit: (pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body", points?: PointEdit) => void
        delete: (pathId: string) => void
        /** False when there is nothing to bake (no fill, or no image node under it). */
        bake: (pathId: string) => boolean
        /** "live" previews a drag; "commit" records ONE undo entry. */
        style: (pathIds: string[], patch: Partial<VectorPathStyle>, phase: ChangePhase) => void
    }
    text: {
        create: (text: TextObject) => void
        select: (id: string) => void
        beginEdit: (id: string) => void
        commit: (id: string, text: string) => void
        move: (id: string, x: number, y: number, phase: ChangePhase) => void
        resize: (id: string, patch: { x?: number; y?: number; maxWidth?: number; boxHeight?: number }, phase: ChangePhase) => void
        style: (id: string, patch: TextStylePatch, phase: ChangePhase) => void
        /** Fires from BOTH TextObjectView homes (wild layer + frame lists). */
        layout: (id: string, rect: { x: number; y: number; width: number; height: number }) => void
    }
}

/**
 * The board's Frame members and their handlers for BoardVectorContent
 * (FrameContentContext), which draws every committed member in the world
 * container.
 */
export interface FrameContent {
    /** The joint box's gesture in flight: its elements draw where it puts
     *  them, re-rendering only this layer per move. */
    jointLive: JointLiveChannel
    paths: VectorPath[]
    groups: VectorGroup[]
    /** A Frame drag's or scale preview's offsets: read here, so a move
     *  renders this layer and not NodeGraph (#267). */
    dragOffsets: FrameDragOffsetsChannel
    frameStateData?: Map<string, FrameStateRenderData>
    /** The displayed images (a live member transform merged in). */
    frameImages: readonly FrameImageElement[]
    frameImageTextures: Map<string, { textureId: string; width: number; height: number }>
    /** WORLD rect origin. */
    onImageEdit: (elementId: string, x: number, y: number, phase: ChangePhase, deep?: boolean) => void
    /** `at`: when it was pressed (pressTime), for the second-tap timing. */
    onImageSelect: (elementId: string, additive?: boolean, deep?: boolean, at?: PressTime) => void
    selectedImageIds: Set<string>
    /** Rendered here, not in the text overlay, so they interleave with paths
     *  and images and clip to the frame. */
    frameTexts: readonly TextObject[]
    /** In inline edit: its static render is suppressed. */
    skipTextId: string | null
    selectedTextIds: Set<string>
    onTextSelect: (id: string, additive?: boolean, deep?: boolean, at?: PressTime) => void
    onTextBeginEdit: (id: string) => void
    onTextMove: (id: string, x: number, y: number, phase: ChangePhase, deep?: boolean) => void
    /** Measured boxes for the transform handles. */
    onTextLayout: (id: string, rect: { x: number; y: number; width: number; height: number }) => void
    /** The member whose transform box shows. A text's selection border
     *  yields to it; a closed path with no fill is picked inside its outline
     *  too, so the inside of the box is not a hole to the board. */
    boxTargetId: string | null
    /** `deep`: Cmd/Ctrl held, a grouped member picks itself (#993). */
    onPathSelect: (pathId: string, additive?: boolean, deep?: boolean, moved?: boolean, at?: PressTime) => void
    onPathEdit: (pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body", deep?: boolean) => void
    /** What a body drag on a member moves with its group, so the group's
     *  box snaps (#993). */
    groupDragMembers: GroupDragMembers
    /** A moved drag of a multi-selection must not collapse it. */
    selectedPathIds: Set<string>
    /** Every selected member, groups' included: a drag that moved 2+ of
     *  them keeps the selection on pointer-up. */
    selectionMembers: () => readonly string[]
    /** The hover outline (frameHover). */
    hover: FrameHover
    /** The path the edit chrome is on, under the Pointer: drawn there, not here. */
    skipId: string | null
    /** Drawn above its Frame's other members (a swap drag). */
    liftId: string | null
}

/** What the host (FrameBoardProvider) made in its last render for the board
 *  View and the bridge. */
export interface FrameBoardHostHandlers {
    measured: FrameMeasureHandlers
    selectFrameLevel: () => boolean
    /** A Frame's local scale (the fit's real size), as useVectorFrameSizing. */
    scaleFrameLocal: (nodeId: string, scale: number, anchor: "topLeft" | "center") => NodeLiveRect | null
    /** A dropped file's members, the LOCAL half (history rides addNodes). */
    appendVectorMembers: (paths: VectorPath[], groups: VectorGroup[]) => void
}

/**
 * The board View's handlers through the Frame port (#926 A10 step 6b-4):
 * each calls the host's current one, so the View's props hold while the host
 * renders alone. The keys go to the member commands, which take the board's
 * keys first and hand the rest to the board's own; the pointer, scroll and
 * magnify go to the measure tool, which calls the board's own first. The host
 * renders in the commit that mounts the View, its child, so no event reaches
 * the View before the host has written them.
 */
export interface FrameBoardView {
    onKeyDown: (e: KeyboardEvent) => void
    onKeyUp: (e: KeyboardEvent) => void
    onPointerMoveCapture: (e: PointerEvent) => void
    /** Returns the board handler's result (false declines the scroll). Not
     *  for Windows, where the wheel zooms: the View takes none there. */
    onScroll: (e: ScrollEvent) => boolean | void
    onMagnify: (e: MagnifyEvent) => void
}

/**
 * What core asks of the Frame domain (#926 A10 step 7, the Frame port,
 * docs/frame-domain-seams-design.md). createFrameBoardPort makes it from the
 * member store, one per store and stable, and each answer reads the store at
 * event time: the board View's handlers (7-1), the command bridge's Frame
 * commands, a node drag's carry, the node copy, the marquee and the file
 * drops (7-2).
 */
export interface FrameBoardPort {
    view: FrameBoardView
    /** The command bridge's Frame commands, each the member commands'
     *  current one: Align, Distribute and Tidy Up, the member clipboard (ahead
     *  of the node one), and Select All's Frame level pick
     *  (useFrameGroupSelection's): true when it picked, so the nodes stay as
     *  they are. */
    bridge: {
        alignMembers: (mode: AlignMode) => void
        distributeMembers: (axis: DistributeAxis) => void
        tidyMembers: () => void
        memberClipboard: () => UseMemberClipboardResult | undefined
        selectFrameLevel: () => boolean
    }
    /** A node drag's Frames carry their members (frameDragCarry.ts): the
     *  first move hands over the dragged nodes, and the port takes the Frames
     *  among them, selected or not; release lands the delta, a lost capture
     *  puts the members back. */
    nodeDrag: {
        begin: (nodeIds: Iterable<string>, nodes: readonly GraphNode[]) => void
        move: FrameDragCarry["move"]
        end: FrameDragCarry["end"]
        cancel: FrameDragCarry["cancel"]
    }
    /** Align / distribute on board nodes (#852): the moved Frames' members
     *  follow, each Frame by its own delta (frameDragCarry's shift). */
    nodeArrange: FrameDragCarry["shift"]
    /** The node clipboard's copy: the member clip before it is gone, so the
     *  board holds one clipboard (#1008). */
    clipboard: { nodesCopied: () => void }
    /** The board marquee's Frame half: a press on a Frame's area boxes that
     *  Frame's members only (no nodes, wires or strokes), and every box picks
     *  members (useMemberMarquee). */
    marquee: {
        /** The topmost shown Frame under a world point. */
        frameAt: (nodes: ReadonlyMap<string, GraphNode>, p: { x: number; y: number }, showHidden: boolean) => string | null
        /** True when it picked a member. */
        selectMembersInBox: SelectMembersInBox
    }
    /** The fit's real size on a Frame: its output as a Scale, local only (the
     *  press sends one resizeNodes); null before the host is up. */
    framing: { scaleLocal: (nodeId: string, scale: number, anchor: "topLeft" | "center") => NodeLiveRect | null }
    /** Every action core emits: a Frame's paramChange is kept in the store's
     *  liveParams until the nodes carry it (a member box's interim write
     *  draws itself through liveTransform and is skipped). */
    paramWritten: (action: NodeGraphAction, nodes: readonly GraphNode[]) => void
    /** The Frame's slot stamp (SlotFacts.kindStamp, frameSlotStamp.ts): the
     *  upstream hash of its node-sourced images, for the stale cue (#869).
     *  Its members re-render its body through the store's memberStamps. */
    slotStamp: (frameId: string, nodes: GraphNode[], connections: readonly Connection[]) => string
    /** A file dropped on the board (frameDrops.ts). */
    drops: {
        /** An SVG or Lottie: lands in the Frame under the drop, or in a new
         *  Frame sized from the file (the returned node; null when the file
         *  failed, with a toast). The members go into the accumulators. */
        vector: (kind: "svg" | "lottie", path: string, dropX: number, dropY: number, nodes: readonly GraphNode[], intoPaths: VectorPath[], intoGroups: VectorGroup[]) => GraphNode | null
        /** A dropped SVG or Lottie's members into the board's lists, the LOCAL
         *  half: history and pipeline ride the drop's composite addNodes. */
        appendMembers: (paths: VectorPath[], groups: VectorGroup[]) => void
        /** Pasted SVG markup or Lottie JSON (#1090), landing like the dropped
         *  file. Null with no members when it did not parse or held no
         *  shapes: no toast, the paste falls through to text. */
        vectorText: (kind: "svg" | "lottie", text: string, dropX: number, dropY: number, nodes: readonly GraphNode[], intoPaths: VectorPath[], intoGroups: VectorGroup[]) => GraphNode | null
        /** An image file onto a Frame: a member fit to half its short side,
         *  centred on the drop. False: no Frame there, the caller places a
         *  node. */
        image: (source: FrameImageSource, dims: { width: number; height: number } | undefined, dropX: number, dropY: number, nodes: readonly GraphNode[]) => boolean
        /** An image node alt-dropped onto a Frame: a member copied from its
         *  pixels. False: no Frame there. */
        nodeImage: (sourceNode: GraphNode, dropX: number, dropY: number, nodes: readonly GraphNode[]) => boolean
    }
}

/**
 * The Frame actions' undo policy and labels (frameActionPolicy, #926 A10
 * step 7-1), which actionPolicy asks before its own switches. `owns` narrows:
 * past it, core's switches cover only the actions the Frame does not own.
 */
export interface FrameActionPolicy {
    owns: (action: NodeGraphAction) => action is FrameAction
    /** False for a gesture's interim or live writes. */
    isUndoable: (action: FrameAction) => boolean
    /** The History label. */
    label: (action: FrameAction) => string
}
