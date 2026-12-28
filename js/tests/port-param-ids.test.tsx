// @census nodes
// One way to drive a param by wire (port review c56d3d51 B7). A number input
// on a param's row is `in-param-<key>`, the id the native merge folds into
// the params (PipelineDrivenParams.cpp), so no executor reads a driving
// port by name. Sixteen ports on seven nodes were hand-declared with ids of
// their own (Noise's `in-scale`, Math's `in-a`); they took the
// `in-param-<key>` id in place, kept their names, and keep the old id in
// `formerIds`, so a board saved before opens with its wires on, and a bake
// made before opens fresh: a stored bake hash signs each wire by its port
// ids, and a rename is not an edit.

import React, { useState } from "react"
import { describe, describeIf, test, expect, diffTextures, mountTestHarness, settle, elementExists } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { computeUpstreamGraphHash, computeFilterChainHash, computeFilterBakeHash, computeFedRenderHash } from "../src/video"
import type { GraphHashNode, PortSigner } from "../src/video"
import { computeFrameUpstreamHash } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import type { FrameImageElement } from "../src/graph-model"
import type { FixtureSpec } from "../src/fixtures/runner"
import { dirtTextureSpec } from "../src/fixtures/dirt-texture"
import { grassTextureSpec } from "../src/fixtures/grass-texture"
import { groundGrassSpec } from "../src/fixtures/ground-grass"
import { brickWallSpec } from "../src/fixtures/brick-wall"
import { cobblestonePathSpec } from "../src/fixtures/cobblestone-path"
import { marbleSpec } from "../src/fixtures/marble"
import { paintedMetalRivetsSpec } from "../src/fixtures/painted-metal-rivets"
import { glacialIceSpec } from "../src/fixtures/glacial-ice"
import { fireSpec } from "../src/fixtures/fire"
import { paintedImageStressSpec } from "../src/fixtures/painted-image-stress"
import { avatarFrameSpec } from "../src/fixtures/avatar-frame"
import { healthGlobeSpec } from "../src/fixtures/health-globe"
import { subgraphMinSpec } from "../src/fixtures/subgraph-min"
import { textStressSpec } from "../src/fixtures/text-stress"
import { fantasyButtonSpec } from "../src/fixtures/fantasy-button"
import { paintBrushTexturesSpec } from "../src/fixtures/paint-brush-textures"
import { steamShowcaseSpec } from "../src/fixtures/steam-showcase"
import { triangleTimelineSpec } from "../src/fixtures/triangle-timeline"
import { castSceneSpec } from "../src/fixtures/cast-scene"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers/documentRoundTrip"
import type { RoundTripNode } from "./test-helpers/documentRoundTrip"
import { getNodeRegistry, signingPortId, SEED_INPUT_PORT_ID } from "../src/nodes"
import { createGraphNode, documentNodesToGraphNodes } from "../src/node-graph"
import type { GraphNode } from "../src/node-graph"
import type { Connection } from "../src/graph-model"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"

/** Each renamed port: its node, its id before, its param, its name and its
 *  place among the node's declared inputs (order is contract: a bare
 *  board.connect uses the first). */
const RENAMED: ReadonlyArray<{ type: string; old: string; key: string; name: string; at: number }> = [
    { type: "noise", old: "in-offset-x", key: "offsetX", name: "X", at: 0 },
    { type: "noise", old: "in-offset-y", key: "offsetY", name: "Y", at: 1 },
    { type: "noise", old: "in-scale", key: "scale", name: "Scale", at: 2 },
    { type: "sdfShape", old: "in-rotation", key: "rotation", name: "Rotation", at: 0 },
    { type: "sdfShape", old: "in-size", key: "size", name: "Size", at: 1 },
    { type: "sdfShape", old: "in-offset-x", key: "offsetX", name: "X", at: 2 },
    { type: "sdfShape", old: "in-offset-y", key: "offsetY", name: "Y", at: 3 },
    { type: "math", old: "in-a", key: "a", name: "A", at: 0 },
    { type: "math", old: "in-b", key: "b", name: "B", at: 1 },
    { type: "remap", old: "in-value", key: "value", name: "Value", at: 0 },
    { type: "smooth", old: "in-value", key: "value", name: "Value", at: 0 },
    { type: "splatterCircular", old: "in-count", key: "count", name: "Count", at: 5 },
    { type: "splatterCircular", old: "in-radius", key: "radius", name: "Radius", at: 6 },
    { type: "splatterCircular", old: "in-angle", key: "startAngle", name: "Start", at: 7 },
    { type: "materialPreview", old: "in-angle", key: "lightAngle", name: "Angle", at: 1 },
    { type: "materialPreview", old: "in-elevation", key: "lightElevation", name: "Elevation", at: 2 },
]

describe("param ports: one way to drive a param by wire", () => {
    test("every number input on a param's row is in-param-<key>, on every node", () => {
        const odd: string[] = []
        for (const def of getNodeRegistry().getAll()) {
            for (const p of def.ports.inputs) {
                // The graph Seed adds to its row rather than driving it
                // (docs/adding-a-node.md, the graph Seed): its own id.
                if (p.id === SEED_INPUT_PORT_ID) continue
                if (p.type === "number" && p.alignWithParam && p.id !== `in-param-${p.alignWithParam}`) {
                    odd.push(`${def.type}.${p.id} (drives ${p.alignWithParam})`)
                }
            }
        }
        expect(odd).toEqual([])
    })

    test("the sixteen hand-declared ports took the id in place: same name, same place, the old id kept", () => {
        const seen = RENAMED.map(r => {
            const p = getNodeRegistry().get(r.type)!.ports.inputs[r.at]
            return `${r.type}[${r.at}] ${p.id} "${p.name}" on ${p.alignWithParam} formerly ${(p.formerIds ?? []).join(",")}`
        })
        expect(seen).toEqual(RENAMED.map(r => `${r.type}[${r.at}] in-param-${r.key} "${r.name}" on ${r.key} formerly ${r.old}`))
    })
})

/** A Number wired into each renamed port by its old id, as a build before
 *  B7 saved it: every other wire node-prefixed, as stored wires hold either. */
function oldBoard(): { nodes: GraphNode[]; connections: Connection[] } {
    const nodes: GraphNode[] = []
    const connections: Connection[] = []
    const ids = new Map<string, string>()
    RENAMED.forEach((r, i) => {
        if (!ids.has(r.type)) {
            const id = `n-${r.type}`
            ids.set(r.type, id)
            nodes.push(createGraphNode({ type: r.type, id, x: 400, y: ids.size * 400 }))
        }
        const node = ids.get(r.type)!
        const num = `num-${i}`
        nodes.push(createGraphNode({ type: "number", id: num, x: 0, y: i * 120 }))
        connections.push({ id: `c-${i}`, fromNodeId: num, fromPortId: `${num}-out-value`, toNodeId: node, toPortId: i % 2 ? `${node}-${r.old}` : r.old })
    })
    return { nodes, connections }
}

describeIf(documentRoundTripAvailable(), "param ports: a board saved before opens with its wires on", () => {
    test("each wire moves to in-param-<key>, in the form it was saved in, onto a port the node has", async () => {
        const board = oldBoard()
        const doc = await roundTripDocument(board.nodes as unknown as RoundTripNode[], board.connections as never)
        const nodes = documentNodesToGraphNodes(doc.graph.nodes)
        const got = (doc.graph.connections as unknown as Connection[]).map(c => {
            const node = nodes.find(n => n.id === c.toNodeId)!
            const has = node.inputs.some(p => p.id === c.toPortId || p.id === `${node.id}-${c.toPortId}`)
            return `${c.id} ${c.toPortId}${has ? "" : " (no such port)"}`
        })
        expect(got).toEqual(RENAMED.map((r, i) => {
            const node = `n-${r.type}`
            return `c-${i} ${i % 2 ? `${node}-` : ""}in-param-${r.key}`
        }))
    })
})

function execNode(id: string, type: string, params: Record<string, unknown> = {}): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function numberNode(id: string, value: number): ExecutableNode {
    return execNode(id, "number", { mode: "scalar", value })
}

function wire(from: string, fromPort: string, to: string, toPort: string): Connection {
    return { id: `${from}->${to}:${toPort}`, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` }
}

/** The texture a node drew. */
function picture(engine: NativePipelineEngine, nodeId: string): string {
    const out = engine.getNodeOutput(nodeId, "out-image")
    const id = out?.type === "image" && out.handle.isGPU ? out.handle.textureId : undefined
    if (!id) throw new Error(`no GPU image on ${nodeId}`)
    return id
}

describeIf(!!magerie.gpu, "param ports: the wire drives its param through the one seam", () => {
    test("Noise (native executor): Scale 40 and X 0.3 by wire draw what the same values set on the node draw", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const size = { type: "simplex", width: 128, height: 128 }
            engine.setGraph([
                execNode("driven", "noise", { ...size, scale: 2, offsetX: 0 }),
                execNode("set", "noise", { ...size, scale: 40, offsetX: 0.3 }),
                execNode("plain", "noise", { ...size, scale: 2, offsetX: 0 }),
                numberNode("s", 40), numberNode("x", 0.3),
            ], [wire("s", "out-value", "driven", "in-param-scale"), wire("x", "out-value", "driven", "in-param-offsetX")])
            await engine.execute()
            const driven = picture(engine, "driven")
            expect(diffTextures(driven, picture(engine, "set")).count).toBe(0)
            // Liveness: the wire changed the picture.
            expect(diffTextures(driven, picture(engine, "plain")).count).toBeGreaterThan(1000)
        } finally {
            engine.dispose()
        }
    })

    test("Math (JS executor): A by wire, B set, adds", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setGraph([execNode("m", "math", { operation: "add", a: 0, b: 1 }), numberNode("a", 5)], [wire("a", "out-value", "m", "in-param-a")])
            await engine.execute()
            const out = engine.getNodeOutput("m", "out-result")
            expect(out?.type === "number" ? out.value : null).toBe(6)
        } finally {
            engine.dispose()
        }
    })
})

const STALE_DOT = "video-render-stale-dot-vr1"
const RENDER_BUTTON = "video-render-button-vr1"

/** A Number driving Noise's Y by the id it had before B7, into an Image to
 *  Video baked against that graph: the bake hash as a build before B7
 *  stored it. */
function oldBakedBoard(): { nodes: GraphNode[]; connections: Connection[] } {
    const num = createGraphNode({ type: "number", id: "num", x: 0, y: 0, params: { mode: "scalar", value: 0.25 } })
    const noise = createGraphNode({ type: "noise", id: "noise", x: 300, y: 0, params: { width: 32, height: 32, seed: 1 } })
    const vr = createGraphNode({ type: "videoRender", id: "vr1", x: 700, y: 0 })
    const nodes = [num, noise, vr]
    const connections: Connection[] = [
        { id: "c-y", fromNodeId: "num", fromPortId: "num-out-value", toNodeId: "noise", toPortId: "noise-in-offset-y" },
        { id: "c-img", fromNodeId: "noise", fromPortId: "noise-out-image", toNodeId: "vr1", toPortId: "vr1-in-image" },
    ]
    const bakeGraphHash = computeUpstreamGraphHash("vr1", nodes, connections, signingPortId)
    return {
        nodes: nodes.map(n => n.id !== "vr1" ? n : {
            ...n,
            params: {
                ...n.params, durationSec: 3, fps: 30, bakeMatteRef: "",
                assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72,
                bakeDurationSec: 3, bakeFps: 30, bakeUpstreamId: "noise", bakeGraphHash, lastBakeAt: 1,
            },
        }),
        connections,
    }
}

let setBoardGraph: ((g: Graph) => void) | null = null
function Host({ initial }: { initial: Graph }) {
    const [graph, setGraph] = useState(initial)
    setBoardGraph = setGraph
    return <ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>
}

describeIf(documentRoundTripAvailable(), "param ports: a bake made before opens fresh", () => {
    test("an Image to Video baked downstream of a wire into Noise's old in-offset-y opens with no stale dot", async () => {
        const board = oldBakedBoard()
        const doc = await roundTripDocument(board.nodes as unknown as RoundTripNode[], board.connections as never)
        const graph: Graph = { nodes: documentNodesToGraphNodes(doc.graph.nodes), connections: doc.graph.connections as unknown as Connection[] }
        // Liveness: the load moved the wire, the change that staled the bake.
        expect(graph.connections.find(c => c.id === "c-y")?.toPortId).toBe("noise-in-param-offsetY")
        mountTestHarness(<Host initial={graph} />)
        await settle("the Image to Video's Render button", () => elementExists(RENDER_BUTTON), { budgetMs: 3000 })
        expect(elementExists(STALE_DOT)).toBe(false)
        // Liveness: an edit upstream still shows the dot.
        setBoardGraph!({ ...graph, nodes: graph.nodes.map(n => n.id === "noise" ? { ...n, params: { ...n.params, seed: 2 } } : n) })
        await settle("the stale dot after an edit", () => elementExists(STALE_DOT), { budgetMs: 1500 })
    })
})

/** Signs every port by the id it has: what every hash did on main, where no
 *  port had a former id. */
const AS_GIVEN: PortSigner = (_node, portId) => portId

type Wire = { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }
type HashGraph = { nodes: ReadonlyArray<GraphHashNode & { subgraph?: unknown }>; connections: ReadonlyArray<Wire> }

/** Every rename a load makes, by type: B7's sixteen, and B8's addon ports
 *  (`in`, `mask`, `out` to `in-image`, `in-mask`, `out-image`). */
const ADDON_TYPES = ["addon:esrgan-upscale", "addon:u2net-bgremove", "addon:lama-inpaint"]
const RENAMES: ReadonlyArray<{ type: string; old: string; now: string }> = [
    ...RENAMED.map(r => ({ type: r.type, old: r.old, now: `in-param-${r.key}` })),
    ...ADDON_TYPES.flatMap(type => [{ type, old: "in", now: "in-image" }, { type, old: "out", now: "out-image" }]),
    { type: "addon:lama-inpaint", old: "mask", now: "in-mask" },
]

/** The graph with each wire end on a renamed port moved by RENAMES: to the id
 *  now (the move a load makes), or back to the id before (the board as main
 *  held it). The form is kept; interiors at any depth. */
function moveRenamed(g: HashGraph, to: "now" | "before"): HashGraph {
    const types = new Map(g.nodes.map(n => [n.id, n.type]))
    const move = (nodeId: string, portId: string): string => {
        const local = portId.startsWith(`${nodeId}-`) ? portId.slice(nodeId.length + 1) : portId
        const r = RENAMES.find(x => x.type === types.get(nodeId) && (to === "now" ? x.old : x.now) === local)
        if (!r) return portId
        const id = to === "now" ? r.now : r.old
        return local === portId ? id : `${nodeId}-${id}`
    }
    return {
        nodes: g.nodes.map(n => {
            const sg = n.subgraph as HashGraph | undefined
            return sg && Array.isArray(sg.nodes) ? { ...n, subgraph: { ...sg, ...moveRenamed(sg, to) } } : n
        }),
        connections: g.connections.map(c => ({ ...c, fromPortId: move(c.fromNodeId, c.fromPortId), toPortId: move(c.toNodeId, c.toPortId) })),
    }
}

/** oldBoard, each renamed node feeding a sink, a filter Subgraph holding the
 *  same wires, and a Frame showing the sink: a wire into every one of the
 *  sixteen reaches every kind of stored hash. */
function hashBoard(): { graph: HashGraph; nodes: GraphNode[] } {
    const board = oldBoard()
    const sink = createGraphNode({ type: "videoRender", id: "sink", x: 900, y: 0 })
    const frame = createGraphNode({ type: "vectorFrame", id: "fr", x: 1200, y: 0 })
    const filter = { ...createGraphNode({ type: "subgraph", id: "f1", x: 900, y: 400 }), subgraph: { nodes: board.nodes, connections: board.connections } }
    const feeds: Wire[] = [...new Set(RENAMED.map(r => `n-${r.type}`))].map(id => {
        const out = board.nodes.find(n => n.id === id)!.outputs[0].id
        return { fromNodeId: id, fromPortId: out, toNodeId: "sink", toPortId: "sink-in-image" }
    })
    const nodes = [...board.nodes, sink, frame, filter as GraphNode]
    return { graph: { nodes, connections: [...board.connections, ...feeds] }, nodes }
}

const IMAGES: Pick<FrameImageElement, "id" | "frameId" | "source">[] = [{ id: "im", frameId: "fr", source: { kind: "node", nodeId: "sink" } as FrameImageElement["source"] }]

/** Every hash a bake, a render or a Frame stores, by name. */
function storedHashes(g: HashGraph, sign: PortSigner): Record<string, string> {
    const nodes = g.nodes as never
    return {
        "Image to Video (upstream)": computeUpstreamGraphHash("sink", g.nodes, g.connections, sign),
        "Frame Baker (feed + filters)": computeFilterBakeHash("sink", nodes, g.connections, ["f1"], sign),
        "filter chain (Subgraph interior)": computeFilterChainHash(["f1"], nodes, sign),
        "fed filter render": computeFedRenderHash("sink", g.nodes, g.connections, sign),
        "Frame states (node-sourced image)": computeFrameUpstreamHash("fr", nodes, g.connections as never, IMAGES as never, sign),
    }
}

describe("param ports: a rename is not an edit to any stored hash", () => {
    test("every stored hash of a board signs as main did, its sixteen wires moved or not", () => {
        const before = hashBoard().graph
        const now = moveRenamed(before, "now")
        // Liveness: the move reaches all sixteen at the top and inside the filter.
        const moved = (g: HashGraph) => g.connections.filter(c => c.toPortId.includes("in-param-")).length
        expect([moved(before), moved(now), moved((now.nodes.find(n => n.id === "f1")!.subgraph as HashGraph))]).toEqual([0, 16, 16])
        const main = storedHashes(before, AS_GIVEN)
        // Liveness: signed as given, the move changes every one (the stale dot).
        const unsigned = storedHashes(now, AS_GIVEN)
        expect(Object.keys(main).filter(k => main[k] === unsigned[k])).toEqual([])
        expect(storedHashes(now, signingPortId)).toEqual(main)
        expect(storedHashes(before, signingPortId)).toEqual(main)
    })

    test("a port with no former id signs by its id, inputs and outputs, bare and prefixed", () => {
        const noise = { id: "n", type: "noise" }
        expect([
            signingPortId(noise, "in-param-offsetY"), signingPortId(noise, "n-in-param-offsetY"), signingPortId(noise, "in-offset-y"),
            signingPortId(noise, "out-image"), signingPortId(noise, "n-out-image"), signingPortId({ id: "b", type: "blur" }, "b-in-image"),
            signingPortId({ id: "x", type: "no-such-type" }, "in-param-a"), signingPortId({ id: "x" }, "in-a"),
        ]).toEqual(["in-offset-y", "n-in-offset-y", "in-offset-y", "out-image", "n-out-image", "b-in-image", "in-param-a", "in-a"])
    })
})

const FIXTURES: ReadonlyArray<FixtureSpec> = [
    dirtTextureSpec, grassTextureSpec, groundGrassSpec, brickWallSpec, cobblestonePathSpec, marbleSpec, paintedMetalRivetsSpec,
    glacialIceSpec, fireSpec, paintedImageStressSpec, avatarFrameSpec, healthGlobeSpec, subgraphMinSpec, textStressSpec,
    fantasyButtonSpec, paintBrushTexturesSpec, steamShowcaseSpec, triangleTimelineSpec, castSceneSpec,
]

/** One digest of every hash a board can store: each node's upstream hash and
 *  each Subgraph's filter chain hash. */
function boardDigest(g: HashGraph, sign: PortSigner): string {
    const lines = g.nodes.map(n => `${n.id}:${computeUpstreamGraphHash(n.id, g.nodes, g.connections, sign)}:${n.subgraph ? computeFilterChainHash([n.id], g.nodes as never, sign) : ""}`)
    let h = 0x811c9dc5
    for (const ch of lines.sort().join("\n")) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0
    return h.toString(16)
}

/** boardDigest of each fixture board as main built and signed it: recorded
 *  with every renamed wire moved back and each port signed by its id, which
 *  is main's hash (no port on main had a former id). Health Globe and
 *  Subgraph Minimal Repro are not here: grouping gives a Subgraph new ids on
 *  each build. Nor is Balloon Festival: its Video Proxies point at clips in
 *  the home folder, so its hashes differ by machine. The same-as-main check
 *  holds all three. */
const MACHINE_BOUND = ["Balloon Festival"]
const MAIN_DIGESTS: Record<string, string> = {
    // Every board below with a Material moved: its Emissive default is a new
    // key in its hash (#1483).
    // Every board below with a Gradient Map moved: its Luma default is a new
    // key in its hash.
    "Dirt Texture": "b8ff1af1",
    "Grass Texture": "1c2800f2",
    // Material Light was folded into Material Preview (4fd18ead): Ground
    // Grass and Avatar Frame build a Preview where they built a Light, so
    // their hashes moved.
    "Ground Grass": "56e63bc6",
    // Brick Wall and Painted Metal Rivets hold a Scatter: its Rotation and Map
    // Turn defaults (#1396), then its Atlas Columns and Rows, then Mask Use
    // and Spacing, are new keys in its hash.
    "Brick Wall": "2c9c65e",
    "Cobblestone Path": "a6de0c40",
    "Marble": "66e2e3ae",
    "Painted Metal Rivets": "f7d7c433",
    "Glacial Ice": "883aa9f3",
    "Fire": "a9392337",
    "painted-image-stress": "96242ef8",
    "Avatar Frame": "bd5fe96c",
    "Text Stress (30 nodes)": "ed6ad8ab",
    "Fantasy Button": "ab97b0bd",
    "Paint Brush Textures": "1cdf4b3c",
    "Triangle Timeline": "806e3d8c",
    "Cast": "7f972569",
}

describe("param ports: the fixture boards hash as on main", () => {
    test("every fixture board's stored hashes are byte-identical to main's", () => {
        const got: Record<string, string> = {}
        const asMain: Record<string, string> = {}
        const pinned: Record<string, string> = {}
        const unstable: string[] = []
        for (const spec of FIXTURES) {
            const g = spec.build() as unknown as HashGraph
            got[spec.name] = boardDigest(g, signingPortId)
            asMain[spec.name] = boardDigest(moveRenamed(g, "before"), AS_GIVEN)
            if (boardDigest(spec.build() as unknown as HashGraph, signingPortId) !== got[spec.name]) unstable.push(spec.name)
            else if (!MACHINE_BOUND.includes(spec.name)) pinned[spec.name] = got[spec.name]
        }
        expect(got).toEqual(asMain)
        expect(unstable).toEqual(["Health Globe", "Subgraph Minimal Repro"])
        expect(pinned).toEqual(MAIN_DIGESTS)
        // Why Balloon Festival is out: its clips sit in the home folder.
        expect(JSON.stringify(steamShowcaseSpec.build()).includes("Movies/Magerie Steam")).toBe(true)
        // Liveness: three boards wire a renamed port, Health Globe inside its
        // Subgraph, Balloon Festival into its Remove Background (B8).
        const wiresIn = (g: HashGraph): Wire[] => [...g.connections, ...g.nodes.flatMap(n => {
            const sg = n.subgraph as HashGraph | undefined
            return sg && Array.isArray(sg.nodes) ? wiresIn(sg) : []
        })]
        const renamed = (g: HashGraph) => wiresIn(moveRenamed(g, "before")).some((c, i) => c.toPortId !== wiresIn(g)[i].toPortId)
        expect(FIXTURES.filter(spec => renamed(spec.build() as unknown as HashGraph)).map(spec => spec.name)).toEqual(["Fire", "Health Globe", "Balloon Festival"])
    })
})
