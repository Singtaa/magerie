import { useCallback, useEffect, useMemo, useRef } from "react"
import { recognize, replayShapeForStroke, DEFAULT_RECOGNIZER_OPTIONS } from "../../brush/quickshape"
import type { RecognizedShape, RecognizedLine, RecognizedEllipse, RecognizedCircle, RecognizedRect, RecognizedQuad, StrokePoint, Vec2 } from "../../brush/quickshape"
import type { BrushSettings, Dab } from "../../brush"

/**
 * QuickShape state machine.
 *
 * `drawing` collects samples + dwell tracking. `snapped` is entered after
 * the dwell fires and the shape is recognized; while in this state, the
 * user is still holding the pointer and the cursor drives the geometry in
 * real time — a line drags its free endpoint, and every closed shape
 * (circle, ellipse, rect, quad) scales uniformly about its centre. Pointer
 * release commits.
 *
 * The `editing` phase is reserved for a future persistent-edit overlay
 * (Phase 1b) — currently never entered. Note for whoever wires it: once
 * past `drawing`, geometry only advances when someone pumps `tick()` per
 * frame. `addSample` alone records a cursor and paints nothing.
 */
export type QuickShapeState =
    | { phase: "idle" }
    | { phase: "drawing"; sampleCount: number }
    | { phase: "snapped"; shape: RecognizedShape }
    | { phase: "editing"; shape: RecognizedShape }

/** Modifier keys reaching the hook from pointer events. */
export interface QuickShapeModifiers {
    shift: boolean
}

/** Closed shapes whose live edit is a uniform scale about their centre. */
type ScalableShape = RecognizedCircle | RecognizedEllipse | RecognizedRect | RecognizedQuad

/** Internal anchor info for live-edit while pointer is still held.
 *
 *  A line drags its free endpoint. Every closed shape scales: the anchor
 *  keeps the RECOGNIZED geometry plus `d0`, the cursor's distance from the
 *  centre at snap time, so live edit is `k = |cursor - centre| / d0` applied
 *  uniformly. That is what makes the shape at snap (k = 1) exactly what the
 *  recognizer produced, and it preserves the hand-drawn proportions and
 *  rotation while dragging. */
type SnapAnchor =
    | { kind: "line"; anchor: Vec2 }
    | { kind: "scale"; center: Vec2; d0: number; base: ScalableShape }

export interface UseQuickShapeOptions {
    /** Master enable. Hook becomes a no-op when false (samples not buffered, dwell not checked). */
    isEnabled: () => boolean
    /** Dwell duration in ms before triggering recognition. */
    getDwellMs: () => number
    /** Confidence threshold passed to the recognizer. Below this → null. */
    getMinConfidence: () => number
    /** Movement threshold in *screen* pixels. If the pointer moves more than
     *  this within the dwell window, the dwell timer resets. */
    moveThresholdPx?: number
    /** Brush settings to use for replay. Read each time we replay. */
    getSettings: () => BrushSettings
    /** Wallclock source. Defaults to Date.now. Tests inject a deterministic clock. */
    now?: () => number
    /** The live stroke's id. Seeds the snapped shape's random dab rotations,
     *  so every replay of one stroke's shape (each restamp while it is
     *  dragged) turns its dabs the same way. Absent: Math.random. */
    getStrokeId?: () => string | undefined
    /**
     * Snap fired. Caller should:
     *   1. Clear active stroke layers on participating engines (the native stroke session's stroke layer).
     *   2. Stamp `dabs` via `NativeStrokeSession.dab` (or route through handleWorldDab).
     *   3. Trigger an updateDisplay tick.
     */
    onSnap: (shape: RecognizedShape, dabs: Dab[]) => void
    /**
     * Snap state cleared. `reason` reports why:
     *   - "endStroke": pointer lifted (Phase 1a: commit).
     *   - "cancel": user aborted (Esc, etc.).
     *   - "abandon": new beginStroke arrived without commit.
     */
    onClear: (reason: "endStroke" | "cancel" | "abandon") => void
}

export interface QuickShapeActions {
    /** Begin a new stroke. Resets sample buffer and dwell tracking. */
    begin: () => void
    /**
     * Add a sample. While drawing, this feeds the dwell tracker + recognizer
     * input buffer. While snapped (post-dwell, pointer still held), this
     * records the cursor that drives the live shape geometry: cursor
     * position = live line endpoint, OR cursor distance from centre =
     * uniform scale on the recognized ellipse/circle. `modifiers.shift`
     * during snapped state rounds an ellipse out to a circle. The snapped
     * re-replay is NOT performed here — it is coalesced to `tick()`.
     */
    addSample: (worldX: number, worldY: number, screenX: number, screenY: number, pressure: number, modifiers?: QuickShapeModifiers) => void
    /**
     * Per-frame tick. While drawing, evaluates the dwell condition and fires
     * snap if met. While snapped, applies the latest cursor recorded by
     * `addSample` — one shape re-replay per display frame, never per pointer
     * event (pointer coalescing is off during a stroke, so events arrive at
     * device rate; a re-replayed circle is hundreds of dabs).
     */
    tick: () => void
    /** Pointer up — commit snap (bake) by allowing the regular endStroke
     *  flow to proceed; the synthetic dabs are already in the stroke layer.
     *  Returns true if QuickShape was active (informational). */
    end: () => boolean
    /** Esc / explicit abort. */
    cancel: () => void
    /** Synchronous snapshot of whether we're in the snapped phase. usePainting
     *  uses this to skip freehand `strokeTo` while the cursor is driving the
     *  snapped shape's live geometry. */
    isSnapped: () => boolean
}

export interface UseQuickShapeApi {
    /** Stable actions object — same reference across re-renders. Safe to put in
     *  useCallback dependency arrays without retriggering callbacks. */
    actions: QuickShapeActions
    /** The current state, read from refs. Not React state: a phase change
     *  re-rendered the host (NodeGraph, the whole board) on every pen-down
     *  while nothing in the app read it (#784 option 2). A view that ever
     *  needs to re-render on snap/clear subscribes to its own channel. */
    getState: () => QuickShapeState
}

/**
 * QuickShape state hook. Owns the dwell timer, sample buffer, and snap
 * orchestration. No GPU calls — uses callbacks (`onSnap`, `onClear`) so
 * the consumer (usePainting) can route the result through the existing
 * paint pipeline.
 *
 * Phase 1a wires DRAWING → SNAPPED (commit on release). EDITING is
 * declared in the state union but never entered yet.
 */
export function useQuickShape(options: UseQuickShapeOptions): UseQuickShapeApi {
    const {
        isEnabled, getDwellMs, getMinConfidence, getSettings,
        onSnap, onClear, moveThresholdPx = 3, now = Date.now, getStrokeId,
    } = options

    const samplesRef = useRef<StrokePoint[]>([])
    const lastScreenXRef = useRef(0)
    const lastScreenYRef = useRef(0)
    const stillSinceRef = useRef(0)
    const phaseRef = useRef<QuickShapeState["phase"]>("idle")
    const shapeRef = useRef<RecognizedShape | null>(null)
    const anchorRef = useRef<SnapAnchor | null>(null)
    // Latest cursor while snapped, awaiting the next frame tick. See
    // `applyPendingCursor` for why the re-replay is frame-coalesced.
    const pendingCursorRef = useRef<{ worldX: number; worldY: number; shift: boolean } | null>(null)
    const stateRef = useRef<QuickShapeState>({ phase: "idle" })

    // Stable refs to options so callbacks don't refire on every render.
    const isEnabledRef = useRef(isEnabled); isEnabledRef.current = isEnabled
    const getDwellMsRef = useRef(getDwellMs); getDwellMsRef.current = getDwellMs
    const getMinConfidenceRef = useRef(getMinConfidence); getMinConfidenceRef.current = getMinConfidence
    const getSettingsRef = useRef(getSettings); getSettingsRef.current = getSettings
    const onSnapRef = useRef(onSnap); onSnapRef.current = onSnap
    const onClearRef = useRef(onClear); onClearRef.current = onClear
    const nowRef = useRef(now); nowRef.current = now
    const getStrokeIdRef = useRef(getStrokeId); getStrokeIdRef.current = getStrokeId


    const goToPhase = useCallback((next: QuickShapeState) => {
        phaseRef.current = next.phase
        if (next.phase === "snapped" || next.phase === "editing") {
            shapeRef.current = next.shape
        } else if (next.phase === "idle") {
            shapeRef.current = null
            anchorRef.current = null
            pendingCursorRef.current = null
        }
        stateRef.current = next
    }, [])

    // Centre a closed shape scales about, or null for shapes with no live-edit
    // mapping (Phase 2 vocab). Doubles as the "can we snap this?" predicate.
    const shapeCenter = (shape: RecognizedShape): Vec2 | null => {
        switch (shape.type) {
            case "circle":
            case "ellipse":
            case "rect":
                return { x: shape.cx, y: shape.cy }
            case "quad": {
                let sx = 0, sy = 0
                for (const c of shape.corners) { sx += c.x; sy += c.y }
                return { x: sx / 4, y: sy / 4 }
            }
            default:
                return null
        }
    }

    // Scale a closed shape about its centre. `shift` squares it off: circle
    // and square are the constrained forms of ellipse and rect. A quad has no
    // natural constraint, so shift leaves it alone.
    const scaleShape = (base: ScalableShape, center: Vec2, k: number, shift: boolean): RecognizedShape => {
        switch (base.type) {
            case "circle":
                return { type: "circle", cx: center.x, cy: center.y, r: Math.max(1, base.r * k), confidence: 1 }
            case "ellipse": {
                const rx = Math.max(1, base.rx * k)
                const ry = Math.max(1, base.ry * k)
                if (shift) {
                    return { type: "circle", cx: center.x, cy: center.y, r: Math.max(rx, ry), confidence: 1 }
                }
                return { type: "ellipse", cx: center.x, cy: center.y, rx, ry, theta: base.theta, confidence: 1 }
            }
            case "rect": {
                const w = Math.max(1, base.w * k)
                const h = Math.max(1, base.h * k)
                const side = Math.max(w, h)
                return {
                    type: "rect",
                    cx: center.x, cy: center.y,
                    w: shift ? side : w,
                    h: shift ? side : h,
                    theta: base.theta,
                    cornerRadius: base.cornerRadius * k,
                    confidence: 1,
                }
            }
            case "quad": {
                const scaled = base.corners.map(c => ({
                    x: center.x + (c.x - center.x) * k,
                    y: center.y + (c.y - center.y) * k,
                })) as [Vec2, Vec2, Vec2, Vec2]
                return { type: "quad", corners: scaled, confidence: 1 }
            }
        }
    }

    // Build the live shape + anchor on snap. The user's last sample (where
    // the cursor sat through the dwell) becomes the live handle: for a line
    // the free endpoint, for an ellipse/circle the reference distance the
    // radial scale is measured against. Either way the shape at snap equals
    // what the recognizer produced, so nothing jumps when the dwell fires.
    const buildLiveShape = (recognized: RecognizedShape, lastSample: StrokePoint): { shape: RecognizedShape; anchor: SnapAnchor } | null => {
        if (recognized.type === "line") {
            const dxF = lastSample.x - recognized.from.x
            const dyF = lastSample.y - recognized.from.y
            const dxT = lastSample.x - recognized.to.x
            const dyT = lastSample.y - recognized.to.y
            const distF = dxF * dxF + dyF * dyF
            const distT = dxT * dxT + dyT * dyT
            const fixed = distF > distT ? recognized.from : recognized.to
            const live: RecognizedLine = {
                type: "line",
                from: fixed,
                to: { x: lastSample.x, y: lastSample.y },
                confidence: recognized.confidence,
            }
            return { shape: live, anchor: { kind: "line", anchor: fixed } }
        }
        const center = shapeCenter(recognized)
        if (center) {
            // The snapped shape IS the recognized shape. Deriving the geometry
            // from the cursor's per-axis offset instead (the original mapping)
            // gave rx = r·|cos φ|, ry = r·|sin φ| for a stroke closed at angle
            // φ — so a circle closed at the top or the side (where people
            // actually close circles) collapsed to a sliver through its
            // centre, and no end angle could reproduce it.
            const dx = lastSample.x - center.x
            const dy = lastSample.y - center.y
            // Reference distance for the live scale. The dwell sample sits on
            // the drawn outline, so this is ~the radius along that ray; the
            // floor only guards a degenerate stroke that ended at the centre.
            const d0 = Math.max(1e-3, Math.sqrt(dx * dx + dy * dy))
            return {
                shape: recognized,
                anchor: { kind: "scale", center, d0, base: recognized as ScalableShape },
            }
        }
        // Phase 2 vocab (arc / triangle / polygon / polyline) has no live-edit
        // mapping yet; the recognizer never returns those today. Returning
        // null keeps the dwell armed instead of snapping something we can't
        // then drag.
        return null
    }

    // Recompute the snapped shape's geometry from the cursor + modifier.
    const liveShapeFromCursor = (anchor: SnapAnchor, worldX: number, worldY: number, shift: boolean): RecognizedShape => {
        if (anchor.kind === "line") {
            return {
                type: "line",
                from: anchor.anchor,
                to: { x: worldX, y: worldY },
                confidence: 1,
            }
        }
        // Closed shapes: the cursor's distance from the centre scales the
        // recognized shape uniformly, so the hand-drawn proportions and
        // rotation are preserved while dragging and k = 1 reproduces the snap
        // exactly. (Trade-off: proportions are not editable after the snap —
        // the cursor sets size, not a bbox corner.)
        const dx = worldX - anchor.center.x
        const dy = worldY - anchor.center.y
        const k = Math.sqrt(dx * dx + dy * dy) / anchor.d0
        return scaleShape(anchor.base, anchor.center, k, shift)
    }

    // Apply the cursor recorded since the last tick to the snapped shape.
    //
    // The re-replay is deliberately frame-coalesced rather than run per
    // pointer event: a stroke turns pointer coalescing OFF (full device
    // rate, 200Hz+ pens), and every apply re-walks the whole shape
    // (`replayShape` — hundreds of dabs for a big circle), clears the
    // stroke layer, and re-stamps all of them. At event rate that is
    // hundreds of full-shape restamps per second, which stalls the paint
    // path and makes the shape trail the cursor in slow motion — worse
    // the faster the user moves. Once per display frame is the cadence
    // the user can actually see, and the caller runs this inside its dab
    // batch so a restamp costs one stamp + one composite (#39).
    // Every value read here comes from a ref, so the empty dep array is
    // honest — and it keeps `tick`/`end` (which capture this) free of a
    // per-render dependency.
    const applyPendingCursor = useCallback((): void => {
        const pending = pendingCursorRef.current
        if (!pending) return
        pendingCursorRef.current = null
        if (phaseRef.current !== "snapped" || !anchorRef.current) return
        const liveShape = liveShapeFromCursor(anchorRef.current, pending.worldX, pending.worldY, pending.shift)
        shapeRef.current = liveShape
        const dabs = replayShapeForStroke(liveShape, samplesRef.current, getSettingsRef.current(), getStrokeIdRef.current?.())
        if (dabs.length > 0) onSnapRef.current(liveShape, dabs)
    }, [])

    const begin = useCallback(() => {
        // If a previous snap session never cleaned up, abandon it.
        if (phaseRef.current !== "idle") onClearRef.current("abandon")
        samplesRef.current = []
        pendingCursorRef.current = null
        const t = nowRef.current()
        stillSinceRef.current = t
        lastScreenXRef.current = 0
        lastScreenYRef.current = 0
        goToPhase({ phase: "drawing", sampleCount: 0 })
    }, [goToPhase])

    const addSample = useCallback((worldX: number, worldY: number, screenX: number, screenY: number, pressure: number, modifiers?: QuickShapeModifiers) => {
        if (!isEnabledRef.current()) return
        if (phaseRef.current === "idle") return

        // Snapped: cursor drives live shape geometry. We stay in this phase
        // until pointer release (handled in `end()`). Only the cursor is
        // recorded here — `tick()` applies it once per frame.
        if (phaseRef.current === "snapped" && anchorRef.current) {
            pendingCursorRef.current = { worldX, worldY, shift: modifiers?.shift === true }
            return
        }

        if (phaseRef.current === "editing") return

        const t = nowRef.current()
        samplesRef.current.push({ x: worldX, y: worldY, pressure, t })

        // Dwell tracking in screen space — resolution / zoom independent.
        if (samplesRef.current.length === 1) {
            lastScreenXRef.current = screenX
            lastScreenYRef.current = screenY
            stillSinceRef.current = t
            return
        }
        const dx = screenX - lastScreenXRef.current
        const dy = screenY - lastScreenYRef.current
        if (dx * dx + dy * dy > moveThresholdPx * moveThresholdPx) {
            lastScreenXRef.current = screenX
            lastScreenYRef.current = screenY
            stillSinceRef.current = t
        }
        // `sampleCount` is not bumped per sample: the state only changes on
        // phase transitions (idle ↔ drawing ↔ snapped), and it is refs, not
        // React state, so no transition renders the host either (#784).
    }, [moveThresholdPx])

    const tick = useCallback(() => {
        if (!isEnabledRef.current()) return
        // Snapped: apply this frame's cursor (the live-edit re-replay).
        if (phaseRef.current === "snapped") {
            applyPendingCursor()
            return
        }
        if (phaseRef.current !== "drawing") return
        if (samplesRef.current.length < 8) return

        const t = nowRef.current()
        const dwellMs = getDwellMsRef.current()
        if (t - stillSinceRef.current < dwellMs) return

        const minConfidence = getMinConfidenceRef.current()
        const recognized = recognize(samplesRef.current, {
            ...DEFAULT_RECOGNIZER_OPTIONS,
            minConfidence,
        })
        if (!recognized) {
            stillSinceRef.current = t
            return
        }

        // What can snap is decided by `buildLiveShape` alone (it returns null
        // for anything with no live-edit mapping), so the vocabulary grows by
        // teaching that function a shape rather than by editing a list here.
        const lastSample = samplesRef.current[samplesRef.current.length - 1]
        const built = buildLiveShape(recognized, lastSample)
        if (!built) {
            stillSinceRef.current = t
            return
        }

        const settings = getSettingsRef.current()
        const dabs = replayShapeForStroke(built.shape, samplesRef.current, settings, getStrokeIdRef.current?.())
        if (dabs.length === 0) {
            stillSinceRef.current = t
            return
        }

        anchorRef.current = built.anchor
        goToPhase({ phase: "snapped", shape: built.shape })
        onSnapRef.current(built.shape, dabs)
    }, [goToPhase, applyPendingCursor])

    const end = useCallback((): boolean => {
        const wasSnapped = phaseRef.current === "snapped"
        // Commit at the RELEASE position: the last pointer sample routinely
        // lands after the final frame tick, and dropping it would bake a
        // shape up to one frame stale (tens of px at a fast drag).
        if (wasSnapped) applyPendingCursor()
        if (phaseRef.current !== "idle") {
            onClearRef.current("endStroke")
        }
        samplesRef.current = []
        goToPhase({ phase: "idle" })
        return wasSnapped
    }, [goToPhase, applyPendingCursor])

    const cancel = useCallback(() => {
        if (phaseRef.current === "idle") return
        onClearRef.current("cancel")
        samplesRef.current = []
        goToPhase({ phase: "idle" })
    }, [goToPhase])

    // Defensive cleanup on unmount.
    useEffect(() => {
        return () => {
            if (phaseRef.current !== "idle") onClearRef.current("abandon")
        }
    }, [])

    const isSnapped = useCallback(() => phaseRef.current === "snapped", [])

    const actions = useMemo<QuickShapeActions>(
        () => ({ begin, addSample, tick, end, cancel, isSnapped }),
        [begin, addSample, tick, end, cancel, isSnapped],
    )
    const getState = useCallback(() => stateRef.current, [])
    return { actions, getState }
}
