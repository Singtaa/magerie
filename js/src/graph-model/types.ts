// The graph data model node-graph (UI), document (persistence) and pipeline
// (execution) share.

// Port Types

/**
 * A runtime list so schema surfaces (the MCP search_nodes filter enums)
 * derive from it: hand-copied unions drifted twice.
 */
export const PORT_TYPES = [
    "image",
    "imageArray",
    "number",
    "vector2",
    "vector3",
    "vector4",
    "color",
    "text",
    "video",
    "renderer2d",
    "material",
    "signal",
    "mesh",
    "skeleton",
    "effect",
    "path",
    "table",
    "any",
] as const

export type PortType = typeof PORT_TYPES[number]

/**
 * Types in a family share a colour.
 */
export type PortFamily = "numeric" | "image" | "frames" | "text" | "renderer2d" | "material" | "signal" | "mesh" | "any"

/** A circle for every type but `skeleton`; an input on a param row draws a
 *  diamond whatever its type (node-graph's Port). */
export type PortShape = "circle" | "diamond"

export interface PortVisual {
    family: PortFamily
    shape: PortShape
}

/**
 * Default: "left" for inputs, "right" for outputs.
 */
export type PortSide = "left" | "right"

export interface Port {
    /** Unique within the node, e.g. "in-image", "out-result". */
    id: string
    name: string
    type: PortType
    /** Aligns this input with the named parameter row, not the ports section. */
    alignWithParam?: string
    /** Display-only component→param mapping for wired vector inputs (x/y/z/w order); see nodes/types.ts */
    alignWithParams?: string[]
    side?: PortSide
    visibleWhen?: { param: string; values?: unknown[]; min?: number }
}

export interface PortIdentifier {
    nodeId: string
    portId: string
    isOutput: boolean
}

// Node Types

/**
 * The structure every node shares; per-type params are typed in
 * document/nodeParams.ts.
 */
export interface GraphNode {
    id: string
    type: string
    /** World space. */
    x: number
    y: number
    label: string
    inputs: Port[]
    outputs: Port[]
    /** Defaults to NODE_WIDTH. */
    width?: number
    /** Defaults to NODE_HEIGHT. */
    height?: number
    /** Radians. */
    rotation?: number
    params?: Record<string, unknown>
    /** Hidden nodes still execute. */
    hidden?: boolean
    /**
     * A square preview of the output with ports on the sides (Substance
     * Designer style); the title pill below keeps the toggle. Only for nodes
     * with an in-body preview (an image-output generator, filter or blend).
     */
    minimal?: boolean
    /** The managing node (e.g. an Import satellite's): no independent delete. */
    managedBy?: string
    /** Importable by other .mage documents. */
    exported?: boolean
    /** The node whose definition this instance shares. */
    instanceOf?: string
    /** Opaque: cast to SubgraphInternalGraph at use sites. */
    subgraph?: unknown
    /**
     * Carried ONLY for a type this build does not register (#607): a
     * registered type's params are current (`migrateDocumentNodes` ran), but
     * dropping an unregistered type's number would save it as 1 and re-run the
     * whole migration chain over current params. Bridged in
     * `documentBridge.ts`, as `packageNode` does.
     */
    paramsVersion?: number
}

// Connection Types

/**
 * Always output to input.
 */
export interface Connection {
    id: string
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
    /** System-managed: the user can't delete or replace it. */
    managed?: boolean
}

// Annotation Types (pen strokes, overlays drawn on top of the canvas)

/** World space. */
export interface PenPoint {
    x: number
    y: number
    /** 0-1; absent on mouse and trackpad. */
    pressure?: number
}

export interface PenStroke {
    id: string
    points: PenPoint[]
    /** "#rrggbb" or "#rrggbbaa". */
    color: string
    /** Base diameter, world units. */
    size: number
}

// Vector path types (editable cubic-bezier paths authored with the Path tool).
//
// The document's one editable vector primitive, which freehand strokes and
// shapes reduce to. World space. Handles are offsets RELATIVE to their anchor,
// so moving an anchor carries them and a smooth/corner toggle is symmetric.
//
// The style mirrors the renderer's PathStyle as plain literals, keeping
// graph-model free of UI styles; js/src/vector owns the mapping.

/** Mirrors styles' FillRule. */
export type VectorFillRule = "nonzero" | "evenodd"
/** Mirrors styles' StrokeCap. */
export type VectorStrokeCap = "butt" | "round" | "square"
/** Mirrors styles' StrokeJoin. */
export type VectorStrokeJoin = "miter" | "round" | "bevel"
/** A line-end head (#847), drawn in the stroke's paint and sized from its
 *  width: an open arrow, a filled triangle or a dot. */
export type VectorMarker = "arrow" | "triangle" | "dot"

/**
 * Colours are "#rrggbb" / "#rrggbbaa", or "none" for no fill or stroke.
 */
export interface VectorPathStyle {
    /** A colour string or a gradient object (#639 phase A). */
    fill: VectorPaint
    /** Defaults to "nonzero". */
    fillRule?: VectorFillRule
    stroke: VectorPaint
    /** World units. */
    strokeWidth: number
    /** Defaults to "round". */
    strokeCap?: VectorStrokeCap
    /** Defaults to "round". */
    strokeJoin?: VectorStrokeJoin
    /** On/off lengths; empty or absent is solid. */
    strokeDasharray?: number[]
    /** Heads on an OPEN path's first and last anchor; absent is none. A closed
     *  path shows them only where a trim opens it. */
    startMarker?: VectorMarker
    endMarker?: VectorMarker
}

/**
 * `x`/`y` is the on-curve point; the in/out handles are RELATIVE to it, and
 * a zero handle means the segment leaves or arrives straight.
 *
 * `corner` and `mirror` are editing hints only (Figma's handle mirroring):
 * `corner` true lets the handles move independently; else `mirror: "angle"`
 * keeps the other handle opposite at its own length; absent, opposite and
 * equal (vector/mirror.ts).
 */
export interface VectorAnchor {
    x: number
    y: number
    inDx: number
    inDy: number
    outDx: number
    outDy: number
    corner?: boolean
    mirror?: "angle"
    /**
     * Compound paths (#620): true on the FIRST anchor of each contour after
     * the first. `closed` and `style.fillRule` apply to every contour, so an
     * even-odd path keeps its holes as ONE editable path, as Figma does. The
     * list stays flat on purpose: move, transform and bounds helpers walk
     * anchors unchanged; only the d-string emitter, the flattener and the
     * raster read the flag.
     */
    newSubpath?: boolean
}

/** Start and Sweep in degrees: 0 is the right side, positive turns
 *  clockwise on screen. Ratio is the inner radius over the outer, 0 to 1:
 *  0 a pie, between a ring, 1 the open arc alone. */
export interface EllipseArc {
    start: number
    sweep: number
    ratio: number
}

/** A trim-path range (#635), the Frame keyframe value vector/trim.ts cuts a
 *  path by: fractions of each contour's length, offset in turns. */
export interface TrimValue {
    /** 0..1 */
    start: number
    /** 0..1 */
    end: number
    /** Turns (1 = a full contour); any real number. */
    offset: number
}

export interface VectorPath {
    id: string
    /** Its name in Contents and wherever else it shows (frameMemberLabels);
     *  absent: Path N, Image N, a text's first line. */
    name?: string
    /** At least 1; 2 for any stroked length. */
    anchors: VectorAnchor[]
    closed: boolean
    style: VectorPathStyle
    /**
     * The OWNING ROOT frame node id; absent for a path loose on the board. A
     * pure tag (`setVectorPathFrame`) that stays the root even inside a group,
     * so raster, move and orphan stay O(1).
     */
    frameId?: string
    /**
     * The IMMEDIATE parent group, or undefined directly under the frame. The
     * tree is rebuilt from frameId + parentId + order.
     */
    parentId?: string
    /** Among siblings: lower paints first (below). Absent is 0; ties keep
     *  document order. */
    order?: number
    /** #639 phase C. Absent means "normal". */
    blendMode?: VectorBlendMode
    /** 0..1, absent = 1: the rest opacity (#998). A state's or a key's
     *  opacity multiplies over it. */
    opacity?: number
    /** RADIANS about the centre of the anchors' box, composed UNDER any
     *  per-state TRS, as FrameImageElement.rotation is about its rect's
     *  centre (docs/frame-path-box-design.md). Absent is 0. The anchors stay
     *  as stored: `pathRestAffine` turns them where they are drawn, and a
     *  write goes back through `anchorsUnderRotation`. */
    rotation?: number
    /** An ellipse's arc (Figma's Arc tool): set on every ellipse the
     *  Ellipse tool draws. The anchors stay what draws; they are made again
     *  from this when it changes (vector/arc.ts), and the ellipse's centre
     *  and radii are read back from them, so a resize or a flip keeps it.
     *  A point edit that moves the anchors off the arc leaves a plain path:
     *  the field stays, but nothing reads it. */
    arc?: EllipseArc
    /** False hides it from display and raster, as a hidden group's subtree
     *  is (#1009). A state's or a key's visibility hides it over this. */
    visible?: boolean
    /** It can't be picked or edited on the board, as a locked group's
     *  subtree can't (#1009). */
    locked?: boolean
}

/**
 * A Figma-style container in a Vector Frame, nesting to any depth. Not drawn
 * itself; hidden and locked cascade to the subtree.
 */
export interface VectorGroup {
    id: string
    /** The root frame, as VectorPath.frameId. */
    frameId: string
    parentId?: string
    order: number
    name?: string
    /** In the hierarchy panel only. */
    collapsed?: boolean
    /** False hides the subtree from display and raster. */
    visible?: boolean
    /** The subtree can't be selected or edited. */
    locked?: boolean
    /**
     * Clip the whole subtree (#637 P6a); a Lottie layer's `masksProperties`
     * land here, one group per layer. A COMPOSITE: the subtree renders to its
     * own texture and the combined mask alpha modulates it, which stays right
     * where members overlap (masking each member would not).
     */
    masks?: VectorMask[]
    /** The group's rest transform (#993, docs/frame-hierarchy-design.md):
     *  a real parent. Absent = identity, every group before #993. */
    transform?: VectorGroupTransform
}

/**
 * A group's rest transform, acting in its PARENT's space (Frame-local, as a
 * member override does): M(x) = R S (x - pivot) + pivot + translate. Its
 * children's stored geometry is the group before this transform. Opacity
 * multiplies down the subtree.
 */
export interface VectorGroupTransform {
    /** Frame-local; the bounds centre when first set, then the user's. */
    pivot: { x: number; y: number }
    translate: { x: number; y: number }
    scale: { x: number; y: number }
    /** Radians. */
    rotation: number
    /** 0..1. */
    opacity: number
}

/**
 * World space like `VectorPath.anchors`, so capture, move and scale treat
 * mask and path geometry alike.
 *
 * `mode` is Lottie's. A group's masks combine in order into one alpha:
 *   add        union with what is accumulated so far (the default, and what the
 *              first mask always does regardless of its own mode)
 *   subtract   remove this shape from the accumulation
 *   intersect  keep only what both cover
 *   lighten    max of the two alphas
 *   darken     min of the two alphas
 *   difference absolute difference of the two alphas
 */
export interface VectorMask {
    /** Keyable like a member: an animated mask lives in
     *  `keyframes.tracks[id].anchors` as per-anchor deltas. */
    id: string
    anchors: VectorAnchor[]
    closed: boolean
    mode: VectorMaskMode
    /** Lottie `inv`. */
    inverted?: boolean
    /** 0..1, default 1 (Lottie `o`, 0..100). */
    opacity?: number
}

/**
 * Here, not in `nodes`: `VectorPaint` needs it and `nodes` imports
 * graph-model (`nodes` re-exports it).
 *
 * `alpha` defaults to 1. Lottie keeps opacity on a SEPARATE ramp; folding
 * both into one list lets one editor and model serve both (#639).
 */
export interface GradientStop {
    position: number
    color: string
    alpha?: number
}

/**
 * What a fill or a stroke paints with (#639 phase A). A union, not a
 * `fillGradient` side-car, so handing a gradient to one of the many paint
 * readers that can't draw one is a COMPILE error, not a silent fallback
 * colour. A plain string stays a valid paint, so solid paints serialise as
 * before.
 */
export type VectorPaint = string | VectorGradientPaint

export interface VectorGradientPaint {
    kind: "linear" | "radial"
    /** Sorted by `position`; at least two. */
    stops: GradientStop[]
    /** Linear only: radians, 0 is left to right. */
    angle?: number
    /** A FRACTION of the painted path's bbox, so the gradient survives a move
     *  or scale of its member. */
    center?: { x: number; y: number }
    /** Radial only: a fraction of the bbox's half-diagonal. */
    radius?: number
}

/** The editor's segmented control (#639 phase A3). */
export type VectorPaintKind = "solid" | "linear" | "radial"

/**
 * How a member composites against what is beneath it (#639 phase C).
 *
 * The SIXTEEN modes of Lottie's `bm`, exactly the ones canvas2d's
 * `globalCompositeOperation` maps to a real GPU blend, so the Frame raster
 * honours each. Not the image-layer `BlendMode` (22, with Photoshop extras):
 * the Frame would quietly draw those as Normal.
 */
export type VectorBlendMode =
    | "normal"
    | "multiply" | "screen" | "overlay"
    | "darken" | "lighten"
    | "colorDodge" | "colorBurn"
    | "hardLight" | "softLight"
    | "difference" | "exclusion"
    | "hue" | "saturation" | "color" | "luminosity"

/** One map, so nothing that composites a member can disagree with the raster. */
export const VECTOR_BLEND_COMPOSITE: Record<VectorBlendMode, string> = {
    normal: "source-over",
    multiply: "multiply", screen: "screen", overlay: "overlay",
    darken: "darken", lighten: "lighten",
    colorDodge: "color-dodge", colorBurn: "color-burn",
    hardLight: "hard-light", softLight: "soft-light",
    difference: "difference", exclusion: "exclusion",
    hue: "hue", saturation: "saturation", color: "color", luminosity: "luminosity",
}

export type VectorMaskMode = "add" | "subtract" | "intersect" | "lighten" | "darken" | "difference"

/**
 * A board-native text object (#408), parallel to VectorPath. Rendered in the
 * world container.
 */
export interface TextObject {
    id: string
    /** Its name in Contents and wherever else it shows (frameMemberLabels);
     *  absent: Path N, Image N, a text's first line. */
    name?: string
    /** World-space top-left of the block. */
    x: number
    y: number
    /** Committing "" deletes the object. */
    text: string
    /** See magerie.getAvailableSystemFonts. */
    fontFamily: string
    /** World units. */
    fontSize: number
    /** "#rrggbb" / "#rrggbbaa". */
    color: string
    /** 400 (default) or 700. */
    fontWeight?: number
    italic?: boolean
    /** Default "left". */
    align?: "left" | "center" | "right"
    /** Set: area text wrapping at this width. Unset: point text (auto
     *  width). Resizing sets it with `boxHeight`. */
    maxWidth?: number
    /** Set: a fixed box, text top-aligned and clipped. Unset: grows with the
     *  content. */
    boxHeight?: number
    /** Degrees about the top-left. */
    rotation?: number
    /** Mirrored in its own x about the origin, under `rotation`; absent =
     *  not. As FrameImageElement.flipX. */
    flipX?: boolean
    /**
     * Vector Frame membership, as on VectorPath (not wired up yet). Absent for
     * text loose on the board.
     */
    frameId?: string
    parentId?: string
    order?: number
    /** #639 phase C. Absent means "normal". */
    blendMode?: VectorBlendMode
    /** 0..1, absent = 1: the rest opacity (#998). A state's or a key's
     *  opacity multiplies over it. */
    opacity?: number
    /** False hides it from display and raster, as a hidden group's subtree
     *  is (#1009). A state's or a key's visibility hides it over this. */
    visible?: boolean
    /** It can't be picked or edited on the board, as a locked group's
     *  subtree can't (#1009). */
    locked?: boolean
}

/** Where a frame image's pixels come from (#541): embedded document bytes
 *  (the asset-ref invariant applies), or ANOTHER NODE'S live output through
 *  a phantom pipeline connection (P5b). */
export type FrameImageSource =
    | { kind: "asset"; assetRef: string }
    | { kind: "node"; nodeId: string }

/**
 * A raster member of a Frame (#541): a WORLD-space rect sharing the vector
 * paths' membership, capture and move machinery. Frame State overrides key
 * on `id`.
 */
export interface FrameImageElement {
    id: string
    /** Its name in Contents and wherever else it shows (frameMemberLabels);
     *  absent: Path N, Image N, a text's first line. */
    name?: string
    /** Image elements only exist inside frames. */
    frameId: string
    x: number
    y: number
    width: number
    height: number
    /** RADIANS about the rect's centre, composed UNDER any per-state TRS
     *  (TextObject.rotation is degrees about the top-left). Written by the
     *  base-state transform handles (#558). */
    rotation?: number
    source: FrameImageSource
    /** As on VectorPath. */
    parentId?: string
    order?: number
    /** #639 phase C. Absent means "normal". */
    blendMode?: VectorBlendMode
    /** 0..1, absent = 1: the rest opacity (#998). A state's or a key's
     *  opacity multiplies over it. */
    opacity?: number
    /** False hides it from display and raster, as a hidden group's subtree
     *  is (#1009). A state's or a key's visibility hides it over this. */
    visible?: boolean
    /** It can't be picked or edited on the board, as a locked group's
     *  subtree can't (#1009). */
    locked?: boolean
    /** Mirrored in its own x, about the centre, under `rotation`; absent =
     *  not. A vertical flip is flipX plus a half turn (flipFromScale). */
    flipX?: boolean
}

/** Document-level drawings, vector paths and text over the board. */
export interface Annotations {
    strokes: PenStroke[]
    /** #350. */
    paths?: VectorPath[]
    groups?: VectorGroup[]
    /** #408. */
    texts?: TextObject[]
    /** Frame raster members (#541): ONLY meaningful with a frameId owner. */
    images?: FrameImageElement[]
}

// Graph Types

export interface Graph {
    nodes: GraphNode[]
    connections: Connection[]
    annotations?: Annotations
}

/** Any graph surface: the Main Board, a Subgraph's interior, an Image node's
 *  filter graph. Board-level operations (port synthesis, asset scanning, see
 *  board/) read only this. */
export interface Board {
    readonly nodes: readonly GraphNode[]
    readonly connections: readonly Connection[]
}

// Asset refs: every way a node param can point at asset bytes (the document,
// the filesystem, MAL, a user library, a proxy). The string grammar is
// assetRef.ts; resolving one to bytes is assets/ (#926 A3).

/** In the current document's blobstore. Always portable within that document. */
export interface EmbeddedRef {
    kind: "embedded"
    /** Asset id in the current blobstore (same space as `AssetReference.id`). */
    id: string
}

/** A filesystem path. Machine-local, brittle — the file may vanish or move. */
export interface ExternalRef {
    kind: "external"
    /** Absolute path. Resolver readers invoke the native fs to fetch bytes. */
    path: string
}

/** Magerie Asset Library — well-known IDs, present on every install. */
export interface MalRef {
    kind: "mal"
    /** Stable, human-readable ID (e.g. "brush.charcoal.v1"). */
    id: string
}

/** A user library file under ~/.magerie/user-library/. Machine-local by default. */
export interface UserLibRef {
    kind: "userLib"
    /** Library identifier — filename of the .mage under user-library/ (no extension). */
    libId: string
    /** Asset id within that library's blobstore. */
    id: string
}

/** A proxy record for a large external file (e.g. a 10GB video). Machine-local. */
export interface ProxyRef {
    kind: "proxy"
    /** Absolute path to the source file on this machine. */
    path: string
    /** Stable GUID assigned at proxy registration — survives path changes. */
    guid: string
}

export type AssetRef = EmbeddedRef | ExternalRef | MalRef | UserLibRef | ProxyRef

export type AssetRefKind = AssetRef["kind"]

// Lasso selection: a fixed world-space pixel-selection shape. lasso/ builds
// and applies it; Action Bar lasso slots store it (#926 A3).

export interface Vec2 {
    x: number
    y: number
}

export type SelectionOpType = "replace" | "union" | "subtract" | "intersect"

export interface SelectionOp {
    type: SelectionOpType
    /** World space, closed implicitly: the first vertex is NOT repeated at the
     *  end. Needs 3+ vertices to enclose any area. */
    polygon: ReadonlyArray<Vec2>
}

export interface Selection {
    /** Applied in order. A fixed world-space shape: invert bakes the complement
     *  into concrete ops (an outer rect with the drawn region as a hole), so
     *  there is no `inverted` flag downstream. */
    ops: ReadonlyArray<SelectionOp>
    /** Bumps on every change: the cache key for masks and ants polylines. */
    version: number
}

// Selection Types

export type SelectableItemType = "node" | "connection"

export interface SelectedItem {
    type: SelectableItemType
    id: string
}

/**
 * The data model; node-graph's UI hooks manage the state.
 */
export interface SelectionState {
    nodeIds: Set<string>
    connectionIds: Set<string>
}

export interface ConnectionValidation {
    valid: boolean
    reason?: string
    /** The input's existing connection, which the new one replaces. */
    replacesConnectionId?: string
}

/** The slice of NodeDefinition schema sync needs. */
export interface NodeTypeSchemaDef {
    type: string
    /** What a person calls it: native names the node in a message. */
    displayName?: string
    ports: {
        inputs: { id: string; type: PortType; alignWithParam?: string }[]
        outputs: { id: string; type: PortType; alignWithParam?: string }[]
    }
    capabilities?: { timeDependent?: boolean | ((params: Record<string, unknown>) => boolean); followsInput?: boolean; takesCharacter?: boolean }
}

/** node-graph's child-graph sync, registered with setChildGraphSyncProvider
 *  (nativeShadow.ts): makes, syncs and releases the child GraphCores of a
 *  graph's subgraph nodes, and maps each nodeId to its childGraphId. */
export type ChildGraphSyncProvider = (graph: Graph) => Map<string, string>

export interface DeepNode {
    subgraph?: unknown
}

export interface ContainTransform {
    scale: number
    /** Horizontal letterbox offset (half of the unused container width). */
    offsetX: number
    /** Vertical letterbox offset (half of the unused container height). */
    offsetY: number
    visibleWidth: number
    visibleHeight: number
    toTexture(containerX: number, containerY: number): { x: number; y: number }
    /** E.g. a brush dab radius. */
    containerSizeToTexture(size: number): number
}

/** What the node a wire goes into lets in beyond the type table: `follows`,
 *  a video on its image ports (`capabilities.followsInput`); `takesCharacter`,
 *  a Skeleton's Character on its mesh ports (`capabilities.takesCharacter`,
 *  Scene's objects). */
export interface PortTaker {
    follows: boolean
    takesCharacter: boolean
}

/** The node capabilities the wire rule reads, by node type: injected, as
 *  graph-model does not know the registry (`wireRules` in nodes). */
export interface WireRules {
    follows: (nodeType: string) => boolean
    takesCharacter: (nodeType: string) => boolean
    /** The sentence a node gives when a Character is wired into its mesh
     *  input and it does not take one, or null for the plain one. */
    characterRefusal: (nodeType: string) => string | null
}

/** Inputs that grow as they are wired (`NodeCapabilities.growingInputs`):
 *  the inputs in order, the first `always` shown from the start and each
 *  later one n while `param` (a hidden count) is at least n
 *  (`visibleWhen: { param, min: n }`). The count keeps one spare past the
 *  highest wired input. */
export interface GrowingInputs {
    /** The hidden count param ("objects"). */
    param: string
    /** Input n's id is `<prefix><n>` ("in-object-"), n from 1 to `max`. */
    prefix?: string
    /** Or the inputs' ids in order (Switch's "in-a" to "in-d"), `max` long. */
    ids?: readonly string[]
    /** The most inputs. */
    max: number
    /** Inputs shown before any is wired (default 1). */
    always?: number
}
