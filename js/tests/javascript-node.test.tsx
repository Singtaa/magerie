// JavaScript node tests.
// Covers the general-purpose execution model: manual arm (Run / Play via
// _runNonce), onFrame playback ticks that mutate output handles, live input
// handles, per-type output wrapping, directive-driven ports, compile errors.
//
// API under test: each //@input / //@output name is a top-level handle -
// `gain.value` reads a live input, `out.draw(fn)` registers a renderer2d
// recipe (with `out.width` / `out.height`), `phase.value = …` writes a data
// output - plus an injected `onFrame(cb)`.

import { describe, test, expect } from "./framework"
import {
    probeJSCompile,
    clearJavaScriptArm,
    pruneJavaScriptArms,
    hasActiveOnFrame,
    getActiveOnFrameNodeIds,
    bumpJavaScriptPlayEpoch,
    getJavaScriptRuntimeError,
    setJavaScriptRuntimeErrorSink,
    setJavaScriptDocumentTrusted,
    setJavaScriptTrustBlockedHandler,
} from "../src/nodes"
import {
    armJavaScriptNodesForPlay,
    resetJavaScriptArmingForStop,
} from "../src/nodes"
import { createGraphNode, syncCodeNodeManifest, calculateNodeMinSize } from "../src/node-graph"
import { parseDirectives } from "../src/nodes"
import type { DrawOpts, GPUContext, NodeOutput, PortOutput } from "../src/pipeline"
import type { CanvasRenderingContext2D } from "../src/canvas2d"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import type { JavaScriptNodeParams } from "../src/node-types"

// helpers

const exec = (params: Partial<JavaScriptNodeParams>, ctx = createMockContext()) =>
    runJavaScriptNode(params as JavaScriptNodeParams, ctx)

/** Find a declared output's NodeOutput by name (portId `out-<name>`). */
function out(result: PortOutput[], name: string): NodeOutput | undefined {
    return result.find(r => r.portId === `out-${name}`)?.output
}

function drawOpts(overrides?: Partial<DrawOpts>): DrawOpts {
    return {
        width: 480, height: 360, pixelRatio: 2, time: 0,
        viewport: { xmin: -10, xmax: 10, ymin: -10, ymax: 10 },
        theme: {
            text: "#fff", textSecondary: "#aaa", border: "#333",
            background: "#000", gridColor: "#222", gridColorMajor: "#444",
        },
        gpu: {} as GPUContext,
        ...overrides,
    }
}

/** Invoke a renderer2d output's paint closure (mimics Renderer2D's dispatcher). */
function paintRenderer2d(result: PortOutput[], name: string, opts?: Partial<DrawOpts>): void {
    const o = out(result, name)
    if (!o || o.type !== "renderer2d") throw new Error(`expected renderer2d for "${name}", got ${o?.type}`)
    if (o.renderable.kind !== "canvas2d") throw new Error(`expected canvas2d renderable, got ${o.renderable.kind}`)
    const fakeCtx = {} as CanvasRenderingContext2D
    ;(o.renderable.paint as (ctx: CanvasRenderingContext2D, opts: DrawOpts) => void)(fakeCtx, drawOpts(opts))
}

// manual execution (arm / idle)

describe("javascript - manual execution", () => {
    test("a never-armed node runs nothing and emits empty outputs", async () => {
        delete (globalThis as { __armRan?: number }).__armRan
        const code = `//@output float x\nglobalThis.__armRan = (globalThis.__armRan || 0) + 1\nx.value = 5`
        // No _runNonce -> nonce 0 -> never armed.
        const result = await exec({ code })
        const ran = (globalThis as { __armRan?: number }).__armRan
        delete (globalThis as { __armRan?: number }).__armRan
        expect(ran).toBe(undefined)         // setup body did not run
        expect(out(result, "x")?.type).toBe("empty")
    })

    // #462: a filter interior has no UI, so it can never deliver the explicit
    // Run this manual model waits for. Without an implicit trigger a script
    // node there emits empty outputs on every pass, and the exported image
    // node downstream composites with no input — the reported solid WHITE.
    test("a filter interior arms the node without an explicit Run (#462)", async () => {
        delete (globalThis as { __filterRan?: number }).__filterRan
        const code = `//@output float x\nglobalThis.__filterRan = (globalThis.__filterRan || 0) + 1\nx.value = 7`
        // No _runNonce, not playing — only isFilterInterior.
        const result = await exec({ code }, createMockContext({ nodeId: "filt-arm", isFilterInterior: true }))
        const ran = (globalThis as { __filterRan?: number }).__filterRan
        expect(ran).toBe(1)
        expect(out(result, "x")).toEqual({ type: "number", value: 7 })

        // Re-running the same interior must NOT re-arm: a per-frame filter
        // would otherwise `new Function` its body every frame.
        const again = await exec({ code }, createMockContext({ nodeId: "filt-arm", isFilterInterior: true }))
        expect((globalThis as { __filterRan?: number }).__filterRan).toBe(1)
        expect(out(again, "x")).toEqual({ type: "number", value: 7 })

        clearJavaScriptArm("filt-arm")
        delete (globalThis as { __filterRan?: number }).__filterRan
    })

    test("Run (nonce > 0) arms the node and produces outputs", async () => {
        const result = await exec({ code: `//@output float x\nx.value = 5`, _runNonce: 1 }, createMockContext({ nodeId: "run-arm" }))
        clearJavaScriptArm("run-arm")
        expect(out(result, "x")).toEqual({ type: "number", value: 5 })
    })

    test("side-effect-only node (no outputs) runs setup on arm and returns no ports", async () => {
        delete (globalThis as { __sideFx?: number }).__sideFx
        const code = `globalThis.__sideFx = (globalThis.__sideFx || 0) + 1`
        const result = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "sfx" }))
        const fx = (globalThis as { __sideFx?: number }).__sideFx
        delete (globalThis as { __sideFx?: number }).__sideFx
        clearJavaScriptArm("sfx")
        expect(fx).toBe(1)
        expect(result.length).toBe(0)
    })

    test("out.draw recipe receives (ctx, time, opts); paint runs it", async () => {
        const g = globalThis as { __paintedW?: number; __paintedT?: number }
        delete g.__paintedW; delete g.__paintedT
        const code = `//@output renderer2d out\nout.draw((ctx, time, opts) => { globalThis.__paintedW = opts.width; globalThis.__paintedT = time })`
        const result = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "r2d" }))
        const o = out(result, "out")
        expect(o?.type).toBe("renderer2d")
        paintRenderer2d(result, "out", { width: 321, time: 7 })
        // Explicit annotation: TS narrows g.__paintedW to `undefined` after the
        // delete above (the re-assignment happens inside the eval'd code string,
        // invisible to control-flow analysis).
        const w: number | undefined = g.__paintedW, t: number | undefined = g.__paintedT
        delete g.__paintedW; delete g.__paintedT
        clearJavaScriptArm("r2d")
        expect(w).toBe(321)   // opts.width (3rd arg)
        expect(t).toBe(7)     // time (2nd arg)
    })

    test("a renderer2d output left unconfigured (no draw) is empty", async () => {
        const code = `//@output renderer2d out\nlet unused = 1`
        const result = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "nodraw" }))
        clearJavaScriptArm("nodraw")
        expect(out(result, "out")?.type).toBe("empty")
    })

    test("whitespace-only code arms to nothing and emits no outputs", async () => {
        const result = await exec({ code: "   ", _runNonce: 1 }, createMockContext({ nodeId: "empty" }))
        clearJavaScriptArm("empty")
        expect(result.length).toBe(0)
    })

    test("renderer2d output carries its inline resolution as metadata + on the handle", async () => {
        delete (globalThis as { __outW?: number }).__outW
        const code = `// @output renderer2d out 1024x768\nglobalThis.__outW = out.width\nout.draw((ctx) => {})`
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "res" }))
        const handleW = (globalThis as { __outW?: number }).__outW
        delete (globalThis as { __outW?: number }).__outW
        clearJavaScriptArm("res")
        const o = out(r, "out")
        if (o?.type !== "renderer2d") throw new Error("expected renderer2d")
        expect(o.metadata?.suggestedResolution).toEqual({ width: 1024, height: 768 })
        expect(handleW).toBe(1024)  // out.width visible inside the setup body
    })

    test("renderer2d output without inline resolution falls back to a default", async () => {
        const code = `// @output renderer2d out\nout.draw((ctx) => {})`
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "res2" }))
        clearJavaScriptArm("res2")
        const o = out(r, "out")
        if (o?.type !== "renderer2d") throw new Error("expected renderer2d")
        expect(o.metadata?.suggestedResolution?.width).toBeGreaterThan(0)
    })
})

// onFrame playback (mutate handles)

describe("javascript - onFrame playback", () => {
    test("onFrame ticks during playback, mutating a data output handle", async () => {
        const code = `//@output float phase\nlet a = 0\nphase.value = 0\nonFrame((t, dt) => { a += dt; phase.value = a })`
        const ctx = (time: number, isPlaying: boolean) =>
            createMockContext({ nodeId: "anim", time, isPlaying })
        // Arm at t=0 (sets phase=0; onFrame registered but not yet called).
        // Realistic sub-clamp steps (1/16 s, exact in float) so dt isn't clamped.
        let r = await exec({ code, _runNonce: 1 }, ctx(0, false))
        expect(out(r, "phase")).toEqual({ type: "number", value: 0 })
        r = await exec({ code, _runNonce: 1 }, ctx(0.0625, true))   // dt=0.0625
        expect(out(r, "phase")).toEqual({ type: "number", value: 0.0625 })
        r = await exec({ code, _runNonce: 1 }, ctx(0.125, true))    // dt=0.0625
        expect(out(r, "phase")).toEqual({ type: "number", value: 0.125 })
        expect(hasActiveOnFrame("anim")).toBe(true)
        clearJavaScriptArm("anim")
    })

    test("no tick when not playing (idle holds last outputs)", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`
        const ctx = (time: number, isPlaying: boolean) =>
            createMockContext({ nodeId: "idle", time, isPlaying })
        await exec({ code, _runNonce: 1 }, ctx(0, false))
        // Time advances but not playing -> onFrame not invoked.
        const r = await exec({ code, _runNonce: 1 }, ctx(99, false))
        clearJavaScriptArm("idle")
        expect(out(r, "n")).toEqual({ type: "number", value: 0 })
    })

    test("onFrame reads live input handles, refreshed each execute", async () => {
        let gain = 0.5
        const getInput = (id: string): NodeOutput | null =>
            id === "in-gain" ? { type: "number", value: gain } : null
        const code = `//@input float gain\n//@output float g\ng.value = 0\nonFrame(() => { g.value = gain.value })`
        // Arm at gain=0.5 (onFrame not called yet -> g stays 0).
        let r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "live", getInput }))
        expect(out(r, "g")).toEqual({ type: "number", value: 0 })
        // Change the input, then tick -> onFrame reads the *new* value.
        gain = 0.9
        r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "live", time: 1, isPlaying: true, getInput }))
        clearJavaScriptArm("live")
        expect(out(r, "g")).toEqual({ type: "number", value: 0.9 })
    })

    test("connected input change re-keys the renderer2d recipe so a stopped board repaints", async () => {
        let color = { r: 1, g: 0, b: 0, a: 1 }
        const getInput = (id: string): NodeOutput | null =>
            id === "in-tint" ? { type: "color", ...color } : null
        const code = "//@input color tint\n//@output renderer2d out 64x64\nout.draw(() => {})"
        const rid = (r: PortOutput[]): number =>
            (out(r, "out") as unknown as { renderable: { id: number } }).renderable.id
        let r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "rekey", getInput }))
        const idA = rid(r)
        // Unchanged input -> stable id (no spurious downstream invalidation).
        r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "rekey", getInput }))
        expect(rid(r)).toBe(idA)
        // Changed input while NOT playing -> new id, so the downstream
        // Renderer2D (keyed on recipe id) repaints with the refreshed handle.
        color = { r: 0, g: 1, b: 0, a: 1 }
        r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "rekey", getInput }))
        clearJavaScriptArm("rekey")
        expect(rid(r) === idA).toBe(false)
    })

    test("stateful state does NOT bleed across two nodes with identical source", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`
        const ctx = (id: string, time: number, isPlaying: boolean) =>
            createMockContext({ nodeId: id, time, isPlaying })
        // Node A ticks twice -> 2.
        await exec({ code, _runNonce: 1 }, ctx("A", 0, false))
        await exec({ code, _runNonce: 1 }, ctx("A", 1, true))
        const rA = await exec({ code, _runNonce: 1 }, ctx("A", 2, true))
        // Node B ticks once -> 1 (independent), not 3.
        await exec({ code, _runNonce: 1 }, ctx("B", 0, false))
        const rB = await exec({ code, _runNonce: 1 }, ctx("B", 1, true))
        clearJavaScriptArm("A"); clearJavaScriptArm("B")
        expect(out(rA, "n")).toEqual({ type: "number", value: 2 })
        expect(out(rB, "n")).toEqual({ type: "number", value: 1 })
    })
})

// playback arming (epoch)

describe("javascript - playback arming", () => {
    test("a Play epoch arms a never-Run node while playing, then ticks it", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`
        // Never Run (nonce 0), not playing -> nothing armed, empty output.
        let r = await exec({ code }, createMockContext({ nodeId: "epoch", isPlaying: false }))
        expect(out(r, "n")?.type).toBe("empty")
        // Play: bump epoch + execute while playing -> arms (setup runs, n=0).
        bumpJavaScriptPlayEpoch()
        r = await exec({ code }, createMockContext({ nodeId: "epoch", time: 0, isPlaying: true }))
        expect(out(r, "n")).toEqual({ type: "number", value: 0 })
        expect(getActiveOnFrameNodeIds()).toContain("epoch")
        // Subsequent tick -> onFrame fires.
        r = await exec({ code }, createMockContext({ nodeId: "epoch", time: 1, isPlaying: true }))
        expect(out(r, "n")).toEqual({ type: "number", value: 1 })
        // Stop playing: a later idle execute does NOT re-run setup or onFrame.
        r = await exec({ code }, createMockContext({ nodeId: "epoch", time: 5, isPlaying: false }))
        expect(out(r, "n")).toEqual({ type: "number", value: 1 })
        clearJavaScriptArm("epoch")
    })

    test("getActiveOnFrameNodeIds excludes armed nodes without an onFrame", async () => {
        await exec({ code: `//@output float x\nx.value = 1`, _runNonce: 1 }, createMockContext({ nodeId: "noframe" }))
        expect(getActiveOnFrameNodeIds()).not.toContain("noframe")
        expect(hasActiveOnFrame("noframe")).toBe(false)
        clearJavaScriptArm("noframe")
    })

    test("same epoch continues onFrame state (pause/resume); a new epoch (Stop) resets it", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame((t, dt) => { c += 1; n.value = c })`
        const id = "resume"
        bumpJavaScriptPlayEpoch()
        // Play: arm (n=0), then tick.
        await exec({ code }, createMockContext({ nodeId: id, time: 0, isPlaying: true }))
        await exec({ code }, createMockContext({ nodeId: id, time: 1, isPlaying: true }))
        let r = await exec({ code }, createMockContext({ nodeId: id, time: 2, isPlaying: true }))
        expect(out(r, "n")).toEqual({ type: "number", value: 2 })
        // Resume (the app does NOT bump the epoch on play): same epoch -> no
        // re-arm -> the counter keeps climbing instead of resetting.
        r = await exec({ code }, createMockContext({ nodeId: id, time: 3, isPlaying: true }))
        expect(out(r, "n")).toEqual({ type: "number", value: 3 })
        // Stop bumps the epoch; the next play re-arms -> state resets to 0.
        bumpJavaScriptPlayEpoch()
        r = await exec({ code }, createMockContext({ nodeId: id, time: 0, isPlaying: true }))
        expect(out(r, "n")).toEqual({ type: "number", value: 0 })
        clearJavaScriptArm(id)
    })
})

// re-arm + output wrapping

describe("javascript - re-arm + outputs", () => {
    test("a nonce bump re-runs setup (state resets)", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "rearm", time: 0, isPlaying: false }))
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "rearm", time: 1, isPlaying: true }))
        // Now n=1. Bump nonce -> re-arm -> setup re-runs -> n back to 0.
        const r = await exec({ code, _runNonce: 2 }, createMockContext({ nodeId: "rearm", time: 0, isPlaying: false }))
        clearJavaScriptArm("rearm")
        expect(out(r, "n")).toEqual({ type: "number", value: 0 })
    })

    test("output handles are wrapped by type (vec2 / color / text)", async () => {
        const code = `//@output vec2 v\n//@output color c\n//@output text label\n` +
            `v.value = { x: 1, y: 2 }\nc.value = { r: 0.1, g: 0.2, b: 0.3, a: 0.5 }\nlabel.value = 42`
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "wrap" }))
        clearJavaScriptArm("wrap")
        expect(out(r, "v")).toEqual({ type: "vector2", x: 1, y: 2 })
        expect(out(r, "c")).toEqual({ type: "color", r: 0.1, g: 0.2, b: 0.3, a: 0.5 })
        expect(out(r, "label")).toEqual({ type: "text", value: "42" })
    })

    test("an unset declared output is empty", async () => {
        const code = `//@output float a\n//@output float b\na.value = 1`
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "unset" }))
        clearJavaScriptArm("unset")
        expect(out(r, "a")).toEqual({ type: "number", value: 1 })
        expect(out(r, "b")?.type).toBe("empty")
    })

    test("image output with no texture id is empty", async () => {
        const code = `//@output image img\nimg.value = { textureId: "", width: 0, height: 0 }`
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "img" }))
        clearJavaScriptArm("img")
        expect(out(r, "img")?.type).toBe("empty")
    })

    test("a thrown setup body emits empty and does not loop (errored arm)", async () => {
        delete (globalThis as { __throwArms?: number }).__throwArms
        const code = `//@output float x\nglobalThis.__throwArms = (globalThis.__throwArms || 0) + 1\nthrow new Error("boom")`
        const ctx = createMockContext({ nodeId: "throw" })
        await exec({ code, _runNonce: 1 }, ctx)
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "throw", time: 1, isPlaying: true }))
        const arms = (globalThis as { __throwArms?: number }).__throwArms
        delete (globalThis as { __throwArms?: number }).__throwArms
        clearJavaScriptArm("throw")
        expect(arms).toBe(1)             // setup ran once, not re-run on tick
        expect(out(r, "x")?.type).toBe("empty")
        expect(hasActiveOnFrame("throw")).toBe(false)
    })

    test("clearJavaScriptArm resets a node so the next execute re-arms", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "clr", time: 0 }))
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "clr", time: 1, isPlaying: true }))
        clearJavaScriptArm("clr")
        // Same nonce, but stash was cleared -> re-arms -> n resets to 0.
        const r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "clr", time: 0 }))
        clearJavaScriptArm("clr")
        expect(out(r, "n")).toEqual({ type: "number", value: 0 })
    })
})

// probe compile

describe("javascript - probeJSCompile", () => {
    test("empty source returns no error", () => {
        expect(probeJSCompile("").error).toBe("")
        expect(probeJSCompile("   ").error).toBe("")
    })

    test("valid syntax (handles + onFrame) returns no error", () => {
        expect(probeJSCompile("//@output float x\nx.value = 1").error).toBe("")
        expect(probeJSCompile("onFrame((t, dt) => {})").error).toBe("")
    })

    test("syntax errors carry the user-code line number", () => {
        const { error } = probeJSCompile("let a = 1\nlet b = 2\n]")
        expect(/^Line 3: /.test(error)).toBe(true)
        const single = probeJSCompile("]").error
        expect(/^Line 1: /.test(single)).toBe(true)
    })

    test("invalid syntax returns a parse error", () => {
        expect(probeJSCompile("this is { not ( valid").error.length).toBeGreaterThan(0)
    })

    test("a JS reserved word as a directive name is a clear error (not a cryptic SyntaxError)", () => {
        const r = probeJSCompile("//@output float class\nclass.value = 1")
        expect(r.error).toContain("reserved JavaScript word")
        // sanity: a non-reserved near-name compiles fine
        expect(probeJSCompile("//@output float klass\nklass.value = 1").error).toBe("")
    })
})

// factory

describe("javascript - node factory", () => {
    test("createGraphNode wires the default renderer2d output port", () => {
        const node = createGraphNode({ type: "javascript", x: 0, y: 0 })
        expect(node.outputs.length).toBe(1)
        expect(node.outputs[0].type).toBe("renderer2d")
        expect(node.outputs[0].name).toBe("out")
    })

    test("createGraphNode adds directive input ports from portManifest", () => {
        const node = createGraphNode({
            type: "javascript",
            x: 0,
            y: 0,
            params: {
                code: "//@input image src\n//@input float gain",
                portManifest: [
                    { name: "src", type: "image" },
                    { name: "gain", type: "float" },
                ],
            },
        })
        expect(node.inputs.length).toBe(2)
        expect(node.inputs[0].name).toBe("src")
        expect(node.inputs[0].type).toBe("image")
        expect(node.inputs[1].name).toBe("gain")
        expect(node.inputs[1].type).toBe("number")
    })

    test("createGraphNode builds output ports from outputManifest", () => {
        const node = createGraphNode({
            type: "javascript",
            x: 0,
            y: 0,
            params: {
                code: "//@output renderer2d preview\n//@output number phase",
                outputManifest: [
                    { name: "preview", type: "renderer2d" },
                    { name: "phase", type: "float" },
                ],
            },
        })
        expect(node.outputs.length).toBe(2)
        expect(node.outputs[0].name).toBe("preview")
        expect(node.outputs[0].type).toBe("renderer2d")
        expect(node.outputs[1].name).toBe("phase")
        expect(node.outputs[1].type).toBe("number")
    })

    test("calculateNodeMinSize returns a positive size", () => {
        const size = calculateNodeMinSize("javascript")
        expect(size.width).toBeGreaterThan(0)
        expect(size.height).toBeGreaterThan(0)
    })
})

// compile-error surfacing (sync probe wiring)

describe("javascript - compile error surfacing", () => {
    const sync = (code: string) => {
        const node = createGraphNode({ type: "javascript", x: 0, y: 0, params: { code } })
        return syncCodeNodeManifest([node], [], node.id, parseDirectives, (s) => probeJSCompile(s))
    }

    test("invalid JS syntax populates _error", () => {
        const res = sync("x.value = (")
        expect(res.changed).toBe(true)
        const err = (res.nodes[0].params as { _error?: string })._error ?? ""
        expect(err.length).toBeGreaterThan(0)
    })

    test("valid JS leaves _error empty", () => {
        const res = sync("//@output float x\nx.value = 1")
        const err = (res.nodes[0].params as { _error?: string })._error ?? ""
        expect(err).toBe("")
    })

    test("directive error takes priority over compile error", () => {
        const res = sync("//@input bogus name\nx.value = (")
        const err = (res.nodes[0].params as { _error?: string })._error ?? ""
        expect(err).toContain("Line 1")
    })

    test("output ports sync from //@output and prune stale output connections", () => {
        const node = createGraphNode({
            type: "javascript", x: 0, y: 0,
            params: {
                code: "//@output renderer2d out",
                outputManifest: [{ name: "out", type: "renderer2d" }],
            },
        })
        const conn = {
            id: "c1", fromNodeId: node.id, fromPortId: `${node.id}-out-out`,
            toNodeId: "other", toPortId: "other-in-renderer2d",
        }
        // Edit removes the output -> its connection is pruned.
        node.params = { ...(node.params as object), code: "//@output float phase" } as typeof node.params
        const res = syncCodeNodeManifest([node], [conn], node.id, parseDirectives)
        expect(res.changed).toBe(true)
        const updated = res.nodes.find(n => n.id === node.id)!
        expect(updated.outputs.map(p => p.name)).toEqual(["phase"])
        expect(res.connections.find(c => c.id === "c1")).toBe(undefined)
    })
})

// type-change connection prune (#285)
// Port ids are name-derived, so editing a directive's TYPE while keeping its
// name leaves the id valid; the prune must also check type compatibility
// against the peer port or a broken wire silently survives the edit.

describe("javascript - type-change connection prune (#285)", () => {
    test("output type change keeping the name prunes the now-incompatible wire", () => {
        const js = createGraphNode({
            type: "javascript", x: 0, y: 0,
            params: {
                code: "//@output renderer2d out",
                outputManifest: [{ name: "out", type: "renderer2d" }],
            },
        })
        const r2d = createGraphNode({ type: "renderer2d", x: 200, y: 0 })
        const conn = {
            id: "c1", fromNodeId: js.id, fromPortId: `${js.id}-out-out`,
            toNodeId: r2d.id, toPortId: `${r2d.id}-in-renderer2d`,
        }
        // renderer2d -> float keeps the port id `out-out` but the wire to a
        // renderer2d input is now cross-family-incompatible.
        js.params = { ...(js.params as object), code: "//@output float out" } as typeof js.params
        const res = syncCodeNodeManifest([js, r2d], [conn], js.id, parseDirectives)
        expect(res.changed).toBe(true)
        const updated = res.nodes.find(n => n.id === js.id)!
        expect(updated.outputs.map(p => p.id)).toEqual([`${js.id}-out-out`])  // id survived
        expect(res.connections.find(c => c.id === "c1")).toBe(undefined)      // wire pruned
    })

    test("input type change keeping the name prunes the incompatible wire", () => {
        const js = createGraphNode({
            type: "javascript", x: 0, y: 0,
            params: {
                code: "//@input image src",
                portManifest: [{ name: "src", type: "image" }],
            },
        })
        const noise = createGraphNode({ type: "noise", x: -200, y: 0 })
        const conn = {
            id: "c2", fromNodeId: noise.id, fromPortId: `${noise.id}-out-image`,
            toNodeId: js.id, toPortId: `${js.id}-in-src`,
        }
        js.params = { ...(js.params as object), code: "//@input float src" } as typeof js.params
        const res = syncCodeNodeManifest([js, noise], [conn], js.id, parseDirectives)
        expect(res.changed).toBe(true)
        expect(res.connections.find(c => c.id === "c2")).toBe(undefined)
    })

    test("numeric-family (coercible) type change keeps the wire", () => {
        const js = createGraphNode({
            type: "javascript", x: 0, y: 0,
            params: {
                code: "//@output float out",
                outputManifest: [{ name: "out", type: "float" }],
            },
        })
        const sdf = createGraphNode({ type: "sdfShape", x: 200, y: 0 })
        const conn = {
            id: "c3", fromNodeId: js.id, fromPortId: `${js.id}-out-out`,
            toNodeId: sdf.id, toPortId: `${sdf.id}-in-param-size`,
        }
        // float -> vec2 against a number input: numeric family auto-coerces,
        // so the wire must survive.
        js.params = { ...(js.params as object), code: "//@output vec2 out" } as typeof js.params
        const res = syncCodeNodeManifest([js, sdf], [conn], js.id, parseDirectives)
        expect(res.changed).toBe(true)
        expect(res.connections.find(c => c.id === "c3")).not.toBe(undefined)
    })
})

// dt clamp (stall / scrub robustness)

describe("javascript - dt clamp", () => {
    test("dt is clamped on a large time jump and is 0 when time doesn't advance", async () => {
        const code = `//@output float d\nonFrame((t, dt) => { d.value = dt })`
        const id = "dtclamp"
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id, time: 0, isPlaying: false }))
        // Huge jump (a stall): dt clamped to MAX_FRAME_DT (0.1), not 100.
        let r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id, time: 100, isPlaying: true }))
        expect(out(r, "d")).toEqual({ type: "number", value: 0.1 })
        // Time doesn't advance -> dt 0.
        r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id, time: 100, isPlaying: true }))
        expect(out(r, "d")).toEqual({ type: "number", value: 0 })
        // Backward time (post-scrub) -> dt 0, never negative.
        r = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id, time: 50, isPlaying: true }))
        expect(out(r, "d")).toEqual({ type: "number", value: 0 })
        clearJavaScriptArm(id)
    })
})

// arm lifecycle (prune)

describe("javascript - arm lifecycle", () => {
    test("pruneJavaScriptArms drops arms for nodes not in the keep set", async () => {
        const code = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "keep-me" }))
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "drop-me" }))
        expect(hasActiveOnFrame("keep-me")).toBe(true)
        expect(hasActiveOnFrame("drop-me")).toBe(true)
        pruneJavaScriptArms(["keep-me"])
        expect(hasActiveOnFrame("keep-me")).toBe(true)
        expect(hasActiveOnFrame("drop-me")).toBe(false)
        clearJavaScriptArm("keep-me")
    })
})

// playback arming policy (the Stop-re-arms / Play-resumes wiring)

describe("javascript - playback arming policy", () => {
    const counter = `//@output float n\nlet c = 0\nn.value = 0\nonFrame(() => { c += 1; n.value = c })`

    test("armJavaScriptNodesForPlay seeds the engine and does NOT re-arm (resume continues)", async () => {
        const id = "policy-resume"
        const seeded: string[][] = []
        const engine = { setScriptTimeDependentNodes: (ids: string[]) => { seeded.push(ids) } }
        bumpJavaScriptPlayEpoch()
        await exec({ code: counter }, createMockContext({ nodeId: id, time: 0, isPlaying: true }))  // arm
        await exec({ code: counter }, createMockContext({ nodeId: id, time: 1, isPlaying: true }))  // n=1
        // Resume: seeds the engine, must NOT bump the epoch.
        armJavaScriptNodesForPlay([id], engine)
        expect(seeded[seeded.length - 1]).toEqual([id])
        const r = await exec({ code: counter }, createMockContext({ nodeId: id, time: 2, isPlaying: true }))
        clearJavaScriptArm(id)
        expect(out(r, "n")).toEqual({ type: "number", value: 2 })  // continued, not reset
    })

    test("resetJavaScriptArmingForStop bumps the epoch so the next play re-arms (fresh)", async () => {
        const id = "policy-stop"
        bumpJavaScriptPlayEpoch()
        await exec({ code: counter }, createMockContext({ nodeId: id, time: 0, isPlaying: true }))  // arm
        await exec({ code: counter }, createMockContext({ nodeId: id, time: 1, isPlaying: true }))  // n=1
        resetJavaScriptArmingForStop()  // Stop
        const r = await exec({ code: counter }, createMockContext({ nodeId: id, time: 0, isPlaying: true }))
        clearJavaScriptArm(id)
        expect(out(r, "n")).toEqual({ type: "number", value: 0 })  // re-armed
    })
})

// runtime error surfacing (#313)

describe("javascript - runtime error surfacing", () => {
    test("a setup throw reports through registry + sink; a clean re-arm clears", async () => {
        const events: Array<[string, string | null]> = []
        setJavaScriptRuntimeErrorSink((id, msg) => events.push([id, msg]))
        const id = "rterr-setup"
        await exec({ code: "throw new Error(\"boom\")", _runNonce: 1 }, createMockContext({ nodeId: id }))
        expect(getJavaScriptRuntimeError(id)).toBe("boom")
        expect(events.some(([eid, m]) => eid === id && m === "boom")).toBe(true)
        await exec({ code: "let ok = 1", _runNonce: 2 }, createMockContext({ nodeId: id }))
        expect(getJavaScriptRuntimeError(id)).toBe(null)
        expect(events[events.length - 1]).toEqual([id, null])
        setJavaScriptRuntimeErrorSink(null)
        clearJavaScriptArm(id)
    })

    test("compile failure at arm time reports with the line-numbered message", async () => {
        const id = "rterr-compile"
        await exec({ code: "let a = 1\n]", _runNonce: 1 }, createMockContext({ nodeId: id }))
        const msg = getJavaScriptRuntimeError(id) ?? ""
        expect(/^Line 2: /.test(msg)).toBe(true)
        clearJavaScriptArm(id)
        expect(getJavaScriptRuntimeError(id)).toBe(null)
    })

    test("an onFrame throw reports on the tick and persists until re-arm", async () => {
        const id = "rterr-frame"
        const code = "//@output float f\nonFrame(() => { throw new Error(\"tickboom\") })\nf.value = 1"
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id }))
        expect(getJavaScriptRuntimeError(id)).toBe(null)        // setup was clean
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id, isPlaying: true, time: 0.1 }))
        expect(getJavaScriptRuntimeError(id)).toBe("tickboom")
        clearJavaScriptArm(id)
        expect(getJavaScriptRuntimeError(id)).toBe(null)
    })

    test("draw errors report (and rethrow for Renderer2D cleanup), then clear on a successful paint", async () => {
        const id = "rterr-draw"
        const code = "//@output renderer2d out\nout.draw((ctx, time) => { if (time > 1) throw new Error(\"paintboom\") })"
        const result = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id }))
        let threw = false
        try {
            paintRenderer2d(result, "out", { time: 2 })
        } catch {
            threw = true
        }
        expect(threw).toBe(true)                                 // rethrown for the dispatcher
        expect(getJavaScriptRuntimeError(id)).toBe("paintboom")
        paintRenderer2d(result, "out", { time: 0 })              // recovers without re-arm
        expect(getJavaScriptRuntimeError(id)).toBe(null)
        clearJavaScriptArm(id)
    })

    test("a successful paint does not clear a pending frame error", async () => {
        const id = "rterr-mixed"
        const code = [
            "//@output renderer2d out",
            "onFrame(() => { throw new Error(\"tickboom\") })",
            "out.draw((ctx, time) => {})",
        ].join("\n")
        const armResult = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id }))
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: id, isPlaying: true, time: 0.1 }))
        expect(getJavaScriptRuntimeError(id)).toBe("tickboom")
        paintRenderer2d(armResult, "out", { time: 0 })           // draw succeeds
        expect(getJavaScriptRuntimeError(id)).toBe("tickboom")   // frame error stays
        clearJavaScriptArm(id)
    })
})

// document trust gate (#281)
// An untrusted document (a .mage opened from disk) must never arm a JS node, so
// its setup body never reaches `new Function` - not on Run, not on Play. The
// global default is trusted (in-session authoring); these tests flip it off to
// prove the gate, and restore it so later tests/files are unaffected.

describe("javascript - document trust gate (#281)", () => {
    test("untrusted document does not arm on Run (setup body never runs)", async () => {
        delete (globalThis as { __trustRun?: number }).__trustRun
        const code = `//@output float x\nglobalThis.__trustRun = (globalThis.__trustRun || 0) + 1\nx.value = 5`
        setJavaScriptDocumentTrusted(false)
        const result = await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "trust-run" }))
        setJavaScriptDocumentTrusted(true)
        const ran = (globalThis as { __trustRun?: number }).__trustRun
        delete (globalThis as { __trustRun?: number }).__trustRun
        expect(ran).toBe(undefined)                                     // new Function never reached
        expect(out(result, "x")?.type).toBe("empty")
        expect(getJavaScriptRuntimeError("trust-run")).toContain("not trusted")
        clearJavaScriptArm("trust-run")                                 // clears the trust error (after asserting it)
    })

    test("untrusted document does not arm on Play", async () => {
        delete (globalThis as { __trustPlay?: number }).__trustPlay
        const code = `//@output float x\nglobalThis.__trustPlay = (globalThis.__trustPlay || 0) + 1\nx.value = 5`
        setJavaScriptDocumentTrusted(false)
        const result = await exec({ code }, createMockContext({ nodeId: "trust-play", isPlaying: true, time: 0 }))
        setJavaScriptDocumentTrusted(true)
        const ran = (globalThis as { __trustPlay?: number }).__trustPlay
        delete (globalThis as { __trustPlay?: number }).__trustPlay
        clearJavaScriptArm("trust-play")
        expect(ran).toBe(undefined)
        expect(out(result, "x")?.type).toBe("empty")
    })

    test("a blocked arm attempt fires the trust-blocked handler (re-enable hook)", async () => {
        let blocked = 0
        setJavaScriptTrustBlockedHandler(() => { blocked++ })
        setJavaScriptDocumentTrusted(false)
        await exec({ code: "//@output float x\nx.value = 1", _runNonce: 1 }, createMockContext({ nodeId: "trust-cb" }))
        setJavaScriptDocumentTrusted(true)
        setJavaScriptTrustBlockedHandler(null)
        clearJavaScriptArm("trust-cb")
        expect(blocked).toBe(1)
    })

    test("granting trust lets the node arm and run", async () => {
        delete (globalThis as { __trustGrant?: number }).__trustGrant
        const code = `//@output float x\nglobalThis.__trustGrant = (globalThis.__trustGrant || 0) + 1\nx.value = 7`
        setJavaScriptDocumentTrusted(false)
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "trust-grant" }))      // blocked
        setJavaScriptDocumentTrusted(true)
        const result = await exec({ code, _runNonce: 2 }, createMockContext({ nodeId: "trust-grant" }))   // runs
        const ran = (globalThis as { __trustGrant?: number }).__trustGrant
        delete (globalThis as { __trustGrant?: number }).__trustGrant
        clearJavaScriptArm("trust-grant")
        expect(ran).toBe(1)                                             // ran exactly once, after grant
        expect(out(result, "x")).toEqual({ type: "number", value: 7 })
    })
})
