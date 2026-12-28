// #462 repro: can an ASYNC interior executor complete inside the synchronous
// `runFilterChildGraph`?
//
// The issue: a filter subgraph containing a JavaScript node renders PURE WHITE
// on every filter surface (image-layer filters, Frame Baker, live clip
// filters), attributed to:
//
//   "Script executors are ASYNC (their code body is evaluated with await
//    semantics) ... runFilterChildGraph is a SYNCHRONOUS call. QuickJS is
//    single-threaded: a synchronous native call cannot pump the JS microtask
//    queue mid-call, so an async executor structurally cannot complete inside
//    it."
//
// Never tested, and the first half does not survive the code:
// `executeJavaScript` (executor.ts) returns `PortOutput[]` SYNCHRONOUSLY (the
// file's only `await` is a string in a reserved-word list); the async-ness is
// a bare `async` wrapper on the definition's `execute`.
//
// So these pin what runFilterChildGraph does when an interior executor
// returns a Promise, isolated from the node stack, in two cases that imply
// different fixes:
//
//   - An ALREADY-RESOLVED promise (`async execute` around a sync body). If
//     this works, the issue's mechanism is wrong.
//   - A promise that settles LATER (a genuinely async executor). If this
//     fails, "no await in filter interiors" is a real constraint.
//
// RESULT: the resolved-promise case PASSES, so async is NOT why script nodes
// white out. The cause is the script node's MANUAL ARMING model
// (`executor.ts`: "A never-armed node with no trigger runs nothing"):
//
//     if (!armed && !runArm && !playArm) return emptyOutputs(outputDefs)
//
// A filter interior never bumps `_runNonce` (an explicit Run), is not a Play
// session, and `_runNonce` is scrubbed on document load, so the node emits
// empty outputs forever and the exported image node composites with NO
// input: the known layered-path WHITE (and the reported "black warmup then
// solid white every frame"). `javascript-node.test.tsx` ("a never-armed node
// runs nothing and emits empty outputs") pins the arming half; this pins the
// async question, so nobody re-derives it.

import { describe, test, expect, beforeEach } from "./framework"
import type {
    GraphHandle,
    PipelineHandle,
    GraphNodeData,
    NativeExecuteRequest,
    NativeExecutorResult,
} from "../src/magerie"

function connect(h: GraphHandle, fromId: string, fromPort: string, toId: string, toPort: string): void {
    const r = h.connect({
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId, fromPortId: fromPort, toNodeId: toId, toPortId: toPort,
    })
    if (!r.success) throw new Error(`connect failed: ${r.reason}`)
}

function registerSchemas(h: GraphHandle): void {
    h.registerNodeType({
        type: "image",
        inputs: [{ id: "in-image", type: "image" }],
        outputs: [{ id: "out-image", type: "image" }],
    })
    // Stands in for the JavaScript node: one image in, one image out.
    h.registerNodeType({
        type: "script",
        inputs: [{ id: "in-image", type: "image" }],
        outputs: [{ id: "out-image", type: "image" }],
    })
}

const imageNode = (id: string, exported: boolean): GraphNodeData =>
    ({ id, type: "image", x: 0, y: 0, params: {}, exported })
const scriptNode = (id: string): GraphNodeData =>
    ({ id, type: "script", x: 0, y: 0, params: {}, exported: false })

type Mode = "sync" | "resolvedPromise" | "deferredPromise"

/** The deferred mode's timers: its test clears them, so none outlives it (#897). */
const deferred: ReturnType<typeof setTimeout>[] = []

/** Interior executor whose `script` node returns its result in one of three
 *  shapes. The `image` passthrough stays synchronous throughout so any
 *  difference is attributable to the script node alone. */
function makeExecutor(mode: Mode, calls: string[]) {
    return (req: NativeExecuteRequest): NativeExecutorResult | Promise<NativeExecutorResult> => {
        calls.push(req.nodeId)
        const inTex = req.inputs.find(i => i.portId === "in-image")?.textureId ?? ""
        if (req.nodeType === "image") {
            return { outputs: [{ portId: "out-image", textureId: inTex, valueJson: "", byteSize: 4 }] }
        }
        // script: mark the id so a returned "...-s" proves it ran and its
        // output actually reached the exported output.
        const result: NativeExecutorResult = {
            outputs: [{ portId: "out-image", textureId: inTex ? `${inTex}-s` : "", valueJson: "", byteSize: 4 }],
        }
        if (mode === "sync") return result
        if (mode === "resolvedPromise") return Promise.resolve(result)
        return new Promise<NativeExecutorResult>(resolve => { deferred.push(setTimeout(() => resolve(result), 0)) })
    }
}

function runChild(mode: Mode): { out: string; calls: string[] } {
    const c = magerie.graph!.create()!
    registerSchemas(c)
    c.addNode(imageNode("f-in", true))
    c.addNode(scriptNode("js"))
    c.addNode(imageNode("f-out", true))
    connect(c, "f-in", "out-image", "js", "in-image")
    connect(c, "js", "out-image", "f-out", "in-image")

    const g = magerie.graph!.create()!
    registerSchemas(g)
    const pipe: PipelineHandle = magerie.pipeline!.create({})!
    pipe.bindGraph(g.id)
    const calls: string[] = []
    try {
        pipe.setExecutorCallback(makeExecutor(mode, calls))
        pipe.setNativeSubgraphEnabled(true)
        const out = pipe.runFilterChildGraph(c.id, "tex-in", 64, 64)
        return { out, calls }
    } finally {
        try { pipe.release() } catch { /* best-effort */ }
        try { g.release() } catch { /* best-effort */ }
        try { c.release() } catch { /* best-effort */ }
    }
}

describe("filter child graph with an async interior executor (#462)", () => {
    beforeEach(() => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
    })

    test("CONTROL: a fully synchronous interior returns the exported output", () => {
        const { out, calls } = runChild("sync")
        expect(calls).toContain("js")
        // "tex-in" through f-in, "-s" appended by the script interior.
        expect(out).toBe("tex-in-s")
    })

    // The discriminator. `async execute() { return syncCall() }` produces an
    // already-resolved promise; the pipeline contract says the binding "drains
    // a returned Promise via a microtask loop before handing the result back".
    // If that drain also happens under runFilterChildGraph, the JavaScript node
    // works here and #462's stated mechanism is not the cause.
    test("an already-resolved promise from an interior executor", () => {
        const { out, calls } = runChild("resolvedPromise")
        expect(calls).toContain("js")
        expect(out).toBe("tex-in-s")
    })

    // A genuinely deferred promise cannot settle inside a synchronous native
    // call - nothing can pump the timer/microtask queue mid-call. Pinned so the
    // real constraint on filter interiors is written down either way.
    test("a deferred promise does NOT complete inside the synchronous call", () => {
        try {
            const { out, calls } = runChild("deferredPromise")
            expect(calls).toContain("js")
            expect(out).not.toBe("tex-in-s")
        } finally {
            for (const t of deferred.splice(0)) clearTimeout(t)
        }
    })

    // The #462 fix: interiors of a filter child graph are flagged, so the
    // JavaScript node's manual arming model can treat the run as an implicit
    // trigger instead of sitting unarmed forever. Pins the whole native round
    // trip (Pipeline.cpp SubgraphContext -> ExecuteRequest -> binding ->
    // NativeExecuteRequest), which a mock ExecutionContext cannot cover.
    test("interiors of a filter child graph carry isFilterInterior (#462)", () => {
        const c = magerie.graph!.create()!
        registerSchemas(c)
        c.addNode(imageNode("f-in", true))
        c.addNode(scriptNode("js"))
        c.addNode(imageNode("f-out", true))
        connect(c, "f-in", "out-image", "js", "in-image")
        connect(c, "js", "out-image", "f-out", "in-image")

        const g = magerie.graph!.create()!
        registerSchemas(g)
        const pipe: PipelineHandle = magerie.pipeline!.create({})!
        pipe.bindGraph(g.id)
        const flags = new Map<string, boolean>()
        try {
            pipe.setExecutorCallback((req: NativeExecuteRequest): NativeExecutorResult => {
                flags.set(req.nodeId, req.isFilterInterior === true)
                const inTex = req.inputs.find(i => i.portId === "in-image")?.textureId ?? ""
                return { outputs: [{ portId: "out-image", textureId: inTex || "gen", valueJson: "", byteSize: 4 }] }
            })
            pipe.setNativeSubgraphEnabled(true)
            pipe.runFilterChildGraph(c.id, "tex-in", 64, 64)

            // Every interior of the filter child graph is flagged.
            expect(flags.get("js")).toBe(true)
            expect(flags.get("f-in")).toBe(true)
            expect(flags.get("f-out")).toBe(true)

            // The complementary "must NOT leak to ordinary subgraph re-entry"
            // half lives in native-subgraph-reentry.test.tsx, whose harness
            // already drives that path.
        } finally {
            try { pipe.release() } catch { /* best-effort */ }
            try { g.release() } catch { /* best-effort */ }
            try { c.release() } catch { /* best-effort */ }
        }
    })
})
