// Action Bar foundations (Phase 0) — type surface + helpers.
//
// Covers the pure helpers in js/src/action-bar that the persistence layer,
// the subgraph container, and the (later) UI all share: slot<->key mapping,
// defensive normalization, and JSON round-trip of every slot kind (the data
// must survive serialization into a .mage manifest). Subgraph sidecar
// persistence is exercised in graph-container.test.tsx.

import { describe, test, expect } from "./framework"
import {
    ACTION_BAR_SLOT_COUNT,
    createEmptyActionBar,
    slotKeyLabel,
    isActionBarSlot,
    normalizeActionBar,
    isActionBarEmpty,
    liveNodeGroup,
    isNodeGroupEmpty,
    nodeGroupView,
    silhouettePath,
    lassoOutlinePath,
} from "../src/action-bar"
import type { ActionBarData, ActionBarSlot, NodeGroupSlot } from "../src/action-bar"

describe("action-bar: slot <-> key mapping", () => {
    test("there are exactly 10 slots", () => {
        expect(ACTION_BAR_SLOT_COUNT).toBe(10)
    })

    test("slotKeyLabel: index 0..8 -> '1'..'9', index 9 -> '0'", () => {
        expect(slotKeyLabel(0)).toBe("1")
        expect(slotKeyLabel(8)).toBe("9")
        expect(slotKeyLabel(9)).toBe("0")
    })

    test("slotKeyLabel: out-of-range -> ''", () => {
        expect(slotKeyLabel(-1)).toBe("")
        expect(slotKeyLabel(10)).toBe("")
    })

})

describe("action-bar: createEmptyActionBar", () => {
    test("returns 10 null slots", () => {
        const bar = createEmptyActionBar()
        expect(bar.slots).toHaveLength(10)
        expect(bar.slots.every(s => s === null)).toBe(true)
        expect(isActionBarEmpty(bar)).toBe(true)
    })

    test("each call returns a fresh array (no shared mutable state)", () => {
        const a = createEmptyActionBar()
        const b = createEmptyActionBar()
        a.slots[0] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        expect(b.slots[0]).toBe(null)
    })
})

describe("action-bar: isActionBarSlot", () => {
    test("accepts each known slot kind", () => {
        expect(isActionBarSlot({ kind: "nodeGroup", nodeIds: [], connectionIds: [], strokeIds: [] })).toBe(true)
        expect(isActionBarSlot({ kind: "color", color: { r: 0, g: 0, b: 0 } })).toBe(true)
        expect(isActionBarSlot({ kind: "lasso", selection: { ops: [], version: 0 } })).toBe(true)
        expect(isActionBarSlot({ kind: "brush", presetId: "builtin:charcoal" })).toBe(true)
    })

    test("rejects junk", () => {
        expect(isActionBarSlot(null)).toBe(false)
        expect(isActionBarSlot(undefined)).toBe(false)
        expect(isActionBarSlot(42)).toBe(false)
        expect(isActionBarSlot({})).toBe(false)
        expect(isActionBarSlot({ kind: "bogus" })).toBe(false)
    })
})

describe("action-bar: normalizeActionBar", () => {
    test("undefined / null -> 10 empty slots", () => {
        expect(normalizeActionBar(undefined).slots).toHaveLength(10)
        expect(normalizeActionBar(null).slots.every(s => s === null)).toBe(true)
    })

    test("pads a short slot array to 10", () => {
        const out = normalizeActionBar({ slots: [{ kind: "color", color: { r: 1, g: 1, b: 1 } }] })
        expect(out.slots).toHaveLength(10)
        expect(out.slots[0]).toEqual({ kind: "color", color: { r: 1, g: 1, b: 1 } })
        expect(out.slots[1]).toBe(null)
    })

    test("truncates an over-long slot array to 10", () => {
        const slots = new Array(15).fill({ kind: "brush", presetId: "builtin:ink" })
        const out = normalizeActionBar({ slots })
        expect(out.slots).toHaveLength(10)
    })

    test("drops malformed slots to null but keeps valid neighbours", () => {
        const out = normalizeActionBar({
            slots: [
                { kind: "color", color: { r: 0, g: 0, b: 0 } },
                { kind: "garbage" } as unknown as ActionBarSlot,
                { kind: "brush", presetId: "node:abc" },
            ],
        })
        expect(out.slots[0]).toEqual({ kind: "color", color: { r: 0, g: 0, b: 0 } })
        expect(out.slots[1]).toBe(null)
        expect(out.slots[2]).toEqual({ kind: "brush", presetId: "node:abc" })
    })
})

describe("action-bar: JSON round-trip (manifest persistence)", () => {
    test("every slot kind survives stringify -> parse -> normalize", () => {
        const bar: ActionBarData = {
            slots: [
                { kind: "nodeGroup", nodeIds: ["n1", "n2"], connectionIds: ["c1"], strokeIds: [] },
                { kind: "color", color: { r: 0.5, g: 0.25, b: 0.75 } },
                {
                    kind: "lasso",
                    selection: {
                        ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }],
                        version: 3,
                    },
                },
                { kind: "brush", presetId: "builtin:charcoal" },
                { kind: "brush", assetRef: { kind: "mal", id: "brush.ink.v1" } },
            ],
        }

        const restored = normalizeActionBar(JSON.parse(JSON.stringify(bar)))

        // Pad the source to 10 for a like-for-like compare.
        const expected = normalizeActionBar(bar)
        expect(restored).toEqual(expected)
        // Spot-check the lasso geometry survived (nested arrays of objects).
        const lasso = restored.slots[2]
        expect(lasso && lasso.kind === "lasso" ? lasso.selection.ops[0].polygon.length : 0).toBe(3)
    })
})

describe("action-bar: liveNodeGroup stale filtering", () => {
    test("drops ids absent from the live sets, keeps the rest", () => {
        const slot: NodeGroupSlot = {
            kind: "nodeGroup",
            nodeIds: ["a", "b", "gone"],
            connectionIds: ["c1", "gone-c"],
            strokeIds: ["s1", "gone-s"],
        }
        const live = liveNodeGroup(slot, new Set(["a", "b"]), new Set(["c1"]), new Set(["s1"]))
        expect(live.nodeIds).toEqual(["a", "b"])
        expect(live.connectionIds).toEqual(["c1"])
        expect(live.strokeIds).toEqual(["s1"])
    })

    test("does not mutate the input slot (stale ids stay stored)", () => {
        const slot: NodeGroupSlot = { kind: "nodeGroup", nodeIds: ["a", "gone"], connectionIds: [], strokeIds: [] }
        liveNodeGroup(slot, new Set(["a"]), new Set(), new Set())
        expect(slot.nodeIds).toEqual(["a", "gone"])
    })

    test("isNodeGroupEmpty reflects whether any ids remain", () => {
        expect(isNodeGroupEmpty({ kind: "nodeGroup", nodeIds: [], connectionIds: [], strokeIds: [] })).toBe(true)
        expect(isNodeGroupEmpty({ kind: "nodeGroup", nodeIds: [], connectionIds: [], strokeIds: ["s"] })).toBe(false)
        expect(isNodeGroupEmpty({ kind: "nodeGroup", nodeIds: ["n"], connectionIds: [], strokeIds: [] })).toBe(false)
    })
})

// Slot views (audit stage 1): what a chip draws, from the live board
describe("Action Bar slot views", () => {
    const group = { kind: "nodeGroup" as const, nodeIds: ["a", "b", "gone"], connectionIds: ["c1", "c-gone"], strokeIds: ["s1"] }
    const nodes = [
        { id: "a", x: 0, y: 0, width: 100, height: 50, label: "Noise" },
        { id: "b", x: 200, y: 0, label: "Blur" },   // no stored size: the fallback box
        { id: "other", x: 500, y: 500, label: "Levels" },
    ]
    const strokes = [{ id: "s1", points: [{ x: 10, y: 100 }, { x: 60, y: 140 }] }]

    test("nodeGroupView counts only live members and keeps their labels in board order", () => {
        const v = nodeGroupView(group, nodes, new Set(["c1"]), strokes)
        expect(v.liveCount).toBe(4)          // a, b, c1, s1 (gone and c-gone dropped)
        expect([v.nodeCount, v.connectionCount, v.strokeCount]).toEqual([2, 1, 1])
        expect(v.labels).toEqual(["Noise", "Blur"])
        expect(v.rects).toHaveLength(3)       // two nodes + the stroke bounds
        expect(v.rects[1]).toEqual({ x: 200, y: 0, width: 160, height: 80 })
        expect(v.rects[2]).toEqual({ x: 10, y: 100, width: 50, height: 40 })
    })

    test("a group with every member gone has liveCount 0 and nothing to draw", () => {
        const v = nodeGroupView(group, [], new Set(), [])
        expect(v.liveCount).toBe(0)
        expect(silhouettePath(v.rects, 26)).toBe("")
    })

    test("silhouettePath fits the group into the box, keeping its aspect", () => {
        const d = silhouettePath([{ x: 0, y: 0, width: 100, height: 20 }, { x: 300, y: 0, width: 100, height: 20 }], 26, 2)
        const nums = d.match(/-?\d+(\.\d+)?/g)!.map(Number)
        const xs = nums.filter((_, i) => i % 2 === 0), ys = nums.filter((_, i) => i % 2 === 1)
        expect(Math.min(...xs)).toBe(2)
        expect(Math.max(...xs)).toBe(24)       // the wide axis fills the box less the inset
        expect(Math.max(...ys) - Math.min(...ys) < 5).toBe(true)   // flat group stays flat
        expect((d.match(/M /g) ?? []).length).toBe(2)             // one rect per member
    })

    test("in the bar's landscape box a wide group fills the width, and two members that touch are drawn apart", () => {
        // Two nodes side by side, touching, as the board lays out a pair.
        const d = silhouettePath([{ x: 0, y: 0, width: 200, height: 120 }, { x: 200, y: 0, width: 200, height: 120 }], 34, 1, 22, 1, 3)
        const rects = d.split("M ").filter(Boolean).map(part => {
            const n = part.match(/-?\d+(\.\d+)?/g)!.map(Number)
            const xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2 === 1)
            return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
        })
        expect(rects.length).toBe(2)
        // The width is the box's, less the inset and the gap's halves: 32 pt of 34.
        expect(rects[1].x1 - rects[0].x0).toBeCloseTo(31, 5)
        // Apart by the gap, where the board has them touching.
        expect(rects[1].x0 - rects[0].x1).toBeCloseTo(1, 5)
        // Landscape: a 400 x 120 group keeps its shape, not squeezed into 22 pt.
        expect(rects[0].y1 - rects[0].y0 < 22).toBe(true)
        expect(rects[0].x1 - rects[0].x0 > 14).toBe(true)
        // A member too small for the gap keeps its 3 pt.
        const tiny = silhouettePath([{ x: 0, y: 0, width: 1000, height: 10 }, { x: 0, y: 500, width: 5, height: 5 }], 34, 1, 22, 1, 3)
        const last = tiny.split("M ").filter(Boolean)[1].match(/-?\d+(\.\d+)?/g)!.map(Number)
        expect(Math.max(last[0], last[2], last[4], last[6]) - Math.min(last[0], last[2], last[4], last[6])).toBe(3)
    })

    test("lassoOutlinePath draws every op polygon, fitted into the box", () => {
        const sel = { version: 1, ops: [
            { type: "replace" as const, polygon: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }] },
            { type: "subtract" as const, polygon: [{ x: 40, y: 10 }, { x: 60, y: 10 }, { x: 50, y: 30 }] },
        ] }
        const d = lassoOutlinePath(sel as never, 26)
        expect((d.match(/M /g) ?? []).length).toBe(2)
        expect((d.match(/Z/g) ?? []).length).toBe(2)
        expect(lassoOutlinePath({ version: 1, ops: [] } as never, 26)).toBe("")
    })
})
