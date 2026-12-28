// useQuickShape owns the state machine; this hook owns what a snap MEANS to
// the paint path: the shape takes over the in-flight stroke layer, and no
// freehand dab may ink into it after.
//
// Hence the seam for the live-pointer catch-up (which synthesizes samples
// while macOS replays a stalled backlog): under a snapped shape a synthesized
// sample moves the SHAPE's live vertex instead of stamping a dab, and a
// replayed sample must not drag that vertex into the past. The caller
// classifies each real sample; this module consumes the verdict.

import { useMemo, useRef } from "react"
import type { MutableRefObject } from "react"
import { useQuickShape, type QuickShapeActions } from "./useQuickShape"
import type { BrushSettings, Dab, StrokeCoordinatorLike } from "../../brush"
import type { AppSettings } from "../../settings"
import type { NativeSessionEntry } from "./usePainting"
import type { ActiveStrokes } from "./activeStrokes"
import type { UsePaintingQuickShapeOptions, UsePaintingQuickShapeResult } from "./types"
import { boardNow } from "../../determinism"

export function usePaintingQuickShape(options: UsePaintingQuickShapeOptions): UsePaintingQuickShapeResult {
    const {
        userSettingsRef, brushSettingsRef, strokeCoordinatorRef,
        activeStrokes,
        handleWorldDabRef, flushPaintDisplayRef, nowRef, strokeIdRef,
    } = options

    // Synthesized samples carry no modifiers: they inherit this, or a
    // shift-constrained circle pops back to an ellipse.
    const lastShiftRef = useRef(false)

    const api = useQuickShape({
        isEnabled: () => userSettingsRef.current?.quickShapeEnabled !== false
            && brushSettingsRef.current !== null,
        getDwellMs: () => userSettingsRef.current?.quickShapeDwellMs ?? 750,
        getMinConfidence: () => userSettingsRef.current?.quickShapeMinConfidence ?? 0.6,
        getSettings: () => brushSettingsRef.current!,
        // The host can swap clocks without a remount.
        now: () => (nowRef?.current ?? boardNow)(),
        getStrokeId: () => strokeIdRef?.current || undefined,
        onSnap: (_shape, dabs) => {
            // No end taper: the coordinator still holds freehand dabs that
            // no longer match the layer.
            strokeCoordinatorRef.current?.suppressEndTaper()
            for (const { session } of activeStrokes.nodes()) session.clearStrokeLayer()
            for (const dab of dabs) {
                handleWorldDabRef.current(dab)
            }
            flushPaintDisplayRef.current()
        },
        // Shift is per stroke.
        onClear: (_reason) => { lastShiftRef.current = false },
    })

    return useMemo<UsePaintingQuickShapeResult>(() => ({
        actions: api.actions,
        handleSnappedPointer: (worldX, worldY, containerX, containerY, pressure, shift, isStaleReplay) => {
            if (!api.actions.isSnapped()) return false
            if (isStaleReplay) return true
            lastShiftRef.current = shift
            api.actions.addSample(worldX, worldY, containerX, containerY, pressure, { shift })
            return true
        },
        routeLiveSample: (worldX, worldY, containerX, containerY, pressure) => {
            if (!api.actions.isSnapped()) return
            // NEVER the coordinator: freehand dabs over a snapped shape.
            api.actions.addSample(worldX, worldY, containerX, containerY, pressure, { shift: lastShiftRef.current })
        },
    }), [api.actions])
}
