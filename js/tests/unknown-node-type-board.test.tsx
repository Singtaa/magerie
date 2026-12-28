// A document carrying node types this build does not register (#607, #615):
// a document from a newer build, or a node that was removed. The file format
// half is pinned in document.test.tsx ("unknown node types survive
// save/reopen"). This suite pins the VISIBLE half and the runtime bridge: the
// board renders, the unknown nodes appear as inert nodes with their title,
// width and ports, layout is clean, and the nodes plus their wiring survive the
// bridge untouched.
//
// The types are made up, so no build registers them and the suite runs
// everywhere. (Ported from a suite removed in #855.)

import React from "react"
import { describe, test, expect, expectElement, mountTestHarness, elementExists, getElement, getRect, getText, auditLayout, flushAll } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { graphToDocumentGraph, documentNodesToGraphNodes, createGraphNode } from "../src/node-graph"
import type { AnyDocumentNode } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"

const UNKNOWN = ["futureFrame", "futureScript"]

/** An Image feeding an unknown framed node, and an unknown code node. Ports are
 *  stored in the document, so the unknown nodes keep theirs (the registry
 *  cannot supply any). */
function documentNodes(): AnyDocumentNode[] {
    const image = createGraphNode({ type: "image", x: 0, y: 0, id: "img" })
    return [
        { ...graphToDocumentGraph({ nodes: [image], connections: [] }).nodes[0] },
        {
            id: "ff1", type: "futureFrame", x: 420, y: 0, label: "Hero Frame",
            inputs: [{ id: "ff1-in-image", name: "Image", type: "image" }],
            outputs: [{ id: "ff1-out-image", name: "Image", type: "image" }],
            params: { frameWidth: 1280, frameHeight: 720, background: "#101010" },
            paramsVersion: 3, width: 320, height: 240,
        },
        {
            id: "fs1", type: "futureScript", x: 0, y: 360, label: "Script",
            inputs: [], outputs: [{ id: "fs1-out-out", name: "out", type: "image" }],
            params: { code: "//@output image out" },
            paramsVersion: 1, width: 360, height: 220,
        },
    ] as unknown as AnyDocumentNode[]
}

const CONNECTION = { id: "c1", fromNodeId: "img", fromPortId: "img-out-image", toNodeId: "ff1", toPortId: "ff1-in-image" }

/** Key-order-independent JSON for whole-node equality (`toEqual` is a raw
 *  `JSON.stringify` compare). `undefined` drops out, as in a saved manifest. */
function canonical(value: unknown): string {
    return JSON.stringify(value, (_k, v) => {
        if (v && typeof v === "object" && !Array.isArray(v)) {
            const out: Record<string, unknown> = {}
            for (const key of Object.keys(v as object).sort()) out[key] = (v as Record<string, unknown>)[key]
            return out
        }
        return v
    })
}

describe("a document with node types this build does not register", () => {
    test("liveness: the types really are unregistered", () => {
        const reg = getNodeRegistry()
        for (const t of UNKNOWN) expect(reg.has(t)).toBe(false)
        expect(reg.has("image")).toBe(true)
    })

    test("the board renders every node, unknown ones included, with clean layout", () => {
        const runtime = documentNodesToGraphNodes(documentNodes())
        expect(runtime.length).toBe(3)
        // The bridge keeps the document's ports for a type it cannot look up
        // (it did not, before #615: the registry returned none and the wiring
        // was written back empty on save).
        const ff = runtime.find(n => n.id === "ff1")!
        expect(ff.inputs.length).toBe(1)
        expect(ff.outputs.length).toBe(1)
        expect((ff.params as Record<string, unknown>).frameWidth).toBe(1280)

        const graph: Graph = { nodes: runtime, connections: [CONNECTION] }
        magerie.setWindowSize(1400, 900)
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        for (const id of ["img", "ff1", "fs1"]) {
            // getElement (not elementExists) so a miss dumps the live testIDs.
            expect(getElement(`node-${id}`) !== undefined).toBe(true)
        }
        // The unknown nodes carry a visible title (the Image node suppresses
        // its auto header by design, so it is not in this list).
        for (const id of ["ff1", "fs1"]) {
            expect(elementExists(`node-title-${id}`)).toBe(true)
        }
        // It keeps the document's width, and the ports the document stored are
        // on it. The generic body sizes its height to its content (a title and
        // a port row: 52 px on Mac), not to the stored 240, as for any type
        // without a size case in calculateNodeMinSize.
        // Each says so on the board, wired or not, readable and inside its node.
        for (const id of ["ff1", "fs1"]) {
            const words = `node-bodyhint-text-${id}`
            expect(getText(words)).toBe("Not available in this version. Kept as it is.")
            expectElement(words).toBeVisible()
            expectElement(words).toMeetWCAG("AA")
            expectElement(words).toBeInsideOf(`node-${id}`)
        }
        expect(elementExists("node-bodyhint-img")).toBe(false)
        const rect = getRect("node-ff1")
        expect(rect.width).toBe(320)
        expect(rect.height > 0).toBe(true)
        for (const port of ["port-ff1-ff1-in-image", "port-ff1-ff1-out-image", "port-fs1-fs1-out-out"]) {
            expectElement(port).toBeVisible()
        }
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the runtime bridge round-trips unknown nodes WHOLE, plus the wiring", () => {
        const original = documentNodes()
        const runtime = documentNodesToGraphNodes(original)
        const doc = graphToDocumentGraph({ nodes: runtime, connections: [CONNECTION] })
        expect(doc.nodes.length).toBe(3)
        // Liveness: the unknown nodes really went through the bridge.
        const ff = doc.nodes.find(n => n.id === "ff1") as unknown as Record<string, unknown>
        expect(ff.type).toBe("futureFrame")
        expect((ff.params as Record<string, unknown>).frameWidth).toBe(1280)
        // Whole-node identity for every unregistered node (H7): the document
        // is the only authority for a type this build lacks, so nothing the
        // registry-driven factory would derive (ports, size floor, params,
        // version) may differ after a load + save.
        for (const id of ["ff1", "fs1"]) {
            const before = original.find(n => n.id === id)
            const after = doc.nodes.find(n => n.id === id)
            expect(canonical(after)).toBe(canonical(before))
        }
        expect(doc.connections.length).toBe(1)
        expect(doc.connections[0].toNodeId).toBe("ff1")
    })
})
