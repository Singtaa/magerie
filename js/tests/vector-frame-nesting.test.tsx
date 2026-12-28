// Vector Frame Nesting Action Tests (#10)
// Reducer-level verification of the group/ungroup/reparent/reorder/props
// actions + the orphan cascade for groups, driven through the real
// useGraphActions reducer. Tree structure is asserted via buildFrameTree.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { useGraphActions, buildFrameTree, isUndoableAction, getActionLabel } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorGroup, VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "none", stroke: "#fff", strokeWidth: 1 }

function p(id: string, over: Partial<VectorPath> = {}): VectorPath {
    return { id, anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: STYLE, ...over }
}
function grp(id: string, over: Partial<VectorGroup> = {}): VectorGroup {
    return { id, frameId: "vf1", order: 0, ...over }
}
function frameNode(id: string): GraphNode {
    return { id, type: "vectorFrame", x: 0, y: 0, label: id, inputs: [], outputs: [], width: 300, height: 300, params: { width: 300, height: 300 } }
}

let h: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null
function Harness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    h = { graph, dispatch: handleAction }
    return null
}
function dispatch(a: NodeGraphAction): void { h!.dispatch(a); flushAll() }
const paths = () => h!.graph.annotations?.paths ?? []
const groups = () => h!.graph.annotations?.groups ?? []
const tree = (frameId = "vf1") => buildFrameTree(frameId, paths(), groups())
const find = (id: string) => paths().find(x => x.id === id)!

function mountGraph(over: Partial<NonNullable<Graph["annotations"]>> = {}): void {
    const initial: Graph = {
        nodes: [frameNode("vf1"), frameNode("vf2")],
        connections: [],
        annotations: { strokes: [], paths: [], groups: [], ...over },
    }
    mountTestHarness(<Harness initial={initial} />)
}

// createVectorGroup

describe("vectorFrame nesting - createVectorGroup", () => {
    test("groups the listed paths under a new group", () => {
        mountGraph({ paths: [p("a", { frameId: "vf1", order: 0 }), p("b", { frameId: "vf1", order: 1 })] })
        dispatch({ type: "createVectorGroup", group: grp("g1", { order: 0, name: "Group 1" }), childPathIds: ["a", "b"], childGroupIds: [] })

        expect(groups().map(g => g.id)).toEqual(["g1"])
        expect(find("a").parentId).toBe("g1")
        expect(find("b").parentId).toBe("g1")
        const t = tree()
        expect(t.map(n => n.id)).toEqual(["g1"])
        expect(t[0].kind).toBe("group")
        if (t[0].kind === "group") expect(t[0].children.map(n => n.id)).toEqual(["a", "b"])
    })
})

// ungroupVectorGroup

describe("vectorFrame nesting - ungroupVectorGroup", () => {
    test("children rise to the group's parent; group removed", () => {
        mountGraph({
            paths: [p("a", { frameId: "vf1", parentId: "g1", order: 0 })],
            groups: [grp("g1", { order: 0 })],
        })
        dispatch({ type: "ungroupVectorGroup", groupId: "g1" })
        expect(groups()).toHaveLength(0)
        expect(find("a").parentId).toBe(undefined) // rose to top-level (group's parent was undefined)
        expect(tree().map(n => n.id)).toEqual(["a"])
    })

    test("nested group rises to the parent group", () => {
        mountGraph({
            paths: [p("a", { frameId: "vf1", parentId: "inner", order: 0 })],
            groups: [grp("outer", { order: 0 }), grp("inner", { parentId: "outer", order: 0 })],
        })
        dispatch({ type: "ungroupVectorGroup", groupId: "outer" })
        // inner rose to top-level (outer's parent); a stays in inner.
        expect(groups().map(g => g.id)).toEqual(["inner"])
        expect(groups().find(g => g.id === "inner")?.parentId).toBe(undefined)
        expect(find("a").parentId).toBe("inner")
    })
})

// reparentVectorItem

describe("vectorFrame nesting - reparentVectorItem", () => {
    test("path: reparent into a group", () => {
        mountGraph({
            paths: [p("a", { frameId: "vf1", order: 0 })],
            groups: [grp("g1", { order: 1 })],
        })
        dispatch({ type: "reparentVectorItem", kind: "path", id: "a", parentId: "g1", frameId: "vf1", order: 0 })
        expect(find("a").parentId).toBe("g1")
        expect(find("a").frameId).toBe("vf1")
    })

    test("path: release to the wild board clears frame + parent", () => {
        mountGraph({ paths: [p("a", { frameId: "vf1", parentId: "g1", order: 2 })], groups: [grp("g1")] })
        dispatch({ type: "reparentVectorItem", kind: "path", id: "a", parentId: null, frameId: null, order: 0 })
        const a = find("a")
        expect(a.frameId).toBe(undefined)
        expect(a.parentId).toBe(undefined)
    })

    test("group: moving to another frame propagates frameId to the subtree", () => {
        mountGraph({
            paths: [p("a", { frameId: "vf1", parentId: "g1", order: 0 })],
            groups: [grp("g1", { order: 0 })],
        })
        dispatch({ type: "reparentVectorItem", kind: "group", id: "g1", parentId: null, frameId: "vf2", order: 0 })
        // g1 + its child path a both move to vf2.
        expect(groups().find(g => g.id === "g1")?.frameId).toBe("vf2")
        expect(find("a").frameId).toBe("vf2")
        expect(find("a").parentId).toBe("g1") // relative structure preserved
        expect(tree("vf1")).toHaveLength(0)
        const t2 = tree("vf2")
        expect(t2.map(n => n.id)).toEqual(["g1"])
    })
})

// setVectorGroupProps + metadata

describe("vectorFrame nesting - group props + metadata", () => {
    test("visibility / lock / name / collapsed", () => {
        mountGraph({ groups: [grp("g1", { name: "old" })] })
        dispatch({ type: "setVectorGroupProps", groupId: "g1", visible: false, locked: true, name: "new" })
        const g = groups().find(x => x.id === "g1")!
        expect(g.visible).toBe(false)
        expect(g.locked).toBe(true)
        expect(g.name).toBe("new")
    })

    test("transient collapse is not undoable; other props are", () => {
        expect(isUndoableAction({ type: "setVectorGroupProps", groupId: "g1", collapsed: true, transient: true })).toBe(false)
        expect(isUndoableAction({ type: "setVectorGroupProps", groupId: "g1", visible: false })).toBe(true)
        expect(isUndoableAction({ type: "createVectorGroup", group: grp("g1"), childPathIds: [], childGroupIds: [] })).toBe(true)
        expect(getActionLabel({ type: "createVectorGroup", group: grp("g1"), childPathIds: [], childGroupIds: [] })).toBe("Group")
        expect(getActionLabel({ type: "ungroupVectorGroup", groupId: "g1" })).toBe("Ungroup")
    })
})

// orphan cascade extends to groups

describe("vectorFrame nesting - orphan cascade", () => {
    test("deleting a frame deletes its groups + its paths; wild paths stay", () => {
        mountGraph({
            paths: [p("a", { frameId: "vf1", parentId: "g1", order: 3 }), p("wild")],
            groups: [grp("g1", { order: 0 })],
        })
        dispatch({ type: "removeNodes", nodeIds: ["vf1"] })
        expect(groups()).toHaveLength(0) // g1 gone
        expect(paths().find(x => x.id === "a")).toBe(undefined) // a gone with the frame
        expect(find("wild").frameId).toBe(undefined) // untouched
    })
})
