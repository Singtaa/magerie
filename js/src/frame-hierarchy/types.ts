// Public shapes of the Frame hierarchy module (#993).

import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../graph-model"
import type { FrameStateOverride } from "../node-types"
import type { Affine } from "../pipeline-core"

export type { Affine }

/** One Frame and the elements the board holds for it. */
export interface FrameScene {
    /** The Frame node: x, y, width, height, params. */
    frame: GraphNode
    paths: readonly VectorPath[]
    groups: readonly VectorGroup[]
    images: readonly FrameImageElement[]
    texts: readonly TextObject[]
    /** The board's measured text box, world units; only the text engine knows
     *  it. A text with no box is left out. */
    textRect?: (textId: string) => { x: number; y: number; width: number; height: number } | undefined
    /** The resolved overrides the board is drawing (its frame-state render
     *  data, live gestures merged in). Absent: resolved from the Frame's params
     *  at `time`. */
    overrides?: ReadonlyMap<string, FrameStateOverride>
    /** Keyframes: resolve at this time instead of the playhead. States always
     *  resolve the active state. Ignored when `overrides` is given. */
    time?: number
}

/** Axis-aligned, in the space the call names. */
export interface Bounds {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

/** World units, world axes. */
export type WorldBounds = Bounds

/** The Frame's own space: origin at its top-left, its axes, world units. */
export type FrameBounds = Bounds
