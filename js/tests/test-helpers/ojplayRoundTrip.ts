// The OJPlay round trip (scriptapi/emitOJPlay.ts): a board run through the
// production engine, its code emitted with the run's tiles, that code run
// through the script API (the JavaScript node's surface, with tex.canvas
// handing back its ops), and every node the code writes compared with the
// board's output. Shared by ojplay-emit.test.tsx and the board dumps.

import { buildScriptAPI, emitOJPlay, ScriptResourceArena, type EmitOJPlayResult, type ScriptAPI } from "../../src/nodes/scriptapi"
import { getNodeRegistry } from "../../src/nodes"
import { createGPUContext, NativePipelineEngine } from "../../src/pipeline"
import type { ExecutableNode } from "../../src/pipeline/types"
import { documentNodesToGraphNodes } from "../../src/node-graph"
import type { DocumentGraph } from "../../src/document"
import { diffTextures } from "../framework"

export interface OJPlayRoundTrip {
    emitted: EmitOJPlayResult
    /** Per node the code writes (a material excepted): bytes off, and the tiles both sides. */
    compared: { label: string; diff: number; tiles: boolean; boardTiles: boolean }[]
}

/** tex.canvas as the script API: a generator given no size renders at the
 *  canvas, as in tex (the script API alone would take the node's default). */
function texCanvas(api: ScriptAPI, canvas: { width: number; height: number }): Record<string, unknown> {
    const sized: Record<string, unknown> = {}
    for (const [name, fn] of Object.entries(api.generators)) {
        sized[name] = (...args: unknown[]) => {
            const last = args[args.length - 1]
            const hasOptions = last !== null && typeof last === "object" && !Array.isArray(last)
            const opts: Record<string, unknown> = { width: canvas.width, height: canvas.height, ...(hasOptions ? last as object : {}) }
            // OJPlay's tex lays a shape out per axis until it takes the layout
            // rule of #1213 (texture-node-spec.md, SDF Shape): the stand-in draws
            // as tex does. The emitter writes no off-square shape that would differ.
            if (name === "sdfShape") opts.stretch = true
            return fn(...(hasOptions ? args.slice(0, -1) : args), opts)
        }
    }
    return { ...api.ops, ...sized, alpha: (color: unknown, alpha: unknown) => ({ color, alpha }) }
}

/** The emitted module run through the script API; every binding by name. */
function runEmitted(r: EmitOJPlayResult, api: ScriptAPI, canvas: { width: number; height: number }): Record<string, unknown> {
    const body = r.code.split("\n")
        .filter(l => !l.startsWith("import ") && !l.startsWith("export {"))
        .map(l => l.replace(/^export const /, "const "))
        .join("\n")
    const names = [...r.bindings.map(b => b.name), ...r.exports.filter(e => !r.bindings.some(b => b.name === e))]
    const tex = { canvas: () => texCanvas(api, canvas) }
    return new Function("tex", `${body}\nreturn { ${names.join(", ")} }`)(tex) as Record<string, unknown>
}

export async function ojplayRoundTrip(graph: DocumentGraph, sourceName: string, canvas: { width: number; height: number }): Promise<OJPlayRoundTrip> {
    const registry = getNodeRegistry()
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, { getDefinition: (t) => registry.get(t) })
    const gpu = createGPUContext()!
    // Room for a whole board: past the default caps a big sheet's first pictures are let go while its code still holds them.
    const arena = new ScriptResourceArena(gpu, { softBytes: 1 << 30, hardBytes: 1 << 30, hardEntries: 1024 })
    try {
        engine.setGraph(documentNodesToGraphNodes(graph.nodes) as unknown as ExecutableNode[], graph.connections)
        await engine.execute()
        const emitted = emitOJPlay({
            nodes: graph.nodes.map(n => ({ id: n.id, type: n.type, label: n.label, params: n.params as Record<string, unknown> })),
            connections: graph.connections,
            sourceName,
            canvas,
            outputTiles: (id, port) => {
                const o = engine.getNodeOutput(id, port)
                return o?.type === "image" ? o.handle.tiles === true : undefined
            },
        })
        const got = runEmitted(emitted, buildScriptAPI({ gpu, defaultSize: canvas, arena }), canvas)
        const compared: OJPlayRoundTrip["compared"] = []
        for (const b of emitted.bindings) {
            const n = graph.nodes.find(k => k.id === b.nodeId)!
            if (n.type === "material") continue
            type Img = { textureId: string; tiles?: boolean }
            const value = got[b.name] as Img | Record<string, Img>
            // A multi-output op returns a record: each output against the board port of that name.
            const outs: [string, Img][] = typeof value.textureId === "string"
                ? [["out-image", value as Img]]
                : Object.entries(value as Record<string, Img>).map(([k, v]): [string, Img] => [`out-${k}`, v])
            for (const [port, img] of outs) {
                const board = engine.getNodeOutput(b.nodeId, port)
                if (board?.type !== "image" || !board.handle.isGPU) throw new Error(`${n.label} ${port}: the board gave ${board?.type}`)
                compared.push({
                    label: outs.length > 1 ? `${n.label} ${port}` : n.label,
                    diff: diffTextures(img.textureId, board.handle.textureId).count,
                    tiles: img.tiles === true,
                    boardTiles: board.handle.tiles === true,
                })
            }
        }
        return { emitted, compared }
    } finally {
        arena.releaseAll()
        engine.dispose()
    }
}
