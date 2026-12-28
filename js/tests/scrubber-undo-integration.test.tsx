// End-to-end test for the scrubber-tracks-undo regression.
//
// Mounts a real NodeGraph, appends paint Actions to its ActionLog
// directly, and verifies the per-node history scrubber's cursor count
// (read via the `debug-history-cursors` testID) updates as `actionLog.undo()`
// walks the cursor back. Catches any subscription/re-render gap between
// `log.undo()` emitting `stateChanged` and the popover render reading the
// new `getCursorByScope` value.

import React, { useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, getText } from "./framework"
import { ActionLog } from "../src/actions"
import type { Action } from "../src/actions"
import { NodeGraph, type Graph } from "../src/node-graph"

let actionLogRef: ActionLog | null = null

function createGraph(): Graph {
    return {
        nodes: [
            {
                id: "img1",
                type: "image",
                x: 0, y: 0,
                label: "Image",
                inputs: [{ id: "in-image", name: "Image", type: "image" }],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: { assetRef: "" },
            },
        ],
        connections: [],
    }
}

function makePaintAction(scope: string, id: string): Action {
    return {
        id,
        scope: scope as any,
        kind: "paint-stroke",
        label: "Paint stroke",
        timestamp: Date.now(),
        apply: () => {},
        revert: () => {},
    }
}

function Harness() {
    const log = useMemo(() => new ActionLog(), [])
    actionLogRef = log
    return <NodeGraph initialGraph={createGraph()} actionLog={log} />
}

function readCursors(): Record<string, { applied: number; total: number }> {
    const text = getText("debug-history-cursors")
    return JSON.parse(text || "{}")
}

describe("Scrubber tracks undo (NodeGraph integration)", () => {
    test("appending 3 paint Actions, then 3 undos, walks scope cursor 3→2→1→0", () => {
        mountTestHarness(<Harness />)
        magerie.flushLayout()

        const log = actionLogRef!

        // No node-scope actions yet.
        expect(readCursors()).toEqual({})

        // Append 3 paint Actions on img1.
        log.append(makePaintAction("node:img1", "p1"))
        log.append(makePaintAction("node:img1", "p2"))
        log.append(makePaintAction("node:img1", "p3"))
        magerie.flushLayout()

        expect(readCursors()).toEqual({
            "node:img1": { applied: 3, total: 3 },
        })

        // Three undos should walk applied 3 → 2 → 1 → 0.
        log.undo()
        magerie.flushLayout()
        expect(readCursors()).toEqual({
            "node:img1": { applied: 2, total: 3 },
        })

        log.undo()
        magerie.flushLayout()
        expect(readCursors()).toEqual({
            "node:img1": { applied: 1, total: 3 },
        })

        log.undo()
        magerie.flushLayout()
        expect(readCursors()).toEqual({
            "node:img1": { applied: 0, total: 3 },
        })
    })

    test("redo walks the cursor forward again", () => {
        mountTestHarness(<Harness />)
        magerie.flushLayout()
        const log = actionLogRef!

        log.append(makePaintAction("node:img1", "p1"))
        log.append(makePaintAction("node:img1", "p2"))
        log.undo()
        log.undo()
        magerie.flushLayout()
        expect(readCursors()).toEqual({
            "node:img1": { applied: 0, total: 2 },
        })

        log.redo()
        magerie.flushLayout()
        expect(readCursors()).toEqual({
            "node:img1": { applied: 1, total: 2 },
        })
    })
})
