// Runs the paint-brush-textures graph and writes each Export node's image to
// its filePath under assets/mine/, as the board's Export buttons would. The
// PNGs get promoted into assets/brush-shapes and assets/brush-grains (sync
// points: bundledBrushAssets.ts).
//
// A tiny topological executor over each definition's `execute()`, not
// NativePipelineEngine: the native scheduler's completion events ride the app
// frame loop, which the headless boot never ticks, so `engine.execute()`
// would wait forever. The executors are synchronous GPU dispatches.

import { createGPUContext, type ExecutionContext, type NodeOutput, type PortOutput } from "../pipeline"
import type { Connection } from "../graph-model"
import { toLocalPortId } from "../graph-model"
import type { AnyDocumentNode } from "../document"
import { getNodeRegistry } from "../nodes"
import { buildPaintBrushTextures } from "./paint-brush-textures"

declare const magerie: {
    gpu?: {
        exportTexture?: (textureId: string, path: string, format: string, quality: number) => boolean
    }
    exitApp(code: number): void
}

const OUTPUT_SIZE = 1024

export function bakePaintBrushTextures(): void {
    // Populators run at bundle-eval time, too early for an async bake:
    // App::LoadScript RESETS the JS runtime when the bundle exports no
    // `bootstrap`. Start from a bootstrap, when the app loop is alive.
    ;(globalThis as unknown as Record<string, unknown>).bootstrap = () => { tryRun() }

    const started = Date.now()
    const tryRun = (): void => {
        if (!magerie.gpu?.exportTexture) {
            if (Date.now() - started > 10000) {
                console.error("[bake-paint-brush-textures] GPU bindings not available (headless boot without renderer?)")
                magerie.exitApp(1)
                return
            }
            setTimeout(tryRun, 50)
            return
        }
        // Promise continuations drain in the host's timer pass
        // (JSRuntime::ProcessTimers -> ExecutePendingJobs), which the headless
        // boot only runs while a timer is pending, so keep one alive.
        const pump = setInterval(() => {}, 5)
        void run().then(
            () => { clearInterval(pump); magerie.exitApp(0) },
            (err) => {
                clearInterval(pump)
                console.error(`[bake-paint-brush-textures] failed: ${err instanceof Error ? err.message : String(err)}`)
                magerie.exitApp(1)
            },
        )
    }
    tryRun()
}

function topoOrder(nodes: AnyDocumentNode[], connections: Connection[]): AnyDocumentNode[] {
    const done = new Set<string>()
    const order: AnyDocumentNode[] = []
    const pending = nodes.slice()
    while (pending.length > 0) {
        const ready = pending.filter(n =>
            connections.every(c => c.toNodeId !== n.id || done.has(c.fromNodeId)))
        if (ready.length === 0) throw new Error("graph has a cycle or a dangling connection")
        for (const n of ready) {
            order.push(n)
            done.add(n.id)
            pending.splice(pending.indexOf(n), 1)
        }
    }
    return order
}

async function run(): Promise<void> {
    const gpu = createGPUContext()
    if (!gpu) throw new Error("no GPU context")
    const graph = buildPaintBrushTextures()
    const registry = getNodeRegistry()
    // node id -> bare port id -> output
    const outputs = new Map<string, Map<string, NodeOutput>>()

    for (const node of topoOrder(graph.nodes, graph.connections)) {
        const def = registry.get(node.type)
        if (!def) throw new Error(`unknown node type ${node.type}`)
        const stateMap = new Map<string, unknown>()
        const context: ExecutionContext = {
            nodeId: node.id,
            // Saved port ids are `<nodeId>-<portId>`; executors ask by bare id.
            getInput: (portId: string): NodeOutput | null => {
                const conn = graph.connections.find(c => c.toNodeId === node.id && c.toPortId === `${node.id}-${portId}`)
                if (!conn) return null
                const bare = toLocalPortId(conn.fromNodeId, conn.fromPortId)
                return outputs.get(conn.fromNodeId)?.get(bare) ?? null
            },
            reportProgress: () => {},
            isCancelled: () => false,
            readAsset: () => null,
            outputSize: { width: OUTPUT_SIZE, height: OUTPUT_SIZE },
            time: 0,
            isPlaying: false,
            getState: <T,>(k: string): T | undefined => stateMap.get(k) as T | undefined,
            setState: <T,>(k: string, v: T): void => { stateMap.set(k, v) },
            getNodeState: <T,>(id: string, k: string): T | undefined => stateMap.get(`${id}/${k}`) as T | undefined,
            setNodeState: <T,>(id: string, k: string, v: T): void => { stateMap.set(`${id}/${k}`, v) },
            gpu,
        }
        const results: PortOutput[] = await def.execute(node.params as never, context)
        const byPort = new Map<string, NodeOutput>()
        for (const r of results) {
            if (r.output.type === "error") {
                throw new Error(`${node.label} (${node.id}) ${r.portId}: ${r.output.message}`)
            }
            byPort.set(r.portId, r.output)
        }
        outputs.set(node.id, byPort)
    }

    const exports = graph.nodes.filter(n => n.type === "export")
    if (exports.length === 0) throw new Error("graph has no Export nodes")
    let written = 0
    for (const node of exports) {
        const params = node.params as { filePath?: string; format?: string; quality?: number }
        const path = params.filePath
        if (!path) throw new Error(`export node ${node.id} has no filePath`)
        const out = outputs.get(node.id)?.get("result")
        if (!out || out.type !== "image") {
            throw new Error(`export node ${node.id} (${node.label}) produced ${out?.type ?? "no output"}`)
        }
        if (!out.handle.isGPU) throw new Error(`export node ${node.id} produced a CPU handle; expected GPU`)
        const ok = magerie.gpu!.exportTexture!(out.handle.textureId, path, params.format ?? "png", params.quality ?? 100)
        if (!ok) throw new Error(`exportTexture failed for ${path}`)
        console.log(`[bake-paint-brush-textures] wrote ${path} (${out.handle.width}x${out.handle.height})`)
        written++
    }
    console.log(`[bake-paint-brush-textures] ${written} file(s) written`)
}
