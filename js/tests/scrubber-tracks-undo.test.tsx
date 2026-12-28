// Reproduces the user-reported issue: paint 3 strokes, scrubber shows
// "3/3"; Cmd+Z three times, canvas reverts but scrubber stays "3/3".
// The slider's `localCursor` should track the global ActionLog cursor
// position within this node's scope (= getCursorByScope), so undoing
// strokes moves the slider back without manual scrub.

import React, { useCallback, useMemo, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { ActionLog } from "../src/actions"
import type { Action } from "../src/actions"

let logRef: ActionLog | null = null

function makePaintAction(scope: string, id: string): Action {
    let wasReverted = false
    return {
        id,
        scope: scope as any,
        kind: "paint-stroke",
        label: "Paint stroke",
        timestamp: Date.now(),
        apply: () => { wasReverted = false },
        revert: () => { wasReverted = true },
    }
}

function Harness() {
    const log = useMemo(() => new ActionLog(), [])
    logRef = log
    return <View testID="root" style={{ width: 100, height: 100 }} />
}

describe("Scrubber tracks undo (regression)", () => {
    beforeEach(() => {
        logRef = null
    })

    test("getCursorByScope decrements as undo walks past scope-matching actions", () => {
        mountTestHarness(<Harness />)
        const log = logRef!

        // Paint 3 strokes.
        log.append(makePaintAction("node:img1", "p1"))
        log.append(makePaintAction("node:img1", "p2"))
        log.append(makePaintAction("node:img1", "p3"))

        // Initial: cursor at end, scope cursor = 3.
        expect(log.getCursor()).toBe(3)
        expect(log.getCursorByScope("node:img1")).toBe(3)

        // First undo.
        log.undo()
        expect(log.getCursor()).toBe(2)
        expect(log.getCursorByScope("node:img1")).toBe(2)

        // Second undo.
        log.undo()
        expect(log.getCursor()).toBe(1)
        expect(log.getCursorByScope("node:img1")).toBe(1)

        // Third undo — back to start.
        log.undo()
        expect(log.getCursor()).toBe(0)
        expect(log.getCursorByScope("node:img1")).toBe(0)

        // Actions stay in the log (oneShot=false), so canRedo is true.
        expect(log.canRedo).toBe(true)
        expect(log.getActions().length).toBe(3)
    })

    test("ActionLog stateChanged event fires after each undo so subscribers can re-render", () => {
        mountTestHarness(<Harness />)
        const log = logRef!

        const events: number[] = []
        log.subscribe((e) => {
            if (e.type === "stateChanged") events.push(log.getCursor())
        })

        log.append(makePaintAction("node:img1", "p1"))
        log.append(makePaintAction("node:img1", "p2"))
        log.append(makePaintAction("node:img1", "p3"))

        const beforeUndoCount = events.length
        log.undo()
        log.undo()
        log.undo()

        // Three undos → three stateChanged events with decrementing cursors.
        const undoEvents = events.slice(beforeUndoCount)
        expect(undoEvents).toEqual([2, 1, 0])
    })
})
