// Native subgraph re-entry: AGR P5.1.2 (#321).
//
// `magerie.pipeline.setNativeSubgraphEnabled(true)` makes the native
// scheduler run a subgraph node's interior through THIS scheduler,
// re-entered with a child context: external inputs are seeded into the
// exported-input interior nodes, every interior node is dispatched +
// cached individually by its bare UUID, and the exported-output interior
// nodes are collected into the subgraph node's own cache entry under the
// `<sgId>-out-<interiorId>` port scheme. Default ON since P5.1.3;
// opting OFF routes through the JS `executeSubgraph` fallback (here,
// the node's own "subgraph" executor).
//
// These tests drive the native PipelineHandle directly with a controlled
// executor callback (the contract `NativePipelineEngine.dispatchExecutor`
// fulfils in production), pinning the C++ re-entry path (Pipeline.cpp
// `ExecuteSubgraphReentrantly`) at the boundary P5.1.2 changes, without the
// full instance-state + node-definition stack.
//
// Pinned invariants:
//   1. Flag OFF: the subgraph node's own executor runs; interior nodes
//      are NEVER dispatched by the scheduler (JS fallback owns it).
//   2. Flag ON: the interior nodes ARE dispatched individually; the
//      subgraph node's own executor is NEVER called.
//   3. A/B parity: the subgraph node's output value is identical under
//      OFF and ON for the same external input.
//   4. Injected external input flows into the exported-input interior.
//   5. Per-interior caching: re-executing with unchanged inputs hits the
//      interior cache (no fresh interior dispatch).
//   6. Nested depth: a subgraph whose interior contains another subgraph
//      recurses through the same path.

import { describe, test, expect, beforeEach } from "./framework"
import type {
    GraphHandle,
    PipelineHandle,
    GraphNodeData,
    NativeExecuteRequest,
    NativeExecutorResult,
} from "../src/magerie"

// Schemas
// "number": single scalar in/out value port (mirrors the exported Number
// primitive). "subgraph": dynamic ports, declared per-instance below.

function registerSchemas(h: GraphHandle): void {
    h.registerNodeType({
        type: "number",
        inputs: [{ id: "in-value", type: "number" }],
        outputs: [{ id: "out-value", type: "number" }],
    })
    h.registerNodeType({ type: "subgraph", inputs: [], outputs: [] })
}

// A scalar number node. `value` falls back to its param when no input is
// wired; an inbound (or injected) `in-value` overrides it — the exported
// primitive's pass-through behavior.
function numberNode(id: string, value: number, exported: boolean): GraphNodeData {
    return {
        id, type: "number", x: 0, y: 0,
        params: { mode: "scalar", value },
        exported,
    }
}

// A subgraph container node linked to a child GraphCore, carrying the
// dynamic `<id>-in-<interiorId>` / `<id>-out-<interiorId>` ports the
// native re-entry parses.
function subgraphNode(
    id: string, childGraphId: string, inInteriorId: string, outInteriorId: string,
): GraphNodeData {
    return {
        id, type: "subgraph", x: 0, y: 0,
        params: {},
        subgraph: childGraphId,
        ports: {
            inputs:  [{ id: `${id}-in-${inInteriorId}`,   name: "In",  type: "number" }],
            outputs: [{ id: `${id}-out-${outInteriorId}`, name: "Out", type: "number" }],
        },
    }
}

function connect(h: GraphHandle, fromId: string, fromPort: string, toId: string, toPort: string): void {
    const r = h.connect({
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId, fromPortId: fromPort, toNodeId: toId, toPortId: toPort,
    })
    if (!r.success) throw new Error(`connect ${fromId}.${fromPort} -> ${toId}.${toPort} failed: ${r.reason}`)
}

// Executor callback mirroring NativePipelineEngine.dispatchExecutor for
// these two types. Records every dispatch so tests can assert which path
// ran. The "subgraph" branch simulates what JS executeSubgraph computes
// (pass the wired input through) so OFF and ON are value-comparable.
function makeExecutor(calls: string[]) {
    return (req: NativeExecuteRequest): NativeExecutorResult => {
        calls.push(req.nodeId)
        if (req.nodeType === "number") {
            const inSlot = req.inputs.find((i) => i.portId === "in-value")
            const value = inSlot && inSlot.valueJson
                ? (JSON.parse(inSlot.valueJson) as number)
                : (JSON.parse(req.paramsJson).value as number)
            return { outputs: [{ portId: "out-value", textureId: "", valueJson: JSON.stringify(value), byteSize: 4 }] }
        }
        if (req.nodeType === "subgraph") {
            // JS fallback path (flag OFF): pass the wired external input
            // straight through, the net effect of in->out interior.
            const inSlot = req.inputs.find((i) => i.portId.endsWith("-in-i-in"))
            const value = inSlot && inSlot.valueJson ? (JSON.parse(inSlot.valueJson) as number) : 0
            return { outputs: [{ portId: "sg-out-i-out", textureId: "", valueJson: JSON.stringify(value), byteSize: 4 }] }
        }
        return { outputs: [] }
    }
}

// Harness
//
// Root graph `g`:  up(number=5) --> sg(subgraph) --> [output read directly]
// Child graph `c`: i-in(number, exported) --> i-out(number, exported)
//
// Returns the live handles + a teardown.

interface Harness {
    g: GraphHandle
    c: GraphHandle
    pipe: PipelineHandle
    teardown(): void
}

function buildHarness(upValue: number): Harness {
    const g = magerie.graph.create()!
    const c = magerie.graph.create()!
    registerSchemas(g)
    registerSchemas(c)

    // Child interior: exported-input i-in -> exported-output i-out.
    c.addNode(numberNode("i-in", 0, true))
    c.addNode(numberNode("i-out", 0, true))
    connect(c, "i-in", "out-value", "i-out", "in-value")

    // Root: up -> sg's exported-input port.
    g.addNode(numberNode("up", upValue, false))
    g.addNode(subgraphNode("sg", c.id, "i-in", "i-out"))
    connect(g, "up", "out-value", "sg", "sg-in-i-in")

    const pipe = magerie.pipeline.create({})!
    pipe.bindGraph(g.id)

    return {
        g, c, pipe,
        teardown() {
            try { pipe.release() } catch { /* best-effort */ }
            try { g.release() } catch { /* best-effort */ }
            try { c.release() } catch { /* best-effort */ }
        },
    }
}

describe("native subgraph re-entry (AGR P5.1.2)", () => {
    beforeEach(() => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
    })

    test("flag OFF: subgraph node's own executor runs; interior is never dispatched", () => {
        const h = buildHarness(5)
        try {
            const calls: string[] = []
            h.pipe.setExecutorCallback(makeExecutor(calls))
            h.pipe.setNativeSubgraphEnabled(false)  // explicit opt-out; default is ON since P5.1.3
            h.pipe.markNodeDirty("up")
            h.pipe.markNodeDirty("sg")
            h.pipe.execute()

            // sg ran via its own executor; interior nodes never touched.
            expect(calls).toContain("sg")
            expect(calls).not.toContain("i-in")
            expect(calls).not.toContain("i-out")

            const out = h.pipe.getNodeOutput("sg", "sg-out-i-out")
            expect(out).not.toBeNull()
            expect(JSON.parse(out!.valueJson)).toBe(5)
        } finally {
            h.teardown()
        }
    })

    test("flag ON: interior nodes dispatched individually; subgraph executor never called", () => {
        const h = buildHarness(5)
        try {
            const calls: string[] = []
            h.pipe.setExecutorCallback(makeExecutor(calls))
            h.pipe.setNativeSubgraphEnabled(true)
            h.pipe.markNodeDirty("up")
            h.pipe.markNodeDirty("sg")
            h.pipe.execute()

            // The interior ran node-by-node through the same scheduler.
            expect(calls).toContain("i-in")
            expect(calls).toContain("i-out")
            // The subgraph node's own ("subgraph"-type) executor did NOT run.
            // (It's `sg` in the call log only if dispatched as a normal node.)
            const sgDispatches = calls.filter((id) => id === "sg")
            expect(sgDispatches.length).toBe(0)
        } finally {
            h.teardown()
        }
    })

    // #462 complement: `isFilterInterior` marks FILTER-style child runs
    // (runFilterChildGraph / transitions), which the JavaScript node treats as
    // an implicit arm trigger. Ordinary subgraph re-entry must NOT be flagged —
    // interiors there are reachable in the UI and can be Run explicitly, and
    // leaking the flag would auto-arm every script node in every subgraph and
    // erase the manual model. The positive half is in
    // filter-child-graph-async-executor.test.tsx.
    test("ordinary subgraph re-entry does NOT set isFilterInterior (#462)", () => {
        const h = buildHarness(5)
        try {
            const flags = new Map<string, boolean>()
            const calls: string[] = []
            const inner = makeExecutor(calls)   // correct port shapes for this harness
            h.pipe.setExecutorCallback((req: NativeExecuteRequest): NativeExecutorResult => {
                flags.set(req.nodeId, req.isFilterInterior === true)
                return inner(req)
            })
            h.pipe.setNativeSubgraphEnabled(true)
            h.pipe.markNodeDirty("up")
            h.pipe.markNodeDirty("sg")
            h.pipe.execute()

            expect(flags.get("i-in")).toBe(false)
            expect(flags.get("i-out")).toBe(false)
            expect(flags.get("up")).toBe(false)
        } finally {
            h.teardown()
        }
    })

    test("A/B parity: subgraph output value identical OFF vs ON", () => {
        const off = buildHarness(7)
        let offVal: number
        try {
            off.pipe.setExecutorCallback(makeExecutor([]))
            off.pipe.setNativeSubgraphEnabled(false)
            off.pipe.markNodeDirty("up"); off.pipe.markNodeDirty("sg")
            off.pipe.execute()
            offVal = JSON.parse(off.pipe.getNodeOutput("sg", "sg-out-i-out")!.valueJson)
        } finally {
            off.teardown()
        }

        const on = buildHarness(7)
        let onVal: number
        try {
            on.pipe.setExecutorCallback(makeExecutor([]))
            on.pipe.setNativeSubgraphEnabled(true)
            on.pipe.markNodeDirty("up"); on.pipe.markNodeDirty("sg")
            on.pipe.execute()
            onVal = JSON.parse(on.pipe.getNodeOutput("sg", "sg-out-i-out")!.valueJson)
        } finally {
            on.teardown()
        }

        expect(offVal).toBe(7)
        expect(onVal).toBe(7)
        expect(onVal).toBe(offVal)
    })

    test("injected external input flows into the exported-input interior", () => {
        // Change the upstream value; the interior must reflect it under ON.
        const h = buildHarness(42)
        try {
            h.pipe.setExecutorCallback(makeExecutor([]))
            h.pipe.setNativeSubgraphEnabled(true)
            h.pipe.markNodeDirty("up"); h.pipe.markNodeDirty("sg")
            h.pipe.execute()

            // i-in saw the injected 42 (not its own param 0), and i-out
            // passed it through to the subgraph output.
            const iInOut = h.pipe.getNodeOutput("i-in", "out-value")
            expect(iInOut).not.toBeNull()
            expect(JSON.parse(iInOut!.valueJson)).toBe(42)
            expect(JSON.parse(h.pipe.getNodeOutput("sg", "sg-out-i-out")!.valueJson)).toBe(42)
        } finally {
            h.teardown()
        }
    })

    test("per-interior caching: a second execute with unchanged inputs hits the interior cache", () => {
        const h = buildHarness(5)
        try {
            const calls: string[] = []
            h.pipe.setExecutorCallback(makeExecutor(calls))
            h.pipe.setNativeSubgraphEnabled(true)

            h.pipe.markNodeDirty("up"); h.pipe.markNodeDirty("sg")
            h.pipe.execute()
            const firstInterior = calls.filter((id) => id === "i-in" || id === "i-out").length
            expect(firstInterior).toBeGreaterThan(0)

            // Re-dirty only the subgraph node (no input change). The
            // re-entry re-walks the interior but the content-addressed
            // cache short-circuits every unchanged interior node.
            const before = calls.length
            h.pipe.markNodeDirty("sg")
            h.pipe.execute()
            const interiorReDispatch = calls.slice(before).filter((id) => id === "i-in" || id === "i-out").length
            expect(interiorReDispatch).toBe(0)
        } finally {
            h.teardown()
        }
    })

    test("nested depth: a subgraph whose interior holds another subgraph recurses", () => {
        // Grandchild gc:  gi-in -> gi-out  (exported in/out)
        // Child c:        i-in -> midSub(subgraph->gc) -> i-out  (exported in/out)
        // Root g:         up(9) -> sg(subgraph->c)
        const g = magerie.graph.create()!
        const c = magerie.graph.create()!
        const gc = magerie.graph.create()!
        for (const h of [g, c, gc]) registerSchemas(h)

        // Grandchild interior. Distinct param values per node so no two
        // exported-input primitives are content-identical — otherwise the
        // (correct) content-addressed cache would dedup `gi-in` against
        // `i-in` (same type + params + injected value) and `gi-in` would
        // cache-hit instead of dispatching. The number executor is pass-
        // through, so distinct params don't change the threaded value.
        gc.addNode(numberNode("gi-in", 1, true))
        gc.addNode(numberNode("gi-out", 2, true))
        connect(gc, "gi-in", "out-value", "gi-out", "in-value")

        // Child interior: i-in -> midSub -> i-out.
        c.addNode(numberNode("i-in", 3, true))
        c.addNode(subgraphNode("midSub", gc.id, "gi-in", "gi-out"))
        c.addNode(numberNode("i-out", 4, true))
        connect(c, "i-in", "out-value", "midSub", "midSub-in-gi-in")
        connect(c, "midSub", "midSub-out-gi-out", "i-out", "in-value")

        // Root.
        g.addNode(numberNode("up", 9, false))
        g.addNode(subgraphNode("sg", c.id, "i-in", "i-out"))
        connect(g, "up", "out-value", "sg", "sg-in-i-in")

        const pipe = magerie.pipeline.create({})!
        pipe.bindGraph(g.id)
        try {
            const calls: string[] = []
            pipe.setExecutorCallback(makeExecutor(calls))
            pipe.setNativeSubgraphEnabled(true)
            pipe.markNodeDirty("up"); pipe.markNodeDirty("sg")
            pipe.execute()

            // Every nesting level's interior leaf ran; neither subgraph
            // container ran as a normal node.
            expect(calls).toContain("i-in")
            expect(calls).toContain("gi-in")
            expect(calls).toContain("gi-out")
            expect(calls).toContain("i-out")
            expect(calls.filter((id) => id === "sg" || id === "midSub").length).toBe(0)

            // 9 threads all the way through to the outermost output.
            expect(JSON.parse(pipe.getNodeOutput("sg", "sg-out-i-out")!.valueJson)).toBe(9)
        } finally {
            try { pipe.release() } catch { /* best-effort */ }
            try { g.release() } catch { /* best-effort */ }
            try { c.release() } catch { /* best-effort */ }
            try { gc.release() } catch { /* best-effort */ }
        }
    })
})

// runFilterChildGraph (AGR P5.1.x, #322)
//
// The parentless image-filter entry point. Image node per-layer filter
// chains used to run on the deleted JS `executeSubgraph` mini-scheduler;
// they now re-enter the native scheduler on the filter's mirrored child
// GraphCore via `pipe.runFilterChildGraph(childGraphId, inputTextureId,
// w, h)`. The call:
//   1. Locates the child's exported-input image interior (exported,
//      no inbound, has outbound) and injects `inputTextureId` into its
//      front input port. Empty input id / no exported-input → pure
//      generator (nothing injected).
//   2. Drives every interior through `ProcessNode` (the same scheduler).
//   3. Returns the exported-output interior's (exported, inbound, no
//      outbound) textureId, retained once for the JS caller to own.
//
// These tests drive image-typed interiors with fake textureId strings;
// the executor passes/transforms ids so the returned id pins which
// interior the result came from and whether injection flowed through.

function registerImageSchemas(h: GraphHandle): void {
    // "image": exported primitive shape — one image in, one image out;
    // passes an inbound/injected texture through, else emits its param
    // `gen` texture id (the generator fallback).
    h.registerNodeType({
        type: "image",
        inputs: [{ id: "in-image", type: "image" }],
        outputs: [{ id: "out-image", type: "image" }],
    })
    // "xform": a transform interior — appends "-x" to its input id so a
    // returned "...-x" proves the value traversed the interior chain.
    h.registerNodeType({
        type: "xform",
        inputs: [{ id: "in-image", type: "image" }],
        outputs: [{ id: "out-image", type: "image" }],
    })
}

function imageNode(id: string, gen: string, exported: boolean): GraphNodeData {
    return { id, type: "image", x: 0, y: 0, params: { gen }, exported }
}

function xformNode(id: string): GraphNodeData {
    return { id, type: "xform", x: 0, y: 0, params: {}, exported: false }
}

function makeImageExecutor(calls: string[]) {
    return (req: NativeExecuteRequest): NativeExecutorResult => {
        calls.push(req.nodeId)
        const inSlot = req.inputs.find((i) => i.portId === "in-image")
        const inTex = inSlot ? inSlot.textureId : ""
        if (req.nodeType === "image") {
            const gen = (JSON.parse(req.paramsJson).gen as string) || ""
            const out = inTex || gen
            return { outputs: [{ portId: "out-image", textureId: out, valueJson: "", byteSize: 4 }] }
        }
        if (req.nodeType === "xform") {
            const out = inTex ? `${inTex}-x` : ""
            return { outputs: [{ portId: "out-image", textureId: out, valueJson: "", byteSize: 4 }] }
        }
        return { outputs: [] }
    }
}

describe("native filter child graph — runFilterChildGraph (#322)", () => {
    beforeEach(() => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
    })

    test("injected input flows through the interior chain and the exported-output id is returned", () => {
        // Child: f-in(image, exported-input) -> xf(xform) -> f-out(image, exported-output)
        const c = magerie.graph.create()!
        registerImageSchemas(c)
        c.addNode(imageNode("f-in", "", true))
        c.addNode(xformNode("xf"))
        c.addNode(imageNode("f-out", "", true))
        connect(c, "f-in", "out-image", "xf", "in-image")
        connect(c, "xf", "out-image", "f-out", "in-image")

        // runFilterChildGraph needs a graph bound to drive the scheduler.
        const g = magerie.graph.create()!
        registerImageSchemas(g)
        const pipe = magerie.pipeline.create({})!
        pipe.bindGraph(g.id)
        try {
            const calls: string[] = []
            pipe.setExecutorCallback(makeImageExecutor(calls))
            pipe.setNativeSubgraphEnabled(true)

            const out = pipe.runFilterChildGraph(c.id, "tex-input", 256, 256)

            // Every interior ran; "tex-input" was injected into f-in and
            // threaded f-in -> xf (appends "-x") -> f-out.
            expect(calls).toContain("f-in")
            expect(calls).toContain("xf")
            expect(calls).toContain("f-out")
            expect(out).toBe("tex-input-x")
        } finally {
            try { pipe.release() } catch { /* best-effort */ }
            try { g.release() } catch { /* best-effort */ }
            try { c.release() } catch { /* best-effort */ }
        }
    })

    test("pure generator: no exported-input, empty input id returns the generated texture", () => {
        // Child: gen(image, generator, not exported) -> g-out(image, exported-output).
        // No exported-input interior at all, so nothing is injected.
        const c = magerie.graph.create()!
        registerImageSchemas(c)
        c.addNode(imageNode("gen", "gen-tex", false))
        c.addNode(imageNode("g-out", "", true))
        connect(c, "gen", "out-image", "g-out", "in-image")

        const g = magerie.graph.create()!
        registerImageSchemas(g)
        const pipe = magerie.pipeline.create({})!
        pipe.bindGraph(g.id)
        try {
            const calls: string[] = []
            pipe.setExecutorCallback(makeImageExecutor(calls))
            pipe.setNativeSubgraphEnabled(true)

            const out = pipe.runFilterChildGraph(c.id, "", 256, 256)

            expect(calls).toContain("gen")
            expect(calls).toContain("g-out")
            // gen emitted its param texture; g-out passed it through.
            expect(out).toBe("gen-tex")
        } finally {
            try { pipe.release() } catch { /* best-effort */ }
            try { g.release() } catch { /* best-effort */ }
            try { c.release() } catch { /* best-effort */ }
        }
    })

    test("unknown child graph id returns empty string (no throw)", () => {
        const g = magerie.graph.create()!
        registerImageSchemas(g)
        const pipe = magerie.pipeline.create({})!
        pipe.bindGraph(g.id)
        try {
            pipe.setExecutorCallback(makeImageExecutor([]))
            pipe.setNativeSubgraphEnabled(true)
            expect(pipe.runFilterChildGraph("does-not-exist", "tex-input", 256, 256)).toBe("")
        } finally {
            try { pipe.release() } catch { /* best-effort */ }
            try { g.release() } catch { /* best-effort */ }
        }
    })
})
