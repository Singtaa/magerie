// Record Mode determinism sweep, node executors: a replay re-runs every node
// from the take's params, in a process that did other things first, at
// another time of day. Each registered node type runs twice, from defaults,
// its image inputs fed a fixed Noise: once fresh, once after the process drew
// random numbers and ids, on a board clock a day later. Every output port
// must answer the same, image pixels included. Webpage and Terminal are the
// accepted exceptions.

import { describeIf, test, expect, afterEach, readTexture } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import type { ImageHandle, NodeOutput } from "../src/pipeline/types"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import type { Connection, GraphNode } from "../src/node-graph/types"
import { generateGuid } from "../src/graph-model"
import { generateStrokeId } from "../src/brush"
import { setBoardClock } from "../src/determinism"

const ACCEPTED = new Set(["webpage", "terminal"])

function fnv(data: Uint8Array): string {
    let h = 0x811c9dc5
    for (let i = 0; i < data.length; i++) {
        h ^= data[i]
        h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(16)
}

// The pixels behind each image fingerprint of the type in hand (#1132), so a
// drift can say which pixels moved and how. Cleared per type and after each
// test: nothing stays resident for the rest of the shard.
const pixelsByPrint = new Map<string, { w: number; h: number; data: Uint8Array }>()

function imageOf(handle: ImageHandle | undefined): string {
    if (!handle) return "none"
    if (handle.isGPU) {
        // Hashed natively: in JS this loop was 77 s of the sweep's 84 (300 images, 1.3 GB).
        const d = magerie._textureDigestForTests(handle.textureId)
        if (!d) throw new Error(`no texture ${handle.textureId}`)
        const print = `${d.width}x${d.height}:${d.digest}`
        if (!pixelsByPrint.has(print) && pixelsByPrint.size < 64) {
            const px = readTexture(handle.textureId)
            pixelsByPrint.set(print, { w: px.width, h: px.height, data: new Uint8Array(px.data) })
        }
        return print
    }
    return `${handle.width}x${handle.height}:${fnv(handle.data as Uint8Array)}`
}

/** How two reads of one port differ, pixel by pixel. Never throws: it only
 *  explains a drift the test already reports. */
function diffSummary(a: string | undefined, b: string | undefined): string {
    try {
        return diffSummaryOf(a, b)
    } catch (e) {
        return `diff failed: ${String(e)}`
    }
}

function diffSummaryOf(a: string | undefined, b: string | undefined): string {
    const ka = a?.replace(/^image /, ""), kb = b?.replace(/^image /, "")
    const pa = ka ? pixelsByPrint.get(ka) : undefined, pb = kb ? pixelsByPrint.get(kb) : undefined
    if (!pa || !pb || pa.w !== pb.w || pa.h !== pb.h) return "no pixels kept"
    let n = 0, x0 = pa.w, y0 = pa.h, x1 = -1, y1 = -1
    const maxD = [0, 0, 0, 0], sumD = [0, 0, 0, 0], byA: Record<string, number> = {}
    const samples: string[] = []
    for (let i = 0; i < pa.data.length; i += 4) {
        let differ = false
        for (let k = 0; k < 4; k++) if (pa.data[i + k] !== pb.data[i + k]) differ = true
        if (!differ) continue
        n++
        const px = (i / 4) % pa.w, py = Math.floor(i / 4 / pa.w)
        x0 = Math.min(x0, px)
        y0 = Math.min(y0, py)
        x1 = Math.max(x1, px)
        y1 = Math.max(y1, py)
        for (let k = 0; k < 4; k++) {
            const d = Math.abs(pa.data[i + k] - pb.data[i + k])
            maxD[k] = Math.max(maxD[k], d)
            sumD[k] += d
        }
        const ab = pa.data[i + 3] === 0 ? "a0" : pa.data[i + 3] === 255 ? "a255" : "afrac"
        byA[ab] = (byA[ab] ?? 0) + 1
        if (samples.length < 12 && (n % 97 === 1 || samples.length < 4)) {
            samples.push(`(${px},${py}) ${[...pa.data.subarray(i, i + 4)].join(",")} -> ${[...pb.data.subarray(i, i + 4)].join(",")}`)
        }
    }
    if (n === 0) return "same bytes"
    const mean = sumD.map((v) => (v / n).toFixed(2))
    return `${n} px differ, bbox (${x0},${y0})-(${x1},${y1}), max |d| rgba ${maxD.join("/")}, mean ${mean.join("/")}, by first alpha ${JSON.stringify(byA)}; samples ${samples.join("; ")}`
}

/** A texture id or a mesh snapshot id names a slot in this process, not
 *  content (a mesh's same-ops-same-bytes is mesh-engine.test's). */
const scrubIds = (json: string) => json.replace(/tex_?\d+/g, "tex").replace(/mesh_\d+/g, "mesh")

function fingerprint(output: NodeOutput): string {
    switch (output.type) {
        case "image": return `image ${imageOf(output.handle)}`
        case "material": {
            const { type: _t, ...maps } = output
            return `material ${Object.keys(maps).sort().map((k) => `${k}=${imageOf((maps as Record<string, ImageHandle>)[k])}`).join(" ")}`
        }
        case "renderer2d": return `renderer2d ${scrubIds(JSON.stringify(output.metadata ?? null))}`
        // An effect's revision counts the edits this process made to it (a
        // new picture on a Texture input is one), so it is a slot like a
        // texture id: the effect and its pictures' pixels are the content.
        case "effect": return `effect ${output.handle} textures ${(output.textures ?? []).map((h) => (h ? imageOf(h) : "-")).join(" ")}`
        default: return `${output.type} ${scrubIds(JSON.stringify(output))}`
    }
}

/** The node, a fixed Noise into each of its image inputs. */
function graphFor(type: string): { nodes: GraphNode[]; connections: Connection[] } {
    const node = createGraphNode({ type, x: 400, y: 0, id: "subject" })
    const nodes: GraphNode[] = [node]
    const connections: Connection[] = []
    const imageInputs = node.inputs.filter((p) => p.type === "image")
    if (imageInputs.length > 0) {
        const noise = createGraphNode({ type: "noise", x: 0, y: 0, id: "feed", params: { seed: 3 } })
        nodes.push(noise)
        for (const p of imageInputs) {
            connections.push({ id: `w-${p.id}`, fromNodeId: "feed", fromPortId: noise.outputs[0].id, toNodeId: "subject", toPortId: p.id })
        }
    }
    return { nodes, connections }
}

async function run(graph: ReturnType<typeof graphFor>, clockMs: number): Promise<Record<string, string>> {
    setBoardClock(() => clockMs)
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    const out: Record<string, string> = {}
    try {
        engine.on("nodeComplete", (r: { nodeId: string; outputs: { portId: string; output: NodeOutput }[] }) => {
            // The Noise feed's own output too: a drift then says whether the
            // input moved or the node did.
            if (r.nodeId === "feed") { for (const o of r.outputs) out[`(feed) ${o.portId}`] = fingerprint(o.output); return }
            if (r.nodeId !== "subject") return
            for (const o of r.outputs) out[o.portId] = fingerprint(o.output)
        })
        engine.setGraph(graph.nodes as never, graph.connections)
        await engine.execute()
        out["(state)"] = String(engine.getState().nodeStates.get("subject"))
    } catch (e) {
        out["(threw)"] = String((e as Error)?.message ?? e)
    } finally {
        engine.dispose()
        setBoardClock(null)
    }
    return out
}

/** A window that worked a while: random numbers, ids and strokes drawn. */
function processHistory(): void {
    for (let i = 0; i < 37; i++) {
        Math.random()
        generateGuid()
        generateStrokeId()
    }
}

describeIf(isGPUAvailable(), "Record Mode determinism sweep: node executors", () => {
    afterEach(() => pixelsByPrint.clear())

    test("every node type answers the same from the same params, whatever the process did and whenever it runs", async () => {
        const types = getNodeRegistry().getTypes().map(String).filter((t) => !ACCEPTED.has(t) && !t.startsWith("addon:")).sort()
        // Liveness: the registry is the app's.
        expect(types.length).toBeGreaterThan(100)
        const drift: string[] = []
        let ran = 0
        for (const type of types) {
            // The take holds the node: one graph, ids and all, for both runs.
            const graph = graphFor(type)
            pixelsByPrint.clear()
            const first = await run(graph, 1_800_000_000_000)
            processHistory()
            const second = await run(graph, 1_800_086_400_000)
            if (Object.keys(first).length > 1) ran++
            for (const port of new Set([...Object.keys(first), ...Object.keys(second)])) {
                if (first[port] !== second[port]) {
                    drift.push(`${type}.${port}: ${first[port] ?? "absent"} then ${second[port] ?? "absent"}`)
                    console.log(`[executors] drift diff ${type}.${port}: ${diffSummary(first[port], second[port])}`)
                }
            }
        }
        // Liveness: most types produced outputs.
        console.log(`[executors] ${types.length} types, ${ran} with outputs, ${drift.length} drifting ports`)
        for (const d of drift) console.log(`[executors] drift ${d}`)
        expect(ran).toBeGreaterThan(80)
        expect(drift).toEqual([])
    })

    test("scatter answers the same five times in a row, its feed beside it", async () => {
        // On Windows scatter's out-image went 8609fb7d then 6d2c1ebc in three
        // fulls, its out-id the same, late in a long shard; never alone so
        // far. Five runs in one test let any filtered set that carries this
        // file catch it the first time it recurs, with the feed's hash beside.
        const graph = graphFor("scatter")
        const runs: Record<string, string>[] = []
        for (let i = 0; i < 5; i++) {
            if (i > 0) processHistory()
            runs.push(await run(graph, 1_800_000_000_000 + i * 86_400_000))
        }
        // Liveness: scatter ran, fed.
        expect(runs[0]["out-image"]?.startsWith("image ")).toBe(true)
        expect(runs[0]["(feed) out-image"]?.startsWith("image ")).toBe(true)
        const differ = runs.map((r, i) => ({ i, r })).filter(({ r }) => JSON.stringify(r) !== JSON.stringify(runs[0]))
        if (differ.length > 0) for (const [i, r] of runs.entries()) console.log(`[executors] scatter run ${i + 1}: ${JSON.stringify(r)}${i > 0 ? ` diff ${diffSummary(runs[0]["out-image"], r["out-image"])}` : ""}`)
        expect(differ.map(({ i }) => i + 1)).toEqual([])
    })
})
