// Regression: changing layer opacity (or any LayerOp) on a multi-layer
// Image node was leaving the History scrubber slider behind the live
// op count, which activated the snapshot-replay override and made the
// canvas display a stale state — visually, "all strokes disappear" the
// moment the user releases the opacity slider.
//
// Cause: NodeGraph computes `defaultCursor` from
// `actionLog.getCursorByScope(node:<id>)`. ActionLog only tracks paint
// strokes; LayerOps recorded by the per-node Recorder live outside
// ActionLog. So a LayerOp commit grows `popoverOps` by 1 but ActionLog
// scope cursor stays put → `defaultCursor < popoverOps.length` →
// snapshot override.
//
// Fix: subtract only the undone-stroke count from `popoverOps.length`
// so the cursor tracks live state when no Cmd+Z is pending and rewinds
// only for actual paint-stroke undo.

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { ActionLog } from "../src/actions"
import type { Action } from "../src/actions"

let logRef: ActionLog | null = null

function makePaintAction(id: string): Action {
    return {
        id,
        scope: "node:img1" as any,
        kind: "paint-stroke",
        label: "Paint stroke",
        timestamp: Date.now(),
        apply: () => { /* no-op for this test */ },
        revert: () => { /* no-op for this test */ },
    }
}

function Harness() {
    const log = useMemo(() => new ActionLog(), [])
    logRef = log
    return <View testID="root" style={{ width: 100, height: 100 }} />
}

// Mirrors the inline computation in NodeGraph.tsx so the test pins the
// formula. Update both together.
function computeDefaultCursor(
    popoverOpCount: number,
    actionLog: ActionLog,
    nodeId: string,
): number {
    const scopeActions = actionLog.getActionsByScope(`node:${nodeId}`)
    const appliedStrokes = actionLog.getCursorByScope(`node:${nodeId}`)
    const undoneStrokes = scopeActions.length - appliedStrokes
    return Math.max(0, popoverOpCount - undoneStrokes)
}

describe("HistoryPopover defaultCursor — LayerOp tracking (regression)", () => {
    test("paint stroke + opacity change: cursor stays live (no snapshot override)", () => {
        mountTestHarness(<Harness />)
        const log = logRef!
        log.append(makePaintAction("p1"))
        // popoverOps grows to 2 because Recorder logs both the stroke
        // AND the opacity LayerOp. ActionLog only has the stroke.
        const cursor = computeDefaultCursor(2, log, "img1")
        // Pre-fix: cursor = getCursorByScope = 1 < 2 = popoverOps →
        // override activates. Post-fix: cursor = 2 = live.
        expect(cursor).toBe(2)
    })

    test("paint + paint + opacity: cursor = 3 (live, all ops applied)", () => {
        mountTestHarness(<Harness />)
        const log = logRef!
        log.append(makePaintAction("p1"))
        log.append(makePaintAction("p2"))
        const cursor = computeDefaultCursor(3, log, "img1")
        expect(cursor).toBe(3)
    })

    test("paint + Cmd+Z: cursor rewinds to 0 (live op is gone)", () => {
        mountTestHarness(<Harness />)
        const log = logRef!
        log.append(makePaintAction("p1"))
        log.undo()
        // popoverOps still has 1 (recorder is append-only); ActionLog
        // has 1 action but cursor=0. undoneStrokes = 1. defaultCursor
        // = popoverOps - undoneStrokes = 0.
        const cursor = computeDefaultCursor(1, log, "img1")
        expect(cursor).toBe(0)
    })

    test("paint + paint + Cmd+Z + opacity: cursor = (3 popover ops) - (1 undone stroke) = 2", () => {
        mountTestHarness(<Harness />)
        const log = logRef!
        log.append(makePaintAction("p1"))
        log.append(makePaintAction("p2"))
        log.undo()
        // popoverOps = [stroke1, stroke2, layerOp] = 3
        // undoneStrokes = 1 (stroke2 in redo land)
        // defaultCursor = 3 - 1 = 2 (= stroke1 + layerOp applied)
        const cursor = computeDefaultCursor(3, log, "img1")
        expect(cursor).toBe(2)
    })

    test("empty action log + ops in recorder: cursor = popoverOps (live)", () => {
        // Fresh-reload scenario: ActionLog is empty for this scope but
        // the recorder is hydrated with persisted ops. Slider should
        // show "all applied".
        mountTestHarness(<Harness />)
        const log = logRef!
        const cursor = computeDefaultCursor(5, log, "img1")
        expect(cursor).toBe(5)
    })

    test("never goes negative", () => {
        // Defensive: if undoneStrokes ever exceeds popoverOps (would
        // mean some strokes were dropped from the recorder), clamp at
        // 0 instead of letting the slider go negative.
        mountTestHarness(<Harness />)
        const log = logRef!
        log.append(makePaintAction("p1"))
        log.append(makePaintAction("p2"))
        log.undo()
        log.undo()
        // 2 undone, but popoverOps = 0 (e.g., cap-evicted)
        const cursor = computeDefaultCursor(0, log, "img1")
        expect(cursor).toBe(0)
    })
})
