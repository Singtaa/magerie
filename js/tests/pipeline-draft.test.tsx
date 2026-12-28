// A draft while a dial is held (#1381: a held dial on a heavy node must track
// the slider). While the gesture flag is on (#1314, the gesture fast lane), an
// executor may read context.draft and run cheap; at the release, every node
// that drafted runs again in full, and the board ends where a board that never
// drafted ends. A tool call's pass (bringUpToDate: scripts, MCP, Export Image)
// never sees a draft. Pins, on a Bake of a dense torus (its inner ring
// occludes itself) at 1024 px and 256 samples:
// - a held drag on its Distance keeps each Bake run (timed to its occlusion
//   read back) under DRAFT_BUDGET_MS and runs it more than four times (the
//   full bake takes over three times the budget: liveness, so the budget
//   means something on this box);
// - after the release, the occlusion shown is byte-identical to a fresh
//   engine's at the final params, which never drafts;
// - a bringUpToDate during a held gesture runs the full bake;
// - the Bake keeps its mesh's bake data from the full run, so the first held
//   run builds none (#1381: it was 49-57 ms on Windows), and the data's
//   texture goes with the node.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, settle, wallSleep, afterEach, readTexture, skip, runState } from "./framework"
import type { Graph, GraphNode } from "../src/node-graph"
import { isGPUAvailable, bringUpToDate, NativePipelineEngine } from "../src/pipeline"
import type { ExecutionContext, NodeResolver } from "../src/pipeline"
import { getInstancePhantomConnections } from "../src/graph-model"
import { FixtureBuilder } from "../src/fixtures/helpers"
import { getNodeRegistry } from "../src/nodes"
import { meshForNode, releaseAllMeshes } from "../src/mesh"
import { DragBoard, dragBoardState, dragParam, bytesOf, toExec } from "./test-helpers/dragBoard"
import { asGPUHandle } from "./test-helpers/imageHandle"

/** Two frames at 60 Hz: a held dial that answers inside this tracks the hand.
 *  A red on the FIRST held run on Windows points first at its unnamed cost:
 *  with the bake data kept and the float blur prewarmed, that run still sits
 *  15-25 ms above the steady ones there (22-31 ms, measured 29 Nov), so its
 *  margin is 2-11 ms. Leave it until a red, then name it. */
const DRAFT_BUDGET_MS = 33

type Run = { ms: number, draft: boolean, at: number }

/** Every Bake run's time and whether it was a draft, through the
 *  registry's own definition (the engine calls it there). execute() only
 *  queues the GPU work, so a run is timed to its occlusion read back: the
 *  read waits for every pass queued before it, the samples included. */
function timeBakeRuns(): { runs: Run[], restore: () => void } {
    const def = getNodeRegistry().get("bake")!
    const real = def.execute
    const runs: Run[] = []
    def.execute = (async (params: never, context: ExecutionContext) => {
        const t0 = Date.now()
        const out = await real.call(def, params, context)
        const occ = out.find(o => o.portId === "out-occlusion")?.output
        if (occ?.type === "image") readTexture(asGPUHandle(occ.handle, "the Bake's occlusion").textureId)
        runs.push({ ms: Date.now() - t0, draft: context.draft === true, at: Date.now() })
        return out
    }) as typeof def.execute
    return { runs, restore: () => { def.execute = real } }
}

function torusBake(): { graph: Graph, bake: string } {
    const g = new FixtureBuilder()
    const m = g.addNode({ type: "mesh", x: 100, y: 200, label: "Torus" })
    const b = g.addNode({ type: "bake", x: 500, y: 120, label: "Bake", params: { size: "1024", samples: 256, bleed: 8, distance: 0.6 } as never })
    g.connect(m, "out-mesh", b, "in-mesh")
    const mesh = meshForNode(m.id)!
    magerie.mesh!.apply(mesh, { op: "clear" })
    magerie.mesh!.apply(mesh, { op: "primitive", shape: "torus", settings: { radius: 0.5, tube: 0.22, segments: 96, rings: 48 } })
    return { graph: g.build() as unknown as Graph, bake: b.id }
}

function occlusionBytes(engine: { getNodeOutput(id: string, port: string): unknown }, id: string, label: string): string {
    const o = engine.getNodeOutput(id, "out-occlusion") as { type: string, handle: unknown } | undefined
    if (o?.type !== "image") throw new Error(`liveness: ${label} shows ${o?.type ?? "nothing"}`)
    return bytesOf(asGPUHandle(o.handle as never, label).textureId)
}

/** The graph at `params` for the Bake, rendered once on a fresh engine
 *  that never drafts: today's occlusion. */
async function freshOcclusion(graph: Graph, bake: string, params: Record<string, unknown>): Promise<string> {
    const registry = getNodeRegistry()
    const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
    const fresh = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
    try {
        const nodes = graph.nodes.map(n => toExec(n.id === bake ? { ...n, params: { ...(n.params ?? {}), ...params } } as GraphNode : n))
        fresh.setGraph(nodes, [...graph.connections, ...getInstancePhantomConnections(graph.nodes)])
        await fresh.execute()
        return occlusionBytes(fresh, bake, "the fresh Bake")
    } finally {
        fresh.dispose()
    }
}

/** Calls to magerie.mesh.bakeData while `body` runs. */
async function countBakeData(body: () => Promise<void>): Promise<number> {
    const mesh = magerie.mesh!
    const real = mesh.bakeData
    let calls = 0
    mesh.bakeData = ((...a: Parameters<typeof real>) => { calls++; return real.apply(mesh, a) }) as typeof real
    try {
        await body()
    } finally {
        mesh.bakeData = real
    }
    return calls
}

/** Nothing running and nothing waiting to run. */
function idle(): boolean {
    const state = dragBoardState.pipe!.engine.getState()
    return state.executingNodes.size === 0 && [...state.nodeStates.values()].every(v => v === "clean" || v === "error")
}

async function mount(graph: Graph, bake: string, runs: Run[]): Promise<void> {
    dragBoardState.lastParams.clear()
    mountTestHarness(<DragBoard graph={graph} />)
    flushAll()
    await settle("the board's first Bake", () => runs.length > 0, { budgetMs: 20000 })
    await settle("the board idle", idle, { budgetMs: 20000 })
}

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "a draft while a dial is held (#1381)", () => {
    afterEach(() => releaseAllMeshes())

    test(`a held drag on a Bake's Distance keeps each run under ${DRAFT_BUDGET_MS} ms`, { mustRun: "#1451 held Bake drag budget, wall time" }, async () => {
        if (magerie.getenv?.("MTL_SHADER_VALIDATION") === "1") return skip(runState("shader validation", "Metal shader validation slows the GPU"))
        if (magerie.platform === "macos" && magerie.getenv?.("MAGERIE_TIMING_RUN") !== "1") {
            return skip(runState("shared machine", "wall time: a lane timing-test job runs it, ./test.sh --timing (docs/merge-gate.md)"))
        }
        const { graph, bake } = torusBake()
        const timing = timeBakeRuns()
        try {
            await mount(graph, bake, timing.runs)
            const full = timing.runs[timing.runs.length - 1]
            expect(full.draft, "the board's first pass is no draft").toBe(false)
            expect(full.ms, "liveness: the full bake is heavy on this box").toBeGreaterThan(DRAFT_BUDGET_MS * 3)
            const before = timing.runs.length
            const drag = await dragParam(bake, "distance", 900)
            const held = timing.runs.slice(before).filter(r => r.at <= drag.t1)
            expect(held.length, "liveness: the Bake ran while the dial was held").toBeGreaterThan(0)
            const heldMs = held.map(r => r.ms).join(" ")
            expect(Math.max(...held.map(r => r.ms)), `each run while held (ms: ${heldMs}; the full bake ${full.ms})`).toBeLessThan(DRAFT_BUDGET_MS)
            // A slider tracks the hand when the picture follows it many times a drag, not twice.
            expect(held.length, `runs in a 900 ms hold (ms: ${heldMs})`).toBeGreaterThan(4)
            expect(held.every(r => r.draft), "every held run was a draft").toBe(true)
            await settle("a full Bake after the release", () => timing.runs.some(r => r.at > drag.t1 && !r.draft), { budgetMs: 20000 })
            await settle("the board idle", () => idle() && !dragBoardState.pipe!.engine.isGestureActive(), { budgetMs: 20000 })
        } finally {
            timing.restore()
        }
    })

    test("a bringUpToDate while a dial is held runs the full Bake: a tool call never reads a draft", async () => {
        const { graph, bake } = torusBake()
        const timing = timeBakeRuns()
        const engine = () => dragBoardState.pipe!.engine
        try {
            await mount(graph, bake, timing.runs)
            engine().setGestureActive(true)
            try {
                dragBoardState.pipe!.updateNodeParams(bake, { distance: 0.4 })
                await settle("a Bake run while held", () => timing.runs.length > 1 && idle(), { budgetMs: 20000 })
                expect(timing.runs[timing.runs.length - 1].draft, "liveness: the held run was a draft").toBe(true)
                const before = timing.runs.length
                expect(bringUpToDate(engine(), graph.connections, bake)).toBe(null)
                const tool = timing.runs.slice(before)
                expect(tool.map(r => r.draft).join(","), "the tool call's pass ran the Bake once, in full").toBe("false")
                expect(occlusionBytes(engine(), bake, "the Bake after bringUpToDate") === await freshOcclusion(graph, bake, { distance: 0.4 }),
                    "a tool call reads today's occlusion").toBe(true)
            } finally {
                engine().setGestureActive(false)
            }
        } finally {
            timing.restore()
        }
    })

    test("a Bake's drag and release reuse its bake data, release matches a fresh bake, and removing the node frees the data", async () => {
        const { graph, bake } = torusBake()
        const timing = timeBakeRuns()
        const engine = () => dragBoardState.pipe!.engine
        try {
            await mount(graph, bake, timing.runs)
            const keptId = engine().getNodeInstanceState<string>(bake, "keptTextureId:bakeData")
            expect(typeof keptId === "string" && magerie.gpu!.hasTexture(keptId), `the full run kept its bake data (state: ${keptId})`).toBe(true)
            const before = timing.runs.length
            const built = await countBakeData(async () => {
                const drag = await dragParam(bake, "distance", 500)
                await settle("a full Bake after the release", () => timing.runs.some(r => r.at > drag.t1 && !r.draft), { budgetMs: 20000 })
                await settle("the board idle", () => idle() && !engine().isGestureActive(), { budgetMs: 20000 })
                await wallSleep(100)
            })
            const ran = timing.runs.slice(before)
            expect(ran.some(r => r.draft) && ran.some(r => !r.draft), `liveness: drafts and a full run (${ran.map(r => r.draft ? "d" : "F").join("")})`).toBe(true)
            expect(ran[ran.length - 1].draft, "the board's last Bake is full").toBe(false)
            expect(built, "bake data builds across the drag and its release").toBe(0)
            expect(engine().getNodeInstanceState<string>(bake, "keptTextureId:bakeData"), "the same data kept").toBe(keptId)
            const finalParams = dragBoardState.lastParams.get(bake) ?? {}
            expect(Object.keys(finalParams).join(","), "liveness: the drag set Distance").toBe("distance")
            const shown = occlusionBytes(engine(), bake, "the board's Bake")
            expect(shown === await freshOcclusion(graph, bake, finalParams), "the released occlusion is byte-identical to a fresh engine's").toBe(true)
            engine().removeNode(bake)
            expect(magerie.gpu!.hasTexture(keptId!), "the deleted Bake's bake data is released").toBe(false)
        } finally {
            timing.restore()
        }
    })
})
