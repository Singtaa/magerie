// Frame image members, end to end (#627 / #628).
//
// #627: an ASSET-sourced member's blob must survive the save-time orphan GC
// and a reload. Annotations were never walked by the reachability
// collector, so the very save that should persist a dropped picture swept
// its bytes.
//
// #628: a NODE-sourced member must reach the Frame raster through the NATIVE
// pipeline engine. The native side already re-keys every inbound
// connection's output under the destination port; the JS executor input
// map only decoded declared ports + directive manifests, so the synthetic
// `in-image-<elementId>` phantom port never arrived. Pinned at the raster
// (readback), not via a mocked getInput.

import React, { useEffect, useRef } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, getElement, elementExists, skip, missing } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions, computeFrameMembers, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { getFrameImagePhantomConnections, type GraphNode, type FrameImageElement } from "../src/graph-model"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { usePipeline, type UsePipelineResult, type ExecutableNode } from "../src/pipeline"
import { createDocument, openDocument, hasArchive } from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"

const emptyRegistry = new CommandRegistry<{}>()
const realDelay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
async function pollUntil(check: () => boolean, timeoutMs = 10000): Promise<boolean> {
    const start = Date.now()
    while (!check()) { if (Date.now() - start > timeoutMs) return false; await realDelay(5) }
    return true
}
function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

let pipeRef: UsePipelineResult | null = null
let dispatchRef: ((a: NodeGraphAction) => void) | null = null
let liveGraphRef: (() => Graph) | null = null
function Harness({ graph: initial }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: true, debounceMs: 10 })
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const done = useRef(false)
    const graphRef = useRef(graph)
    graphRef.current = graph
    liveGraphRef = () => graphRef.current
    useEffect(() => {
        if (done.current) return
        done.current = true
        // Production doc push (useGraphPipelineSync): graph + the managed
        // phantoms for node-sourced members in one setGraph.
        const phantoms = getFrameImagePhantomConnections(initial.nodes, initial.annotations?.images ?? [])
        pipe.setGraph(initial.nodes.map(toExec), [...initial.connections, ...phantoms])
        pipeRef = pipe
        dispatchRef = (a) => handleAction(a)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider><SettingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 600 }}>
                    <NodeGraph initialGraph={graph} actionLog={actionLog} toolMode="select" onAction={(a: NodeGraphAction) => handleAction(a)}
                        playbackStore={pipe.playbackStore} getNodeInstanceState={pipe.getNodeInstanceState} setNodeInstanceState={pipe.setNodeInstanceState} />
                </View>
            </SettingsProvider></KeybindingsProvider>
        </CommandProvider>
    )
}

describeIf(hasArchive() && hasNativeFS(), "frame image members: asset GC + node-source feed (#627 / #628)", () => {
    test("#628: a node-sourced member is composited into the Frame raster by the native engine", async () => {
        const gpu = magerie.gpu
        if (!gpu?.readbackTexture) return skip(missing("gpu"))
        const src = createGraphNode({ type: "solidColor", id: "src", x: 0, y: 0, params: { color: "#ff0000", width: 64, height: 64 } })
        const frame = createGraphNode({ type: "vectorFrame", id: "vf", x: 400, y: 0, params: { width: 200, height: 200, backgroundColor: "#ffffff", pixelRatio: 1 } })
        const el: FrameImageElement = { id: "el1", frameId: "vf", x: 400, y: 0, width: 200, height: 200, source: { kind: "node", nodeId: "src" }, order: 0 }
        const graph: Graph = { nodes: [src, frame], connections: [], annotations: { strokes: [], images: [el] } }
        mountTestHarness(<Harness graph={graph} />)
        advanceFrames(3)
        const pipe = pipeRef!
        // Liveness: the source must produce before the member can be fed.
        expect(await pollUntil(() => pipe.getNodeOutput("src", "out-image")?.type === "image")).toBe(true)
        // Production pushes members in a later tick than the doc push (syncFrameMembers).
        pipe.updateNodeParams("vf", { _members: computeFrameMembers(frame, [], [], [el], []) } as Record<string, unknown>)
        const clean = await pollUntil(() => { advanceFrames(1); const st = pipe.engine.getState().nodeStates; return st.get("vf") === "clean" && st.get("src") === "clean" })
        expect(clean).toBe(true)
        expect([...pipe.engine.getState().errors.entries()].map(([k, v]) => `${k}: ${v}`).join("; ")).toBe("")
        const out = pipe.getNodeOutput("vf", "out-image")
        expect(out?.type).toBe("image")
        if (out?.type !== "image" || !out.handle.isGPU) throw new Error("vf produced no GPU image")
        const rb = gpu.readbackTexture(out.handle.textureId)!
        const i = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
        // Red member over a white frame: the centre is red, not the background.
        expect(rb.data[i]).toBeGreaterThan(200)
        expect(rb.data[i + 1]).toBeLessThan(60)
        expect(rb.data[i + 2]).toBeLessThan(60)

        // On the BOARD too (#628, second half): the member view subscribes to
        // the source node's published texture, so it paints once the store
        // flushes, with no unrelated re-render needed.
        const onBoard = await pollUntil(() => { advanceFrames(1); return elementExists("frame-image-el1") && !!pipe.playbackStore.getSnapshot().nodeOutputTextures.get("src") })
        expect(onBoard).toBe(true)
        advanceFrames(3)
        magerie.forceRender()
        const view = getElement("frame-image-el1")
        expect(view).toBeTruthy()
        const r = view!.getScreenRect()!
        const px = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
        expect(px).toBeTruthy()
        expect(px!.r).toBeGreaterThan(200)
        expect(px!.g).toBeLessThan(60)

        // The feed must SURVIVE a non-pipeline graph push (a history commit
        // re-syncs the native shadow) and keep propagating: repaint the
        // source blue after a committed move, the raster follows.
        dispatchRef!({ type: "moveNodes", nodeIds: ["vf"], dx: 1, dy: 0, interim: false })
        advanceFrames(2)
        // Production re-syncs members after a frame move (frame-local coords
        // changed); the engine-only _members param is not in the JS graph the
        // history push re-asserts, so mirror that here.
        const live = liveGraphRef!()
        const vfLive = live.nodes.find(n => n.id === "vf")!
        pipe.updateNodeParams("vf", { _members: computeFrameMembers(vfLive, [], [], live.annotations?.images ?? [el], []) } as Record<string, unknown>)
        advanceFrames(2)
        pipe.updateNodeParams("src", { color: "#0000ff" })
        const blue = await pollUntil(() => {
            advanceFrames(1)
            const o = pipe.getNodeOutput("vf", "out-image")
            if (o?.type !== "image" || !o.handle.isGPU) return false
            const rb2 = gpu.readbackTexture(o.handle.textureId)!
            const j = (Math.floor(rb2.height / 2) * rb2.width + Math.floor(rb2.width / 2)) * 4
            return rb2.data[j + 2] > 200 && rb2.data[j] < 60
        }, 6000)
        expect(blue).toBe(true)
    })

    test("#627: an asset-sourced member's blob survives gcOrphanAssets, save and reopen", () => {
        const fs = getFS()
        const dir = fs.join(fs.tempDir, `frame-asset-gc-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        fs.mkdir(dir)
        const path = fs.join(dir, "t.mage")
        const created = createDocument(path, "frame-asset-gc")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        const frame = createGraphNode({ type: "vectorFrame", id: "vf", x: 0, y: 0 })
        const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).buffer
        handle.writeAsset("import-member.png", "importedImage", bytes)
        const el: FrameImageElement = { id: "el1", frameId: "vf", x: 0, y: 0, width: 100, height: 100, source: { kind: "asset", assetRef: "assets/import-member.png" }, order: 0 }
        handle.updateGraph({ nodes: [frame as never], connections: [], annotations: { strokes: [], images: [el] } })
        // Liveness: the blob is there before the sweep.
        expect(handle.readAsset("import-member.png")).not.toBe(null)
        handle.gcOrphanAssets()
        expect(handle.readAsset("import-member.png")).not.toBe(null)
        expect(handle.save().ok).toBe(true)
        handle.close()
        const reopened = openDocument(path)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        expect(reopened.value.document.assets.some(a => a.id === "import-member.png")).toBe(true)
        expect(reopened.value.document.graph.annotations?.images?.[0]?.source).toEqual({ kind: "asset", assetRef: "assets/import-member.png" })
    })
})
