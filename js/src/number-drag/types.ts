import type { LiveCell } from "../live"
import type { ChangePhase } from "../utils"
import type { LayoutEvent, PointerEvent } from "../styles"

/** What Shift does to a drag. Each control keeps today's until one rule
 *  is picked for all (#1418); then this narrows to that one.
 *  - "nothing": a Shift drag is a plain drag.
 *  - "finerGrid": the value lands on a tenth of the step, at the same speed. */
export type ShiftOnDrag = "nothing" | "finerGrid"

/** How values spread along a track. "linear" (the default): even steps.
 *  "log": each decade the same length, for a wide range that needs fine
 *  control at the low end (Noise Scale, 0.1..512). A range from 0 spans
 *  three decades below max and still starts at 0 (Terrain Height, 0..100);
 *  a signed range stays linear. Only the track moves: typed values,
 *  keyboard steps and the stored value are the same. */
export type TrackCurve = "linear" | "log"

/** The pointer sets the value where it is along a track: min at one end,
 *  max at the other. */
export interface AbsoluteDragSpec {
    mode: "absolute"
    min: number
    max: number
    /** What a dragged value snaps to. */
    step: number
    /** Points at each end of the track that the value does not reach (a
     *  handle's half width), in layout space: scaled by the board's zoom. */
    inset?: number
    shift: ShiftOnDrag
    curve?: TrackCurve
}

export type NumberDragSpec = AbsoluteDragSpec

/** Which of a range's two thumbs a drag moves: 0 the low, 1 the high. */
export type Thumb = 0 | 1

export interface NumberDragOptions {
    /** The value when no drag holds one: what a release with no move sends.
     *  A pair is a range: the press picks the nearer thumb (the low one on a
     *  tie), and the dragged thumb stops at the other one. */
    value: number | readonly [number, number]
    /** Ignores presses (a wired param). An Alt press still reaches onAltPress. */
    disabled?: boolean
    /** An Alt press does this instead of a drag; checked before `disabled`. */
    onAltPress?: () => void
    /** "live" for each value a drag passes, then one "commit": on release, or
     *  when the pointer's capture is lost. `thumb` for a range, else 0. */
    onChange: (value: number, phase: ChangePhase, thumb: Thumb) => void
}

export interface NumberDrag {
    /** For the element the pointer drags on: a track. */
    handlers: {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
        onLostPointerCapture: () => void
        onLayout: (e: LayoutEvent) => void
    }
    /** The value a drag holds, null outside one (a range: the dragged
     *  thumb's). Live while the drag is, so a
     *  move writes the elements that read it and React renders nothing. */
    live: LiveCell<number | null>
}
