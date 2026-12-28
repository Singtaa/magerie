// Agent-plan item 7 (docs/agent-review.md Part 4): graph_action refuses what
// cannot work instead of reporting success.
//   - setParams refuses a hand-written Flipbook `frames` list: frame ids name
//     native per-frame canvases, so an id the node never made has no pixels
//     behind it (3 of 4 cold T3 agents wrote one, got success, rendered blank);
//   - setParams refuses `readOnly` params (the Video Exporter's materialised
//     file path, Publish status/url), except the clear a user's x button makes
//     on a clearable one. This closes the path-jail side door (Part 3 item 12).
//     The Image Exporter's file path is the one an agent may set, through the
//     export path policy (a build script keeps "these four go to rock_01..04"
//     on the board). It is a proposal: the person's press asks on it before
//     writing (mcp-export-path-proposal.test.tsx);
//   - the stored-interior path reports unknown ids for removeNodes /
//     removeConnections / setHidden the way the live path does.
// Every refusal is checked on BOTH paths (live root, stored subgraph
// interior), and every refusal test has an accepted twin, so a guard that
// refuses everything cannot pass.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import { createGraphNode, runtimeGraphToSubgraph, loadSubgraphInternalGraph } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

interface Row { success: boolean; error?: string }

function makeRefs(graph: Graph, dispatched: NodeGraphAction[]): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => dispatched.push(a),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

/** One graph_action call through the real server; returns the per-action rows. */
function graphAction(graph: Graph, dispatched: NodeGraphAction[], args: Record<string, unknown>): Row[] {
    const server = createMCPServer(createMCPContext(makeRefs(graph, dispatched)))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "graph_action", arguments: args },
    } as JSONRPCRequest) as JSONRPCResponse
    return (res.result as { structuredContent: { results: Row[] } }).structuredContent.results
}

function node(type: string, id: string): GraphNode {
    return createGraphNode({ type, x: 0, y: 0, id })
}

/** The same nodes twice: at the root (live path) and inside subgraph "sg1"
 *  (stored path, reached with graphPath). */
function bothPaths(nodes: () => GraphNode[]): Array<{ where: string; graph: Graph; graphPath?: string[] }> {
    const sg = createGraphNode({ type: "subgraph", x: 900, y: 0, id: "sg1" })
    sg.subgraph = runtimeGraphToSubgraph({ nodes: nodes(), connections: [] })
    return [
        { where: "live", graph: { nodes: nodes(), connections: [] } },
        { where: "stored", graph: { nodes: [sg], connections: [] }, graphPath: ["sg1"] },
    ]
}

const paramWrites = (d: NodeGraphAction[]) => d.filter(a => a.type === "paramChange" || a.type === "setGraph")

/** The committed interior node after a stored edit (one setGraph). */
function storedNode(dispatched: NodeGraphAction[], id: string): GraphNode | undefined {
    const set = dispatched.find(a => a.type === "setGraph") as { graph: Graph } | undefined
    if (!set) return undefined
    const sg = set.graph.nodes.find(n => n.id === "sg1")!
    return loadSubgraphInternalGraph(sg).nodes.find(n => n.id === id)
}

describe("graph_action setParams: a Flipbook's frames list", () => {
    const flipbook = () => {
        const n = node("flipbook", "fb")
        n.params = { ...n.params, frames: [{ id: "frame-a", hold: 1 }, { id: "frame-b", hold: 1 }] }
        return [n]
    }

    for (const target of bothPaths(flipbook)) {
        test(`${target.where}: a frame id the node never made is refused, and nothing is written`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "fb", params: { frames: [{ id: "frame-a", hold: 1 }, { id: "bb-f1", hold: 1 }] } }],
            })
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("bb-f1")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: a frame carrying a file path (assetRef) is refused`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "fb", params: { frames: [{ id: "frame-a", hold: 1, assetRef: "/tmp/ball_00.png" }] } }],
            })
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("assetRef")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: reordering and re-timing the node's own frames is accepted`, () => {
            const dispatched: NodeGraphAction[] = []
            const frames = [{ id: "frame-b", hold: 2 }, { id: "frame-a", hold: 1 }]
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "fb", params: { frames } }],
            })
            expect(rows[0].success).toBe(true)
            if (target.where === "live") {
                const write = dispatched.find(a => a.type === "paramChange") as { paramKey: string; value: unknown } | undefined
                expect(write?.paramKey).toBe("frames")
                expect(write?.value).toEqual(frames)
            } else {
                expect((storedNode(dispatched, "fb")?.params as { frames?: unknown }).frames).toEqual(frames)
            }
        })

        test(`${target.where}: a hold outside 1-4 is refused`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "fb", params: { frames: [{ id: "frame-a", hold: 9 }] } }],
            })
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("hold")
            expect(paramWrites(dispatched).length).toBe(0)
        })
    }
})

describe("graph_action setParams: the Image Exporter's file path, inside the export path policy", () => {
    // A scratch folder the policy allows (the OS temp dir), fresh per run.
    const dir = magerie.fs.join(magerie.fs.tempDir, `mcp-export-path-${Date.now()}`)
    magerie.fs.mkdir(dir)
    const at = (name: string) => magerie.fs.join(dir, name)
    /** The path the write stored: the live paramChange's value or the stored node's. */
    const written = (where: string, dispatched: NodeGraphAction[]): unknown => where === "live"
        ? (dispatched.find(a => a.type === "paramChange" && (a as { paramKey: string }).paramKey === "filePath") as { value?: unknown } | undefined)?.value
        : (storedNode(dispatched, "ex")?.params as { filePath?: unknown } | undefined)?.filePath

    for (const target of bothPaths(() => [node("export", "ex")])) {
        test(`${target.where}: a new file in a plain folder, of the node's format, is written as the policy resolves it`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "ex", params: { filePath: at("rock_01.png") } }],
            })
            expect(rows[0].error).toBeUndefined()
            expect(rows[0].success).toBe(true)
            expect(written(target.where, dispatched)).toBe(magerie.fs.join(magerie.fs.resolve(dir), "rock_01.png"))
        })

        test(`${target.where}: the file's type follows a format set in the same call`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "ex", params: { format: "webp", filePath: at("rock_02.webp") } }],
            })
            expect(rows[0].success).toBe(true)
            const wrong = graphAction(target.graph, [], {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "ex", params: { filePath: at("rock_02.webp") } }],
            })
            expect(wrong[0].success).toBe(false)
            expect(wrong[0].error).toContain("must end in .png")
        })

        test(`${target.where}: a hidden folder or a relative path is refused, and nothing is written`, () => {
            for (const [path, says] of [
                ["/Users/someone/.ssh/out.png", "Hidden"],
                ["out.png", "absolute"],
            ]) {
                const dispatched: NodeGraphAction[] = []
                const rows = graphAction(target.graph, dispatched, {
                    ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                    actions: [{ action: "setParams", nodeId: "ex", params: { quality: 50, filePath: path } }],
                })
                expect(rows[0].success).toBe(false)
                expect(rows[0].error).toContain("filePath")
                expect(rows[0].error).toContain(says)
                // One refused key refuses the whole setParams (no partial write).
                expect(paramWrites(dispatched).length).toBe(0)
            }
        })

        test(`${target.where}: clearing the path (the row's x button) and writing an editable param are accepted`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "ex", params: { filePath: "", quality: 50 } }],
            })
            expect(rows[0].success).toBe(true)
            if (target.where === "live") {
                expect(dispatched.filter(a => a.type === "paramChange").length).toBe(2)
            } else {
                expect((storedNode(dispatched, "ex")?.params as { quality?: number }).quality).toBe(50)
            }
        })
    }

    test("an existing file may be proposed: the person's save dialog asks before it is replaced", () => {
        const theirs = at("rock_03.png")
        magerie.fs.writeFile(theirs, "an earlier export")
        const dispatched: NodeGraphAction[] = []
        const rows = graphAction({ nodes: [node("export", "ex")], connections: [] }, dispatched, {
            actions: [{ action: "setParams", nodeId: "ex", params: { filePath: theirs } }],
        })
        expect(rows[0].success).toBe(true)
        // Only proposed: nothing touched the file.
        const kept = magerie.fs.readFile(theirs)
        expect(kept.ok && kept.value).toBe("an earlier export")
    })
})

describe("graph_action setParams: read-only params", () => {
    for (const target of bothPaths(() => [node("publish", "pub")])) {
        test(`${target.where}: Publish's status is the app's, and nothing is written`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "pub", params: { status: "done" } }],
            })
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("read-only")
            expect(paramWrites(dispatched).length).toBe(0)
        })
    }
})

describe("graph_action setParams: the Video Exporter's file path", () => {
    for (const target of bothPaths(() => [node("videoExporter", "vx")])) {
        test(`${target.where}: writing it is refused`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "vx", params: { filePath: "/tmp/anywhere.mp4" } }],
            })
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("read-only")
            expect(paramWrites(dispatched).length).toBe(0)
        })
    }
})

describe("graph_action in a stored interior: unknown ids fail like the live path", () => {
    const interior = (): Graph => ({
        nodes: [node("noise", "a"), createGraphNode({ type: "blur", x: 300, y: 0, id: "b" })],
        connections: [{ id: "sconn-a:a-out-image->b:b-in-image", fromNodeId: "a", fromPortId: "a-out-image", toNodeId: "b", toPortId: "b-in-image" }],
    })
    const root = (): Graph => {
        const sg = createGraphNode({ type: "subgraph", x: 900, y: 0, id: "sg1" })
        sg.subgraph = runtimeGraphToSubgraph(interior())
        return { nodes: [sg], connections: [] }
    }
    const cases: Array<{ action: Record<string, unknown>; known: Record<string, unknown>; message: string }> = [
        { action: { action: "removeNodes", nodeIds: ["nope"] }, known: { action: "removeNodes", nodeIds: ["a"] }, message: "No matching nodes" },
        { action: { action: "removeConnections", connectionIds: ["nope"] }, known: { action: "removeConnections", connectionIds: ["sconn-a:a-out-image->b:b-in-image"] }, message: "No matching connections" },
        { action: { action: "setHidden", nodeIds: ["nope"], hidden: true }, known: { action: "setHidden", nodeIds: ["a"], hidden: true }, message: "No matching nodes" },
    ]
    for (const c of cases) {
        test(`${c.action.action}: all-unknown ids fail with the live path's message and commit nothing`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(root(), dispatched, { graphPath: ["sg1"], actions: [c.action] })
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain(c.message)
            expect(dispatched.filter(a => a.type === "setGraph").length).toBe(0)
        })

        test(`${c.action.action}: a known id still succeeds and commits`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(root(), dispatched, { graphPath: ["sg1"], actions: [c.known] })
            expect(rows[0].success).toBe(true)
            expect(dispatched.filter(a => a.type === "setGraph").length).toBe(1)
        })
    }
})

// Fix (3): a select value no option has was stored as given and drawn as the
// default, with "success" (an artist try's mode "zzz").
describe("graph_action: a select param takes one of its options", () => {
    for (const target of bothPaths(() => [node("blend", "bl")])) {
        const call = (actions: unknown[]) => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, { ...(target.graphPath ? { graphPath: target.graphPath } : {}), actions })
            return { rows, dispatched }
        }

        test(`${target.where}: setParams with an unknown value is refused, listing the values, and nothing is written`, () => {
            const { rows, dispatched } = call([{ action: "setParams", nodeId: "bl", params: { mode: "zzz" } }])
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("\"zzz\"")
            expect(rows[0].error).toContain("\"multiply\"")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: a label for a value says which value it is`, () => {
            const { rows } = call([{ action: "setParams", nodeId: "bl", params: { mode: "Multiply" } }])
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("\"Multiply\" is \"multiply\"")
        })

        test(`${target.where}: one of the options is accepted`, () => {
            const { rows, dispatched } = call([{ action: "setParams", nodeId: "bl", params: { mode: "multiply" } }])
            expect(rows[0].success).toBe(true)
            expect(paramWrites(dispatched).length).toBe(1)
        })

        test(`${target.where}: addNode with an unknown value is refused; with a real one it is made`, () => {
            const bad = call([{ action: "addNode", type: "blend", position: { x: 0, y: 300 }, params: { mode: "zzz" } }])
            expect(bad.rows[0].success).toBe(false)
            expect(bad.rows[0].error).toContain("\"zzz\"")
            expect(bad.dispatched.length).toBe(0)
            const good = call([{ action: "addNode", type: "blend", position: { x: 0, y: 300 }, params: { mode: "screen" } }])
            expect(good.rows[0].success).toBe(true)
        })
    }
})

// An artist try sent an Image's layers back whole; an array that left a layer
// out deleted it, paint and all, with "success".
describe("graph_action setParams: an Image's layers written whole", () => {
    const layer = (id: string, name: string, blendMode = "normal") =>
        ({ id, name, visible: true, opacity: 1, blendMode, locked: false, alphaLock: false, clippingMask: false })
    const image = () => {
        const n = node("image", "img")
        n.params = { ...n.params, layers: [layer("layer-sky", "Sky"), layer("layer-balloon", "Balloon")], activeLayerId: "layer-balloon" }
        return [n]
    }
    for (const target of bothPaths(image)) {
        const call = (layers: unknown) => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "img", params: { layers } }],
            })
            return { rows, dispatched }
        }

        if (target.where === "stored") {
            test("stored: layerAction is refused (the board's layer edit needs the level on screen), and nothing is written", () => {
                const dispatched: NodeGraphAction[] = []
                const rows = graphAction(target.graph, dispatched, {
                    graphPath: target.graphPath,
                    actions: [{ action: "layerAction", nodeId: "img", op: { type: "setBlendMode", layerId: "layer-sky", blendMode: "multiply" } }],
                })
                expect(rows[0].success).toBe(false)
                expect(rows[0].error).toContain("layerAction need the user's current level")
                expect(paramWrites(dispatched).length).toBe(0)
            })
        }

        test(`${target.where}: leaving a layer out is refused, naming it and the way to delete one, and nothing is written`, () => {
            const { rows, dispatched } = call([layer("layer-sky", "Sky", "multiply")])
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("\"Balloon\" (layer-balloon)")
            expect(rows[0].error).toContain("layerAction")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: a changed blend mode is refused, pointing at setBlendMode`, () => {
            const { rows, dispatched } = call([layer("layer-sky", "Sky", "multiply"), layer("layer-balloon", "Balloon")])
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("\"Sky\" (layer-sky)")
            expect(rows[0].error).toContain("{ type: \"setBlendMode\", layerId, blendMode }")
            expect(rows[0].error).toContain("History")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: each changed field names its layer action`, () => {
            const ops: Array<[Record<string, unknown>, string]> = [
                [{ name: "Sky 2" }, "rename"], [{ visible: false }, "toggleVisible"], [{ opacity: 0.5 }, "setOpacity"],
                [{ locked: true }, "toggleLocked"], [{ alphaLock: true }, "toggleAlphaLock"], [{ clippingMask: true }, "toggleClippingMask"],
                [{ filterNodeId: "sg9" }, "setFilter"],
            ]
            for (const [change, op] of ops) {
                const { rows, dispatched } = call([{ ...layer("layer-sky", "Sky"), ...change }, layer("layer-balloon", "Balloon")])
                expect(rows[0].success).toBe(false)
                expect(rows[0].error).toContain(`{ type: "${op}"`)
                expect(paramWrites(dispatched).length).toBe(0)
            }
        })

        test(`${target.where}: a reorder is refused, pointing at reorder`, () => {
            const { rows, dispatched } = call([layer("layer-balloon", "Balloon"), layer("layer-sky", "Sky")])
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("{ type: \"reorder\", fromIndex, toIndex }")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: a layer the node does not have is refused, pointing at the add action`, () => {
            const { rows, dispatched } = call([layer("layer-sky", "Sky"), layer("layer-balloon", "Balloon"), layer("layer-new", "New")])
            expect(rows[0].success).toBe(false)
            expect(rows[0].error).toContain("layer-new")
            expect(rows[0].error).toContain("{ type: \"add\" }")
            expect(paramWrites(dispatched).length).toBe(0)
        })

        test(`${target.where}: the array as the node has it (a set of get()'s params) is taken and writes no layers`, () => {
            const dispatched: NodeGraphAction[] = []
            const rows = graphAction(target.graph, dispatched, {
                ...(target.graphPath ? { graphPath: target.graphPath } : {}),
                actions: [{ action: "setParams", nodeId: "img", params: { layers: [layer("layer-sky", "Sky"), layer("layer-balloon", "Balloon")], activeLayerId: "layer-sky" } }],
            })
            expect(rows[0].success).toBe(true)
            // Liveness: the other param in the same write landed.
            const written = target.where === "live"
                ? dispatched.filter(a => a.type === "paramChange").map(a => (a as { paramKey?: string }).paramKey)
                : Object.keys((storedNode(dispatched, "img")?.params ?? {}) as object)
            expect(written).toContain("activeLayerId")
            if (target.where === "live") expect(written).not.toContain("layers")
        })
    }
})

// Fix (4): the catalog names the values a select param takes, the same list
// the guard above checks, so an agent never has to guess "multiply".
describe("the node catalog lists a select param's values", () => {
    test("Blend's mode lists its values with labels; a fetched list (Text's font) is left out", () => {
        const server = createMCPServer(createMCPContext(makeRefs({ nodes: [], connections: [] }, [])))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        const res = server.handleMessage({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "magerie://nodes/catalog" } } as JSONRPCRequest) as JSONRPCResponse
        const text = (res.result as { contents: Array<{ text: string }> }).contents[0].text
        const catalog = JSON.parse(text) as { byCategory: Record<string, Array<{ type: string; parameters: Record<string, { options?: Array<{ value: string; label: string }> }> }>> }
        const all = Object.values(catalog.byCategory).flat()
        const mode = all.find(n => n.type === "blend")?.parameters.mode
        expect(mode?.options?.some(o => o.value === "multiply" && o.label === "Multiply")).toBe(true)
        expect(mode?.options?.some(o => o.value === "zzz")).toBe(false)
        const font = all.find(n => n.type === "textImage")?.parameters.fontFamily
        // Liveness: the font param is in the catalog, as a select.
        expect(font !== undefined).toBe(true)
        expect(font?.options).toBe(undefined)
    })
})
