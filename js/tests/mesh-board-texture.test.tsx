// The Mesh node's picture on the board follows its material as it is
// painted (the bug: the Mesh node on the board kept the old texture). A
// stroke repaints the Picture's layer in place, under the same texture id, so
// the id the Mesh node's output carries never moves: the board's preview has
// to redraw on the node settling again, not on the id. Driven through the
// real pipeline (usePipeline) and the real board, a Picture wired to a
// Material wired to a Mesh; the stroke is the layer cleared to a new colour
// in place plus the paintVersion bump a stroke's commit makes.

import React from "react"
import { describeIf, test, expect, afterEach, flushAll, advanceFrames, mountTestHarness, getRect, pixelAt, waitFor } from "./framework"
import { PlaybackStore, usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

// The renderers with the mesh view pass: Metal and D3D11.
const MESH_VIEW = typeof magerie !== "undefined" && (magerie.platform === "macos" || magerie.platform === "windows")

const live: { pipe: UsePipelineResult | null } = { pipe: null }

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

function Board({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    live.pipe = pipe
    React.useEffect(() => {
        pipe.setGraph(graph.nodes.map(toExec), graph.connections)
    // Once, as a document opens.
    }, [])
    return <NodeGraphTestWrapper initialGraph={graph} playbackStore={pipe.playbackStore} initialViewport={{ x: 0, y: 0, scale: 1 }} />
}

/** One pipeline pass run to its end, then the store's flush and a frame. */
async function settle(): Promise<void> {
    await live.pipe!.execute(true)
    advanceFrames(4)
    flushAll()
}

describeIf(MESH_VIEW, "the Mesh node on the board follows its material's picture", () => {
    afterEach(() => {
        live.pipe = null
        releaseAllMeshes()
    })

    test("a stroke on the Picture (same texture id, pixels changed) redraws the Mesh node's picture", async () => {
        const picture = createGraphNode({ type: "image", id: "pic", x: 0, y: 900, label: "Picture" })
        const material = createGraphNode({ type: "material", id: "mat", x: 300, y: 900, label: "Material" })
        const mesh = createGraphNode({ type: "mesh", id: "msh", x: 60, y: 60, label: "Mesh" })
        const graph: Graph = {
            nodes: [picture, material, mesh],
            connections: [
                { id: "c1", fromNodeId: "pic", fromPortId: "out-image", toNodeId: "mat", toPortId: "in-albedo" },
                { id: "c2", fromNodeId: "mat", fromPortId: "out-material", toNodeId: "msh", toPortId: "in-material" },
            ],
        }
        mountTestHarness(<Board graph={graph} />)
        flushAll()
        await settle()

        const layerId = (picture.params as { layers: Array<{ id: string }> }).layers[0].id
        const layer = live.pipe!.getNodeInstanceState<string>("pic", `paintCanvasTextureId:${layerId}`)
        expect(layer ? "the layer" : "no layer").toBe("the layer")
        const albedoBefore = live.pipe!.playbackStore.getSnapshot().nodeOutputTextures.get("msh")
        expect(albedoBefore ? "carried" : "no albedo").toBe("carried")

        const r = getRect("mesh-preview-msh")
        // Beside the middle, on the cube's lit left face.
        const at = () => pixelAt(r.x + r.width * 0.35, r.y + r.height * 0.55)
        await waitFor(() => at().r > 150 && at().g > 150, { timeout: 2000 })
        const white = at()
        expect(Math.abs(white.r - white.b)).toBeLessThan(20)

        // The stroke: the layer painted in place, then the commit's bump.
        magerie.gpu!.clearTexture(layer!, 0.5, 0.1, 0.8, 1)
        live.pipe!.updateNodeParams("pic", { paintVersion: 1 } as Record<string, unknown>)
        await settle()

        // The premise: the id the Mesh node carries is the one it had.
        expect(live.pipe!.playbackStore.getSnapshot().nodeOutputTextures.get("msh")).toBe(albedoBefore)
        await waitFor(() => at().b > at().g + 40, { timeout: 2000 })
        const purple = at()
        expect(`${purple.b > purple.g + 40 ? "purple" : JSON.stringify(purple)}`).toBe("purple")
    })

    // Playback calls no React listeners (PlaybackStore.update). The preview
    // had nothing else: a further slot kept its picture from before Play, and
    // once the pipeline released that texture the model drew grey.
    test("while the board plays, a further material slot follows its picture each tick", async () => {
        const mesh = createGraphNode({ type: "mesh", id: "msh", x: 60, y: 60, label: "Mesh" })
        const store = new PlaybackStore()
        const solid = (r: number, g: number, b: number) => magerie.gpu!.createBlankTexture(64, 64, r, g, b, 1)
        const wear = (texture: string) => {
            const slots = new Map([["msh", JSON.stringify([null, texture])]])
            store.update({ ...store.getSnapshot(), nodeMeshSlotTextures: slots })
            flushAll()
            advanceFrames(2)
        }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [mesh], connections: [] }} playbackStore={store} initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        const meshId = peekMeshForNode("msh")!
        expect(magerie.mesh!.apply(meshId, { op: "slots", set: [{ slot: 0, name: "one" }, { slot: 1, name: "two" }] })).not.toBeNull()
        expect(magerie.mesh!.apply(meshId, { op: "parts", set: [{ part: 0, slot: 1 }] })).not.toBeNull()
        const at = () => {
            const r = getRect("mesh-preview-msh")
            const p = pixelAt(r.x + r.width * 0.35, r.y + r.height * 0.55)
            return p.r > p.g + 60 && p.r > p.b + 60 ? "red" : p.b > p.r + 60 && p.b > p.g + 60 ? "blue" : p.g > p.r + 60 && p.g > p.b + 60 ? "green" : JSON.stringify(p)
        }
        const red = solid(1, 0, 0)
        wear(red)
        expect(at()).toBe("red")

        store.setPlaying(true)
        const blue = solid(0, 0, 1)
        wear(blue)
        magerie.gpu!.releaseTexture(red)
        advanceFrames(2)
        expect(at()).toBe("blue")
        const green = solid(0, 1, 0)
        wear(green)
        magerie.gpu!.releaseTexture(blue)
        advanceFrames(2)
        expect(at()).toBe("green")

        store.setPlaying(false)
        flushAll()
        advanceFrames(2)
        expect(at()).toBe("green")
        magerie.gpu!.releaseTexture(green)
    })
}, { platformGated: !MESH_VIEW })
