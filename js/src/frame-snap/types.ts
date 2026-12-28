// frame-snap shape. All geometry in FRAME space: origin at the Frame's
// top-left, unrotated, Frame (world) units.

/** Axis-aligned box. */
export interface Box {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

export interface IdBox {
    id: string
    box: Box
}

export type Axis = "x" | "y"

/** One edge or centre line a moving box can snap to, or a point's x or y.
 *  `source`: a member id, "frame", or a point's id. */
export interface SnapLine {
    value: number
    kind: "edge" | "center" | "point"
    source: string
}

/** A point a dragged anchor can snap to (another anchor), Frame space. */
export interface IdPoint {
    id: string
    x: number
    y: number
}

/** Built once per gesture (drag start), read every move. Lines sorted by value. */
export interface SnapTargets {
    frame: Box
    xs: readonly SnapLine[]
    ys: readonly SnapLine[]
    /** The other members, for spacing and gap pills. */
    boxes: readonly IdBox[]
    byId: ReadonlyMap<string, Box>
}

export interface SnapOptions {
    /** Frame units: screen px / zoom. */
    tolerance: number
    /** Edges and centres of the targets (false: Ctrl held). */
    objects: boolean
    /** Whole Frame units on whatever objects didn't snap. */
    pixel: boolean
    /** Distance marks to the snapped neighbours. Default true. */
    distances?: boolean
    /** Line values each axis skips (break-away). */
    ignore?: { x?: readonly number[]; y?: readonly number[] }
}

/** One Frame's snapping choices (its ⋮ settings). */
export interface FrameSnapPrefs {
    /** Other members' edges, centres, equal spacing. */
    shapes: boolean
    /** The Frame's own edges and centre. */
    frame: boolean
    /** Whole units. */
    pixels: boolean
    /** Distance marks. */
    distances: boolean
}

/** A drawn guide: a line at `value` on `axis` ("x" = vertical line), spanning
 *  `from`..`to` on the other axis. */
export interface Guide {
    axis: Axis
    value: number
    from: number
    to: number
}

/** A distance pill between two boxes along `axis`, drawn at `at` on the other
 *  axis. `equal`: part of an equal-spacing match (pink). */
export interface GapMark {
    axis: Axis
    from: number
    to: number
    at: number
    equal: boolean
}

export interface SnapFeedback {
    guides: Guide[]
    gaps: GapMark[]
}

/** Alt+hover measure from the selection to `target`: distance marks, and
 *  dashed runs along the target's edge to a mark that misses it. */
export interface Measure {
    target: Box
    gaps: GapMark[]
    extensions: Guide[]
}

/** The line an axis snapped to: its value and the offset applied. */
export interface AxisLine {
    value: number
    d: number
}

export interface MoveSnap extends SnapFeedback {
    dx: number
    dy: number
    lines: { x?: AxisLine; y?: AxisLine }
}

export interface PointSnap extends SnapFeedback {
    x: number
    y: number
    lines: { x?: AxisLine; y?: AxisLine }
}

/** How a snapped point may move: on each axis it names, or only along one
 *  line (`snapPointAlong`). */
export type SnapAxes = { x: boolean; y: boolean } | { along: { x: number; y: number } }

export type AlignMode = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom"

export type DistributeAxis = "horizontal" | "vertical"

/** Frame-space translation for one member. */
export interface MemberDelta {
    id: string
    dx: number
    dy: number
}

/** 3+ members evenly spaced in a row, column or grid (spacing.ts). */
export interface SpacingLayout {
    /** Top to bottom, each left to right. */
    rows: IdBox[][]
    /** Between columns; null for a single column. */
    gapX: number | null
    /** Between rows; null for a single row. */
    gapY: number | null
}

/** One guide in Frame units: axis "x" is a vertical line at x = `at`. */
export interface GuideLine {
    id: string
    axis: Axis
    at: number
}
