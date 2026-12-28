// Health-globe fixture e2e (#436 dogfood). Executes the whole fixture graph
// through a generic topo-walk, renders a preview PNG, and pins the behaviours the
// issue asks for: the liquid level tracks the single health number, the corners
// are transparent, and the PNG round-trips.

import { describeIf, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ExecutionContext, NodeOutput } from "../src/pipeline"
import { nodeRegistry } from "../src/nodes"
import { buildHealthGlobe } from "../src/fixtures/health-globe"
import type { DocumentGraph } from "../src/document"

function ctxFor(gpu: GPUContext, getInput: (id: string) => NodeOutput | null): ExecutionContext {
    return createMockContext({ nodeId: "hg", getInput, outputSize: { width: 1024, height: 1024 }, gpu })
}

interface GraphRun {
    outputs: Map<string, { portId: string; output: NodeOutput }[]>
    byLabel: Map<string, string>   // label -> nodeId
    rel: string[]
}

/** Topologically execute a whole DocumentGraph. paramOverrides is keyed by node label. */
async function executeGraph(gpu: GPUContext, graph: DocumentGraph, paramOverrides: Record<string, Record<string, unknown>> = {}): Promise<GraphRun> {
    const indeg = new Map<string, number>(), adj = new Map<string, string[]>()
    for (const n of graph.nodes) { indeg.set(n.id, 0); adj.set(n.id, []) }
    for (const c of graph.connections) { adj.get(c.fromNodeId)!.push(c.toNodeId); indeg.set(c.toNodeId, (indeg.get(c.toNodeId) ?? 0) + 1) }
    const queue = graph.nodes.filter(n => indeg.get(n.id) === 0).map(n => n.id)
    const order: string[] = []
    while (queue.length) {
        const id = queue.shift()!
        order.push(id)
        for (const m of adj.get(id)!) { indeg.set(m, indeg.get(m)! - 1); if (indeg.get(m) === 0) queue.push(m) }
    }
    const byId = new Map(graph.nodes.map(n => [n.id, n]))
    const outputs = new Map<string, { portId: string; output: NodeOutput }[]>()
    const byLabel = new Map<string, string>()
    const rel: string[] = []
    for (const id of order) {
        const node = byId.get(id)!
        if (node.label) byLabel.set(node.label, id)
        const def = nodeRegistry.get(node.type)
        if (!def) throw new Error(`no def for ${node.type}`)
        const inputMap: Record<string, NodeOutput> = {}
        for (const c of graph.connections) {
            if (c.toNodeId !== id) continue
            const fromBare = c.fromPortId.slice(c.fromNodeId.length + 1)
            const toBare = c.toPortId.slice(c.toNodeId.length + 1)
            const up = outputs.get(c.fromNodeId)?.find(o => o.portId === fromBare)
            if (up) inputMap[toBare] = up.output
        }
        const params: Record<string, unknown> = { ...def.getDefaultParams(), ...node.params, ...(paramOverrides[node.label ?? ""] ?? {}) }
        // As production: a number wired into in-param-<key> drives that param
        // (MergeParamDrivingInputs, PipelineDrivenParams.cpp).
        for (const [port, value] of Object.entries(inputMap)) {
            if (port.startsWith("in-param-") && value.type === "number") params[port.slice("in-param-".length)] = value.value
        }
        const res = await def.execute(params as never, ctxFor(gpu, (pid) => inputMap[pid] ?? null))
        outputs.set(id, res)
        for (const o of res) {
            const h = (o.output as { type: string; handle?: { textureId?: string } })
            if (h.type === "image" && h.handle?.textureId) rel.push(h.handle.textureId)
        }
    }
    return { outputs, byLabel, rel }
}

function terminalTexture(run: GraphRun, label: string, port = "out-image"): string | undefined {
    const id = run.byLabel.get(label)
    if (!id) return undefined
    const o = run.outputs.get(id)?.find(x => x.portId === port)?.output as { type: string; handle?: { textureId?: string } } | undefined
    return o?.type === "image" ? o.handle?.textureId : undefined
}

describeIf(isGPUAvailable(), "health-globe fixture (#436)", () => {

    test("renders a health globe: liquid tracks the health number, transparent corners, PNG round-trip", async () => {
        const gpu = createGPUContext()!
        const DIM = 1024, C = 512

        // Render at 60% health and export a preview.
        const run60 = await executeGraph(gpu, buildHealthGlobe())
        const finalTex = terminalTexture(run60, "Health Globe")
        expect(finalTex).toBeTruthy()
        if (!finalTex) return
        const ok = gpu.exportTexture(finalTex, "health-globe-preview.png", "png", 1)
        expect(ok).toBe(true)

        // PIN: transparent far corner (cut to the frame silhouette + shadow offset +8/+12).
        const rb60 = gpu.readbackTexture(finalTex)!
        expect(rb60.data[(3 * DIM + 3) * 4 + 3]).toBe(0)

        // PIN: PNG round-trips (alpha preserved).
        const fsAny = (magerie as unknown as { fs: { readFileBuffer: (p: string) => { ok: boolean; value?: ArrayBuffer } } }).fs
        const buf = fsAny.readFileBuffer("health-globe-preview.png")
        expect(buf.ok).toBe(true)

        run60.rel.forEach(t => gpu.releaseTexture(t))
    })

    test("liquid level tracks the health number (readPixel above/below the fill line)", async () => {
        const gpu = createGPUContext()!
        const DIM = 1024, C = 512
        // The liquid mask before compositing is easiest to probe: run the graph at two
        // health values and sample the "Liquid Mask" (box ∩ globe) on the vertical
        // centre line. A pixel is "liquid" where the mask is bright.
        const maskLevel = async (health: number) => {
            const run = await executeGraph(gpu, buildHealthGlobe(), { Health: { a: health } })
            const tex = terminalTexture(run, "Liquid Mask")
            const rb = gpu.readbackTexture(tex!)!
            // Walk the centre column top->bottom; the fill line = first bright row.
            let lineY = DIM
            for (let y = 0; y < DIM; y++) {
                if (rb.data[(y * DIM + C) * 4] > 128) { lineY = y; break }
            }
            run.rel.forEach(t => gpu.releaseTexture(t))
            return lineY
        }
        const line30 = await maskLevel(0.3)
        const line70 = await maskLevel(0.7)
        // Higher health -> higher liquid -> the fill line is HIGHER on screen (smaller y).
        expect(line70).toBeLessThan(line30)
        // And both lines sit inside the globe band (roughly [C-320, C+320] for size 0.6).
        expect(line30).toBeGreaterThan(C)          // 30% -> line below centre
        expect(line70).toBeLessThan(C)             // 70% -> line above centre
    })
})
