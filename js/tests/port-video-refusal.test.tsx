// A node that does not follow a video says so when a stored wire feeds it one
// (port review B4b). New wires are refused at connect; an old board's wire
// stays (wire types are checked on connect, not on load). The pipeline's own
// video-fed check names the node and says what it takes, instead of a blank
// with no reason. A follower never gets it, and the message clears when the
// wire is removed or a picture replaces it.

import React, { useRef } from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, expectElement, settle } from "./framework"
import { execNode, wire, newEngine } from "./test-helpers"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers/documentRoundTrip"
import type { RoundTripNode } from "./test-helpers/documentRoundTrip"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { documentNodesToGraphNodes } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { ExecutableNode, UsePipelineResult } from "../src/pipeline"

const takesAPicture = (name: string) => `${name} takes a picture, not a video. Wire an image into it.`

/** A video with no file behind it: Image to Video, not rendered. */
const source = () => execNode("v", "videoRender", {})

describeIf(isGPUAvailable(), "a non-follower fed a video by an old wire (port review B4b)", () => {
    test("Color Palette, Image, Scatter and Circular Splatter each say so, by name", async () => {
        for (const [type, name] of [["colorPalette", "Color Palette"], ["image", "Image"], ["scatter", "Scatter"], ["splatterCircular", "Circular Splatter"]]) {
            const engine = newEngine([source(), execNode("n", type, {})], [wire("c1", "v", "out-video", "n", "in-image")])
            try {
                await engine.execute()
                expect(`${type}: ${engine.getState().errors.get("n") ?? "no error"}`).toBe(`${type}: ${takesAPicture(name)}`)
            } finally {
                engine.dispose()
            }
        }
    })

    test("a follower fed the same video carries it, with no message", async () => {
        const engine = newEngine([source(), execNode("n", "invert", {})], [wire("c1", "v", "out-video", "n", "in-image")])
        try {
            await engine.execute()
            expect(engine.getState().errors.get("n") ?? "no error").toBe("no error")
            // Liveness: the video reached it (a pending one: no tracks yet).
            expect(engine.getNodeOutput("n", "out-image")?.type).toBe("video")
        } finally {
            engine.dispose()
        }
    })

    test("the message clears when a picture replaces the video, and when the wire goes", async () => {
        const nodes: ExecutableNode[] = [source(), execNode("s", "solidColor", {}), execNode("n", "colorPalette", {})]
        const engine = newEngine(nodes, [wire("c1", "v", "out-video", "n", "in-image")])
        try {
            await engine.execute()
            expect(engine.getState().errors.get("n") ?? "no error").toBe(takesAPicture("Color Palette"))
            engine.setGraph(nodes, [wire("c2", "s", "out-image", "n", "in-image")])
            await engine.execute()
            // The board's pass parks the palette until its downsample lands (#1307).
            await settle("the picture's palette lands", () => engine.getState().executingNodes.size === 0, { pump: "frames", budgetMs: 10000 })
            expect(engine.getState().errors.get("n") ?? "no error").toBe("no error")
            expect(engine.getNodeOutput("n", "out-image")?.type).toBe("image")
            engine.setGraph(nodes, [wire("c1", "v", "out-video", "n", "in-image")])
            await engine.execute()
            expect(engine.getState().errors.get("n") ?? "no error").toBe(takesAPicture("Color Palette"))
            engine.setGraph(nodes, [])
            await engine.execute()
            expect(engine.getState().errors.get("n") ?? "no error").toBe("no error")
        } finally {
            engine.dispose()
        }
    })
})

const h: { pipe: UsePipelineResult | null } = { pipe: null }

function Harness({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    h.pipe = pipe
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} nodeErrors={pipe.nodeErrors} />
        </ContextMenuProvider>
    )
}

describeIf(isGPUAvailable() && documentRoundTripAvailable(), "an old board with a video into Color Palette (port review B4b)", () => {
    test("opens with its wire, shows the message on that node, and nothing else on the board changes", async () => {
        // Image to Video feeds Color Palette (the old wire) and an Invert.
        const saved: RoundTripNode[] = [
            { id: "v", type: "videoRender", params: {}, x: 40, y: 60 },
            { id: "pal", type: "colorPalette", params: {}, x: 360, y: 60 },
            { id: "inv", type: "invert", params: {}, x: 360, y: 520 },
        ]
        const wires = [
            { id: "c1", fromNodeId: "v", fromPortId: "v-out-video", toNodeId: "pal", toPortId: "pal-in-image" },
            { id: "c2", fromNodeId: "v", fromPortId: "v-out-video", toNodeId: "inv", toPortId: "inv-in-image" },
        ]
        const doc = await roundTripDocument(saved, wires as never)
        const graph: Graph = { nodes: documentNodesToGraphNodes(doc.graph.nodes), connections: doc.graph.connections as never }
        expect(graph.connections.map(c => c.id).sort()).toEqual(["c1", "c2"])
        mountTestHarness(<Harness graph={graph} />)
        flushAll()
        await h.pipe!.execute()
        for (let i = 0; i < 3; i++) { flushAll(); advanceFrames(1); await Promise.resolve() }
        expect(h.pipe!.nodeErrors.get("pal") ?? "no error").toBe(takesAPicture("Color Palette"))
        expectElement("node-error-pal").toBeVisible()
        // The rest of the board: no other message, the Invert still carries the video.
        expect([...h.pipe!.nodeErrors.keys()]).toEqual(["pal"])
        expect(elementExists("node-error-inv")).toBe(false)
        expect(elementExists("node-error-v")).toBe(false)
        expect(h.pipe!.getNodeOutput("inv", "out-image")?.type).toBe("video")
    })
})
