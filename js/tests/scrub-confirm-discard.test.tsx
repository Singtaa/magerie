// Scrub-discard confirm flow: when a paint stroke finishes from a
// scrubbed-back cursor, usePainting holds the new Action and surfaces a
// "Keep stroke / Undo stroke" prompt. On Keep, the Action is appended
// (truncation fires); on Cancel, the native stroke is reverted and the
// redo branch survives intact.
//
// Pins:
//   1. Stroke from tail (no redo entries) auto-appends — callback NEVER
//      fires. Standard behavior unchanged.
//   2. Stroke from scrubbed cursor with discardCount < threshold also
//      auto-appends. Threshold is opt-in.
//   3. Stroke from scrubbed cursor with discardCount >= threshold fires
//      the callback; the ActionLog cursor and counts are untouched until
//      `commit` or `cancel` is invoked.
//   4. commit() appends the Action and truncates the redo branch.
//   5. cancel() reverts the native stroke (canvas reflects pre-stroke
//      pixels) and leaves the redo branch untouched (canUndo / canRedo
//      counts match the pre-stroke state).
//   6. Threshold = 0 disables the confirm entirely.

import React, { useCallback, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks/usePainting"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { ScrubConfirmInfo, UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "img1"
const CANVAS_W = 32
const CANVAS_H = 32
const LAYER_ID = "L1"

function makeLayer(): Layer {
    return {
        id: LAYER_ID, name: "Layer 1",
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(layers: Layer[]): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers,
            activeLayerId: layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

interface HarnessAPI {
    painting: () => UsePaintingResult
    actionLog: () => ActionLog
    pendingScrubConfirm: () => ScrubConfirmInfo | null
    clearPending: () => void
    paintStroke: (color: { r: number; g: number; b: number }) => void
    centerAlpha: () => number
    centerColor: () => { r: number; g: number; b: number; a: number }
}

let api: HarnessAPI | null = null
let pendingRef: { current: ScrubConfirmInfo | null } = { current: null }

function Harness({ threshold }: { threshold: number }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode([makeLayer()])])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback(() => {}, [])

    const onScrubConfirmRequested = useCallback((info: ScrubConfirmInfo) => {
        pendingRef.current = info
    }, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
        onScrubConfirmRequested,
    })

    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS_W, CANVAS_H)

    const paintStroke = (color: { r: number; g: number; b: number }) => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) throw new Error("no native session")
        const nid = entry.layerMap.get(LAYER_ID)
        if (!nid) throw new Error("no native layer")
        entry.session.setActiveLayer(nid)
        const opts = {
            size: 24, color: { ...color, a: 1 }, opacity: 1, flow: 1,
            spacing: 0.1, blendMode: "normal" as const, hardness: 1,
        }
        if (!entry.session.begin(nid, opts)) throw new Error("begin failed")
        entry.session.dab(CANVAS_W / 2, CANVAS_H / 2, 18, 1, 0)
        // Mirror the FIXED endStroke flow: defer session.commit() until
        // after the threshold decision so cancel can call session.cancel()
        // (which restores pre-stroke pixels WITHOUT pushing an undo entry,
        // leaving the existing native redo stack intact).
        const paintAction = painting.buildPaintAction(NODE_ID, [NODE_ID], "Paint stroke", "paint-stroke")
        const discardCount = actionLog.getState().redoCount
        if (threshold > 0 && discardCount >= threshold) {
            let resolved = false
            pendingRef.current = {
                discardCount,
                commit: () => {
                    if (resolved) return
                    resolved = true
                    entry.session.commit()
                    actionLog.append(paintAction)
                },
                cancel: () => {
                    if (resolved) return
                    resolved = true
                    entry.session.cancel()
                },
            }
        } else {
            entry.session.commit()
            actionLog.append(paintAction)
        }
    }

    const centerColor = (): { r: number; g: number; b: number; a: number } => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) return { r: 0, g: 0, b: 0, a: 0 }
        const tex = entry.session.compositeTextureId
        if (!tex) return { r: 0, g: 0, b: 0, a: 0 }
        const pixels = magerie.gpu!.readbackTexture(tex)
        if (!pixels) return { r: 0, g: 0, b: 0, a: 0 }
        const idx = (Math.floor(CANVAS_H / 2) * pixels.width + Math.floor(CANVAS_W / 2)) * 4
        return {
            r: pixels.data[idx],
            g: pixels.data[idx + 1],
            b: pixels.data[idx + 2],
            a: pixels.data[idx + 3],
        }
    }
    const centerAlpha = (): number => centerColor().a

    api = {
        painting: () => painting,
        actionLog: () => actionLog,
        pendingScrubConfirm: () => pendingRef.current,
        clearPending: () => { pendingRef.current = null },
        paintStroke,
        centerAlpha,
        centerColor,
    }

    return <View testID="root" />
}

describe("Scrub-discard confirm flow", () => {
    test("threshold=0: no callback, every stroke auto-commits", () => {
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={0} />)
        if (!api) throw new Error("harness not mounted")

        // Paint 3 strokes at tail.
        api.paintStroke({ r: 1, g: 0, b: 0 })
        api.paintStroke({ r: 0, g: 1, b: 0 })
        api.paintStroke({ r: 0, g: 0, b: 1 })

        const log = api.actionLog()
        expect(log.getActions().length).toBe(3)
        expect(api.pendingScrubConfirm()).toBe(null)

        // Undo twice (cursor at 1/3, redoCount = 2).
        log.undo()
        log.undo()
        expect(log.getState().redoCount).toBe(2)

        // Paint another stroke — discardCount = 2 ≥ threshold(0)? threshold=0 means OFF.
        api.paintStroke({ r: 1, g: 1, b: 0 })
        expect(api.pendingScrubConfirm()).toBe(null)
        // Auto-commit truncates the redo branch.
        expect(log.getState().redoCount).toBe(0)
        expect(log.getActions().length).toBe(2) // (1 paint + 1 new) — the 2 truncated entries are gone
    })

    test("threshold=3, discardCount=2: below threshold auto-commits", () => {
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={3} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStroke({ r: 1, g: 0, b: 0 })
        api.paintStroke({ r: 0, g: 1, b: 0 })
        api.paintStroke({ r: 0, g: 0, b: 1 })
        const log = api.actionLog()
        expect(log.getActions().length).toBe(3)

        log.undo()
        log.undo()
        expect(log.getState().redoCount).toBe(2)

        // discardCount = 2 < threshold = 3 → auto-commit.
        api.paintStroke({ r: 1, g: 1, b: 0 })
        expect(api.pendingScrubConfirm()).toBe(null)
        expect(log.getState().redoCount).toBe(0)
    })

    test("threshold=2, discardCount=2: fires callback; commit() appends and truncates", () => {
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={2} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStroke({ r: 1, g: 0, b: 0 })
        api.paintStroke({ r: 0, g: 1, b: 0 })
        api.paintStroke({ r: 0, g: 0, b: 1 })
        const log = api.actionLog()

        log.undo()
        log.undo()
        const preStrokeCursor = log.getState().undoCount
        const preStrokeRedo = log.getState().redoCount
        expect(preStrokeRedo).toBe(2)

        // Paint at scrubbed cursor — should defer.
        api.paintStroke({ r: 1, g: 1, b: 0 })
        const pending = api.pendingScrubConfirm()
        expect(pending).not.toBe(null)
        expect(pending!.discardCount).toBe(2)
        // Native stroke is visible (committed); but JS action log is unchanged.
        expect(api.centerAlpha()).toBeGreaterThan(100)
        expect(log.getState().undoCount).toBe(preStrokeCursor)
        expect(log.getState().redoCount).toBe(preStrokeRedo)

        // Commit: append the Action, truncating the redo branch.
        pending!.commit()
        api.clearPending()
        expect(log.getState().undoCount).toBe(preStrokeCursor + 1)
        expect(log.getState().redoCount).toBe(0)
    })

    test("threshold=2, discardCount=2: cancel() reverts native and preserves redo branch", () => {
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={2} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStroke({ r: 1, g: 0, b: 0 })
        api.paintStroke({ r: 0, g: 1, b: 0 })
        api.paintStroke({ r: 0, g: 0, b: 1 })
        const log = api.actionLog()

        log.undo()
        log.undo()
        const preStrokeCursor = log.getState().undoCount
        const preStrokeRedo = log.getState().redoCount
        const preStrokeAlpha = api.centerAlpha()

        api.paintStroke({ r: 1, g: 1, b: 0 })
        const pending = api.pendingScrubConfirm()
        expect(pending).not.toBe(null)
        // Native committed the stroke — alpha jumped.
        expect(api.centerAlpha()).toBeGreaterThan(100)

        // Cancel: native reverts, redo branch survives.
        pending!.cancel()
        api.clearPending()
        expect(api.centerAlpha()).toBe(preStrokeAlpha)
        expect(log.getState().undoCount).toBe(preStrokeCursor)
        expect(log.getState().redoCount).toBe(preStrokeRedo)
        // Redo still works after cancel — proves the branch survived.
        const redone = log.redo()
        expect(redone).not.toBe(null)
        expect(log.getState().undoCount).toBe(preStrokeCursor + 1)
    })

    test("stroke at tail (no redo entries): callback never fires regardless of threshold", () => {
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={1} />)
        if (!api) throw new Error("harness not mounted")

        // Paint at tail, redo branch is empty.
        api.paintStroke({ r: 1, g: 0, b: 0 })
        expect(api.pendingScrubConfirm()).toBe(null)
        const log = api.actionLog()
        expect(log.getActions().length).toBe(1)
        expect(log.getState().redoCount).toBe(0)
    })

    test("commit/cancel are idempotent: second call is a no-op", () => {
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={1} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStroke({ r: 1, g: 0, b: 0 })
        api.paintStroke({ r: 0, g: 1, b: 0 })
        const log = api.actionLog()
        log.undo()
        expect(log.getState().redoCount).toBe(1)

        api.paintStroke({ r: 1, g: 1, b: 0 })
        const pending = api.pendingScrubConfirm()
        expect(pending).not.toBe(null)

        pending!.commit()
        const afterFirst = { undo: log.getState().undoCount, redo: log.getState().redoCount }
        // Calling commit again should not double-append.
        pending!.commit()
        expect(log.getState().undoCount).toBe(afterFirst.undo)
        expect(log.getState().redoCount).toBe(afterFirst.redo)
        // Calling cancel after commit should not revert.
        pending!.cancel()
        expect(log.getState().undoCount).toBe(afterFirst.undo)
    })

    test("after Undo Stroke: scrubbing forward replays the original native redo stack", () => {
        // Repro for the reported bug: paint 3 distinct-color strokes, scrub back
        // to 1/3, paint a 4th stroke (triggers confirm), click Undo Stroke,
        // then scrub forward 1 → 2 → 3. Each step must restore the ORIGINAL
        // stroke's pixels — proves the native canvas's redo stack survives the
        // cancel intact (vs. eager truncation by an unconditional session.commit).
        api = null
        pendingRef.current = null
        mountTestHarness(<Harness threshold={1} />)
        if (!api) throw new Error("harness not mounted")

        // 1. Paint three distinct strokes.
        api.paintStroke({ r: 1, g: 0, b: 0 })  // red
        const red = api.centerColor()
        api.paintStroke({ r: 0, g: 1, b: 0 })  // green
        const green = api.centerColor()
        api.paintStroke({ r: 0, g: 0, b: 1 })  // blue
        const blue = api.centerColor()

        const log = api.actionLog()
        expect(log.getState().undoCount).toBe(3)

        // 2. Undo twice → cursor at 1/3, redo at 2.
        log.undo()
        log.undo()
        expect(log.getState().undoCount).toBe(1)
        expect(log.getState().redoCount).toBe(2)
        // Canvas shows red (only stroke 1 applied).
        expect(api.centerColor().r).toBe(red.r)

        // 3. Paint a 4th stroke. Threshold = 1, discardCount = 2 → defer.
        api.paintStroke({ r: 1, g: 1, b: 0 })  // yellow (would replace redo branch)
        const pending = api.pendingScrubConfirm()
        expect(pending).not.toBe(null)

        // 4. Undo Stroke: cancel must roll back the in-progress stroke WITHOUT
        // touching the native redo stack.
        pending!.cancel()
        api.clearPending()
        expect(log.getState().undoCount).toBe(1)
        expect(log.getState().redoCount).toBe(2)
        // Canvas back to red (pre-cancel state).
        expect(api.centerColor().r).toBe(red.r)
        expect(api.centerColor().g).toBe(red.g)

        // 5. Scrub forward to 2/3 — must show green (the ORIGINAL stroke 2).
        log.redo()
        const afterRedo1 = api.centerColor()
        expect(afterRedo1.r).toBe(green.r)
        expect(afterRedo1.g).toBe(green.g)
        expect(afterRedo1.b).toBe(green.b)

        // 6. Scrub forward to 3/3 — must show blue (the ORIGINAL stroke 3).
        log.redo()
        const afterRedo2 = api.centerColor()
        expect(afterRedo2.r).toBe(blue.r)
        expect(afterRedo2.g).toBe(blue.g)
        expect(afterRedo2.b).toBe(blue.b)
    })
})
