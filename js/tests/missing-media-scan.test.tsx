// Document-level missing-media scan.
//
// Per-node missing detection already existed (VideoProxyNode checks fs.exists
// in its own effect and offers Relink). What did not was any document-level
// answer: open a board with twenty proxies and three dead references and
// nothing tells you, because a node scrolled off-board has not rendered and so
// has not checked. This is that pass.
//
// The scan takes `exists` as an argument rather than reaching for magerie.fs,
// which is what lets these cases be exact instead of depending on the test
// machine's filesystem.

import { describe, test, expect } from "./framework"
import {
    scanMissingMedia,
    hasMissingMedia,
    describeMissingMedia,
    resolveRelinkCandidates,
    baseName,
} from "../src/document"
import type { Graph, GraphNode } from "../src/graph-model"
import { planDocumentParamEdits, loadSubgraphInternalGraph, commitFramesWithActionBars } from "../src/node-graph"

function proxy(id: string, sourcePath: string, over: Record<string, unknown> = {}): GraphNode {
    return {
        id,
        type: "videoProxy",
        x: 0, y: 0,
        label: `Proxy ${id}`,
        inputs: [],
        outputs: [{ id: `${id}-out-video`, name: "Video", type: "video" }],
        params: { sourcePath, sourceGuid: `guid-${id}`, proxyRef: "", ...over },
    } as GraphNode
}

function other(id: string): GraphNode {
    return {
        id, type: "blur", x: 0, y: 0, label: "Blur",
        inputs: [], outputs: [],
        params: {},
    } as GraphNode
}

const g = (nodes: GraphNode[]): Graph => ({ nodes, connections: [] })

/** Only `/here/...` exists on this imaginary machine. */
const existsHere = (p: string) => p.startsWith("/here/")

describe("missing-media scan", () => {
    test("finds the dead references and leaves the live ones alone", () => {
        const graph = g([
            proxy("a", "/here/clip-a.mp4"),
            proxy("b", "/gone/clip-b.mp4"),
            proxy("c", "/gone/clip-c.mp4"),
            other("x"),
        ])
        const r = scanMissingMedia(graph, existsHere)
        expect(r.totalSources).toBe(3)
        expect(r.missing.map(e => e.nodeId)).toEqual(["b", "c"])
        expect(hasMissingMedia(r)).toBe(true)
    })

    test("a healthy board reports nothing, so open stays silent", () => {
        const r = scanMissingMedia(g([proxy("a", "/here/one.mp4"), proxy("b", "/here/two.mp4")]), existsHere)
        expect(r.missing).toEqual([])
        expect(hasMissingMedia(r)).toBe(false)
        expect(r.totalSources).toBe(2)   // liveness: it really looked at them
    })

    test("an un-probed proxy is not counted: empty by nature, not broken", () => {
        // A freshly created Video Proxy with no file yet would otherwise be
        // reported as missing media on every open of every document.
        const r = scanMissingMedia(g([proxy("fresh", "")]), existsHere)
        expect(r.totalSources).toBe(0)
        expect(r.missing).toEqual([])
    })

    test("a missing original WITH an embedded proxy is reported separately: it still plays", () => {
        const r = scanMissingMedia(
            g([proxy("a", "/gone/a.mp4", { proxyRef: "assets/p1" }), proxy("b", "/gone/b.mp4")]),
            existsHere,
        )
        expect(r.missing.map(e => e.nodeId)).toEqual(["b"])
        expect(r.proxyOnly.map(e => e.nodeId)).toEqual(["a"])
        expect(r.proxyOnly[0].playableFromProxy).toBe(true)
    })

    test("the entry carries the basename, never the foreign path, for display", () => {
        const r = scanMissingMedia(g([proxy("a", "/Users/someone-else/Footage/shot 01.mp4")]), existsHere)
        expect(r.missing[0].fileName).toBe("shot 01.mp4")
        // The full path is kept for matching and relinking, but it is the
        // basename a UI shows - the recipient has no business seeing the
        // sender's directory tree.
        expect(r.missing[0].sourcePath).toBe("/Users/someone-else/Footage/shot 01.mp4")
    })

    test("Windows separators resolve to the same basename", () => {
        expect(baseName("C:\\Users\\artist\\Footage\\clip.mp4")).toBe("clip.mp4")
        expect(baseName("/Users/artist/Footage/clip.mp4")).toBe("clip.mp4")
        expect(baseName("clip.mp4")).toBe("clip.mp4")
    })
})

describe("missing-media summary line", () => {
    test("singular and plural, and the proxy-only tail", () => {
        const one = scanMissingMedia(g([proxy("a", "/gone/a.mp4"), proxy("b", "/here/b.mp4")]), existsHere)
        expect(describeMissingMedia(one)).toBe("1 of 2 video sources is missing.")

        const many = scanMissingMedia(
            g([proxy("a", "/gone/a.mp4"), proxy("b", "/gone/b.mp4"), proxy("c", "/here/c.mp4")]),
            existsHere,
        )
        expect(describeMissingMedia(many)).toBe("2 of 3 video sources are missing.")

        const mixed = scanMissingMedia(
            g([proxy("a", "/gone/a.mp4"), proxy("b", "/gone/b.mp4", { proxyRef: "assets/p" })]),
            existsHere,
        )
        expect(describeMissingMedia(mixed)).toBe("1 of 2 video sources is missing. 1 more plays from optimized media.")
    })
})

describe("relink by folder", () => {
    const join = (d: string, n: string) => `${d}/${n}`

    test("one folder fixes every reference whose name is in it", () => {
        // The real case: the user moved their footage folder, so every missing
        // file is sitting together under a new parent.
        const r = scanMissingMedia(
            g([proxy("a", "/old/a.mp4"), proxy("b", "/old/b.mp4"), proxy("c", "/old/c.mp4")]),
            existsHere,
        )
        const found = resolveRelinkCandidates(r.missing, "/new", () => ["a.mp4", "c.mp4"], join)
        expect(found.get("a")).toBe("/new/a.mp4")
        expect(found.get("c")).toBe("/new/c.mp4")
        expect(found.has("b")).toBe(false)   // genuinely not in the folder
        expect(found.size).toBe(2)
    })

    test("a folder with nothing matching resolves nothing, and does not throw", () => {
        const r = scanMissingMedia(g([proxy("a", "/old/a.mp4")]), existsHere)
        expect(resolveRelinkCandidates(r.missing, "/elsewhere", () => ["unrelated.mov"], join).size).toBe(0)
        expect(resolveRelinkCandidates(r.missing, "/empty", () => [], join).size).toBe(0)
        expect(resolveRelinkCandidates([], "/any", () => ["a.mp4"], join).size).toBe(0)
    })

})

// A Video Proxy inside a Subgraph is the document's too (#894 sweep, item
// 10): the open's scan and the relink grouping read the root's own nodes
// only, so a missing source in there never prompted.
describe("missing media inside a Subgraph", () => {
    function wrapper(id: string, inside: GraphNode[]): GraphNode {
        return {
            id, type: "subgraph", x: 0, y: 0, label: "Subgraph",
            inputs: [], outputs: [], params: {},
            subgraph: { nodes: inside, connections: [] },
        } as unknown as GraphNode
    }

    test("the scan reports a missing source at any depth", () => {
        const graph = {
            nodes: [proxy("top", "/old/top.mp4"), wrapper("sg", [proxy("in1", "/old/in1.mp4"), wrapper("sg2", [proxy("in2", "/old/in2.mp4")])])],
            connections: [],
        } as unknown as Graph
        const report = scanMissingMedia(graph, () => false)
        // Liveness: the root's own proxy is found, as before.
        expect(report.missing.some(e => e.nodeId === "top")).toBe(true)
        expect(report.missing.map(e => e.nodeId).sort()).toEqual(["in1", "in2", "top"])
        expect(report.totalSources).toBe(3)
    })

    /** A relink to "/new/<name>": what the App's prompt hands the planner. */
    const relinksOf = (report: ReturnType<typeof scanMissingMedia>) => report.missing.map(e => ({
        path: e.path, nodeId: e.nodeId, params: { sourcePath: "/new/" + e.fileName, proxyRef: "" },
    }))
    const isNew = (p: string) => p.startsWith("/new/")

    test("a relink at the root writes every level, as one graph", () => {
        const root = {
            nodes: [proxy("top", "/old/top.mp4"), wrapper("sg", [proxy("in1", "/old/in1.mp4"), wrapper("sg2", [proxy("in2", "/old/in2.mp4")])])],
            connections: [],
        } as unknown as Graph
        const report = scanMissingMedia(root, () => false)
        const plan = planDocumentParamEdits(root, [], relinksOf(report))
        expect(plan.applied).toBe(3)
        expect(plan.frames.size).toBe(0)
        // Liveness: nothing changed is still missing everywhere.
        expect(scanMissingMedia(root, isNew).missing.length).toBe(3)
        expect(scanMissingMedia(plan.level!, isNew).missing.map(e => e.nodeId)).toEqual([])
    })

    test("inside a Subgraph: the level on screen, below it, and above and aside it", () => {
        const root = {
            nodes: [
                proxy("top", "/old/top.mp4"),
                wrapper("sg", [proxy("in1", "/old/in1.mp4"), wrapper("sg2", [proxy("in2", "/old/in2.mp4")])]),
                wrapper("other", [proxy("aside", "/old/aside.mp4")]),
            ],
            connections: [],
        } as unknown as Graph
        // The user is inside sg: the root is held in the frame, sg's inside is on screen.
        const frames = [{ nodeId: "sg", graph: root }]
        const onScreen = loadSubgraphInternalGraph(root.nodes.find(n => n.id === "sg")!)
        const report = scanMissingMedia(root, () => false)
        expect(report.missing.map(e => `${e.path.join("/")}:${e.nodeId}`).sort())
            .toEqual([":top", "other:aside", "sg/sg2:in2", "sg:in1"])
        const plan = planDocumentParamEdits(onScreen, frames, relinksOf(report))
        expect(plan.applied).toBe(4)
        // The document as a save or an exit rebuilds it.
        const before = commitFramesWithActionBars(frames, onScreen, undefined)
        const after = commitFramesWithActionBars([{ nodeId: "sg", graph: plan.frames.get(0) ?? root }], plan.level ?? onScreen, undefined)
        // Liveness: the rebuild alone fixes nothing.
        expect(scanMissingMedia(before, isNew).missing.length).toBe(4)
        expect(scanMissingMedia(after, isNew).missing.map(e => e.nodeId)).toEqual([])
    })
})
