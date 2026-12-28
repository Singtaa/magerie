// Mask authoring (#639 phase B): the reducer half.
//
// A mask is not a member - no row in the member arrays, no frameId of its own,
// no selection - so every edit to one is a replacement of its GROUP's list.
// Three actions cover the whole surface: replace the list, turn a member path
// into a mask, and turn a mask back into a member path.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getText, getRect, click, primaryModifier, pointerSequence } from "./framework"
import { NodeGraphWithProviders, selectNode, showFrameContents } from "./node-graph-utils"
import { flattenVisibleRows, buildFrameTree } from "../src/node-graph"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, VectorAnchor, VectorMask } from "../src/graph-model"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const OVAL: VectorAnchor[] = [A(10, 10), A(50, 10), A(50, 40), A(10, 40)]

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction }
    return null
}

/** The board with its graph round trip, so an action reaches what it draws. */
function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction } = useGraphActions(initial)
    return <NodeGraphWithProviders initialGraph={graph} onAction={(a) => { log.push(a); handleAction(a) }} activeDesignTool="pointer" />
}

function base(masks?: VectorMask[]): Graph {
    return {
        nodes: [{
            id: "vf1", type: "vectorFrame", x: 0, y: 0, width: 200, height: 200, label: "F",
            inputs: [], outputs: [], params: { width: 200, height: 200 },
        }],
        connections: [],
        annotations: {
            strokes: [],
            paths: [{ id: "m1", anchors: OVAL, closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", parentId: "g1" }],
            groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Layer", ...(masks ? { masks } : {}) }],
        },
    }
}
const groupOf = (g: Graph) => g.annotations!.groups!.find(x => x.id === "g1")!
const pathsOf = (g: Graph) => g.annotations!.paths ?? []

describe("mask authoring - the group owns its masks", () => {
    test("setVectorMasks replaces the list, and an empty list drops the key", () => {
        mountTestHarness(<ReducerHarness initial={base()} />)
        const mask: VectorMask = { id: "mk1", anchors: OVAL, closed: true, mode: "add" }
        harness!.dispatch({ type: "setVectorMasks", groupId: "g1", masks: [mask] })
        flushAll()
        expect(groupOf(harness!.graph).masks!.length).toBe(1)
        expect(groupOf(harness!.graph).masks![0].mode).toBe("add")
        // Editing a field is the same action with a new list.
        harness!.dispatch({ type: "setVectorMasks", groupId: "g1", masks: [{ ...mask, mode: "subtract", inverted: true, opacity: 0.5 }] })
        flushAll()
        expect(groupOf(harness!.graph).masks![0].mode).toBe("subtract")
        expect(groupOf(harness!.graph).masks![0].inverted).toBe(true)
        // Removing the last one drops the key: a group that never had masks
        // and one whose masks were removed must serialise the same.
        harness!.dispatch({ type: "setVectorMasks", groupId: "g1", masks: [] })
        flushAll()
        expect("masks" in groupOf(harness!.graph)).toBe(false)
    })

    test("an unknown group is a no-op, not a new group", () => {
        mountTestHarness(<ReducerHarness initial={base()} />)
        const before = harness!.graph
        harness!.dispatch({ type: "setVectorMasks", groupId: "nope", masks: [{ id: "mk1", anchors: OVAL, closed: true, mode: "add" }] })
        flushAll()
        expect(harness!.graph.annotations!.groups!.length).toBe(1)
        expect(harness!.graph).toBe(before)
    })
})

describe("mask authoring - a member path becomes a mask and back", () => {
    test("convertPathToMask moves the geometry and stops it being a member", () => {
        mountTestHarness(<ReducerHarness initial={base()} />)
        harness!.dispatch({ type: "convertPathToMask", pathId: "m1", groupId: "g1", maskId: "mk1", mode: "add" })
        flushAll()
        // The member is gone...
        expect(pathsOf(harness!.graph).some(p => p.id === "m1")).toBe(false)
        // ...and its WORLD anchors are the mask's, which is what lets the
        // frame move and the frame scale carry both by the same delta.
        const mk = groupOf(harness!.graph).masks![0]
        expect(mk.id).toBe("mk1")
        expect(mk.anchors[0].x).toBe(10)
        expect(mk.anchors[2].y).toBe(40)
        expect(mk.closed).toBe(true)
    })

    test("releaseMaskToPath restores a member of the same group", () => {
        mountTestHarness(<ReducerHarness initial={base([{ id: "mk1", anchors: OVAL, closed: true, mode: "add" }])} />)
        harness!.dispatch({ type: "releaseMaskToPath", groupId: "g1", maskId: "mk1", pathId: "p9" })
        flushAll()
        expect("masks" in groupOf(harness!.graph)).toBe(false)
        const restored = pathsOf(harness!.graph).find(p => p.id === "p9")!
        expect(restored).toBeTruthy()
        expect(restored.frameId).toBe("vf1")
        expect(restored.parentId).toBe("g1")
        expect(restored.anchors[0].x).toBe(10)
        // A mask carries no paint, so the restored member gets drawable ink
        // rather than an invisible fill.
        expect(restored.style.stroke).not.toBe("none")
    })

    test("the round trip is lossless for geometry", () => {
        mountTestHarness(<ReducerHarness initial={base()} />)
        const before = pathsOf(harness!.graph).find(p => p.id === "m1")!.anchors
        harness!.dispatch({ type: "convertPathToMask", pathId: "m1", groupId: "g1", maskId: "mk1", mode: "intersect" })
        flushAll()
        harness!.dispatch({ type: "releaseMaskToPath", groupId: "g1", maskId: "mk1", pathId: "m1" })
        flushAll()
        const after = pathsOf(harness!.graph).find(p => p.id === "m1")!.anchors
        expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    })

    test("a missing path or mask is a no-op", () => {
        mountTestHarness(<ReducerHarness initial={base()} />)
        const before = harness!.graph
        harness!.dispatch({ type: "convertPathToMask", pathId: "nope", groupId: "g1", maskId: "mk1", mode: "add" })
        flushAll()
        expect(harness!.graph).toBe(before)
        harness!.dispatch({ type: "releaseMaskToPath", groupId: "g1", maskId: "nope", pathId: "p9" })
        flushAll()
        expect(harness!.graph).toBe(before)
    })
})

// The Hierarchy half: a mask has a row, and the row is not a member's.


const MASK: VectorMask = { id: "mk1", anchors: OVAL, closed: true, mode: "add" }

describe("mask authoring - the tree emits mask rows", () => {
    test("a mask row sits ABOVE the members it clips, indented under its group", () => {
        const g = base([MASK])
        const tree = buildFrameTree("vf1", g.annotations!.paths!, g.annotations!.groups!)
        const rows = flattenVisibleRows(tree, new Set())
        const kinds = rows.map(r => r.kind)
        // group, then its mask, then its member - the order masks compose in,
        // read top-down the way the panel shows it.
        expect(kinds).toEqual(["group", "mask", "path"])
        const maskRow = rows[1]
        expect(maskRow.kind === "mask" && maskRow.parentId).toBe("g1")
        expect(maskRow.kind === "mask" && maskRow.index).toBe(0)
        expect(rows[1].depth).toBe(rows[2].depth)
    })

    test("a collapsed group hides its masks with its members", () => {
        const g = base([MASK])
        const tree = buildFrameTree("vf1", g.annotations!.paths!, g.annotations!.groups!)
        const rows = flattenVisibleRows(tree, new Set(["g1"]))
        expect(rows.map(r => r.kind)).toEqual(["group"])
    })

    test("a group with no masks emits none", () => {
        const g = base()
        const tree = buildFrameTree("vf1", g.annotations!.paths!, g.annotations!.groups!)
        expect(flattenVisibleRows(tree, new Set()).some(r => r.kind === "mask")).toBe(false)
    })
})

describe("mask authoring - the panel row", () => {
    function mountFrame(masks: VectorMask[]) {
        const log: NodeGraphAction[] = []
        magerie.setWindowSize(1000, 900)
        mountTestHarness(<NodeGraphWithProviders initialGraph={base(masks)} onAction={(a) => { log.push(a) }} activeDesignTool="pointer" />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        return log
    }

    test("the row names its MODE, and the invert toggle writes setVectorMasks", () => {
        const log = mountFrame([MASK])
        // Liveness: the row is really there, and it says what the mask does -
        // the mode is a mask's identity far more than an index would be.
        expect(elementExists("vfrow-mk1")).toBe(true)
        expect(getText("vfrow-label-mk1")).toContain("Add")
        expect(click("vfrow-invert-mk1")).toBe(true)
        flushAll()
        const w = log.filter(a => a.type === "setVectorMasks").pop() as Extract<NodeGraphAction, { type: "setVectorMasks" }> | undefined
        expect(w).toBeTruthy()
        expect(w!.groupId).toBe("g1")
        expect(w!.masks[0].inverted).toBe(true)
        // ...and the row says so, without a second click.
        expect(getText("vfrow-label-mk1")).toContain("inverted")
    })

    test("a mask row carries mask chrome, a member row carries member chrome", () => {
        mountFrame([MASK])
        // Both rows exist, so neither half of this is vacuous.
        expect(elementExists("vfrow-mk1")).toBe(true)
        expect(elementExists("vfrow-m1")).toBe(true)
        // The mask has an invert toggle and no visibility eye...
        expect(elementExists("vfrow-invert-mk1")).toBe(true)
        expect(elementExists("vfrow-eye-mk1")).toBe(false)
        // ...and the member has neither: inverting is not a member concept.
        expect(elementExists("vfrow-invert-m1")).toBe(false)
    })
})

// "Use as mask", and the selected mask's own controls.

describe("mask authoring - use a member as a mask", () => {
    test("the inspector offers it for a grouped member", () => {
        const log: NodeGraphAction[] = []
        // The Frame 300 in from the board's left edge, so Contents, left of
        // it, covers none of it; the inspector is right of it.
        const at = OVAL.map(a => ({ ...a, x: a.x + 400, y: a.y + 200 }))
        const g = base()
        g.nodes[0] = { ...g.nodes[0], x: 300, y: 100, width: 400, height: 300, params: { width: 400, height: 300 } }
        g.annotations!.paths![0] = { ...g.annotations!.paths![0], anchors: at }
        magerie.setWindowSize(1000, 900)
        mountTestHarness(<RoundTrip initial={g} log={log} />)
        flushAll()
        // Select the grouped member itself: Cmd-click (a plain click selects
        // its group, Figma's rule, #993).
        pointerSequence([
            { type: "down", x: 430, y: 225, modifiers: primaryModifier() },
            { type: "up", x: 430, y: 225, modifiers: primaryModifier() },
        ])
        flushAll()
        // Liveness: the inspector is up for exactly this member.
        expect(elementExists("frame-inspector-mask")).toBe(true)
        // The button is near the inspector's end: a wheel brings it into view.
        const vp = getRect("frame-inspector-viewport-vf1")
        for (let i = 0; i < 40; i++) {
            const b = getRect("frame-inspector-mask")
            if (b.y >= vp.y && b.y + b.height <= vp.y + vp.height) break
            magerie.injectScroll(Math.round(vp.x + vp.width / 2), Math.round(vp.y + 40), 0, -60)
            flushAll()
        }
        expect(click("frame-inspector-mask")).toBe(true)
        flushAll()
        const w = log.filter(a => a.type === "convertPathToMask").pop() as Extract<NodeGraphAction, { type: "convertPathToMask" }> | undefined
        expect(w).toBeTruthy()
        expect(w!.pathId).toBe("m1")
        expect(w!.groupId).toBe("g1")
        // ...and the member really left the board: it is a mask now.
        expect(elementExists("vector-path-m1")).toBe(false)
    })
})

describe("mask authoring - the selected mask's controls", () => {
    test("picking a mask row shows its mode + opacity, and invert writes", () => {
        const log: NodeGraphAction[] = []
        magerie.setWindowSize(1000, 900)
        mountTestHarness(<NodeGraphWithProviders initialGraph={base([MASK])} onAction={(a) => { log.push(a) }} activeDesignTool="pointer" />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        // Nothing picked yet, so no mask chrome - the block is not always-on.
        expect(elementExists("frame-mask-presentation-vf1")).toBe(false)
        const r = magerie.findElementByTestId("vfrow-mk1")!.getScreenRect()
        pointerSequence([
            { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
            { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        ])
        expect(elementExists("frame-mask-presentation-vf1")).toBe(true)
        expect(elementExists("frame-mask-mode-vf1-toggle")).toBe(true)
        expect(elementExists("frame-mask-opacity-vf1")).toBe(true)
        // The invert toggle in the block writes the same action the row does.
        expect(click("frame-mask-invert-vf1")).toBe(true)
        flushAll()
        const w = log.filter(a => a.type === "setVectorMasks").pop() as Extract<NodeGraphAction, { type: "setVectorMasks" }> | undefined
        expect(w).toBeTruthy()
        expect(w!.masks[0].inverted).toBe(true)
    })
})
