// Native magerie.pipeline binding tests (#141 P1).
//
// State-only contract — P1 ships the lifecycle, instance state map,
// tombstone LRU, error map, dirty flags, external-keepalive refcount,
// and event subscription. The execution scheduler (P4) and output
// cache (P2) ride on top. Output access tests use the
// `_seedOutputForTests` test hook because the cache .set path
// doesn't land until P2.

import { describe, test, expect } from "./framework"
import type {
    NativePipelineConfig,
    NativeNodePortOutput,
    NativePipelineEvent,
    PipelineHandle,
} from "../src/magerie"

function withPipeline(fn: (p: PipelineHandle) => void, opts?: NativePipelineConfig): void {
    if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
    const p = magerie.pipeline.create(opts)!
    try { fn(p) } finally { p.release() }
}

describe("magerie.pipeline — lifecycle + registry", () => {
    test("create assigns unique ids", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const a = magerie.pipeline.create()!
        const b = magerie.pipeline.create()!
        try {
            expect(a.id).not.toBe(b.id)
            const list = magerie.pipeline.list()
            expect(list).toContain(a.id)
            expect(list).toContain(b.id)
        } finally {
            a.release()
            b.release()
        }
    })

    test("get resolves a live id; null for unknown", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const a = magerie.pipeline.create()!
        try {
            const same = magerie.pipeline.get(a.id)
            expect(same).not.toBeNull()
            expect(same?.id).toBe(a.id)
            expect(magerie.pipeline.get("nope")).toBeNull()
        } finally {
            a.release()
        }
    })

    test("release makes the handle invalid (subsequent ops no-op)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create()!
        const pid = p.id
        p.release()
        expect(magerie.pipeline.get(pid)).toBeNull()
        // Operations on the released handle should be safe no-ops.
        p.markNodeDirty("foo")
        expect(p.getNodeState("foo")).toBe("clean")
    })
})

describe("magerie.pipeline — dirty tracking", () => {
    test("clean by default; markNodeDirty flips state", () => withPipeline(p => {
        expect(p.getNodeState("nodeA")).toBe("clean")
        p.markNodeDirty("nodeA")
        expect(p.getNodeState("nodeA")).toBe("dirty")
    }))

    test("markAllDirty walks every node touched so far", () => withPipeline(p => {
        p.markNodeDirty("a")
        p.markNodeDirty("b")
        p.setNodeInstanceState("c", "k", `"v"`)  // touches c via state
        p.markAllDirty()
        expect(p.getNodeState("a")).toBe("dirty")
        expect(p.getNodeState("b")).toBe("dirty")
        expect(p.getNodeState("c")).toBe("dirty")
    }))
})

describe("magerie.pipeline — instance state", () => {
    test("set/get round-trip JSON strings", () => withPipeline(p => {
        p.setNodeInstanceState("n1", "smoothState", `{"frames":[1,2,3]}`)
        expect(p.getNodeInstanceState("n1", "smoothState")).toBe(`{"frames":[1,2,3]}`)
    }))

    test("getNodeInstanceStateKeys lists all keys for a node", () => withPipeline(p => {
        p.setNodeInstanceState("n1", "k1", `"a"`)
        p.setNodeInstanceState("n1", "k2", `"b"`)
        p.setNodeInstanceState("n1", "k3", `"c"`)
        const keys = p.getNodeInstanceStateKeys("n1").sort()
        expect(keys).toEqual(["k1", "k2", "k3"])
    }))

    test("setting empty string clears a key", () => withPipeline(p => {
        p.setNodeInstanceState("n1", "k1", `"a"`)
        expect(p.getNodeInstanceState("n1", "k1")).toBe(`"a"`)
        p.setNodeInstanceState("n1", "k1", "")
        expect(p.getNodeInstanceState("n1", "k1")).toBe("")
    }))
})

describe("magerie.pipeline — tombstone LRU", () => {
    test("tombstoneNode → restoreTombstone round-trips instance state", () => withPipeline(p => {
        p.setNodeInstanceState("n1", "paintCanvasTextureId:layer-1", `"tex-123"`)
        p.tombstoneNode("n1")
        expect(p.getNodeInstanceState("n1", "paintCanvasTextureId:layer-1")).toBe("")
        expect(p.tombstoneCount()).toBe(1)

        const restored = p.restoreTombstone("n1")
        expect(restored).toBe(true)
        expect(p.getNodeInstanceState("n1", "paintCanvasTextureId:layer-1")).toBe(`"tex-123"`)
        expect(p.tombstoneCount()).toBe(0)
    }))

    test("tombstone LRU honours maxRemovedInstanceStates cap (3)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({ maxRemovedInstanceStates: 3 })!
        try {
            const dropped: string[][] = []
            for (let i = 0; i < 5; i++) {
                p.setNodeInstanceState(`n${i}`, "k", `"v${i}"`)
                dropped.push(p.tombstoneNode(`n${i}`))
            }
            // Cap is 3, so oldest 2 should be evicted (n0, n1), each
            // reported by the tombstone that pushed it out.
            expect(dropped).toEqual([[], [], [], ["n0"], ["n1"]])
            expect(p.tombstoneCount()).toBe(3)
            expect(p.restoreTombstone("n0")).toBe(false)
            expect(p.restoreTombstone("n1")).toBe(false)
            expect(p.restoreTombstone("n2")).toBe(true)
            expect(p.restoreTombstone("n3")).toBe(true)
            expect(p.restoreTombstone("n4")).toBe(true)
        } finally {
            p.release()
        }
    })

    test("purgeRemovedInstanceStates wipes all tombstones", () => withPipeline(p => {
        p.setNodeInstanceState("n1", "k", `"v"`)
        p.tombstoneNode("n1")
        p.setNodeInstanceState("n2", "k", `"v"`)
        p.tombstoneNode("n2")
        expect(p.tombstoneCount()).toBe(2)
        p.purgeRemovedInstanceStates()
        expect(p.tombstoneCount()).toBe(0)
        expect(p.restoreTombstone("n1")).toBe(false)
    }))
})

describe("magerie.pipeline — error tracking", () => {
    test("seed error → state=errored + error message readable", () => withPipeline(p => {
        // _seedErrorForTests is the P1 test surface; P4's scheduler
        // will call this from executor failures.
        const ph = p as unknown as { _seedErrorForTests(n: string, m: string): void }
        ph._seedErrorForTests("badNode", "shader compile failed")
        expect(p.getNodeState("badNode")).toBe("errored")
        expect(p.getNodeError("badNode")).toBe("shader compile failed")
    }))

    test("markNodeDirty clears stale error", () => withPipeline(p => {
        const ph = p as unknown as { _seedErrorForTests(n: string, m: string): void }
        ph._seedErrorForTests("n1", "oops")
        expect(p.getNodeError("n1")).toBe("oops")
        p.markNodeDirty("n1")
        expect(p.getNodeError("n1")).toBe("")
    }))
})

describe("magerie.pipeline — content-addressed cache (P2)", () => {
    test("buildCacheKey returns canonical composite", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const k = magerie.pipeline.buildCacheKey("blur", "ph1", "ih1", 256, 256)
        expect(k).toBe("blur|ph1|ih1|256x256")
    })

    test("cacheSet / cacheHas / cacheGetByKey round-trips outputs", () => withPipeline(p => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const k = magerie.pipeline.buildCacheKey("blur", "p1", "i1", 64, 64)
        const outs: NativeNodePortOutput[] = [
            { portId: "out-image", textureId: "tex-1", valueJson: "", byteSize: 1024 },
        ]
        expect(p.cacheHas(k)).toBe(false)
        p.cacheSet(k, "node-A", outs, 1024)
        expect(p.cacheHas(k)).toBe(true)
        const got = p.cacheGetByKey(k)
        expect(got.length).toBe(1)
        expect(got[0].textureId).toBe("tex-1")
    }))

    test("cacheGetByKey is a miss → bumps misses counter; hit bumps hits", () => withPipeline(p => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const k = magerie.pipeline.buildCacheKey("noise", "pa", "ia", 64, 64)
        p.cacheGetByKey(k)  // miss
        p.cacheSet(k, "n", [{ portId: "p", textureId: "t", valueJson: "", byteSize: 1 }], 1)
        p.cacheGetByKey(k)  // hit
        p.cacheGetByKey(k)  // hit
        const s = p.getCacheStats()
        expect(s.hits).toBe(2)
        expect(s.misses).toBe(1)
    }))

    test("LRU: entries cap evicts oldest HISTORY; current outputs are pinned", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({ maxCacheEntries: 3 })!
        try {
            const evicted: string[] = []
            p.onChange(ev => {
                if (ev.kind === "outputEvicted" && ev.textureId) evicted.push(ev.textureId)
            })
            // A static node's single entry — its CURRENT output. Oldest in
            // the LRU, but must never fall to cap pressure: the node stays
            // Clean, so nothing would re-execute it and every consumer
            // would read "No output" (the #303 Blend/GradientMap bug).
            const kStatic = magerie.pipeline.buildCacheKey("noise", "ps", "is", 1, 1)
            p.cacheSet(kStatic, "n-static", [{ portId: "p", textureId: "t-static", valueJson: "", byteSize: 1 }], 1)
            // Churn one node through 5 param variants — 4 become history.
            for (let i = 0; i < 5; i++) {
                const k = magerie.pipeline.buildCacheKey("blur", `p${i}`, "i", 1, 1)
                p.cacheSet(k, "n-churn", [{ portId: "p", textureId: `t${i}`, valueJson: "", byteSize: 1 }], 1)
            }
            // Caps are a HISTORY budget: the two current entries (static
            // + t4) are exempt from the arithmetic; the 4 history entries
            // (t0..t3) sweep oldest-first until <= 3 remain.
            expect(p.getCacheStats().entries).toBe(5)
            expect(evicted).toEqual(["t0"])
            expect(p.cacheHas(kStatic)).toBe(true)
        } finally { p.release() }
    })

    test("LRU: maxCacheBytes cap evicts oldest until under budget", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({ maxCacheEntries: 100, maxCacheBytes: 1000 })!
        try {
            // Same node throughout — older entries are reclaimable history.
            for (let i = 0; i < 5; i++) {
                const k = magerie.pipeline.buildCacheKey("g", `p${i}`, "x", 1, 1)
                p.cacheSet(k, "n-hist", [{ portId: "p", textureId: `t${i}`, valueJson: "", byteSize: 400 }], 400)
            }
            // 5 × 400 = 2000 bytes; t4 is current (exempt), history is
            // 4 × 400 = 1600 against the 1000 budget → evict t0 + t1,
            // leaving 2 history entries + the current one.
            const s = p.getCacheStats()
            expect(s.entries).toBe(3)
            expect(s.bytes).toBe(1200)
        } finally { p.release() }
    })

    test("cacheGetByKey touch reorders: LRU promotion prevents eviction", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({ maxCacheEntries: 2 })!
        try {
            // One node's history (same node id: only the newest is current).
            // History budget 2: after the 4th insert, 3 history entries
            // exceed it and the oldest unpromoted one is swept.
            const k = (i: number) => magerie.pipeline!.buildCacheKey("g", `p${i}`, "x", 1, 1)
            p.cacheSet(k(0), "n", [{ portId: "p", textureId: "t0", valueJson: "", byteSize: 1 }], 1)
            p.cacheSet(k(1), "n", [{ portId: "p", textureId: "t1", valueJson: "", byteSize: 1 }], 1)
            p.cacheSet(k(2), "n", [{ portId: "p", textureId: "t2", valueJson: "", byteSize: 1 }], 1)

            // Touch the oldest so it becomes newest.
            p.cacheGetByKey(k(0))

            // Insert one more — should evict k(1), not the promoted k(0).
            p.cacheSet(k(3), "n", [{ portId: "p", textureId: "t3", valueJson: "", byteSize: 1 }], 1)
            expect(p.cacheHas(k(0))).toBe(true)
            expect(p.cacheHas(k(1))).toBe(false)
        } finally { p.release() }
    })

    test("cacheEvictByNode drops every entry referencing a node id", () => withPipeline(p => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        // Three execute passes of the same node with different params.
        for (let i = 0; i < 3; i++) {
            const k = magerie.pipeline.buildCacheKey("blur", `p${i}`, "x", 1, 1)
            p.cacheSet(k, "doomed", [{ portId: "p", textureId: `t${i}`, valueJson: "", byteSize: 1 }], 1)
        }
        // Plus one for a different node.
        p.cacheSet(magerie.pipeline.buildCacheKey("blur", "px", "x", 1, 1), "survivor",
            [{ portId: "p", textureId: "tx", valueJson: "", byteSize: 1 }], 1)

        expect(p.getCacheStats().entries).toBe(4)
        p.cacheEvictByNode("doomed")
        expect(p.getCacheStats().entries).toBe(1)
        expect(p.getNodeOutput("doomed", "p")).toBeNull()
        expect(p.getNodeOutput("survivor", "p")?.textureId).toBe("tx")
    }))

    test("cacheSet on existing key replaces in place + emits eviction for the old textures", () => withPipeline(p => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const evicted: string[] = []
        p.onChange(ev => { if (ev.kind === "outputEvicted" && ev.textureId) evicted.push(ev.textureId) })
        const k = magerie.pipeline.buildCacheKey("blur", "p1", "i1", 1, 1)
        p.cacheSet(k, "n1", [{ portId: "p", textureId: "old", valueJson: "", byteSize: 100 }], 100)
        p.cacheSet(k, "n1", [{ portId: "p", textureId: "new", valueJson: "", byteSize: 200 }], 200)
        expect(evicted).toEqual(["old"])
        expect(p.getCacheStats().entries).toBe(1)
        expect(p.getCacheStats().bytes).toBe(200)
    }))
})

describe("magerie.pipeline — output access (cache stub)", () => {
    test("getNodeOutput returns null when nothing cached", () => withPipeline(p => {
        expect(p.getNodeOutput("n1", "out-image")).toBeNull()
    }))

    test("seeded output is queryable by (node, port)", () => withPipeline(p => {
        const ph = p as unknown as {
            _seedOutputForTests(n: string, outs: NativeNodePortOutput[]): void
        }
        ph._seedOutputForTests("n1", [
            { portId: "out-image", textureId: "tex-123", valueJson: "", byteSize: 1024 },
            { portId: "out-meta",  textureId: "",         valueJson: `{"w":256}`, byteSize: 32 },
        ])
        const a = p.getNodeOutput("n1", "out-image")
        expect(a).not.toBeNull()
        expect(a?.textureId).toBe("tex-123")
        expect(a?.byteSize).toBe(1024)

        const b = p.getNodeOutput("n1", "out-meta")
        expect(b?.valueJson).toBe(`{"w":256}`)
    }))

    test("cache stats reflect seeded outputs", () => withPipeline(p => {
        const ph = p as unknown as {
            _seedOutputForTests(n: string, outs: NativeNodePortOutput[]): void
        }
        ph._seedOutputForTests("n1", [{ portId: "p", textureId: "t1", valueJson: "", byteSize: 500 }])
        ph._seedOutputForTests("n2", [{ portId: "p", textureId: "t2", valueJson: "", byteSize: 1500 }])
        const s = p.getCacheStats()
        expect(s.entries).toBe(2)
        expect(s.bytes).toBe(2000)
    }))

    test("clearCache empties everything", () => withPipeline(p => {
        const ph = p as unknown as {
            _seedOutputForTests(n: string, outs: NativeNodePortOutput[]): void
        }
        ph._seedOutputForTests("n1", [{ portId: "p", textureId: "t", valueJson: "", byteSize: 100 }])
        p.clearCache()
        const s = p.getCacheStats()
        expect(s.entries).toBe(0)
        expect(s.bytes).toBe(0)
        expect(p.getNodeOutput("n1", "p")).toBeNull()
    }))
})

describe("magerie.pipeline — external keepalive", () => {
    test("retainTexture / releaseTexture tracks per-texture refcount", () => withPipeline(p => {
        const ph = p as unknown as { _keepaliveCountForTests(t: string): number }
        expect(ph._keepaliveCountForTests("paint-tex-1")).toBe(0)
        p.retainTexture("paint-tex-1")
        p.retainTexture("paint-tex-1")
        expect(ph._keepaliveCountForTests("paint-tex-1")).toBe(2)
        p.releaseTexture("paint-tex-1")
        expect(ph._keepaliveCountForTests("paint-tex-1")).toBe(1)
        p.releaseTexture("paint-tex-1")
        expect(ph._keepaliveCountForTests("paint-tex-1")).toBe(0)
    }))

    test("releaseTexture is idempotent past zero", () => withPipeline(p => {
        const ph = p as unknown as { _keepaliveCountForTests(t: string): number }
        p.releaseTexture("never-retained")
        expect(ph._keepaliveCountForTests("never-retained")).toBe(0)
    }))
})

describe("magerie.pipeline — playback", () => {
    test("setTime / getTime round-trip", () => withPipeline(p => {
        expect(p.getTime()).toBe(0)
        p.setTime(1.5)
        expect(p.getTime()).toBeCloseTo(1.5, 5)
    }))

    test("setIsPlaying / isPlaying", () => withPipeline(p => {
        expect(p.isPlaying()).toBe(false)
        p.setIsPlaying(true)
        expect(p.isPlaying()).toBe(true)
        p.setIsPlaying(false)
        expect(p.isPlaying()).toBe(false)
    }))
})

describe("magerie.pipeline — subscription", () => {
    test("onChange fires on markNodeDirty + tombstone + restore", () => withPipeline(p => {
        const events: NativePipelineEvent[] = []
        p.onChange(ev => events.push(ev))
        p.markNodeDirty("a")
        p.setNodeInstanceState("a", "k", `"v"`)
        p.tombstoneNode("a")
        p.restoreTombstone("a")
        const kinds = events.map(e => e.kind)
        expect(kinds).toContain("nodeDirty")
        expect(kinds).toContain("instanceStateChanged")
        expect(kinds).toContain("nodeRemoved")
        expect(kinds).toContain("nodeAdded")
    }))

    test("onChange execute() emits start + completed", () => withPipeline(p => {
        const events: NativePipelineEvent[] = []
        p.onChange(ev => events.push(ev))
        p.executeNowForTests()
        const kinds = events.map(e => e.kind)
        expect(kinds.indexOf("executionStarted")).toBeGreaterThan(-1)
        expect(kinds.indexOf("executionCompleted")).toBeGreaterThan(-1)
    }))

    test("cancel() emits executionAborted", () => withPipeline(p => {
        const events: NativePipelineEvent[] = []
        p.onChange(ev => events.push(ev))
        p.cancel()
        expect(events.some(e => e.kind === "executionAborted")).toBe(true)
    }))
})

describe("magerie.pipeline — graph binding (P1 just stores the id)", () => {
    test("bindGraph / boundGraphId round-trip", () => withPipeline(p => {
        expect(p.boundGraphId()).toBe("")
        p.bindGraph("graph-1")
        expect(p.boundGraphId()).toBe("graph-1")
    }))

    // #655. A pipeline outlives the graph it is bound to: `graph.release()`
    // destroys the GraphCore while the pipeline stays registered and keeps
    // ticking from App::Update every frame. The GraphCore* the pipeline used
    // to cache at bindGraph time was a use-after-free from that moment on,
    // and it killed one full suite run in four with a std::length_error
    // thrown out of GraphCore::Snapshot (copying NodeData strings from freed
    // memory). The pipeline must re-resolve through the registry, so a
    // released graph leaves it INERT: still bound, running nothing.
    //
    // Both live-graph read paths are covered, because both dereference it:
    // execute() walks TopologicalOrder, executeSlice() is the Snapshot() call
    // from the crash stack. Each is gated on a dispatch that really happened
    // while the graph was alive, so a silently-unwired pipeline cannot pass
    // this by doing nothing twice.
    test("a released graph leaves its bound pipeline inert, not dangling (#655)", () => withPipeline(p => {
        if (!magerie.graph) throw new Error("magerie.graph not bound")
        const g = magerie.graph.create()!
        let released = false
        try {
            p.setNativeExecutorsEnabled(false)
            // `params` is the key the binding reads (GraphBindings.cpp); a node
            // authored with `paramsJson` gets no params at all (#662).
            g.addNode({ id: "A", type: "noise", x: 0, y: 0, params: { seed: 1 } })

            const calls: string[] = []
            const settled: string[] = []
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => {
                calls.push(req.nodeId)
                return { outputs: [{ portId: "out", textureId: `tex-${req.nodeId}`, valueJson: "", byteSize: 100 }] }
            })
            // Cache-independent witness: a cache HIT still delivers a settle
            // batch, so this catches a walk that ran without calling the
            // executor.
            p.setBatchCallback(batch => { for (const b of batch) settled.push(b.nodeId) })
            p.bindGraph(g.id)

            // Liveness gate 1: the sync pass dispatches while the graph lives.
            p.markNodeDirty("A")
            p.execute()
            expect(calls).toEqual(["A"])

            // Liveness gate 2: so does the epoch-slice path. New params, or
            // the content-keyed cache would answer without a dispatch.
            calls.length = 0
            g.setNodeParams("A", { seed: 2 })
            p.markNodeDirty("A")
            p.executeSlice(16)
            expect(calls).toEqual(["A"])

            // A key nothing has executed yet, so a post-release walk could not
            // hide behind a cache hit.
            g.setNodeParams("A", { seed: 3 })

            // The graph goes away under the pipeline.
            g.release()
            released = true
            expect(magerie.graph.list().indexOf(g.id)).toBe(-1)

            calls.length = 0
            settled.length = 0
            p.markNodeDirty("A")
            p.execute()
            p.executeSlice(16)

            expect(calls).toEqual([])
            expect(settled).toEqual([])
            // Still bound — inert, not unbound. Re-creating that id would work.
            expect(p.boundGraphId()).toBe(g.id)
        } finally {
            if (!released) g.release()
        }
    }))
})

describe("magerie.pipeline — execution scheduler (P4)", () => {
    type ExecutorReq = {
        nodeId: string; nodeType: string; paramsJson: string
        inputs: NativeNodePortOutput[]
        outputWidth: number; outputHeight: number
        time: number; isPlaying: boolean
    }

    function makeGraph() {
        if (!magerie.graph) throw new Error("magerie.graph not bound")
        return magerie.graph.create()!
    }

    test("scheduler walks topo and dispatches one executor call per dirty node", () => withPipeline(p => {
        const g = makeGraph()
        try {
            // The stub executor below must receive EVERY dispatch —
            // "blur" has a native executor (AGR P3.2) that would
            // intercept it, so opt this pipeline out.
            p.setNativeExecutorsEnabled(false)
            // A → B chain: A produces, B consumes.
            g.addNode({ id: "A", type: "noise", x: 0, y: 0, params: { seed: 1 } })
            g.addNode({ id: "B", type: "blur", x: 100, y: 0, params: { radius: 3 } })
            g.connect({ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" })

            const calls: string[] = []
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[]; errorMessage?: string } => {
                calls.push(req.nodeId)
                return {
                    outputs: [{ portId: "out", textureId: `tex-${req.nodeId}`, valueJson: "", byteSize: 100 }],
                }
            })
            p.bindGraph(g.id)
            p.markNodeDirty("A")  // propagates to B via DownstreamNodes
            p.execute()

            expect(calls).toEqual(["A", "B"])
            expect(p.getNodeOutput("A", "out")?.textureId).toBe("tex-A")
            expect(p.getNodeOutput("B", "out")?.textureId).toBe("tex-B")
            expect(p.getNodeState("A")).toBe("clean")
            expect(p.getNodeState("B")).toBe("clean")
        } finally {
            g.release()
        }
    }))

    test("scheduler passes upstream outputs into downstream inputs", () => withPipeline(p => {
        const g = makeGraph()
        try {
            g.addNode({ id: "src", type: "src", x: 0, y: 0, params: {} })
            g.addNode({ id: "dst", type: "dst", x: 100, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "src", fromPortId: "out-img", toNodeId: "dst", toPortId: "in-img" })

            const dstInputs: NativeNodePortOutput[][] = []
            p.setExecutorCallback((req) => {
                if (req.nodeId === "dst") dstInputs.push(req.inputs)
                return {
                    outputs: [{ portId: req.nodeId === "src" ? "out-img" : "out", textureId: `t-${req.nodeId}`, valueJson: "", byteSize: 1 }],
                }
            })
            p.bindGraph(g.id)
            p.markNodeDirty("src")
            p.execute()

            expect(dstInputs.length).toBe(1)
            expect(dstInputs[0].length).toBe(1)
            // Input is re-keyed under the dst port; textureId comes from src's output.
            expect(dstInputs[0][0].portId).toBe("in-img")
            expect(dstInputs[0][0].textureId).toBe("t-src")
        } finally {
            g.release()
        }
    }))

    test("cache hit on second execute → no executor call, NodeCacheHit fires", () => withPipeline(p => {
        const g = makeGraph()
        try {
            g.addNode({ id: "n", type: "noise", x: 0, y: 0, params: { seed: 42 } })

            // noise now has a native executor; opt out so the custom stub runs.
            p.setNativeExecutorsEnabled(false)
            let executorCalls = 0
            p.setExecutorCallback((req) => {
                executorCalls++
                return { outputs: [{ portId: "out", textureId: "t-cached", valueJson: "", byteSize: 10 }] }
            })
            p.bindGraph(g.id)

            p.markNodeDirty("n")
            p.execute()
            expect(executorCalls).toBe(1)

            // Force dirty without changing params → cache key identical → hit.
            p.markNodeDirty("n")
            const cacheHits: string[] = []
            p.onChange(ev => { if (ev.kind === "nodeCacheHit") cacheHits.push(ev.nodeId) })
            p.execute()
            expect(executorCalls).toBe(1)  // no new dispatch
            expect(cacheHits).toContain("n")
        } finally {
            g.release()
        }
    }))

    test("executor errorMessage marks node errored + skips its downstream", () => withPipeline(p => {
        const g = makeGraph()
        try {
            g.addNode({ id: "good", type: "src", x: 0, y: 0, params: {} })
            g.addNode({ id: "bad",  type: "filt", x: 100, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "good", fromPortId: "out", toNodeId: "bad", toPortId: "in" })

            p.setExecutorCallback((req) => {
                if (req.nodeId === "bad") {
                    return { outputs: [], errorMessage: "shader compile failed" }
                }
                return { outputs: [{ portId: "out", textureId: `t-${req.nodeId}`, valueJson: "", byteSize: 1 }] }
            })
            p.bindGraph(g.id)
            p.markNodeDirty("good")  // propagates to bad

            const events: { kind: string; nodeId: string; errorMessage?: string }[] = []
            p.onChange(ev => events.push({ kind: ev.kind, nodeId: ev.nodeId, errorMessage: ev.errorMessage }))
            p.execute()

            expect(p.getNodeState("good")).toBe("clean")
            expect(p.getNodeState("bad")).toBe("errored")
            expect(p.getNodeError("bad")).toBe("shader compile failed")
            const errEvent = events.find(e => e.kind === "nodeErrored" && e.nodeId === "bad")
            expect(errEvent).not.toBeUndefined()
            expect(errEvent?.errorMessage).toBe("shader compile failed")
        } finally {
            g.release()
        }
    }))

    test("dirty propagation walks downstream transitively", () => withPipeline(p => {
        const g = makeGraph()
        try {
            // A → B → C chain.
            g.addNode({ id: "A", type: "src", x: 0,   y: 0, params: {} })
            g.addNode({ id: "B", type: "mid", x: 100, y: 0, params: {} })
            g.addNode({ id: "C", type: "out", x: 200, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" })
            g.connect({ id: "c2", fromNodeId: "B", fromPortId: "out", toNodeId: "C", toPortId: "in" })

            p.bindGraph(g.id)
            p.markNodeDirty("A")
            expect(p.getNodeState("A")).toBe("dirty")
            expect(p.getNodeState("B")).toBe("dirty")
            expect(p.getNodeState("C")).toBe("dirty")
        } finally {
            g.release()
        }
    }))

    test("execute fires lifecycle events ExecutionStarted + ExecutionCompleted", () => withPipeline(p => {
        const events: string[] = []
        p.onChange(ev => events.push(ev.kind))
        p.execute()
        const startIdx = events.indexOf("executionStarted")
        const endIdx   = events.indexOf("executionCompleted")
        expect(startIdx).toBeGreaterThan(-1)
        expect(endIdx).toBeGreaterThan(startIdx)
    }))

    test("execute with no bound graph completes cleanly without dispatching", () => withPipeline(p => {
        let calls = 0
        p.setExecutorCallback(() => { calls++; return { outputs: [] } })
        p.execute()
        expect(calls).toBe(0)
    }))

    test("clean nodes skip dispatch on re-execute", () => withPipeline(p => {
        const g = makeGraph()
        try {
            g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
            let calls = 0
            p.setExecutorCallback(() => { calls++; return { outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }] } })
            p.bindGraph(g.id)
            p.markNodeDirty("n")
            p.execute()
            p.execute()   // no fresh dirty mark
            expect(calls).toBe(1)
        } finally {
            g.release()
        }
    }))

    test("content-addressed cache hit on a different nodeId resolves via getNodeOutput", () => withPipeline(p => {
        // Cache key is `nodeType | paramsHash | inputsHash | WxH` — it
        // deliberately omits nodeId so identical-content nodes share an
        // entry. But _lastKeyByNode is per-node; without the explicit
        // override in RunExecutePass's cache-hit path, the QUERY node
        // ends up without a _lastKeyByNode entry and getNodeOutput
        // returns null. Pinned by user repro: a second Noise node on
        // the main board produced "No output" because it hit the
        // subgraph-internal Noise's cached entry.
        const g = makeGraph()
        try {
            g.addNode({ id: "first", type: "src", x: 0, y: 0, params: {} })
            g.addNode({ id: "second", type: "src", x: 0, y: 0, params: {} })

            let execCount = 0
            p.setExecutorCallback((req) => {
                execCount++
                return {
                    outputs: [{ portId: "out", textureId: "shared-tex", valueJson: "", byteSize: 1 }],
                }
            })
            p.bindGraph(g.id)

            // First execute: cache miss, executor runs once and caches.
            p.markNodeDirty("first")
            p.execute()
            expect(execCount).toBe(1)
            expect(p.getNodeOutput("first", "out")?.textureId).toBe("shared-tex")

            // Second node has identical params → same cache key → hit.
            // The executor must NOT run again — and getNodeOutput("second")
            // must still find the cached output (this is the regression).
            p.markNodeDirty("second")
            p.execute()
            expect(execCount).toBe(1)
            expect(p.getNodeOutput("second", "out")?.textureId).toBe("shared-tex")
        } finally { g.release() }
    }))

    // #662. Params are the only thing separating these three nodes: same type,
    // same default size, no inputs. So this goes red the moment addNode's
    // params stop reaching the node, which is what the whole file used to do -
    // spelling them `paramsJson`, a key the binding does not read (it reads
    // `params`, GraphBindings.cpp). It is also the only pin on the params leg
    // of the cache key, `hash(node.paramsJson)` in Pipeline.cpp: two ways to
    // fail, one for the authoring spelling and one for the key.
    test("params reach the executor and separate cache keys (#662)", () => withPipeline(p => {
        const g = makeGraph()
        try {
            p.setNativeExecutorsEnabled(false)
            g.addNode({ id: "a", type: "src", x: 0, y: 0, params: { seed: 1 } })
            g.addNode({ id: "b", type: "src", x: 0, y: 0, params: { seed: 2 } })
            g.addNode({ id: "c", type: "src", x: 0, y: 0, params: { seed: 1 } })

            const seen: string[] = []
            p.setExecutorCallback((req) => {
                seen.push(req.paramsJson)
                return { outputs: [{ portId: "out", textureId: "tex", valueJson: "", byteSize: 1 }] }
            })
            p.bindGraph(g.id)

            // What was authored is what the executor is handed.
            p.markNodeDirty("a")
            p.execute()
            expect(seen.length).toBe(1)
            expect(seen[0].indexOf(`"seed":1`)).toBeGreaterThan(-1)

            // Different params, so a different key, so a real dispatch.
            p.markNodeDirty("b")
            p.execute()
            expect(seen.length).toBe(2)
            expect(seen[1].indexOf(`"seed":2`)).toBeGreaterThan(-1)

            // Identical params to `a`, so the cache answers and nothing runs.
            p.markNodeDirty("c")
            p.execute()
            expect(seen.length).toBe(2)
        } finally { g.release() }
    }))

    test("GetNodeOutput handles prefixed conn.fromPortId (production format)", () => withPipeline(p => {
        const g = makeGraph()
        try {
            // Production connections store port ids as `<nodeId>-<shortId>`
            // (see js/src/pipeline/NativePipelineEngine.ts:884 comment) while
            // executors return short ids. The scheduler must strip the
            // prefix when looking up outputs, otherwise downstream nodes
            // get empty inputs and produce no output.
            g.addNode({ id: "src", type: "src", x: 0, y: 0, params: {} })
            g.addNode({ id: "dst", type: "dst", x: 100, y: 0, params: {} })
            g.connect({
                id: "c1",
                fromNodeId: "src", fromPortId: "src-out-img",    // PREFIXED
                toNodeId: "dst",   toPortId:   "dst-in-img",     // PREFIXED
            })

            const dstInputs: NativeNodePortOutput[][] = []
            p.setExecutorCallback((req) => {
                if (req.nodeId === "dst") dstInputs.push(req.inputs)
                // Executors return SHORT port ids (matching node def).
                const out = req.nodeId === "src" ? "out-img" : "out"
                return {
                    outputs: [{ portId: out, textureId: `t-${req.nodeId}`, valueJson: "", byteSize: 1 }],
                }
            })
            p.bindGraph(g.id)
            p.markNodeDirty("src")
            p.execute()

            expect(dstInputs.length).toBe(1)
            expect(dstInputs[0].length).toBe(1)
            // Input is re-keyed under conn.toPortId (prefixed in this test).
            expect(dstInputs[0][0].portId).toBe("dst-in-img")
            // textureId from the upstream node's short-port output.
            expect(dstInputs[0][0].textureId).toBe("t-src")
        } finally {
            g.release()
        }
    }))
})

describe("magerie.pipeline — per-node output sizing (P5-pre)", () => {
    function makeGraph() {
        if (!magerie.graph) throw new Error("magerie.graph not bound")
        return magerie.graph.create()!
    }

    test("setNodeOutputSize feeds outputWidth/outputHeight on ExecuteRequest", () => withPipeline(p => {
        const g = makeGraph()
        try {
            g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
            const sizes: { w: number; h: number }[] = []
            p.setExecutorCallback((req) => {
                sizes.push({ w: req.outputWidth, h: req.outputHeight })
                return { outputs: [{ portId: "out", textureId: `t-${sizes.length}`, valueJson: "", byteSize: 1 }] }
            })
            p.bindGraph(g.id)
            p.setNodeOutputSize("n", 256, 384)
            p.markNodeDirty("n")
            p.execute()
            expect(sizes).toEqual([{ w: 256, h: 384 }])
        } finally { g.release() }
    }))

    test("different sizes for the same node produce distinct cache entries", () => withPipeline(p => {
        const g = makeGraph()
        try {
            g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
            let calls = 0
            p.setExecutorCallback((req) => {
                calls++
                return { outputs: [{ portId: "out", textureId: `t-${req.outputWidth}`, valueJson: "", byteSize: 1 }] }
            })
            p.bindGraph(g.id)

            p.setNodeOutputSize("n", 256, 256)
            p.markNodeDirty("n")
            p.execute()
            expect(calls).toBe(1)

            // New size → new cache key → executor fires again.
            p.setNodeOutputSize("n", 512, 512)
            p.markNodeDirty("n")
            p.execute()
            expect(calls).toBe(2)

            // Back to 256 → cache hit on the original entry, no fresh dispatch.
            p.setNodeOutputSize("n", 256, 256)
            p.markNodeDirty("n")
            p.execute()
            expect(calls).toBe(2)
        } finally { g.release() }
    }))

    test("clearNodeOutputSize reverts to config default", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({ defaultOutputWidth: 800, defaultOutputHeight: 600 })!
        try {
            const g = makeGraph()
            try {
                g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
                const sizes: { w: number; h: number }[] = []
                p.setExecutorCallback((req) => {
                    sizes.push({ w: req.outputWidth, h: req.outputHeight })
                    return { outputs: [{ portId: "out", textureId: `t-${sizes.length}`, valueJson: "", byteSize: 1 }] }
                })
                p.bindGraph(g.id)

                p.setNodeOutputSize("n", 128, 128)
                p.markNodeDirty("n")
                p.execute()
                expect(sizes[0]).toEqual({ w: 128, h: 128 })

                p.clearNodeOutputSize("n")
                p.markNodeDirty("n")
                p.execute()
                expect(sizes[1]).toEqual({ w: 800, h: 600 })
            } finally { g.release() }
        } finally { p.release() }
    })

    test("setNodeOutputSize with width=0 clears the override", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({ defaultOutputWidth: 1024, defaultOutputHeight: 1024 })!
        try {
            const g = makeGraph()
            try {
                g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
                const sizes: { w: number; h: number }[] = []
                p.setExecutorCallback((req) => {
                    sizes.push({ w: req.outputWidth, h: req.outputHeight })
                    return { outputs: [{ portId: "out", textureId: `t-${sizes.length}`, valueJson: "", byteSize: 1 }] }
                })
                p.bindGraph(g.id)

                p.setNodeOutputSize("n", 200, 200)
                p.setNodeOutputSize("n", 0, 200)  // zero width → clears
                p.markNodeDirty("n")
                p.execute()
                expect(sizes[0]).toEqual({ w: 1024, h: 1024 })
            } finally { g.release() }
        } finally { p.release() }
    })

    // AGR P5.2: play/pause no longer changes resolved output sizes, so a
    // toggle can't re-key the cache. The headline proof: warm a node at
    // rest, then dirty it WHILE PLAYING — the key is unchanged (still the
    // default tier), so the scheduler cache-HITS instead of re-executing.
    // Under the old implicit-downscale behavior this would have re-keyed
    // to the playback tier and dispatched a second time.
    test("setIsPlaying does not change output size (no cache flush on toggle)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({
            defaultOutputWidth: 1024, defaultOutputHeight: 1024,
        })!
        try {
            const g = makeGraph()
            try {
                g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
                const sizes: { w: number; h: number }[] = []
                p.setExecutorCallback((req) => {
                    sizes.push({ w: req.outputWidth, h: req.outputHeight })
                    return { outputs: [{ portId: "out", textureId: `t-${sizes.length}`, valueJson: "", byteSize: 1 }] }
                })
                p.bindGraph(g.id)

                // Warm at rest → default tier, one dispatch.
                p.setIsPlaying(false)
                p.markNodeDirty("n")
                p.execute()
                expect(sizes).toEqual([{ w: 1024, h: 1024 }])

                // Dirty while playing → same key (size unchanged) → cache
                // HIT, NO second dispatch. (Old behavior: 256² re-key + dispatch.)
                p.setIsPlaying(true)
                p.markNodeDirty("n")
                p.execute()
                expect(sizes).toEqual([{ w: 1024, h: 1024 }])  // still one entry

                // Back to paused → still the same tier, still a hit.
                p.setIsPlaying(false)
                p.markNodeDirty("n")
                p.execute()
                expect(sizes).toEqual([{ w: 1024, h: 1024 }])
            } finally { g.release() }
        } finally { p.release() }
    })

    test("per-node override beats the default size tier", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const p = magerie.pipeline.create({
            defaultOutputWidth: 1024, defaultOutputHeight: 1024,
        })!
        try {
            const g = makeGraph()
            try {
                g.addNode({ id: "n", type: "src", x: 0, y: 0, params: {} })
                const sizes: { w: number; h: number }[] = []
                p.setExecutorCallback((req) => {
                    sizes.push({ w: req.outputWidth, h: req.outputHeight })
                    return { outputs: [{ portId: "out", textureId: `t-${sizes.length}`, valueJson: "", byteSize: 1 }] }
                })
                p.bindGraph(g.id)
                p.setNodeOutputSize("n", 2048, 2048)  // Image natural size beats default
                p.markNodeDirty("n")
                p.execute()
                expect(sizes[0]).toEqual({ w: 2048, h: 2048 })
            } finally { g.release() }
        } finally { p.release() }
    })
})

describe("magerie.pipeline — markAllDirty over bound graph (P5-pre)", () => {
    test("dirties every graph node, even untouched ones", () => withPipeline(p => {
        if (!magerie.graph) throw new Error("magerie.graph not bound")
        const g = magerie.graph.create()!
        try {
            g.addNode({ id: "A", type: "src", x: 0, y: 0, params: {} })
            g.addNode({ id: "B", type: "src", x: 0, y: 0, params: {} })
            g.addNode({ id: "C", type: "src", x: 0, y: 0, params: {} })
            p.bindGraph(g.id)
            // No prior markNodeDirty or instance-state writes — the
            // graph-side enumeration is the only path that can mark
            // these dirty.
            p.markAllDirty()
            expect(p.getNodeState("A")).toBe("dirty")
            expect(p.getNodeState("B")).toBe("dirty")
            expect(p.getNodeState("C")).toBe("dirty")
        } finally { g.release() }
    }))

    test("merges touched-state and bound-graph node sets", () => withPipeline(p => {
        if (!magerie.graph) throw new Error("magerie.graph not bound")
        const g = magerie.graph.create()!
        try {
            g.addNode({ id: "graph-only", type: "src", x: 0, y: 0, params: {} })
            p.bindGraph(g.id)
            p.setNodeInstanceState("touched-only", "k", `"v"`)  // not in graph
            p.markAllDirty()
            expect(p.getNodeState("graph-only")).toBe("dirty")
            expect(p.getNodeState("touched-only")).toBe("dirty")
        } finally { g.release() }
    }))
})
