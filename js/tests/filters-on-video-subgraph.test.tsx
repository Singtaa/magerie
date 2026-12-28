// #1060 P2e: a Subgraph's image slots follow their input, as a filter's do
// (the design doc: "Today's filter Subgraphs keep working: wire them like any
// filter"). Wired from a video, its image outputs carry that video plus one
// region step from the slot it enters to the slot it leaves, and the step
// runs the inside on each frame. A filter after it extends the same step.
// Another wrapper of the same inside, on an image, keeps its picture while
// the fed one runs. One whose inside moves sits out the Play tick, as a fed
// filter does: its region runs on each frame. On the board a fed Subgraph
// carries Render.

import React from "react"
import { describe, test, expect, mountTestHarness, skip, missing, flushAll, advanceFrames, expectElement, auditLayout, elementExists, rightClick } from "./framework"
import { FED_W as W, FED_H as H, solidFrame, execNode, wire, proxyNode, redVideo, newEngine, videoOut, pixelOf } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { isGPUAvailable, toExecutableNodes } from "../src/pipeline"
import type { ExecutableNode, NativePipelineEngine } from "../src/pipeline"
import { followsInput, wireRules } from "../src/nodes"
import { ContextMenuProvider } from "../src/components"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph"
import { videoFedNodeIds, resolvedPortType, portTakesType, portTakerOf } from "../src/graph-model"
import { decodeRegionRef } from "../src/video"
import type { VideoCompositionDesc } from "../src/video"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const stepsOf = (d: VideoCompositionDesc) => (d.filters ?? []).map(f => decodeRegionRef(f.ref))

/** An Invert grouped into a Subgraph, as Convert to Subgraph makes it from
 *  Noise > Invert > Invert "after": an image slot in, an image slot out.
 *  `moving`: a Time node goes in with it, so the inside moves. */
function invertSubgraph(moving = false): { wrapper: GraphNode; after: GraphNode; inPort: string; outPort: string } {
    const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 0, params: { width: W, height: H, seed: 3 } })
    const inner = createGraphNode({ type: "invert", id: "inner", x: 300, y: 0 })
    const after = createGraphNode({ type: "invert", id: "after", x: 600, y: 0, params: { channels: "r" } })
    const clock = createGraphNode({ type: "time", id: "clock", x: 300, y: 200 })
    const flat: Graph = {
        nodes: [noise, inner, after, ...(moving ? [clock] : [])],
        connections: [
            { id: "f1", fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "inner", toPortId: portOf(inner, "in-image", false) },
            { id: "f2", fromNodeId: "inner", fromPortId: portOf(inner, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ],
    }
    const grouped = convertSelectionToSubgraph(flat, new Set(moving ? ["inner", "clock"] : ["inner"]))
    if (!grouped) throw new Error("group")
    const wrapper = grouped.graph.nodes.find(n => n.id === grouped.wrapperId)!
    const inPort = wrapper.inputs.find(p => p.type === "image")?.id
    const outPort = wrapper.outputs.find(p => p.type === "image")?.id
    if (!inPort || !outPort) throw new Error(`the wrapper's slots: ${JSON.stringify([wrapper.inputs, wrapper.outputs])}`)
    return { wrapper, after, inPort, outPort }
}

const short = (nodeId: string, portId: string) => portId.slice(nodeId.length + 1)

/** Proxy > Subgraph(Invert) > Invert(r) on a real engine, the inside linked
 *  through the child-graph shadow as production links it. */
async function fedBoard(): Promise<{ engine: NativePipelineEngine; sg: string; inPort: string; outPort: string }> {
    const { wrapper, after, inPort, outPort } = invertSubgraph()
    installChildGraphSyncProvider()
    const engine = newEngine(
        [proxyNode(await redVideo()), ...toExecutableNodes([wrapper, after])],
        [
            wire("c1", "proxy", "out-video", wrapper.id, short(wrapper.id, inPort)),
            { id: "c2", fromNodeId: wrapper.id, fromPortId: outPort, toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ])
    return { engine, sg: wrapper.id, inPort, outPort }
}

function regionRunner(engine: NativePipelineEngine, frame: string, owned: string[]) {
    return (desc: VideoCompositionDesc): [number, number, number, number] => {
        const steps = stepsOf(desc)
        expect(steps.length).toBe(1)
        const step = steps[0]!
        const out = engine.runRegion(step.g, step.in.map(([nodeId, portId]) => ({ nodeId, portId, textureId: frame, width: W, height: H })),
            step.out[0], step.out[1], W, H, 0)
        if (!out) throw new Error("runRegion gave nothing")
        owned.push(out)
        return pixelOf(out)
    }
}

describe("Filters on video: a Subgraph follows its input", () => {
    test("the Subgraph type follows; fed a video, its image output carries one", () => {
        expect(followsInput("subgraph")).toBe(true)
        const { wrapper, after, inPort, outPort } = invertSubgraph()
        const src = createGraphNode({ type: "videoRender", id: "src", x: 0, y: 0 })
        const nodes = [src, wrapper, after]
        const wires = [
            { fromNodeId: "src", fromPortId: portOf(src, "out-video", true), toNodeId: wrapper.id, toPortId: inPort },
            { fromNodeId: wrapper.id, fromPortId: outPort, toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ]
        expect(portTakesType("video", "image", portTakerOf(wireRules, wrapper.type))).toBe(true)
        const fed = videoFedNodeIds(nodes, wires, followsInput)
        expect([...fed].sort()).toEqual(["after", wrapper.id].sort())
        expect(resolvedPortType(wrapper, outPort, true, fed)).toBe("video")
    })

    test("wired from a video, a Subgraph gives a video, and its region runs the inside on a frame", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { engine, sg, inPort, outPort } = await fedBoard()
        const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
        const owned: string[] = []
        try {
            await engine.execute()
            const video = videoOut(engine, sg, outPort)
            const step = stepsOf(video)[0]
            expect(JSON.stringify(step?.in)).toBe(JSON.stringify([[sg, short(sg, inPort)]]))
            expect(JSON.stringify(step?.out)).toBe(JSON.stringify([sg, short(sg, outPort)]))
            const run = regionRunner(engine, frame, owned)
            // Red through the Invert inside.
            expect(run(video).slice(0, 3).join(",")).toBe("55,255,255")
            // The board keeps its video, and a pass with nothing changed runs nothing.
            expect(videoOut(engine, sg, outPort).filters?.length).toBe(1)
            let reran = 0
            const off = engine.on("nodeComplete", (r: { fromCache?: boolean }) => { if (!r.fromCache) reran++ })
            // Same params: dirty, same key, so every node answers from its cache.
            engine.updateNodeParams("proxy", {})
            await engine.execute()
            off()
            expect(reran).toBe(0)
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            magerie.gpu!.releaseTexture(frame)
            engine.dispose()
        }
    })

    test("a filter after it extends the one region: Subgraph(Invert) into Invert(r)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { engine, sg, inPort } = await fedBoard()
        const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
        const owned: string[] = []
        try {
            await engine.execute()
            const video = videoOut(engine, "after", "out-image")
            const step = stepsOf(video)[0]
            expect(JSON.stringify(step?.in)).toBe(JSON.stringify([[sg, short(sg, inPort)]]))
            expect(JSON.stringify(step?.out)).toBe(JSON.stringify(["after", "out-image"]))
            expect(regionRunner(engine, frame, owned)(video).slice(0, 3).join(",")).toBe("200,255,255")
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            magerie.gpu!.releaseTexture(frame)
            engine.dispose()
        }
    })

    test("an instance of the same inside on an image keeps its picture while the fed one runs", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { wrapper, inPort, outPort } = invertSubgraph()
        const instance = createGraphNode({ type: "subgraph", id: "inst", x: 0, y: 300, label: wrapper.label, params: wrapper.params ? { ...wrapper.params } : undefined })
        instance.instanceOf = wrapper.id
        const instIn = instance.inputs.find(p => p.type === "image")!.id
        const instOut = instance.outputs.find(p => p.type === "image")!.id
        installChildGraphSyncProvider()
        const engine = newEngine(
            [proxyNode(await redVideo()), execNode("solid", "solidColor", { color: "#00c800", width: W, height: H }), ...toExecutableNodes([wrapper, instance])],
            [
                wire("c1", "proxy", "out-video", wrapper.id, short(wrapper.id, inPort)),
                wire("c2", "solid", "out-image", "inst", short("inst", instIn)),
            ])
        const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
        const owned: string[] = []
        const picture = (): string => {
            const out = engine.getNodeOutput("inst", instOut)
            return out?.type === "image" && out.handle.isGPU ? pixelOf(out.handle.textureId).slice(0, 3).join(",") : `no picture (${out?.type ?? "missing"})`
        }
        try {
            await engine.execute()
            // Liveness: the instance runs the inside on its image.
            const before = picture()
            expect(before).toBe("255,55,255")
            expect(regionRunner(engine, frame, owned)(videoOut(engine, wrapper.id, outPort)).slice(0, 3).join(",")).toBe("55,255,255")
            expect(picture()).toBe(before)
            await engine.execute()
            expect(picture()).toBe(before)
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            magerie.gpu!.releaseTexture(frame)
            engine.dispose()
        }
    })
})

describe("Filters on video: a fed Subgraph and the Play tick", () => {
    test("one whose inside moves sits out the tick fed a video; on an image it re-runs", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { wrapper, inPort } = invertSubgraph(true)
        installChildGraphSyncProvider()
        const rerunsOnTick = async (src: ExecutableNode, fromPort: string): Promise<number> => {
            const engine = newEngine([src, ...toExecutableNodes([wrapper])], [wire("c1", src.id, fromPort, wrapper.id, short(wrapper.id, inPort))])
            try {
                await engine.execute()
                let reran = 0
                const off = engine.on("nodeComplete", (r: { nodeId: string; fromCache?: boolean }) => { if (r.nodeId === wrapper.id && !r.fromCache) reran++ })
                engine.invalidateTimeNodes()
                await engine.execute()
                off()
                return reran
            } finally {
                engine.dispose()
            }
        }
        // Liveness: on an image, the moving inside re-runs its wrapper on a tick.
        expect(await rerunsOnTick(execNode("solid", "solidColor", { color: "#00c800", width: W, height: H }), "out-image")).toBe(1)
        expect(await rerunsOnTick(proxyNode(await redVideo()), "out-video")).toBe(0)
    })
})

describe("Filters on video: Render on a Subgraph", () => {
    test("a Subgraph fed a video carries no Render on its face; its menu offers it", () => {
        const { wrapper, inPort } = invertSubgraph()
        const src = createGraphNode({ type: "videoRender", id: "src", x: 40, y: 60 })
        const graph: Graph = {
            nodes: [src, { ...wrapper, x: 340, y: 60 }],
            connections: [{ id: "c1", fromNodeId: "src", fromPortId: portOf(src, "out-video", true), toNodeId: wrapper.id, toPortId: inPort }],
        }
        let opened: string[] = []
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={graph}
                    onOpenContextMenu={(items) => { opened = items.map(item => "label" in item ? item.label : "") }} />
            </ContextMenuProvider>,
        )
        flushAll()
        advanceFrames(2)
        expectElement(`node-${wrapper.id}`).toBeVisible()
        expect(elementExists(`fed-render-button-${wrapper.id}`)).toBe(false)
        const errors = auditLayout(`node-${wrapper.id}`).filter(i => i.severity === "error")
        expect(errors.map(e => e.message)).toEqual([])
        expect(rightClick(`node-${wrapper.id}`)).toBe(true)
        flushAll()
        expect(opened).toContain("Render")
    })
})
