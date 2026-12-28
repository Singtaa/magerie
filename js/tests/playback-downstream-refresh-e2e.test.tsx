// Playback per-tick downstream refresh (#419 V2m). The user reported that during
// global Play, a Time -> Noise node animates but DOWNSTREAM filter previews freeze.
// The playback tick is setTime + invalidateTimeNodes + execute (usePipeline.play),
// which should re-key the whole transitive chain (entry versions).
// This pins that a FILTER downstream of the animating noise ALSO produces fresh
// output each tick, not just the noise.

import { skip, describe, test, expect, missing } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import type { Connection, GraphNode } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"
import type { NodeType, NodeParamsMap } from "../src/document"

function toExecutable(node: GraphNode, over?: Record<string, unknown>): ExecutableNode {
    return { ...node, type: node.type as NodeType, params: { ...(node.params ?? {}), ...over } as NodeParamsMap[NodeType] }
}
function execNode(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    if (type === "time") return toExecutable(createGraphNode({ type: "time", x: 0, y: 0, id }), { value: 0, speed: 1 })
    const def = getNodeRegistry().get(type as never)
    const inputs = def?.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })) ?? []
    const outputs = def?.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })) ?? []
    return { id, type: type as never, x: 0, y: 0, label: id, inputs, outputs, params: { ...(def?.getDefaultParams() ?? {}), ...params } } as ExecutableNode
}
function connect(f: string, fp: string, t: string, tp: string): Connection {
    return { id: `${f}:${fp}->${t}:${tp}`, fromNodeId: f, fromPortId: fp, toNodeId: t, toPortId: tp }
}
function texId(out: ReturnType<NativePipelineEngine["getNodeOutput"]>): string | null {
    return out && out.type === "image" ? out.handle.textureId : null
}
function pixDiff(a: Uint8Array, b: Uint8Array): number {
    let d = 0
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i++) d += Math.abs(a[i] - b[i])
    return d / (n / 4)
}

describe("playback: downstream filters refresh per tick (#419 V2m)", () => {
    test("Time -> Noise -> Invert: the FILTER output changes each tick, not just the noise", async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const time = execNode("time1", "time")
        const noise = execNode("noise1", "noise", { width: 32, height: 32 })
        const invert = execNode("invert1", "invert")
        engine.setGraph([time, noise, invert], [
            connect("time1", "out-value", "noise1", "in-param-offsetX"),
            connect("noise1", "out-image", "invert1", "in-image"),
        ])
        engine.setIsPlaying(true)

        // Count nodeComplete per node to see whether the filter re-executes each tick.
        const completes = new Map<string, number>()
        const unsub = engine.on("nodeComplete", (r: { nodeId: string }) => completes.set(r.nodeId, (completes.get(r.nodeId) ?? 0) + 1))

        const tickRead = async (t: number) => {
            engine.setTime(t)
            engine.invalidateTimeNodes()
            await engine.execute()
            const nr = magerie.gpu!.readbackTexture(texId(engine.getNodeOutput("noise1", "out-image")) ?? "")
            const ir = magerie.gpu!.readbackTexture(texId(engine.getNodeOutput("invert1", "out-image")) ?? "")
            return { noise: nr?.data, inv: ir?.data }
        }

        const a = await tickRead(0.1)
        const b = await tickRead(0.9)
        unsub?.()
        expect(a.noise && a.inv && b.noise && b.inv).toBeTruthy()
        if (!a.noise || !a.inv || !b.noise || !b.inv) return

        // Sanity: the NOISE animated across the two ticks.
        expect(pixDiff(a.noise, b.noise) > 4).toBe(true)
        // The PIN (#419 V2m): the downstream FILTER's output must ALSO change - it is
        // fed by the animating noise, so a frozen filter output is the reported bug.
        expect(pixDiff(a.inv, b.inv) > 4).toBe(true)
        // And it re-executed (emitted nodeComplete) on BOTH ticks, matching the noise.
        expect((completes.get("invert1") ?? 0) >= 2).toBe(true)
    })

    // The user's EXACT chain (#419 V2n item2): Time -> Noise -> Channel Shuffle ->
    // Premultiply Alpha -> (Video Render). Their play-mode log showed only two ids
    // ping-ponging; the question is whether the THIRD downstream node (Premultiply)
    // also completes + produces fresh output each tick, or is the frozen one.
    test("Time -> Noise -> Shuffle -> Premultiply: EVERY downstream node completes with a fresh id each tick", async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const nodes = [
            execNode("time1", "time"),
            execNode("noise1", "noise", { width: 32, height: 32 }),
            execNode("sh1", "channelShuffle", { outR: "r", outG: "g", outB: "b", outA: "r" }),
            execNode("pm1", "premultiplyAlpha", { mode: "premultiply" }),
        ]
        engine.setGraph(nodes, [
            connect("time1", "out-value", "noise1", "in-param-offsetX"),
            connect("noise1", "out-image", "sh1", "in-image"),
            connect("sh1", "out-image", "pm1", "in-image"),
        ])
        engine.setIsPlaying(true)

        // Per-tick: which node ids completed + their output texture ids.
        const tick = async (t: number) => {
            const completedIds = new Set<string>()
            const outIds = new Map<string, string | null>()
            const unsub = engine.on("nodeComplete", (r: { nodeId: string; fromCache: boolean }) => { if (!r.fromCache) completedIds.add(r.nodeId) })
            engine.setTime(t)
            engine.invalidateTimeNodes()
            await engine.execute()
            unsub?.()
            for (const id of ["noise1", "sh1", "pm1"]) outIds.set(id, texId(engine.getNodeOutput(id, "out-image")))
            const pm = magerie.gpu!.readbackTexture(outIds.get("pm1") ?? "")
            return { completedIds, outIds, pm: pm?.data }
        }
        const a = await tick(0.1)
        const b = await tick(0.9)
        // (Diagnosis, #419 V2n: both ticks logged completed=[time1,noise1,sh1,pm1]
        // with a FRESH output id per node per tick - noise/sh/pm all advance. So the
        // pipeline re-executes the WHOLE chain; no node is "missing". The user's
        // frozen-preview report is therefore a display-layer / presentation matter,
        // not a re-execution gap - see the ping.)

        // EVERY downstream node (incl. the last one feeding Video Render) must
        // complete on both ticks - a missing one is the frozen-preview bug.
        for (const id of ["noise1", "sh1", "pm1"]) {
            expect(a.completedIds.has(id)).toBe(true)
            expect(b.completedIds.has(id)).toBe(true)
        }
        // And the FINAL node's output changes each tick (fresh content, not frozen).
        expect(a.pm && b.pm).toBeTruthy()
        if (a.pm && b.pm) expect(pixDiff(a.pm, b.pm) > 4).toBe(true)
    })
})
