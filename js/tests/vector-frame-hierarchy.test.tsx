// Vector Frame Hierarchy Tree Tests (#12)
// - computeDropTarget: pure drag-drop resolution (reorder / nest / guards).
// - VectorFrameTree UI: renders the indented tree, collapse, per-row actions
//   (remove path / ungroup / visibility / lock), and the Group button.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, click, elementExists, getRect, getElement, expectElement } from "./framework"
import { buildFrameTree, flattenVisibleRows, computeDropTarget, frameElementSelectionKey } from "../src/node-graph"
import { VectorFrameTree } from "../src/node-graph/frame/VectorFrameHierarchy"
import type { VectorPath, VectorGroup, VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "#f80", stroke: "none", strokeWidth: 1 }
function p(id: string, over: Partial<VectorPath> = {}): VectorPath {
    return { id, anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: STYLE, frameId: "vf1", ...over }
}
function grp(id: string, over: Partial<VectorGroup> = {}): VectorGroup {
    return { id, frameId: "vf1", order: 0, ...over }
}

// computeDropTarget (pure)

describe("vectorFrame hierarchy - computeDropTarget", () => {
    // Top level: a(0), b(1), g1(2) containing c(0).
    const members = [p("a", { order: 0 }), p("b", { order: 1 }), p("c", { parentId: "g1", order: 0 })]
    const groups = [grp("g1", { order: 2 })]
    const tree = buildFrameTree("vf1", members, groups)
    const rows = flattenVisibleRows(tree, new Set())
    const rowIdx = (id: string) => rows.findIndex(r => r.id === id)

    test("rows list front-most first at every level (Figma's layers)", () => {
        expect(rows.map(r => r.id)).toEqual(["g1", "c", "b", "a"])
        const nested = buildFrameTree("vf1", [...members, p("d", { parentId: "g1", order: 1 })], groups)
        expect(flattenVisibleRows(nested, new Set()).map(r => [r.id, r.depth])).toEqual([["g1", 0], ["d", 1], ["c", 1], ["b", 0], ["a", 0]])
    })

    test("a drop above a row puts the item in front of it", () => {
        const t = computeDropTarget(tree, rows, rowIdx("b"), "before", "a")
        expect(t).toEqual({ parentId: undefined, order: 1.5 }) // between b(1) and g1(2)
    })

    test("a drop below a row puts the item behind it", () => {
        const t = computeDropTarget(tree, rows, rowIdx("b"), "after", "a")
        // a excluded from siblings -> [b, g1]; behind b -> order < 1.
        expect(t?.parentId).toBe(undefined)
        expect(t!.order).toBeLessThan(1)
    })

    test("a drop below the front-most row of a group goes behind it, still in the group", () => {
        const t = computeDropTarget(tree, rows, rowIdx("c"), "after", "a")
        expect(t?.parentId).toBe("g1")
        expect(t!.order).toBeLessThan(0) // behind c(0)
    })

    test("drop 'into' a group nests it at the group's front, the row under the group's", () => {
        const t = computeDropTarget(tree, rows, rowIdx("g1"), "into", "a")
        expect(t?.parentId).toBe("g1")
        expect(t!.order).toBeGreaterThan(0) // in front of c(0)
    })

    test("a group cannot be dropped into itself", () => {
        expect(computeDropTarget(tree, rows, rowIdx("g1"), "into", "g1")).toBe(null)
    })

    test("dropping onto the dragged row itself is a no-op", () => {
        expect(computeDropTarget(tree, rows, rowIdx("a"), "before", "a")).toBe(null)
    })
})

// VectorFrameTree UI

function mountTree(over: Partial<React.ComponentProps<typeof VectorFrameTree>> = {}) {
    const calls = {
        reparent: [] as unknown[], create: [] as unknown[], ungroup: [] as string[], removeGroup: [] as string[],
        props: [] as unknown[], select: [] as string[], remove: [] as string[],
    }
    mountWithProviders(
        <VectorFrameTree
            nodeId="vf1"
            members={over.members ?? [p("a", { order: 0 }), p("inG1", { parentId: "g1", order: 0 })]}
            groups={over.groups ?? [grp("g1", { order: 1, name: "Group 1" })]}
            onVectorMemberAction={(a) => {
                if (a.type === "reparentVectorItem") calls.reparent.push([a.kind, a.id, a.parentId, a.frameId, a.order])
                else if (a.type === "createVectorGroup") calls.create.push([a.group, a.childPathIds, a.childGroupIds])
                else if (a.type === "ungroupVectorGroup") calls.ungroup.push(a.groupId)
                else if (a.type === "removeVectorGroup") calls.removeGroup.push(a.groupId)
                else if (a.type === "setVectorGroupProps") { const { type: _type, ...pr } = a; calls.props.push(pr) }
            }}
            onSelectMember={(id) => calls.select.push(id)}
            onDeleteMember={(id) => calls.remove.push(id)}
            {...over}
        />,
    )
    flushAll()
    return calls
}

describe("vectorFrame hierarchy - tree UI", () => {
    test("renders rows for paths + groups (nested child visible when expanded)", () => {
        mountTree()
        expect(elementExists("vfrow-a")).toBe(true)
        expect(elementExists("vfrow-g1")).toBe(true)
        expect(elementExists("vfrow-inG1")).toBe(true)
    })

    test("caret collapses a group (hides its children)", () => {
        mountTree()
        expect(elementExists("vfrow-inG1")).toBe(true)
        click("vfrow-caret-g1")
        flushAll()
        expect(elementExists("vfrow-inG1")).toBe(false)
        expect(elementExists("vfrow-g1")).toBe(true)
    })

    test("✕ deletes: a path, and a group with what's in it (#987)", () => {
        const calls = mountTree()
        click("vfrow-remove-a")
        flushAll()
        expect(calls.remove).toEqual(["a"])
        click("vfrow-remove-g1")
        flushAll()
        expect(calls.removeGroup).toEqual(["g1"])
        expect(calls.ungroup).toEqual([])
    })

    test("Ungroup acts on the selected group, and only with one selected (#987)", () => {
        const calls = mountTree()
        click("vector-frame-ungroup-btn-vf1")
        flushAll()
        expect(calls.ungroup).toEqual([])
        click("vfrow-g1")
        flushAll()
        click("vector-frame-ungroup-btn-vf1")
        flushAll()
        expect(calls.ungroup).toEqual(["g1"])
        expect(calls.removeGroup).toEqual([])
    })

    test("eye toggles group visibility; lock toggles group lock", () => {
        const calls = mountTree()
        const has = (o: unknown) => calls.props.some(x => JSON.stringify(x) === JSON.stringify(o))
        click("vfrow-eye-g1")
        flushAll()
        // A currently-visible group (visible undefined) hides on click.
        expect(has({ groupId: "g1", visible: false })).toBe(true)
        click("vfrow-lock-g1")
        flushAll()
        expect(has({ groupId: "g1", locked: true })).toBe(true)
    })

    test("dragging a row emits a reparent (DnD gesture wiring)", () => {
        const calls = mountTree({ members: [p("a", { order: 0 }), p("b", { order: 1 })], groups: [] })
        // Drag within the row list far enough to pass the move threshold.
        magerie.injectDragOnElement("vector-frame-tree-vf1", 0, -20)
        flushAll()
        expect(calls.reparent.length).toBeGreaterThanOrEqual(1)
        const [kind] = calls.reparent[0] as [string, string, string | null, string | null, number]
        expect(kind).toBe("path")
    })

    test("Group button groups the selected rows", () => {
        const calls = mountTree({ members: [p("a", { order: 0 }), p("b", { order: 1 })], groups: [] })
        // Select a row (click its body) then group.
        click("vfrow-a")
        flushAll()
        click("vector-frame-group-btn-vf1")
        flushAll()
        expect(calls.create).toHaveLength(1)
        // create call = [group, childPathIds, childGroupIds]
        const [, childPathIds] = calls.create[0] as [VectorGroup, string[], string[]]
        expect(childPathIds).toEqual(["a"])
    })
})

// Virtualization + board-selection mirror (#619 field report)

describe("vectorFrame hierarchy - scrolling list", () => {
    test("a 40-member frame shows 12 rows and scrolls natively; a click after scrolling lands on the right row", () => {
        const members = Array.from({ length: 40 }, (_, i) => p(`m${i}`, { order: i }))
        const calls = mountTree({ members, groups: [] })
        // Viewport is capped at MAX_VISIBLE_ROWS (12) x ROW_H (26); rows are
        // plain children (the native box offsets + culls them itself).
        const list = getRect("vector-frame-tree-vf1")
        expect(list.height).toBe(12 * 26)
        expect(elementExists("vfrow-m0")).toBe(true)
        expect(elementExists("vfrow-m39")).toBe(true)
        // Front-most first: row 3 is m36.
        expectElement("vfrow-label-m36").toBeVisible()
        expectElement("vfrow-label-m36").toMeetWCAG("AA")
        // Scroll 20 rows down, then click the row now at the top of the
        // viewport: the hit math reads the TRUE native offset, so it selects
        // row 20, m19 (the first cut mirrored wheel deltas in JS and landed
        // one off).
        const el = getElement("vector-frame-tree-vf1") as unknown as { setScrollOffset: (x: number, y: number) => void; getScrollOffset: () => { x: number; y: number } }
        el.setScrollOffset(0, 20 * 26)
        flushAll()
        expect(el.getScrollOffset().y).toBe(20 * 26)
        click("vfrow-m19")
        flushAll()
        expect(calls.select).toEqual(["m19"])
        const selectedBg = getElement("vfrow-m19")!.getStyle("backgroundColor")
        expect(selectedBg === getElement("vfrow-m0")!.getStyle("backgroundColor")).toBe(false)
        expectElement("vfrow-label-m19").toBeVisible()
    })

    test("a short list is not padded to the cap", () => {
        mountTree() // a, g1, inG1 = 3 rows
        expect(getRect("vector-frame-tree-vf1").height).toBe(3 * 26)
    })
})

describe("vectorFrame hierarchy - board selection mirrors into the tree", () => {
    test("selectedElementKey highlights that row; a panel click still replaces it", () => {
        const calls = mountTree({ selectedElementKey: "inG1" })
        const unselectedBg = getElement("vfrow-a")!.getStyle("backgroundColor")
        const selectedBg = getElement("vfrow-inG1")!.getStyle("backgroundColor")
        expect(selectedBg === unselectedBg).toBe(false)
        // The mirrored selection feeds the Group button too.
        click("vfrow-a")
        flushAll()
        expect(calls.select).toEqual(["a"])
        expect(getElement("vfrow-a")!.getStyle("backgroundColor")).toBe(selectedBg)
        expect(getElement("vfrow-inG1")!.getStyle("backgroundColor")).toBe(unselectedBg)
    })

    test("a key of two members highlights both rows (#988)", () => {
        mountTree({ selectedElementKey: frameElementSelectionKey(new Set(["inG1", "a"])) })
        expect(getElement("vfrow-a")!.getStyle("backgroundColor")).toBe(getElement("vfrow-inG1")!.getStyle("backgroundColor"))
        expect(getElement("vfrow-a")!.getStyle("backgroundColor") === getElement("vfrow-g1")!.getStyle("backgroundColor")).toBe(false)
    })
})
