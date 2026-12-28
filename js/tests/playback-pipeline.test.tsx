// Playback + Pipeline Integration Tests
//
// Guards against regressions in time propagation, cache pinning during playback,
// dirty expansion when upstream cache entries are evicted, and connection swaps
// during active playback — all scenarios that have produced real bugs.

import { describe, test, expect, beforeEach, installMockTimers, uninstallMockTimers, flushTimers, watchSettle, wallSleep } from "./framework"
import type { StageSnapshot } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import { getRootGraphHandle } from "../src/graph-model"
import { createGraphNode } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import type { Connection } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"
import type { NodeType, NodeParamsMap } from "../src/document"
import type { GraphNode } from "../src/node-graph/types"

// Helpers

function toExecutable(node: GraphNode, paramOverrides?: Record<string, unknown>): ExecutableNode {
    return {
        ...node,
        type: node.type as NodeType,
        params: { ...(node.params ?? {}), ...paramOverrides } as NodeParamsMap[NodeType],
    }
}

function createExecNode(
    id: string,
    type: "noise" | "blur" | "invert" | "blend" | "export" | "time"
): ExecutableNode {
    if (type === "time") {
        const node = createGraphNode({ type: "time", x: 0, y: 0, id })
        return toExecutable(node, { value: 0, speed: 1 })
    }
    const registry = getNodeRegistry()
    const def = registry.get(type as any)
    const params = def ? def.getDefaultParams() : {}
    const inputs = def?.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })) ?? []
    const outputs = def?.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })) ?? []
    return { id, type: type as any, x: 0, y: 0, label: id, inputs, outputs, params } as ExecutableNode
}

function connect(fromId: string, fromPort: string, toId: string, toPort: string): Connection {
    return {
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId,
        fromPortId: fromPort,
        toNodeId: toId,
        toPortId: toPort,
    }
}

// Multi-Tick Time Propagation

describe("playback: time propagation through pipeline", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("time node output changes across ticks", async () => {
        const timeNode = createExecNode("t1", "time")
        engine.setGraph([timeNode], [])
        engine.setIsPlaying(true)

        // Tick 1
        engine.setTime(0.5)
        engine.invalidateTimeNodes()
        await engine.execute()
        const out1 = engine.getNodeOutput("t1", "out-value")

        // Tick 2
        engine.setTime(1.0)
        engine.invalidateTimeNodes()
        await engine.execute()
        const out2 = engine.getNodeOutput("t1", "out-value")

        // Tick 3
        engine.setTime(2.0)
        engine.invalidateTimeNodes()
        await engine.execute()
        const out3 = engine.getNodeOutput("t1", "out-value")

        expect(out1!.type).toBe("number")
        expect(out2!.type).toBe("number")
        expect(out3!.type).toBe("number")
        expect((out1 as any).value).toBe(0.5)
        expect((out2 as any).value).toBe(1.0)
        expect((out3 as any).value).toBe(2.0)
    })

    test("time node respects speed multiplier", async () => {
        const node = createGraphNode({ type: "time", x: 0, y: 0, id: "t1" })
        const timeNode = toExecutable(node, { value: 0, speed: 2 })
        engine.setGraph([timeNode], [])
        engine.setIsPlaying(true)

        engine.setTime(3.0)
        engine.invalidateTimeNodes()
        await engine.execute()

        const out = engine.getNodeOutput("t1", "out-value")
        expect((out as any).value).toBe(6.0) // 3.0 * 2
    })

    test("time node uses manual value when not playing", async () => {
        const node = createGraphNode({ type: "time", x: 0, y: 0, id: "t1" })
        const timeNode = toExecutable(node, { value: 42, speed: 1 })
        engine.setGraph([timeNode], [])
        // NOT playing
        engine.setTime(999)
        await engine.execute()

        const out = engine.getNodeOutput("t1", "out-value")
        expect((out as any).value).toBe(42)
    })

    test("downstream nodes re-execute on each playback tick", async () => {
        const timeNode = createExecNode("t1", "time")
        const noiseNode = createExecNode("n1", "noise")
        const blendNode = createExecNode("bl", "blend")

        engine.setGraph(
            [timeNode, noiseNode, blendNode],
            [
                connect("t1", "out-value", "bl", "in-a"),
                connect("n1", "out-image", "bl", "in-b"),
            ]
        )
        engine.setIsPlaying(true)

        // Tick 1
        engine.setTime(1.0)
        engine.invalidateTimeNodes()
        await engine.execute()
        expect(engine.getState().nodeStates.get("bl")).toBe("clean")

        // Tick 2 — blend should re-execute because time input changed
        const executed: string[] = []
        engine.on("nodeComplete", (result: any) => {
            if (!result.fromCache) executed.push(result.nodeId)
        })

        engine.setTime(2.0)
        engine.invalidateTimeNodes()
        await engine.execute()

        // Time node + blend should re-execute, noise should be cached
        expect(executed).toContain("t1")
        expect(executed).toContain("bl")
        expect(executed).not.toContain("n1")
    })
})

// Cache Pinning During Playback

describe("playback: cache pinning protects static nodes", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    // (Pinning is internal to the native scheduler post-#141 P5; tests
    //  that previously asserted `cacheStats.pinnedCount` are folded into
    //  the LRU-survival test below, which is the actual observable
    //  invariant: static upstreams stay cached across playback ticks.)

    test("static upstream survives LRU eviction during playback ticks", async () => {
        // Small cache: only 5 entries to force eviction quickly
        engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
            maxCacheEntries: 5,
        })

        const noiseNode = createExecNode("n1", "noise")
        const timeNode = createExecNode("t1", "time")
        const blendNode = createExecNode("bl", "blend")
        const exportNode = createExecNode("o1", "export")

        engine.setGraph(
            [noiseNode, timeNode, blendNode, exportNode],
            [
                connect("n1", "out-image", "bl", "in-a"),
                connect("t1", "out-value", "bl", "in-b"),
                connect("bl", "out-image", "o1", "in-image"),
            ]
        )
        await engine.execute()

        engine.setIsPlaying(true)

        // Run many ticks to fill and overflow the cache
        for (let i = 1; i <= 20; i++) {
            engine.setTime(i * 0.032)
            engine.invalidateTimeNodes()
            await engine.execute()
        }

        // Noise node should still be cached (pinned, not time-dependent)
        expect(engine.getCacheStats().entries).toBeGreaterThan(0)
        expect(engine.getState().nodeStates.get("n1")).toBe("clean")
        // All nodes should be clean after execution
        expect(engine.getState().nodeStates.get("bl")).toBe("clean")
        expect(engine.getState().nodeStates.get("o1")).toBe("clean")
    })
})

// Dirty Expansion (Evicted Upstream Recovery)

describe("playback: dirty expansion recovers evicted upstreams", () => {
    test("connection swap mid-playback re-executes evicted upstream", async () => {
        const engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
            maxCacheEntries: 5,
        })

        const noiseA = createExecNode("nA", "noise")
        const noiseB = createExecNode("nB", "noise")
        const timeNode = createExecNode("t1", "time")
        const blendNode = createExecNode("bl", "blend")

        const connA = connect("nA", "out-image", "bl", "in-a")
        engine.setGraph(
            [noiseA, noiseB, timeNode, blendNode],
            [
                connA,
                connect("t1", "out-value", "bl", "in-b"),
            ]
        )
        await engine.execute()
        engine.setIsPlaying(true)

        // Run several ticks to potentially evict noiseB cache
        for (let i = 1; i <= 10; i++) {
            engine.setTime(i * 0.032)
            engine.invalidateTimeNodes()
            await engine.execute()
        }

        // Swap connection: replace noiseA with noiseB as blend input
        engine.replaceConnection(connA.id, connect("nB", "out-image", "bl", "in-a"))
        await engine.execute()

        // blend should be clean — dirty expansion should have re-executed noiseB
        // if its cache was evicted
        expect(engine.getState().nodeStates.get("bl")).toBe("clean")
        expect(engine.getState().errors.has("bl")).toBe(false)
    })
})

// Filter Time Dependency Tracking

describe("playback: filter time dependency tracking", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("setFilterTimeDependentNodes invalidates on tick", async () => {
        // Simulate an image node whose filter subgraph contains a time node
        const imageNode = createExecNode("img1", "noise") // stand-in for image node
        engine.setGraph([imageNode], [])
        await engine.execute()
        expect(engine.getState().nodeStates.get("img1")).toBe("clean")

        // Mark img1 as having a time-dependent filter
        engine.setFilterTimeDependentNodes(["img1"])
        engine.setIsPlaying(true)

        // Tick should invalidate the filter-time-dependent node
        engine.setTime(1.0)
        engine.invalidateTimeNodes()
        expect(engine.getState().nodeStates.get("img1")).toBe("dirty")
    })

    test("setNodeFilterTimeDependency incrementally adds/removes", async () => {
        const imageNode = createExecNode("img1", "noise")
        engine.setGraph([imageNode], [])
        await engine.execute()

        // Add incrementally
        engine.setNodeFilterTimeDependency("img1", true)
        engine.setIsPlaying(true)
        engine.setTime(1.0)
        engine.invalidateTimeNodes()
        expect(engine.getState().nodeStates.get("img1")).toBe("dirty")

        // Execute to clean
        await engine.execute()
        expect(engine.getState().nodeStates.get("img1")).toBe("clean")

        // Remove incrementally
        engine.setNodeFilterTimeDependency("img1", false)
        engine.setTime(2.0)
        engine.invalidateTimeNodes()
        // Should NOT be dirty anymore since we removed the dependency
        expect(engine.getState().nodeStates.get("img1")).toBe("clean")
    })

    test("removeNode cleans up filterTimeDependentNodeIds", async () => {
        // Regression guard for commit 826c106: removeNode wasn't deleting
        // from filterTimeDependentNodeIds, wasting work in invalidateTimeNodes
        const nodeA = createExecNode("a1", "noise")
        const nodeB = createExecNode("b1", "noise")
        engine.setGraph([nodeA, nodeB], [])
        await engine.execute()

        engine.setFilterTimeDependentNodes(["a1"])
        engine.removeNode("a1")

        // After removal, invalidateTimeNodes should not try to dirty "a1"
        engine.setIsPlaying(true)
        engine.setTime(1.0)
        engine.invalidateTimeNodes()

        // Only b1 exists; it should not be affected
        expect(engine.getState().nodeStates.get("b1")).toBe("clean")
        expect(engine.getState().nodeStates.has("a1")).toBe(false)
    })
})

// Playback State Transitions

describe("playback: state transitions", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("play -> pause -> play preserves correct node states", async () => {
        const timeNode = createExecNode("t1", "time")
        const noiseNode = createExecNode("n1", "noise")
        const blurNode = createExecNode("b1", "blur")
        // noise is independent of time — should be pinned during playback
        engine.setGraph(
            [timeNode, noiseNode, blurNode],
            [
                connect("t1", "out-value", "b1", "in-image"),
                // noise is disconnected from time — it's a static node
            ]
        )

        // Play — the native scheduler pins non-time-dependent upstreams
        // internally; we verify the observable outcome (t1 stays clean
        // across play/pause cycles, no stale state).
        engine.setIsPlaying(true)
        engine.setTime(1.0)
        engine.invalidateTimeNodes()
        await engine.execute()
        expect(engine.getState().nodeStates.get("t1")).toBe("clean")

        engine.setIsPlaying(false)
        engine.setIsPlaying(true)

        engine.setTime(2.0)
        engine.invalidateTimeNodes()
        await engine.execute()
        expect(engine.getState().nodeStates.get("t1")).toBe("clean")
    })

    // AGR P5.2 exit criterion: "Play/pause toggle produces no full-graph
    // re-execution." Output size no longer depends on play state, so the
    // toggle cannot re-key the cache (the implicit 1024→512 flip on play used
    // to re-key the whole graph, a full miss storm). Warm a static-upstream
    // chain at rest, toggle play→pause WITHOUT advancing time, force a full
    // re-dispatch: every node must cache-HIT (zero real executor dispatches).
    //
    // Dispatches are counted by the "nodeComplete" event's fromCache flag:
    // NativeCacheStats.misses moves only on explicit cacheGetByKey calls (P2
    // API), not on the scheduler's pre-dispatch cache check, which emits
    // nodeCacheHit (fromCache=true) or nodeExecuted (fromCache=false).
    test("play/pause toggle re-executes nothing (size-independent keys)", async () => {
        const noiseNode = createExecNode("n1", "noise")
        const blurNode = createExecNode("b1", "blur")
        const exportNode = createExecNode("o1", "export")
        engine.setGraph(
            [noiseNode, blurNode, exportNode],
            [
                connect("n1", "out-image", "b1", "in-image"),
                connect("b1", "out-image", "o1", "in-image"),
            ]
        )

        let dispatches = 0
        let hits = 0
        const unsubscribe = engine.on<NodeExecutionResult>("nodeComplete", (r) => {
            if (r.fromCache) hits++
            else dispatches++
        })

        // Warm at rest — first pass actually dispatches every node.
        await engine.execute()
        expect(dispatches).toBeGreaterThan(0)

        // Enter playback and force a full re-dispatch (force => markAllDirty).
        // The keys are unchanged (size is independent of play state), so the
        // scheduler must cache-hit every node — no real executor dispatch.
        dispatches = 0
        hits = 0
        engine.setIsPlaying(true)
        await engine.execute({ force: true })
        expect(dispatches).toBe(0)
        expect(hits).toBeGreaterThan(0)

        // Leave playback and force again — still all hits, no dispatch.
        dispatches = 0
        hits = 0
        engine.setIsPlaying(false)
        await engine.execute({ force: true })
        expect(dispatches).toBe(0)
        expect(hits).toBeGreaterThan(0)

        unsubscribe()
    })

    test("getTimeDrivenValues returns values only when playing", async () => {
        const timeNode = createExecNode("t1", "time")
        engine.setGraph([timeNode], [])

        // Not playing
        await engine.execute()
        expect(engine.getTimeDrivenValues().size).toBe(0)

        engine.setIsPlaying(true)
        engine.setTime(5.0)
        engine.invalidateTimeNodes()
        await engine.execute()

        const driven = engine.getTimeDrivenValues()
        expect(driven.has("t1")).toBe(true)
        expect(driven.get("t1")!.value).toBe(5.0)
    })

    test("param change during playback dirties node and downstream", async () => {
        const timeNode = createExecNode("t1", "time")
        const blurNode = createExecNode("b1", "blur")
        engine.setGraph(
            [timeNode, blurNode],
            [connect("t1", "out-value", "b1", "in-image")]
        )
        engine.setIsPlaying(true)
        engine.setTime(1.0)
        engine.invalidateTimeNodes()
        await engine.execute()

        // Change blur param mid-playback
        engine.updateNodeParams("b1", { radius: 20 })
        expect(engine.getState().nodeStates.get("b1")).toBe("dirty")
    })
})

// #266: Targeted Param Push

describe("#266: targeted param push", () => {
    test("a param change takes setNodeParams, never a full graph re-push", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const a = createExecNode("tp-a", "noise")
        const b = createExecNode("tp-b", "blur")
        engine.setGraph([a, b], [connect("tp-a", a.outputs[0].id, "tp-b", b.inputs[0].id)])

        const fullPushes = engine.debugCounters.fullGraphPushes
        engine.updateNodeParams("tp-a", { scale: 7 } as Partial<NodeParamsMap[NodeType]>)

        // Guardrail from the #266 landing checklist: the slider hot path
        // must not re-serialize the whole graph.
        expect(engine.debugCounters.fullGraphPushes).toBe(fullPushes)
        expect(engine.debugCounters.targetedParamPushes).toBe(1)

        // And the native shadow actually carries the merged params.
        const nd = getRootGraphHandle()?.getNode("tp-a")
        expect(JSON.stringify(nd?.params ?? {})).toContain("\"scale\":7")
    })
})

// #303 P1.3: Cancel Flag + Auto-Execute Scheduling

describe("#303: native cancel flag", () => {
    test("cancel() sets isCancelRequested; next pass start clears it", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create()!
        try {
            expect(p.isCancelRequested()).toBe(false)
            p.cancel()
            expect(p.isCancelRequested()).toBe(true)
            // RunExecutePass re-arms the flag at pass start.
            p.executeNowForTests()
            expect(p.isCancelRequested()).toBe(false)
        } finally {
            p.release()
        }
    })
})

describe("#303: leading-edge + max-wait scheduling", () => {
    test("first mutation after idle executes promptly (leading edge, native policy)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 50 })
        const n = createExecNode("sch-a", "noise")
        engine.setGraph([n], [])
        // Native Tick (one per App::Update frame) applies the leading edge:
        // the first request after idle starts an epoch without waiting out
        // the debounce. TICKS, not time (#671): the claim is "promptly", and
        // promptly means the epoch starts on the FIRST tick after the
        // mutation even though debounceMs is 50. Waiting in real time
        // measured neither half of that - it would have passed just as well
        // if the leading edge had taken fifty ticks, and it died under load
        // because App::Update, not the pipeline, was what had stalled.
        const ticks = await tickUntil(
            engine,
            () => engine.getNodeOutput("sch-a", n.outputs[0].id) !== null,
            "the leading-edge epoch to produce sch-a's first output (#303)",
            8,
            () => ({
                output: engine.getNodeOutput("sch-a", n.outputs[0].id),
                nodeState: engine.getState().nodeStates.get("sch-a") ?? null,
                epochsStarted: diagEpochsStarted(engine),
            }),
        )
        // The whole point of the leading edge: one tick, not the ~3 frames
        // that waiting out a 50 ms debounce at 60 Hz would cost.
        expect(ticks).toBe(1)
        expect(engine.getNodeOutput("sch-a", n.outputs[0].id)).not.toBeNull()
        expect(diagEpochsStarted(engine)).toBe(1)
    })

    test("a sustained mutation stream cannot starve execution past max-wait", async () => {
        // debounce 10ms → max-wait 20ms. A stream of mutations every
        // ~5ms for ~60ms used to push a trailing-only timer out forever.
        // With leading + max-wait (now native), the stream gets the
        // leading epoch plus at least one forced mid-stream epoch.
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 10 })
        const n = createExecNode("sch-b", "noise")
        engine.setGraph([n], [])

        // Tick after every mutation, as App::Update would during a slider drag.
        //
        // The spacing must be REAL time, and `setTimeout` is not (#671): the
        // max-wait policy compares `steady_clock` against debounceMs, while
        // setTimeout fires off `JSRuntime::_currentTime`, a VIRTUAL clock every
        // `advanceTime` in the suite pushes forward for free. In a full suite
        // `wallSleep(5)` returned in ~0 real ms, the stream landed inside one
        // debounce window, max-wait never fired, and the test failed at 162 ms
        // with the scheduler doing nothing wrong. spinRealMs measures the clock
        // the policy is written against.
        for (let i = 0; i < 12; i++) {
            engine.updateNodeParams("sch-b", { scale: i } as Partial<NodeParamsMap[NodeType]>)
            tickPipeline(engine)
            await spinRealMs(5)
        }
        await tickUntil(
            engine,
            () => engine.getNodeOutput("sch-b", n.outputs[0].id) !== null,
            "sch-b to produce an output under a sustained mutation stream (#303 max-wait)",
            16,
            () => ({
                output: engine.getNodeOutput("sch-b", n.outputs[0].id),
                nodeState: engine.getState().nodeStates.get("sch-b") ?? null,
                epochsStarted: diagEpochsStarted(engine),
            }),
        )

        expect(diagEpochsStarted(engine)).toBeGreaterThanOrEqual(2)
    })
})

// #303 Regression: LRU Cap vs Current Outputs ("No output" on Blend/GradientMap)

describe("#303 regression: cache cap must not eat a clean node's current output", () => {
    test("static upstream survives a downstream slider storm under a tiny cache cap", async () => {
        // Tiny entry cap so a short slider storm churns the LRU. The real
        // shape: Blend/GradientMap with a static input (a gradient or noise
        // that executed once) downstream of slider-stormed nodes. With history
        // entries accumulating (entry-version keying, no force-evict), the LRU
        // sweep reaches the static node's ONLY entry, its current output. The
        // node is Clean, so nothing re-executes it, and every consumer sees
        // missing inputs ("No output") until an unrelated mutation re-dirties
        // it (the user's "reconnect the wire" fix).
        const engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
            maxCacheEntries: 6,
        })
        const src = createExecNode("lru-src", "noise") // static upstream
        const blur = createExecNode("lru-blur", "blur") // the slider node
        engine.setGraph(
            [src, blur],
            [connect("lru-src", src.outputs[0].id, "lru-blur", blur.inputs[0].id)],
        )
        await engine.execute()
        expect(engine.getNodeOutput("lru-src", src.outputs[0].id)).not.toBeNull()

        for (let t = 0; t < 12; t++) {
            engine.updateNodeParams("lru-blur", { benchTick: t } as unknown as Partial<NodeParamsMap[NodeType]>)
            await engine.execute()
        }

        // The static upstream's current output must still be readable...
        expect(engine.getNodeOutput("lru-src", src.outputs[0].id)).not.toBeNull()
        // ...and the downstream still produced a real output on the last pass.
        expect(engine.getNodeOutput("lru-blur", blur.outputs[0].id)).not.toBeNull()
    })
})

// #304 P2.3a: Suspend/Resume Async Executors

import type { NodeResolver, PipelineNodeDefinition } from "../src/pipeline"
import type { NodeExecutionResult } from "../src/pipeline"

// Overrides the "time" definition with a GENUINELY async executor (settles
// via a real timer, not microtasks — the binding's drain can't unwrap it)
// and the "blur" definition with a sync number pass-through, so the chain
// tests need no GPU. Output formula value*2+5 keeps 0-valued params
// distinguishable from "no output".
function asyncTestResolver(asyncDelayMs: number): NodeResolver {
    return {
        getDefinition: (type: string) => {
            if (type === "time") {
                return {
                    type: "time",
                    ports: { inputs: [], outputs: [{ id: "out-value", name: "Value", type: "number" }] },
                    getDefaultParams: () => ({}),
                    execute: async (params: Record<string, unknown>) => {
                        await new Promise<void>((r) => setTimeout(r, asyncDelayMs))
                        const v = typeof params.value === "number" ? params.value : 0
                        return [{ portId: "out-value", output: { type: "number", value: v * 2 + 5 } }]
                    },
                } as unknown as PipelineNodeDefinition
            }
            if (type === "blur") {
                return {
                    type: "blur",
                    ports: {
                        inputs: [{ id: "in-image", name: "In", type: "number" }],
                        outputs: [{ id: "out-image", name: "Out", type: "number" }],
                    },
                    getDefaultParams: () => ({}),
                    execute: async (_params: Record<string, unknown>, ctx: { getInput(id: string): unknown }) => {
                        const input = ctx.getInput("in-image") as { type: string; value?: number } | null
                        const v = input && typeof input.value === "number" ? input.value : -999
                        return [{ portId: "out-image", output: { type: "number", value: v + 1 } }]
                    },
                } as unknown as PipelineNodeDefinition
            }
            return getNodeRegistry().get(type as never) as unknown as PipelineNodeDefinition | undefined
        },
    }
}

/** Burn `ms` of REAL time, yielding to microtasks.
 *
 *  For the one thing in this file that genuinely needs wall time: the native
 *  scheduler's debounce / max-wait policy reads `steady_clock`. `setTimeout`
 *  cannot express that (#671) - it fires off the runtime's virtual timer clock,
 *  which `magerie.advanceTime` advances for free, so a suite that has been
 *  advancing time makes `setTimeout(5)` return in no real time at all. */
async function spinRealMs(ms: number): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) await Promise.resolve()
}

/** Read scheduler stats for a DIAGNOSTIC snapshot (#665).
 *
 *  `handle` is private on NativePipelineEngine and the assertions in this file
 *  reach through it anyway; those reads are grandfathered in the tests-tsc
 *  ratchet. The ratchet only goes down, so new diagnostic code must not add to
 *  that count and goes through this one narrow accessor. */
function diagEpochsStarted(engine: NativePipelineEngine): number {
    const e = engine as unknown as { handle: { getSchedulerStats(): { epochsStarted: number } } }
    return e.handle.getSchedulerStats().epochsStarted
}

/** Run ONE native scheduler tick by hand (#671). Same narrow-accessor rule as
 *  `diagEpochsStarted` above: `handle` is private and the tests-tsc ratchet
 *  only goes down, so the reach-through lives here and nowhere else. */
function tickPipeline(engine: NativePipelineEngine): void {
    const e = engine as unknown as { handle: { tickForTests(): void } }
    e.handle.tickForTests()
}

/** Drive the scheduler until `check()` holds, and return the TICK COUNT it
 *  took (#671).
 *
 *  `Pipeline::Tick` alone applies the leading/trailing/max-wait policy and
 *  runs an execute slice, and in a running app only `App::Update` calls it,
 *  once per frame the display link delivers. A wait that spends real time is
 *  waiting for FRAMES, which stop arriving under load. The runner's 30s
 *  per-test timeout is worse: `setTimeout` runs on the JS timer clock that
 *  `magerie.advanceTime` advances for free, so on a full run that "30
 *  second" timeout fired 163 ms of wall into this file's leading-edge test.
 *
 *  `tickForTests` returns only once the tick's slice has landed, so the count
 *  a wait needs does not move with load (a busy box makes each tick take
 *  longer, not do less). `maxTicks` is a CLAIM ("this converges within N
 *  ticks"), not a budget: exceeding it throws with the stage snapshot instead
 *  of falling through to the next assertion. */
async function tickUntil(
    engine: NativePipelineEngine,
    check: () => boolean,
    what: string,
    maxTicks: number,
    diagnose?: () => StageSnapshot,
): Promise<number> {
    const watch = watchSettle(what, diagnose)
    for (let ticks = 0; ticks <= maxTicks; ticks++) {
        if (check()) return ticks
        tickPipeline(engine)
        // Let a parked executor's settlement land: a microtask for an already
        // resolved promise, a due timer for a setTimeout chain. advanceTime(1)
        // is VIRTUAL time - deterministic, and not something load can stretch.
        await Promise.resolve()
        magerie.advanceTime(1)
        // And 1 ms of REAL time, because the scheduler's own debounce /
        // max-wait thresholds are `steady_clock` (Pipeline::NowMs). Ticking
        // with no wall time at all leaves a debounced engine permanently
        // inside its window: one epoch, then nothing, for as many ticks as
        // you care to run. This is the one place real time belongs in the
        // loop - and it is a floor, not a budget, so a busy box only makes
        // those thresholds arrive sooner.
        await spinRealMs(1)
    }
    // One line: the runner prints only the first line of a failure message.
    throw new Error(
        `tick wait gave up after ${maxTicks} ticks waiting for: ${what}` +
        ` | stage snapshot: ${watch.report()} | ${watch.counters()}`,
    )
}

// Best-effort wait for a TRANSIENT window that may legitimately never be
// observed (a mid-epoch state the epoch can race past). Unlike tickUntil this
// stays bounded and its result is deliberately NOT asserted: missing the window
// weakens what the caller covers but cannot fail it, so this cap cannot flake.
// Only for callers whose real assertions come from a later tickUntil.
async function observeBriefly(check: () => boolean, capMs = 500): Promise<void> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > capMs) return
        await wallSleep(5)
    }
}

describe("#304 P2.3a: async executor parks and resumes", () => {
    test("pending promise parks the node; settlement delivers the output", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, asyncTestResolver(10))
        const t = createExecNode("as-t1", "time")
        engine.setGraph([t], [])
        engine.updateNodeParams("as-t1", { value: 21 } as Partial<NodeParamsMap[NodeType]>)

        await engine.execute()
        // Parked: executing, no output, no error.
        expect(engine.getState().nodeStates.get("as-t1")).toBe("executing")
        expect(engine.getNodeOutput("as-t1", "out-value")).toBeNull()

        // Let the executor's real timer fire and its settle chain deliver.
        await tickUntil(engine, () => engine.getNodeOutput("as-t1", "out-value") !== null,
            "as-t1's parked executor to settle and deliver (#304)", 1000)
        expect((engine.getNodeOutput("as-t1", "out-value") as { value?: number } | null)?.value).toBe(47)
        expect(engine.getState().nodeStates.get("as-t1")).toBe("clean")
    })

    test("a superseded dispatch's settlement is dropped (seq gate, latest wins)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, asyncTestResolver(10))
        const t = createExecNode("as-t2", "time")
        engine.setGraph([t], [])

        await engine.execute() // dispatch #1 parks (params.value = 0 → would produce 5)
        engine.updateNodeParams("as-t2", { value: 21 } as Partial<NodeParamsMap[NodeType]>)
        await engine.execute() // dispatch #2 supersedes the park (→ 47)

        // Both executors settle; #1 arrives first and MUST be dropped —
        // without the seq gate its stale result (5) would cache under
        // dispatch #2's key and the board would show value-0 output for
        // value-21 params.
        await tickUntil(engine, () => engine.getNodeOutput("as-t2", "out-value") !== null,
            "as-t2's latest dispatch to settle (#304 seq gate)", 1000)
        expect((engine.getNodeOutput("as-t2", "out-value") as { value?: number } | null)?.value).toBe(47)
        expect(engine.getState().nodeStates.get("as-t2")).toBe("clean")
    })

    test("direct downstream of a parked node waits, then follows on the next pass", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, asyncTestResolver(10))
        // The resolver stubs "blur" with a numeric executor — opt out of
        // the native blur executor (AGR P3.2) so the stub runs.
        engine.handle.setNativeExecutorsEnabled(false)
        const t = createExecNode("as-t3", "time")
        const b = createExecNode("as-b3", "blur")
        engine.setGraph([t, b], [connect("as-t3", t.outputs[0].id, "as-b3", b.inputs[0].id)])
        engine.updateNodeParams("as-t3", { value: 10 } as Partial<NodeParamsMap[NodeType]>)

        await engine.execute()
        // Upstream parked → downstream skipped, still dirty, no output.
        expect(engine.getState().nodeStates.get("as-t3")).toBe("executing")
        expect(engine.getState().nodeStates.get("as-b3")).toBe("dirty")
        expect(engine.getNodeOutput("as-b3", "out-image")).toBeNull()

        await tickUntil(engine, () => engine.getNodeOutput("as-t3", "out-value") !== null,
            "as-t3 upstream to settle past the parked node (#304)", 1000)
        // Upstream delivered (10*2+5 = 25); downstream needs the wake pass.
        expect((engine.getNodeOutput("as-t3", "out-value") as { value?: number } | null)?.value).toBe(25)
        await engine.execute()
        expect((engine.getNodeOutput("as-b3", "out-image") as { value?: number } | null)?.value).toBe(26)
        expect(engine.getState().nodeStates.get("as-b3")).toBe("clean")
    })
})

// #304 P2.2a: Budgeted Epoch Slicing

describe("#304 P2.2a: budgeted epoch slicing", () => {
    function chain4(prefix: string): { nodes: ExecutableNode[]; conns: Connection[] } {
        const a = createExecNode(`${prefix}-a`, "noise")
        const b = createExecNode(`${prefix}-b`, "blur")
        const c = createExecNode(`${prefix}-c`, "invert")
        const d = createExecNode(`${prefix}-d`, "blur")
        return {
            nodes: [a, b, c, d],
            conns: [
                connect(a.id, a.outputs[0].id, b.id, b.inputs[0].id),
                connect(b.id, b.outputs[0].id, c.id, c.inputs[0].id),
                connect(c.id, c.outputs[0].id, d.id, d.inputs[0].id),
            ],
        }
    }

    function allClean(engine: NativePipelineEngine, nodes: ExecutableNode[]): boolean {
        return nodes.every(
            (n) => engine.getNodeOutput(n.id, n.outputs[0].id) !== null
                && engine.getState().nodeStates.get(n.id) === "clean",
        )
    }

    test("auto-scheduled pass completes across one-node slices (native ticks)", async () => {
        // sliceBudgetMs 0 → exactly one node per slice; the native Tick
        // runs one slice per App::Update frame.
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 10, sliceBudgetMs: 0 })
        const { nodes, conns } = chain4("sl1")
        engine.setGraph(nodes, conns)

        await tickUntil(engine, () => allClean(engine, nodes),
            "the auto-scheduled pass to clean every node across slices (#304 P2.2a)", 1000)
        expect(allClean(engine, nodes)).toBe(true)
        const stats = engine.handle.getSchedulerStats()
        expect(stats.epochsStarted).toBeGreaterThanOrEqual(1)
        // One slice per node minimum (4 dirty nodes).
        expect(stats.slicesRun).toBeGreaterThanOrEqual(4)
    })

    test("mutations mid-epoch supersede it; the world converges on latest state", async () => {
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 10, sliceBudgetMs: 0 })
        const { nodes, conns } = chain4("sl2")
        engine.setGraph(nodes, conns)
        // Land a param change + a topology change while the first epoch
        // is (very likely) still slicing — RequestExecution marks the
        // epoch for restart, TopologyGeneration aborts it; either way
        // the scheduler must converge on the final graph.
        engine.updateNodeParams(nodes[0].id, { benchTick: 7 } as Partial<NodeParamsMap[NodeType]>)
        const extra = createExecNode("sl2-e", "invert")
        engine.addNode(extra)
        engine.addConnection(connect(nodes[3].id, nodes[3].outputs[0].id, extra.id, extra.inputs[0].id))

        const everything = [...nodes, extra]
        await tickUntil(engine, () => allClean(engine, everything),
            "the superseded epoch to converge on latest state (#304 P2.2a)", 1000)
        expect(allClean(engine, everything)).toBe(true)
    })
})

// #305 P3: Epoch Snapshot + Dirty-Stamp Staleness Gate

describe("#305 P3: epoch snapshot staleness gate", () => {
    // Numeric chain so the assertion is value-exact: "time" emits
    // params.value; "blur" emits input + params.add (default 1).
    function chainValueResolver(): NodeResolver {
        return {
            getDefinition: (type: string) => {
                if (type === "time") {
                    return {
                        type: "time",
                        ports: { inputs: [], outputs: [{ id: "out-value", name: "Value", type: "number" }] },
                        getDefaultParams: () => ({}),
                        execute: async (params: Record<string, unknown>) => {
                            const v = typeof params.value === "number" ? params.value : 0
                            return [{ portId: "out-value", output: { type: "number", value: v } }]
                        },
                    } as unknown as PipelineNodeDefinition
                }
                if (type === "blur") {
                    return {
                        type: "blur",
                        ports: {
                            inputs: [{ id: "in-image", name: "In", type: "number" }],
                            outputs: [{ id: "out-image", name: "Out", type: "number" }],
                        },
                        getDefaultParams: () => ({}),
                        execute: async (params: Record<string, unknown>, ctx: { getInput(id: string): unknown }) => {
                            const input = ctx.getInput("in-image") as { value?: number } | null
                            const v = input && typeof input.value === "number" ? input.value : 0
                            const add = typeof params.add === "number" ? params.add : 1
                            return [{ portId: "out-image", output: { type: "number", value: v + add } }]
                        },
                    } as unknown as PipelineNodeDefinition
                }
                return getNodeRegistry().get(type as never) as unknown as PipelineNodeDefinition | undefined
            },
        }
    }

    test("a param change mid-epoch on a not-yet-processed node converges to the NEW value", async () => {
        // The epoch reads an immutable snapshot since P3. The hazard the
        // dirty-stamp gate closes: node params change AFTER capture but
        // BEFORE the epoch's cursor reaches the node — executing with
        // snapshot params and settling Clean would strand the new params
        // unexecuted (the restart epoch would skip the "clean" node).
        const engine = new NativePipelineEngine(
            { autoExecute: true, debounceMs: 10, sliceBudgetMs: 0 },
            chainValueResolver(),
        )
        // chainValueResolver stubs "blur" — opt out of the native blur
        // executor (AGR P3.2) so the stub runs.
        engine.handle.setNativeExecutorsEnabled(false)
        const t = createExecNode("sg-t", "time")
        const b1 = createExecNode("sg-b1", "blur")
        const b2 = createExecNode("sg-b2", "blur")
        const b3 = createExecNode("sg-b3", "blur")
        engine.setGraph([t, b1, b2, b3], [
            connect("sg-t", "out-value", "sg-b1", "in-image"),
            connect("sg-b1", "out-image", "sg-b2", "in-image"),
            connect("sg-b2", "out-image", "sg-b3", "in-image"),
        ])
        engine.updateNodeParams("sg-t", { value: 10 } as Partial<NodeParamsMap[NodeType]>)

        // Mid-epoch window: head settled, tail (one node per slice) not, so t
        // is clean while b2 is not yet. The epoch can race past it, so this
        // wait is best-effort and bounded (#664; unbounded it would hang
        // whenever the window is missed). Missing it only lands the mutation
        // below after the epoch instead of during it; the convergence
        // assertions still hold.
        await observeBriefly(() => {
            const st = engine.getState().nodeStates
            return st.get("sg-t") === "clean" && st.get("sg-b2") !== "clean"
        })
        // b3 is still unprocessed in the running epoch — change its params.
        engine.updateNodeParams("sg-b3", { add: 100 } as unknown as Partial<NodeParamsMap[NodeType]>)

        // Converge: 10 + 1 + 1 + 100. A stale-clean b3 would read 13
        // (old add) and never re-execute.
        await tickUntil(engine, () => {
            const out = engine.getNodeOutput("sg-b3", "out-image") as { value?: number } | null
            return engine.getState().nodeStates.get("sg-b3") === "clean" && out?.value === 112
        }, "sg-b3 to converge on the NEW upstream value after a mid-epoch param change (#305)", 1000,
            () => ({
                nodeState: engine.getState().nodeStates.get("sg-b3") ?? null,
                output: engine.getNodeOutput("sg-b3", "out-image"),
                epochsStarted: diagEpochsStarted(engine),
                states: [...engine.getState().nodeStates.entries()].map(([k, v]) => `${k}=${v}`).join(","),
            }))
        // One assertion carrying both readings: a bare `expect(x).toBe(112)`
        // here says nothing about the node's state, and the state is half the
        // claim (#671).
        const out = engine.getNodeOutput("sg-b3", "out-image") as { value?: number } | null
        const state = engine.getState().nodeStates.get("sg-b3") ?? "<none>"
        expect(`value=${out?.value} state=${state}`).toBe("value=112 state=clean")
    })

    test("a param change DURING a slice (reentrant executor mutation) cannot stale-clean a later node", async () => {
        // The between-slices case above is also protected by the epoch
        // restart; this is the case only the dirty-stamp gate covers: a
        // mutation landing while a multi-node slice is running, against
        // a node later in the SAME slice. The node's snapshot params are
        // stale by the time the cursor reaches it; without the gate it
        // executes them and settles Clean, the restart epoch skips it,
        // and the new params are stranded forever. This is the exact
        // shape of concurrent mid-slice mutations once the eval thread
        // lands (#305 P3.1).
        let engineRef: NativePipelineEngine | null = null
        let mutated = false
        const resolver = chainValueResolver()
        const baseGet = resolver.getDefinition.bind(resolver)
        resolver.getDefinition = (type: string) => {
            const def = baseGet(type)
            if (type === "blur" && def) {
                const baseExec = (def as unknown as { execute: Function }).execute
                return {
                    ...(def as object),
                    execute: async (params: Record<string, unknown>, ctx: { nodeId?: string; getInput(id: string): unknown }) => {
                        // First execution of rb-b1 mutates rb-b3 mid-slice.
                        if (!mutated && engineRef && (ctx as { nodeId?: string }).nodeId === "rb-b1") {
                            mutated = true
                            engineRef.updateNodeParams("rb-b3", { add: 100 } as unknown as Partial<NodeParamsMap[NodeType]>)
                        }
                        return baseExec(params, ctx)
                    },
                } as unknown as PipelineNodeDefinition
            }
            return def
        }
        // Big slice budget → the whole chain runs in ONE slice, so the
        // reentrant mutation lands before rb-b3's turn in that slice.
        const engine = new NativePipelineEngine(
            { autoExecute: true, debounceMs: 10, sliceBudgetMs: 50 },
            resolver,
        )
        // Stubbed "blur" again — bypass the native executor.
        engine.handle.setNativeExecutorsEnabled(false)
        engineRef = engine
        const t = createExecNode("rb-t", "time")
        const b1 = createExecNode("rb-b1", "blur")
        const b2 = createExecNode("rb-b2", "blur")
        const b3 = createExecNode("rb-b3", "blur")
        engine.setGraph([t, b1, b2, b3], [
            connect("rb-t", "out-value", "rb-b1", "in-image"),
            connect("rb-b1", "out-image", "rb-b2", "in-image"),
            connect("rb-b2", "out-image", "rb-b3", "in-image"),
        ])
        engine.updateNodeParams("rb-t", { value: 10 } as Partial<NodeParamsMap[NodeType]>)

        // Converge: 10 + 1 + 1 + 100. A stale-cleaned rb-b3 stays at 13.
        await tickUntil(engine, () => {
            const out = engine.getNodeOutput("rb-b3", "out-image") as { value?: number } | null
            return engine.getState().nodeStates.get("rb-b3") === "clean" && out?.value === 112
        }, "rb-b3 to converge after a reentrant mid-slice mutation (#305)", 1000,
            () => ({
                nodeState: engine.getState().nodeStates.get("rb-b3") ?? null,
                output: engine.getNodeOutput("rb-b3", "out-image"),
                epochsStarted: diagEpochsStarted(engine),
                states: [...engine.getState().nodeStates.entries()].map(([k, v]) => `${k}=${v}`).join(","),
            }))
        expect(mutated).toBe(true)
        const out = engine.getNodeOutput("rb-b3", "out-image") as { value?: number } | null
        expect(out?.value).toBe(112)
    })
})

// #304 P2.4: Batched Settle Delivery

describe("#304 P2.4: batched settle delivery", () => {
    function chainB(prefix: string): { nodes: ExecutableNode[]; conns: Connection[] } {
        const a = createExecNode(`${prefix}-a`, "noise")
        const b = createExecNode(`${prefix}-b`, "blur")
        const c = createExecNode(`${prefix}-c`, "invert")
        const d = createExecNode(`${prefix}-d`, "blur")
        return {
            nodes: [a, b, c, d],
            conns: [
                connect(a.id, a.outputs[0].id, b.id, b.inputs[0].id),
                connect(b.id, b.outputs[0].id, c.id, c.inputs[0].id),
                connect(c.id, c.outputs[0].id, d.id, d.inputs[0].id),
            ],
        }
    }

    test("sliced pass: one delivery per settling slice, outputs inline, nodeComplete preserved", async () => {
        const engine = new NativePipelineEngine({ autoExecute: true, debounceMs: 10, sliceBudgetMs: 0 })
        const deliveries: NodeExecutionResult[][] = []
        const completes: string[] = []
        engine.on("passDelivery", (batch) => deliveries.push(batch as NodeExecutionResult[]))
        engine.on("nodeComplete", (r) => completes.push((r as NodeExecutionResult).nodeId))

        const { nodes, conns } = chainB("bd1")
        engine.setGraph(nodes, conns)
        await tickUntil(engine, () => completes.length >= 4,
            "all four nodes to report nodeComplete across slices (#304 P2.4)", 1000)

        // One-node slices → one delivery per settling slice, one record
        // each, outputs INLINE (no per-port FFI to read them).
        expect(deliveries.length).toBe(4)
        for (const batch of deliveries) {
            expect(batch.length).toBe(1)
            expect(batch[0].outputs.length).toBeGreaterThan(0)
        }
        expect(completes.length).toBe(4)
        for (const n of nodes) expect(completes).toContain(n.id)
    })

    test("sync execute(): one batch carrying every settled node; force re-run arrives fromCache", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const deliveries: NodeExecutionResult[][] = []
        engine.on("passDelivery", (batch) => deliveries.push(batch as NodeExecutionResult[]))

        const { nodes, conns } = chainB("bd2")
        engine.setGraph(nodes, conns)
        await engine.execute()
        expect(deliveries.length).toBe(1)
        expect(deliveries[0].length).toBe(4)
        expect(deliveries[0].every((r) => !r.fromCache)).toBe(true)

        // Force pass with unchanged params: every node settles as a cache
        // hit — delivered in one batch with fromCache=true and the SAME
        // inline outputs.
        await engine.execute({ force: true })
        expect(deliveries.length).toBe(2)
        expect(deliveries[1].length).toBe(4)
        expect(deliveries[1].every((r) => r.fromCache)).toBe(true)
        expect(deliveries[1].every((r) => r.outputs.length > 0)).toBe(true)
    })

    test("async settle delivers its own batch-of-one", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, asyncTestResolver(10))
        const deliveries: NodeExecutionResult[][] = []
        engine.on("passDelivery", (batch) => deliveries.push(batch as NodeExecutionResult[]))

        const t = createExecNode("bd3-t", "time")
        engine.setGraph([t], [])
        engine.updateNodeParams("bd3-t", { value: 3 } as Partial<NodeParamsMap[NodeType]>)
        await engine.execute() // parks; nothing settled → no delivery yet
        expect(deliveries.length).toBe(0)

        await tickUntil(engine, () => deliveries.length > 0,
            "the async settle to deliver its own batch-of-one (#304 P2.4)", 1000)
        expect(deliveries.length).toBe(1)
        expect(deliveries[0].length).toBe(1)
        expect(deliveries[0][0].nodeId).toBe("bd3-t")
        expect((deliveries[0][0].outputs[0]?.output as { value?: number } | undefined)?.value).toBe(11)
    })
})

