// The Frame glide (#848): Right / Left glide the camera to the next or
// previous Frame (every node, on a board with no Frames) while nothing is
// selected (the keys: useNodeGraphKeyHandlers). No mode: nothing is selected
// or hidden, and editing carries on. Also the board's bounds, loose drawings
// included, which F frames with nothing selected.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode, PenStroke, TextObject, VectorPath } from "../../graph-model"
import type { GlideStyle, GlideFit } from "../../settings"
import { glideStops, glideTarget, boardBounds, type GlideBounds, type NodeRectOf } from "../boardGlide"
import { easeInOutCubic } from "../viewTransition"
import type { FrameBoundsOptions } from "./useGraphFraming"
import type { FrameGlide, UseFrameGlideOptions } from "./types/gestures"

export function useFrameGlide(o: UseFrameGlideOptions): FrameGlide {
    const optsRef = useRef(o)
    optsRef.current = o
    // The stop the last glide went to, counted from while that glide still
    // moves (not another jump that took over: F, a recall).
    const landedRef = useRef({ index: -1, until: 0 })

    const glide = useCallback((b: GlideBounds) => {
        const { frameToBounds, glideSeconds, glideStyle, glideFit } = optsRef.current
        const fit: FrameBoundsOptions = glideFit === "edge" ? { padding: 0, topInset: 0 } : {}
        const motion: FrameBoundsOptions = glideStyle === "cut"
            ? { animate: false }
            : { durationMs: glideSeconds * 1000, ease: easeInOutCubic, path: glideStyle === "slide" ? "straight" : "smooth" }
        frameToBounds(b.minX, b.minY, b.maxX, b.maxY, "fit", { ...motion, ...fit })
    }, [])

    const getBoardBounds = useCallback(() => {
        const { nodesRef, vectorPathsRef, penStrokesRef, textsRef, textRectsRef, nodeRect } = optsRef.current
        return boardBounds(nodesRef.current, {
            paths: vectorPathsRef.current, strokes: penStrokesRef.current, texts: textsRef.current,
            textRect: id => textRectsRef.current.get(id),
        }, nodeRect)
    }, [])

    const step = useCallback((dir: 1 | -1) => {
        const { nodesRef, nodeRect, viewCentre, isViewTransitioning } = optsRef.current
        const stops = glideStops(nodesRef.current, nodeRect)
        const c = viewCentre()
        const moving = isViewTransitioning() && Date.now() < landedRef.current.until
        // On the whole board (F with nothing selected), the tour starts over,
        // as a deck does from its title.
        const b = moving ? null : getBoardBounds()
        const onOverview = b !== null && Math.hypot(c.x - (b.minX + b.maxX) / 2, c.y - (b.minY + b.maxY) / 2) * c.scale < 2
        const i = onOverview
            ? (dir > 0 && stops.length > 0 ? 0 : null)
            : glideTarget(stops, c, dir, moving ? landedRef.current.index : -1)
        if (i === null) return
        landedRef.current = { index: i, until: Date.now() + (optsRef.current.glideStyle === "cut" ? 0 : optsRef.current.glideSeconds * 1000) }
        glide(stops[i])
    }, [glide, getBoardBounds])

    const next = useCallback(() => step(1), [step])
    const previous = useCallback(() => step(-1), [step])
    return { next, previous, boardBounds: getBoardBounds }
}
