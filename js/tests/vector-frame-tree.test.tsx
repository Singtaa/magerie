// Vector Frame Tree Tests (nesting data model)
// Pure tree reconstruction from flat paths/groups (frameId + parentId + order)
// and flattening back to paint order, with group visibility cascade + cycle
// safety.

import { describe, test, expect } from "./framework"
import { buildFrameTree, flattenFrameTreePaths, frameMemberPathsInOrder } from "../src/node-graph"
import type { VectorPath, VectorGroup, VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "none", stroke: "#fff", strokeWidth: 1 }

function p(id: string, over: Partial<VectorPath> = {}): VectorPath {
    return { id, anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: STYLE, ...over }
}
function g(id: string, over: Partial<VectorGroup> = {}): VectorGroup {
    return { id, frameId: "vf1", order: 0, ...over }
}

describe("vectorFrame tree - buildFrameTree", () => {
    test("top-level items sorted by order; wild/other-frame excluded", () => {
        const paths = [
            p("b", { frameId: "vf1", order: 2 }),
            p("a", { frameId: "vf1", order: 1 }),
            p("wild"),                            // no frame
            p("other", { frameId: "vf2", order: 0 }),
        ]
        const tree = buildFrameTree("vf1", paths, [])
        expect(tree.map(n => n.id)).toEqual(["a", "b"])
        expect(tree.every(n => n.kind === "path")).toBe(true)
    })

    test("groups nest paths; arbitrary depth", () => {
        const groups = [
            g("g1", { order: 1 }),
            g("g2", { order: 0, parentId: "g1" }), // nested group inside g1
        ]
        const paths = [
            p("top", { frameId: "vf1", order: 0 }),
            p("inG1", { frameId: "vf1", parentId: "g1", order: 0 }),
            p("inG2", { frameId: "vf1", parentId: "g2", order: 0 }),
        ]
        const tree = buildFrameTree("vf1", paths, groups)
        // Top level: "top" (order 0) then group "g1" (order 1).
        expect(tree.map(n => n.id)).toEqual(["top", "g1"])
        const g1 = tree[1]
        expect(g1.kind).toBe("group")
        if (g1.kind !== "group") return
        // g1 children: path "inG1" (order 0) then group "g2" (order 0, later seq).
        expect(g1.children.map(n => n.id)).toEqual(["inG1", "g2"])
        const g2 = g1.children[1]
        if (g2.kind !== "group") throw new Error("g2 is not a group")
        expect(g2.children.map(n => n.id)).toEqual(["inG2"])
    })

    test("a path with a dangling parentId falls back to top-level", () => {
        const paths = [p("x", { frameId: "vf1", parentId: "ghost", order: 0 })]
        const tree = buildFrameTree("vf1", paths, [])
        expect(tree.map(n => n.id)).toEqual(["x"])
    })

    test("group cycles do not infinite-loop", () => {
        const groups = [
            g("a", { parentId: "b" }),
            g("b", { parentId: "a" }),
        ]
        const paths = [p("inA", { frameId: "vf1", parentId: "a", order: 0 })]
        // Should terminate and not throw; exact placement is defensive.
        const tree = buildFrameTree("vf1", paths, groups)
        expect(Array.isArray(tree)).toBe(true)
    })
})

describe("vectorFrame tree - flatten to paint order", () => {
    const groups = [g("g1", { order: 1 })]
    const paths = [
        p("top", { frameId: "vf1", order: 0 }),
        p("inG1", { frameId: "vf1", parentId: "g1", order: 0 }),
    ]

    test("depth-first paint order", () => {
        const flat = frameMemberPathsInOrder("vf1", paths, groups)
        expect(flat.map(x => x.id)).toEqual(["top", "inG1"])
    })

    test("hidden group hides its whole subtree (visibleOnly)", () => {
        const hiddenGroups = [g("g1", { order: 1, visible: false })]
        const flat = frameMemberPathsInOrder("vf1", paths, hiddenGroups, true)
        expect(flat.map(x => x.id)).toEqual(["top"]) // inG1 hidden with g1
    })

    test("flattenFrameTreePaths over a prebuilt tree", () => {
        const tree = buildFrameTree("vf1", paths, groups)
        expect(flattenFrameTreePaths(tree).map(x => x.id)).toEqual(["top", "inG1"])
    })
})

describe("vectorFrame tree - serialization round-trip", () => {
    test("groups + parentId/order survive JSON", () => {
        const graph = {
            nodes: [], connections: [],
            annotations: {
                strokes: [],
                paths: [p("a", { frameId: "vf1", parentId: "g1", order: 3 })],
                groups: [g("g1", { name: "Group 1", order: 1, collapsed: true })],
            },
        }
        const restored = JSON.parse(JSON.stringify(graph)) as typeof graph
        expect(restored.annotations.paths[0].parentId).toBe("g1")
        expect(restored.annotations.paths[0].order).toBe(3)
        expect(restored.annotations.groups[0].name).toBe("Group 1")
        expect(restored.annotations.groups[0].collapsed).toBe(true)
    })
})
