// The script draws what the node draws (#1191 rulings): each case runs a
// small board through the PRODUCTION engine (NativePipelineEngine, so a
// native executor twin is what draws) and the same call through the script
// API, and compares the last node's bytes and tiles flag. Rows: the slider
// clamp (C), Noise's lock and Aspect (2), Channel Math's tiles at mixed sizes
// (12), Gradient and Gradient Map at 0 or 1 stops (14), Tile's counts (15),
// Shape's two ports as a record (5).

import { describeIf, test, expect, diffTextures } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { buildScriptAPI, ScriptResourceArena, SDF_SHAPE_DISTANCE, type ScriptAPI, type ScriptImage } from "../src/nodes/scriptapi"
import { createGPUContext, isGPUAvailable, NativePipelineEngine, type ExecutableNode } from "../src/pipeline"
import { documentNodesToGraphNodes } from "../src/node-graph"
import { FixtureBuilder } from "../src/fixtures/helpers"

type Op = (...args: unknown[]) => ScriptImage
interface API { generators: Record<string, Op>; ops: Record<string, Op> }

const SIZE = 64

/** One step of a chain: a node and its params, the input wired from the step before. */
interface Step { type: string; params: Record<string, unknown>; port?: string }

interface Case {
    name: string
    /** Builds the board; returns the node whose port is compared. */
    board: (g: FixtureBuilder) => string
    /** The board's port, out-image unless set. */
    port?: string
    script: (api: API) => ScriptImage
}

/** The last node's port, through the engine. */
async function onBoard(build: (g: FixtureBuilder) => string, port = "out-image"): Promise<{ textureId: string; tiles: boolean; release: () => void }> {
    const registry = getNodeRegistry()
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, { getDefinition: (t) => registry.get(t) })
    const g = new FixtureBuilder()
    const last = build(g)
    const graph = g.build()
    engine.setGraph(documentNodesToGraphNodes(graph.nodes) as unknown as ExecutableNode[], graph.connections)
    await engine.execute()
    const out = engine.getNodeOutput(last, port)
    if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`board: no GPU image (${out?.type ?? "missing"})`)
    return { textureId: out.handle.textureId, tiles: out.handle.tiles === true, release: () => engine.dispose() }
}

/** A chain of steps; returns the last node's id. */
function chain(g: FixtureBuilder, steps: Step[]): string {
    let prev: ReturnType<FixtureBuilder["addNode"]> | undefined
    steps.forEach((s, i) => {
        const n = g.addNode({ type: s.type as never, x: i * 200, y: 0, label: `${s.type} ${i}`, params: s.params as never })
        if (prev) g.connect(prev, "out-image", n, s.port ?? "in-image")
        prev = n
    })
    return prev!.id
}

const wavy = { type: "noise", params: { type: "perlin", seed: 7, scale: 4, tile: true, width: SIZE, height: SIZE } }

const CASES: Case[] = [
    // C: the slider is the UI's range, not the kernel's.
    { name: "transform rotation 270 (slider +-180)", board: g => chain(g, [wavy, { type: "transform", params: { rotation: 270 } }]),
      script: api => api.ops.transform(api.generators.noise("perlin", 7, { scale: 4, tile: true }), { rotation: 270 }) },
    // 2: Noise's lock and Aspect, as the node's defaults (locked, square).
    { name: "noise off a square picture, defaults", board: g => chain(g, [{ type: "noise", params: { type: "perlin", seed: 3, scale: 4, width: 64, height: 32 } }]),
      script: api => api.generators.noise("perlin", 3, { scale: 4, width: 64, height: 32 }) },
    { name: "noise Aspect stretch, locked", board: g => chain(g, [{ type: "noise", params: { type: "perlin", seed: 3, scale: 4, aspect: "stretch", width: 64, height: 32 } }]),
      script: api => api.generators.noise("perlin", 3, { scale: 4, aspect: "stretch", width: 64, height: 32 }) },
    { name: "noise scaleY written, unlocked", board: g => chain(g, [{ type: "noise", params: { type: "perlin", seed: 3, scale: 4, scaleY: 9, scaleLock: false, width: 64, height: 32 } }]),
      script: api => api.generators.noise("perlin", 3, { scale: 4, scaleY: 9, width: 64, height: 32 }) },
    // 15: Tile's counts are two params, as on the node and in tex.
    { name: "tile repeatX 3 alone keeps repeatY 2", board: g => chain(g, [wavy, { type: "tile", params: { repeatX: 3 } }]),
      script: api => api.ops.tile(api.generators.noise("perlin", 7, { scale: 4, tile: true }), 3) },
    // 12: Channel Math tiles from its inputs as wired, B fitted to A.
    { name: "channelMath, two tiling inputs at two sizes",
      board: g => {
          const a = g.addNode({ type: "noise", x: 0, y: 0, label: "A", params: { type: "perlin", seed: 7, scale: 4, tile: true, width: 64, height: 64 } })
          const b = g.addNode({ type: "noise", x: 0, y: 200, label: "B", params: { type: "perlin", seed: 9, scale: 2, tile: true, width: 32, height: 32 } })
          const m = g.addNode({ type: "channelMath", x: 200, y: 0, label: "M", params: { operation: "multiply" } })
          g.connect(a, "out-image", m, "in-a")
          g.connect(b, "out-image", m, "in-b")
          return m.id
      },
      script: api => api.ops.channelMath(
          api.generators.noise("perlin", 7, { scale: 4, tile: true, width: 64, height: 64 }),
          api.generators.noise("perlin", 9, { scale: 2, tile: true, width: 32, height: 32 }), "multiply") },
    // 14: stop counts the node draws.
    { name: "gradient, no stops (black to white)", board: g => chain(g, [{ type: "gradient", params: { colors: [], width: SIZE, height: SIZE } }]),
      script: api => api.generators.gradient({ colors: [], width: SIZE, height: SIZE }) },
    { name: "gradient, one stop", board: g => chain(g, [{ type: "gradient", params: { colors: [{ position: 0.3, color: "#3366cc" }], width: SIZE, height: SIZE } }]),
      script: api => api.generators.gradient({ colors: [{ position: 0.3, color: "#3366cc" }], width: SIZE, height: SIZE }) },
    { name: "gradientMap, no stops (the default ramp)", board: g => chain(g, [wavy, { type: "gradientMap", params: { colors: [] } }]),
      script: api => api.ops.gradientMap(api.generators.noise("perlin", 7, { scale: 4, tile: true }), { colors: [] }) },
    { name: "gradientMap, one stop", board: g => chain(g, [wavy, { type: "gradientMap", params: { colors: [{ position: 0.5, color: "#cc6633" }] } }]),
      script: api => api.ops.gradientMap(api.generators.noise("perlin", 7, { scale: 4, tile: true }), { colors: [{ position: 0.5, color: "#cc6633" }] }) },
    // 5: Shape's two ports, one record.
    { name: "sdfShape image", board: g => chain(g, [{ type: "sdfShape", params: { shape: "heart", size: 1.2, rotation: 20, width: SIZE, height: SIZE } }]),
      script: api => (api.generators.sdfShape("heart", 1.2, { rotation: 20 }) as unknown as Record<string, ScriptImage>).image },
    { name: "sdfShape distance (out-distance)", port: "out-distance",
      board: g => chain(g, [{ type: "sdfShape", params: { shape: "heart", size: 1.2, rotation: 20, width: SIZE, height: SIZE } }]),
      script: api => (api.generators.sdfShape("heart", 1.2, { rotation: 20 }) as unknown as Record<string, ScriptImage>)[SDF_SHAPE_DISTANCE] },
]

describeIf(isGPUAvailable(), "script draws what the node draws (#1191 rulings)", () => {
    for (const c of CASES) {
        test(c.name, async () => {
            const gpu = createGPUContext()!
            const arena = new ScriptResourceArena(gpu)
            const api = buildScriptAPI({ gpu, defaultSize: { width: SIZE, height: SIZE }, arena }) as unknown as ScriptAPI as unknown as API
            const board = await onBoard(c.board, c.port)
            try {
                const scripted = c.script(api)
                expect({ diff: diffTextures(scripted.textureId, board.textureId).count, tiles: scripted.tiles === true })
                    .toEqual({ diff: 0, tiles: board.tiles })
            } finally {
                arena.releaseAll()
                board.release()
            }
        })
    }

    test("liveness: rotation 270 is not rotation 180, and repeatX 3 alone is not 3 by 3", async () => {
        const gpu = createGPUContext()!
        const arena = new ScriptResourceArena(gpu)
        const api = buildScriptAPI({ gpu, defaultSize: { width: SIZE, height: SIZE }, arena }) as unknown as ScriptAPI as unknown as API
        const src = api.generators.noise("perlin", 7, { scale: 4, tile: true })
        expect(diffTextures(api.ops.transform(src, { rotation: 270 }).textureId, api.ops.transform(src, { rotation: 180 }).textureId).count > 0).toBe(true)
        expect(diffTextures(api.ops.tile(src, 3).textureId, api.ops.tile(src, { repeatX: 3, repeatY: 3 }).textureId).count > 0).toBe(true)
        arena.releaseAll()
    })
})
