// Addon model nodes name their ports like every other image node (port review
// c56d3d51 B8): `in-image`, `in-mask` (Content-Aware Fill) and `out-image`,
// where they had `in`, `mask` and `out`. Names and order are kept, and each
// old id stays in `formerIds`, so a board saved before opens with its wires
// on, and a bake made before opens fresh (a stored hash signs a renamed port
// by its first id, B7).

import { describe, describeIf, test, expect } from "./framework"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers/documentRoundTrip"
import type { RoundTripNode } from "./test-helpers/documentRoundTrip"
import { getNodeRegistry, makeAddonModelNode, makeAddonPlaceholderNode, signingPortId } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import { createGraphNode, documentNodesToGraphNodes } from "../src/node-graph"
import type { GraphNode } from "../src/node-graph"
import type { Connection } from "../src/graph-model"
import { computeUpstreamGraphHash } from "../src/video"

const OPS = ["upscale", "background-removal", "inpaint"] as const

/** A node's ports as one line each: id, name, the ids it had. */
function portLines(def: Pick<NodeDefinition, "ports">): string[] {
    const line = (side: string) => (p: { id: string; name: string; formerIds?: readonly string[] }) => `${side} ${p.id} "${p.name}" formerly ${(p.formerIds ?? []).join(",")}`
    return [...def.ports.inputs.map(line("in")), ...def.ports.outputs.map(line("out"))]
}

function expectedLines(op: typeof OPS[number]): string[] {
    return [
        `in in-image "Image" formerly in`,
        ...(op === "inpaint" ? [`in in-mask "Mask" formerly mask`] : []),
        `out out-image "Image" formerly out`,
    ]
}

describe("addon ports: named like every image node", () => {
    test("each op, the real node and its placeholder: in-image, in-mask, out-image in place, the old ids kept", () => {
        for (const op of OPS) {
            const real = makeAddonModelNode({ addonId: "demo", op, displayName: "Demo", modelPath: "/m" })
            const ph = makeAddonPlaceholderNode({ addonId: "demo", op, displayName: "Demo" })
            expect({ op, real: portLines(real), placeholder: portLines(ph) }).toEqual({ op, real: expectedLines(op), placeholder: expectedLines(op) })
        }
    })

    test("the three first-party addons, as the registry holds them, have them", () => {
        const FIRST_PARTY = ["addon:esrgan-upscale", "addon:lama-inpaint", "addon:u2net-bgremove"]
        const addons = getNodeRegistry().getAll().filter(d => FIRST_PARTY.includes(String(d.type)))
        // Liveness: all three are registered (as placeholders until enabled).
        expect(addons.map(d => String(d.type)).sort()).toEqual(FIRST_PARTY)
        const op = (t: string) => t === "addon:lama-inpaint" ? "inpaint" : t === "addon:esrgan-upscale" ? "upscale" : "background-removal"
        expect(addons.map(d => ({ type: String(d.type), ports: portLines(d) })))
            .toEqual(addons.map(d => ({ type: String(d.type), ports: expectedLines(op(String(d.type))) })))
    })
})

/** A Noise into Content-Aware Fill (image and mask) and into Remove
 *  Background, each into an Image to Video baked against that graph, wired by
 *  the ids before B8: the inpaint wires bare, the others node-prefixed, as
 *  stored wires hold either. */
function oldBoard(): { nodes: GraphNode[]; connections: Connection[] } {
    const img = createGraphNode({ type: "noise", id: "img", x: 0, y: 0, params: { width: 32, height: 32, seed: 1 } })
    const fill = createGraphNode({ type: "addon:lama-inpaint" as never, id: "fill", x: 300, y: 0 })
    const cut = createGraphNode({ type: "addon:u2net-bgremove" as never, id: "cut", x: 300, y: 300 })
    const vrFill = createGraphNode({ type: "videoRender", id: "vr-fill", x: 600, y: 0 })
    const vrCut = createGraphNode({ type: "videoRender", id: "vr-cut", x: 600, y: 300 })
    const nodes = [img, fill, cut, vrFill, vrCut]
    const connections: Connection[] = [
        { id: "c-fill-in", fromNodeId: "img", fromPortId: "img-out-image", toNodeId: "fill", toPortId: "in" },
        { id: "c-fill-mask", fromNodeId: "img", fromPortId: "img-out-image", toNodeId: "fill", toPortId: "mask" },
        { id: "c-fill-out", fromNodeId: "fill", fromPortId: "out", toNodeId: "vr-fill", toPortId: "vr-fill-in-image" },
        { id: "c-cut-in", fromNodeId: "img", fromPortId: "img-out-image", toNodeId: "cut", toPortId: "cut-in" },
        { id: "c-cut-out", fromNodeId: "cut", fromPortId: "cut-out", toNodeId: "vr-cut", toPortId: "vr-cut-in-image" },
    ]
    return { nodes, connections }
}

describeIf(documentRoundTripAvailable(), "addon ports: a board saved before opens with its wires on and its bakes fresh", () => {
    test("each wire moves to in-image, in-mask or out-image, in the form it was saved in, and each bake hash holds", async () => {
        const board = oldBoard()
        const before = ["vr-fill", "vr-cut"].map(id => computeUpstreamGraphHash(id, board.nodes, board.connections, signingPortId))
        const doc = await roundTripDocument(board.nodes as unknown as RoundTripNode[], board.connections as never)
        const nodes = documentNodesToGraphNodes(doc.graph.nodes)
        const connections = doc.graph.connections as unknown as Connection[]
        const ends = connections.map(c => {
            const has = (id: string, port: string, side: "inputs" | "outputs") => nodes.find(n => n.id === id)![side].some(p => p.id === port || p.id === `${id}-${port}`)
            return `${c.id} ${c.fromPortId}${has(c.fromNodeId, c.fromPortId, "outputs") ? "" : " (no such port)"} -> ${c.toPortId}${has(c.toNodeId, c.toPortId, "inputs") ? "" : " (no such port)"}`
        })
        expect(ends).toEqual([
            "c-fill-in img-out-image -> in-image",
            "c-fill-mask img-out-image -> in-mask",
            "c-fill-out out-image -> vr-fill-in-image",
            "c-cut-in img-out-image -> cut-in-image",
            "c-cut-out cut-out-image -> vr-cut-in-image",
        ])
        expect(["vr-fill", "vr-cut"].map(id => computeUpstreamGraphHash(id, nodes, connections, signingPortId))).toEqual(before)
        // Liveness: signed by the ids as they stand, the move stales both.
        const asGiven = ["vr-fill", "vr-cut"].map(id => computeUpstreamGraphHash(id, nodes, connections, (_n, port) => port))
        expect(asGiven.filter((h, i) => h === before[i])).toEqual([])
    })
})
