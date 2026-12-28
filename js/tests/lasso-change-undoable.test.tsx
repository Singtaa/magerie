// Pin the contract for the lasso-change action class (Cmd+D, lasso
// create, invert, add/subtract) introduced as a #151 follow-up.
//
// Two contracts:
//   1. Lasso state mutations append undoable actions whose apply/revert
//      round-trip the selection (Cmd+Z restores what was just changed).
//   2. The actions land in `"graph"` scope — not the per-Image-node
//      `"node:<id>"` scope — so the per-Image-node history scrubber
//      doesn't count them and doesn't replay them on drag. (Combined
//      with handleHistoryScrub's final setLassoSelection(null) sweep,
//      this means scrubbing past lasso entries never resurrects the
//      marching ants.)

import React, { useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { ActionLog } from "../src/actions"
import type { Action } from "../src/actions"
import type { Selection } from "../src/lasso/types"

let nextLassoTestId = 1
function makeSelection(tag: string): Selection {
    // Minimal Selection shape — real ones carry ops/version/inverted,
    // but the action only stores the reference for round-trip.
    return { ops: [], version: nextLassoTestId++, tag } as unknown as Selection
}

interface HarnessAPI {
    log: ActionLog
    sel: () => Selection | null
    setSel: (s: Selection | null) => void
    record: (before: Selection | null, after: Selection | null, label: string) => void
}

let api: HarnessAPI | null = null

function Harness() {
    const log = useMemo(() => new ActionLog(), [])
    const selectionRef = useRef<Selection | null>(null)

    // Replicates the `recordLassoChange` helper in NodeGraph.tsx —
    // every callsite there flows through this exact shape. If you
    // change the production helper, update both together; the order
    // probe + scope assertions below pin the contract.
    const record = (before: Selection | null, after: Selection | null, label: string) => {
        if (before === after) return
        log.append({
            id: `lasso-${Date.now()}-${nextLassoTestId++}`,
            scope: "graph",
            kind: "lasso-change",
            label,
            timestamp: Date.now(),
            apply()  { selectionRef.current = after },
            revert() { selectionRef.current = before },
        })
    }

    api = {
        log,
        sel: () => selectionRef.current,
        setSel: (s) => { selectionRef.current = s },
        record,
    }

    return <View testID="lasso-change-harness" style={{ width: 100, height: 100 }} />
}

describe("lasso-change actions (#151 follow-up: Cmd+D + lasso create/invert/add/subtract)", () => {
    test("recording a selection change appends a graph-scope action", () => {
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")
        const sel = makeSelection("A")
        api.setSel(sel)
        api.record(null, sel, "Select")
        const actions = api.log.getActions()
        expect(actions.length).toBe(1)
        expect(actions[0]!.scope).toBe("graph")
        expect(actions[0]!.kind).toBe("lasso-change")
        expect(actions[0]!.label).toBe("Select")
    })

    test("undo/redo round-trips the selection state", () => {
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")
        const sel = makeSelection("B")

        // Start: no selection. User selects → set state + record action.
        api.setSel(sel)
        api.record(null, sel, "Select")
        expect(api.sel()).toBe(sel)

        // Cmd+Z → revert clears selection back to null.
        api.log.undo()
        expect(api.sel()).toBe(null)

        // Cmd+Shift+Z → apply restores selection.
        api.log.redo()
        expect(api.sel()).toBe(sel)
    })

    test("Cmd+D scenario: deselect is undoable, Cmd+Z brings selection back", () => {
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")
        const sel = makeSelection("C")

        // Pre-existing selection (skipping the create record for brevity).
        api.setSel(sel)

        // User hits Cmd+D.
        const before = api.sel()
        api.setSel(null)
        api.record(before, null, "Deselect")
        expect(api.sel()).toBe(null)

        // Cmd+Z — selection comes back.
        api.log.undo()
        expect(api.sel()).toBe(sel)
    })

    test("no-op (before === after) is not recorded", () => {
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")
        const sel = makeSelection("D")
        api.setSel(sel)
        api.record(sel, sel, "no-op")
        expect(api.log.getActions().length).toBe(0)
    })

    test("lasso-change actions land in `graph` scope, not the per-Image-node scope", () => {
        // The scrubber filters by `node:<id>` scope. If lasso-change
        // landed there it'd inflate the scrubber's count and replay
        // selection state on drag — exactly what we don't want.
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")

        // Simulate a paint stroke on img1.
        api.log.append({
            id: `paint-1`,
            scope: `node:img1`,
            kind: "paint-stroke",
            label: "Paint stroke",
            timestamp: Date.now(),
            apply()  {},
            revert() {},
        })

        // Then a lasso change.
        const sel = makeSelection("E")
        api.setSel(sel)
        api.record(null, sel, "Select")

        // The per-Image-node scope sees only the paint stroke.
        expect(api.log.getActionsByScope("node:img1").length).toBe(1)
        expect(api.log.getCursorByScope("node:img1")).toBe(1)
        // The graph scope sees the lasso change.
        expect(api.log.getActionsByScope("graph").length).toBe(1)
        expect(api.log.getCursorByScope("graph")).toBe(1)
    })

    test("multiple lasso changes stack as separate undoable entries (invert+invert+deselect)", () => {
        // No coalescing — each user-initiated lasso mutation is a
        // distinct history step. Cmd+Z walks them in reverse order.
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")
        const a = makeSelection("F1")
        const b = makeSelection("F2")  // post-invert
        const c = makeSelection("F3")  // post-invert-2

        api.setSel(a); api.record(null, a, "Select")
        api.setSel(b); api.record(a, b, "Invert selection")
        api.setSel(c); api.record(b, c, "Invert selection")
        api.setSel(null); api.record(c, null, "Deselect")

        expect(api.log.getActions().length).toBe(4)
        expect(api.sel()).toBe(null)

        api.log.undo(); expect(api.sel()).toBe(c)
        api.log.undo(); expect(api.sel()).toBe(b)
        api.log.undo(); expect(api.sel()).toBe(a)
        api.log.undo(); expect(api.sel()).toBe(null)
    })
})
