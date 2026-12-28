// Each `//@input` / `//@output` directive becomes a top-level identifier in the
// user's code: a handle object, not a bare value. Also injected: `onFrame(cb)`
// and a node-scoped `magerie` whose `ops` / `generators` are memoized,
// arena-owned engine operations (../../scriptapi/README.md). The source is a
// setup body run once per arm (the Run button, or global Play):
//
//   - inputs:  `speed.value`, refreshed each execute, so onFrame sees live
//              values during playback.
//   - renderer2d output: `out.draw((ctx, time, opts) => …)` registers a
//              deferred recipe; the downstream Renderer2D owns the target and
//              re-runs it each frame. `out.width` / `out.height` give its size.
//   - data / image output: `phase.value = …`. A bare `phase = …` would
//              reassign a local the executor can't see or leak a global.
//
// States (all through execute()):
//   - never armed (no Run asked, nothing stashed): emit empty. Nothing runs on
//     load or on a code edit: the model is manual (Run / Play), not reactive.
//   - ARM  (a new Run request / play-epoch changed): compile + run setup once. State lives
//          in the setup invocation's closure, so identical sources stay
//          independent.
//   - TICK (armed, playing, has onFrame): call onFrame(time, dt); read the
//          output handles back.
//   - IDLE (armed, not playing or no onFrame): return the current handles.

import type {
    Canvas2DRenderable,
    DrawOpts,
    ExecutionContext,
    NodeOutput,
    PortOutput,
    Renderer2DMetadata,
} from "../../../pipeline"
import { fnv1aHash } from "../../../pipeline-core"
import type { CanvasRenderingContext2D } from "../../../canvas2d"
import type { JavaScriptNodeParams } from "../../../node-types"
import { retainAndWrapGPUTexture } from "../../imageHandles"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../../../image-array"
import type { ImageArrayDesc, MaterializedFrame } from "../../../image-array"
import { parseDirectives, DEFAULT_RESOLUTION, type DirectiveOutput, type DirectiveParseResult } from "../../sourceDirectives"
import {
    buildScriptAPI,
    makeScopedMagerie,
    ScriptResourceArena,
} from "../../scriptapi"
import type { DirectiveInput } from "../../types"

export const DEFAULT_JS_CODE = `\
// @output renderer2d out 480x360

let { noise } = magerie.generators
let { mul } = magerie.ops

let size = { width: out.width, height: out.height }
let tex = mul(noise("voronoi", 7, size), noise("simplex", 3, size))

let spin = 0
let speed = 0

onFrame((time, dt) => {
    speed += (2 - speed) * dt
    spin += speed * dt
})

out.draw((ctx, time) => {
    ctx.drawImage(tex, 0, 0, out.width, out.height)
    ctx.save()
    ctx.translate(out.width / 2, out.height / 2)
    ctx.rotate(spin)
    for (let i = 0; i < 6; i++) {
        ctx.rotate(Math.PI / 3)
        ctx.fillStyle = \`hsl(\${i * 60 + time * 30}, 70%, 60%)\`
        ctx.fillRect(40, -10, 60, 20)
    }
    ctx.restore()
})
`

type OnFrameCallback = (time: number, dt: number) => void
// `time` is the live playback clock; `opts` is the full DrawOpts.
type PaintFn = (ctx: CanvasRenderingContext2D, time: number, opts: DrawOpts) => void
type SetupFn = (...args: unknown[]) => void

interface InputHandle { value: unknown }
interface RendererHandle {
    width: number
    height: number
    _fn: PaintFn | null
    draw(fn: PaintFn): void
}
interface DataHandle { value: unknown }
type OutputHandle = RendererHandle | DataHandle

interface ArmedNode {
    nonce: number
    epoch: number
    inputHandles: Map<string, InputHandle>
    outputHandles: Map<string, OutputHandle>
    /** Every texture the script created; released when the arm ends. */
    arena: ScriptResourceArena
    onFrame: OnFrameCallback | null
    lastTime: number
    errored: boolean
}

// Live closures and their scope: never serialized (closures can't cross the
// native boundary).
const armStash = new Map<string, ArmedNode>()

// Bumped when playback starts: while playing, a node with a stale epoch
// re-arms, so Play re-runs every setup. Idle executes never re-arm on epoch
// alone, so a graph edit after playing does not silently re-run code.
let playEpoch = 0
export function bumpJavaScriptPlayEpoch(): void { playEpoch++ }

// Arming runs the setup body through `new Function` against the full native
// API (fs / http / shell / dialog), so an untrusted document must never arm a
// node: not on open, not on Play, not on Run. The app sets this false for a
// document opened from disk until the user grants trust; the default (true)
// covers in-session authoring and unit tests.
let documentTrusted = true
export function setJavaScriptDocumentTrusted(trusted: boolean): void { documentTrusted = trusted }
export function isJavaScriptDocumentTrusted(): boolean { return documentTrusted }

// Fired on an explicit arm attempt the gate blocks, so the app can re-show
// the trust prompt. Opening a doc never fires it (the load nonce is
// scrubbed), so a dismissed prompt stays dismissed until the user acts.
let onTrustBlocked: (() => void) | null = null
export function setJavaScriptTrustBlockedHandler(handler: (() => void) | null): void { onTrustBlocked = handler }

// The playback clock is wall-clock: a stalled tick jumps `time`, and an
// uncapped dt makes accumulating onFrame state (physics) explode on resume.
const MAX_FRAME_DT = 0.1

// Errors thrown while the script RUNS (setup, onFrame tick, or a draw recipe
// inside the downstream Renderer2D); compile errors reach the editor through
// the sync-time probe (params._error). Setup/frame errors clear only on a
// fresh arm (an errored arm stops ticking); draw errors can depend on time or
// input, so the next successful paint clears them.

type RuntimeErrorSource = "setup" | "frame" | "draw" | "trust"
interface RuntimeErrorEntry {
    message: string
    source: RuntimeErrorSource
}

const runtimeErrors = new Map<string, RuntimeErrorEntry>()

type RuntimeErrorSink = (nodeId: string, message: string | null) => void
let runtimeErrorSink: RuntimeErrorSink | null = null

/** One app sink mirrors runtime-error transitions into UI state; null
 *  unregisters. */
export function setJavaScriptRuntimeErrorSink(sink: RuntimeErrorSink | null): void {
    runtimeErrorSink = sink
}

export function getJavaScriptRuntimeError(nodeId: string): string | null {
    return runtimeErrors.get(nodeId)?.message ?? null
}

function reportRuntimeError(nodeId: string, source: RuntimeErrorSource, e: unknown): void {
    const message = e instanceof Error ? e.message : String(e)
    const prev = runtimeErrors.get(nodeId)
    if (prev?.message === message && prev.source === source) return
    runtimeErrors.set(nodeId, { message, source })
    warnUser(message)
    runtimeErrorSink?.(nodeId, message)
}

/** With `onlySource`, only an entry from that phase: a successful paint must
 *  not erase a frame error still pending a re-arm. */
function clearRuntimeError(nodeId: string, onlySource?: RuntimeErrorSource): void {
    const entry = runtimeErrors.get(nodeId)
    if (!entry) return
    if (onlySource !== undefined && entry.source !== onlySource) return
    runtimeErrors.delete(nodeId)
    runtimeErrorSink?.(nodeId, null)
}

/** Every path that ends an arm goes through here. */
function releaseArm(nodeId: string): void {
    const armed = armStash.get(nodeId)
    if (armed) {
        armed.arena.releaseAll()
        armStash.delete(nodeId)
    }
    clearRuntimeError(nodeId)
}

// The Run button's requests, per node: the ONLY thing that arms on a Run
// (#1383). Runtime-only, like the play epoch, so nothing saved, pasted,
// dropped from a library or written by an agent can carry one: a node's
// params `_runNonce` only re-keys the engine's cache for the request, and its
// value arms nothing. A node's request goes with the node (removed, or gone
// from a pushed graph), so an undo that brings it back does not re-run it.
const runRequests = new Map<string, number>()

/** The Run button, for `nodeId`: the request its next execute arms with.
 *  The caller writes it to the node's `_runNonce` so the engine re-runs the
 *  node. */
export function requestJavaScriptRun(nodeId: string): number {
    const next = Math.max(runRequests.get(nodeId) ?? 0, armStash.get(nodeId)?.nonce ?? 0) + 1
    runRequests.set(nodeId, next)
    return next
}

/** Whether the node has run (Run or Play) and holds what it made. */
export function isJavaScriptArmed(nodeId: string): boolean {
    return armStash.has(nodeId)
}

/** Tests: the node was Run `count` times (the request the Run button would
 *  have made); 0, never. */
export function _setJavaScriptRunRequestForTests(nodeId: string, count: number): void {
    if (count > 0) runRequests.set(nodeId, count)
    else runRequests.delete(nodeId)
}

/** The node left the graph: its arm and any Run it was asked for. */
export function clearJavaScriptArm(nodeId: string): void {
    releaseArm(nodeId)
    runRequests.delete(nodeId)
}

export function clearAllJavaScriptArms(): void {
    for (const id of [...armStash.keys()]) releaseArm(id)
    runRequests.clear()
}

/** On a full graph swap (open, undo/redo, subgraph navigation): stale
 *  closures must not accumulate, and a reused node id must not inherit an
 *  arm. */
export function pruneJavaScriptArms(keepIds: Iterable<string>): void {
    const keep = keepIds instanceof Set ? keepIds : new Set(keepIds)
    for (const id of [...armStash.keys()]) {
        if (!keep.has(id)) releaseArm(id)
    }
    for (const id of [...runRequests.keys()]) {
        if (!keep.has(id)) runRequests.delete(id)
    }
}

/** Armed with an onFrame: such a node must execute every playback frame. */
export function hasActiveOnFrame(nodeId: string): boolean {
    const a = armStash.get(nodeId)
    return !!a && !a.errored && a.onFrame !== null
}

/** The pipeline's dynamically time-dependent set each tick. */
export function getActiveOnFrameNodeIds(): string[] {
    const ids: string[] = []
    for (const [id, a] of armStash) {
        if (!a.errored && a.onFrame !== null) ids.push(id)
    }
    return ids
}

export function executeJavaScript(
    params: JavaScriptNodeParams,
    context: ExecutionContext,
): PortOutput[] {
    const code = params.code ?? ""
    const nodeId = context.nodeId
    const directives = parseDirectivesCached(code)
    const outputDefs = directives.outputs

    // Never params._runNonce: a saved one comes from outside this session.
    const nonce = runRequests.get(nodeId) ?? 0
    const armed = armStash.get(nodeId)
    const isPlaying = context.isPlaying === true

    // Run (a new request) or Play (epoch advance, only while playing).
    const runArm = nonce > 0 && (!armed || armed.nonce !== nonce)
    const playArm = isPlaying && (!armed || armed.epoch !== playEpoch)
    // A filter interior can never get a Run, and an unarmed node outputs empty,
    // which composites to WHITE downstream. Arm ONCE on first execution; later
    // passes take the `armed` branch, so a per-frame filter does not
    // re-`new Function` its body every frame.
    const filterArm = context.isFilterInterior === true && !armed

    // A filter interior does not call `onTrustBlocked`: it answers a user
    // action, and a filter re-evaluates per frame with none behind it, so it
    // would spam the prompt. The error still reports and nothing runs.
    if ((runArm || playArm || filterArm) && !documentTrusted) {
        reportRuntimeError(
            nodeId,
            "trust",
            new Error("This document is not trusted, so its code did not run. Trust the document to run its JavaScript nodes."),
        )
        if (!filterArm) onTrustBlocked?.()  // user-initiated: re-surface the prompt
        return emptyOutputs(outputDefs)
    }

    if (!armed && !runArm && !playArm && !filterArm) return emptyOutputs(outputDefs)
    if (!code.trim()) {
        // The arm only: a Run asked for still holds for the code typed next.
        releaseArm(nodeId)
        return emptyOutputs(outputDefs)
    }

    const time = context.time ?? 0

    let active = armed
    if (runArm || playArm || filterArm) {
        active = armNode(nodeId, code, directives, context, nonce, time)
    } else if (armed) {
        for (const def of directives.inputs) {
            const h = armed.inputHandles.get(def.name)
            if (h) h.value = resolveBinding(def, context)
        }
        if (isPlaying && armed.onFrame && !armed.errored && Number.isFinite(time)) {
            // A bake pins dt to its frame step: the MAX_FRAME_DT clamp guards
            // wall-clock stalls and would slow stateful animation below 10fps.
            const dt = context.fixedStepDt ?? Math.min(MAX_FRAME_DT, Math.max(0, time - armed.lastTime))
            armed.lastTime = time
            try {
                armed.onFrame(time, dt)
            } catch (e) {
                armed.errored = true
                reportRuntimeError(nodeId, "frame", e)
            }
        }
        // else IDLE: handles unchanged.
    }

    if (!active) return emptyOutputs(outputDefs)
    // The RESOLVED input values go into the arm id: the downstream Renderer2D
    // is keyed on the recipe id, and a stopped board repaints only when it
    // changes.
    const armId = `${nonce}|${active.epoch}|${inputValuesToken(directives.inputs, active.inputHandles)}`
    return outputDefs.map(def => ({
        portId: `out-${def.name}`,
        output: wrapOutput(def, active!.outputHandles.get(def.name), nodeId, armId, context),
    }))
}

function armNode(
    nodeId: string,
    code: string,
    directives: DirectiveParseResult,
    context: ExecutionContext,
    nonce: number,
    time: number,
): ArmedNode {
    armStash.get(nodeId)?.arena.releaseAll()

    const inputHandles = new Map<string, InputHandle>()
    for (const def of directives.inputs) {
        inputHandles.set(def.name, { value: resolveBinding(def, context) })
    }
    const outputHandles = new Map<string, OutputHandle>()
    for (const def of directives.outputs) {
        outputHandles.set(def.name, makeOutputHandle(def))
    }

    let onFrame: OnFrameCallback | null = null
    const register = (cb: OnFrameCallback) => { if (typeof cb === "function") onFrame = cb }

    const arena = new ScriptResourceArena(context.gpu)
    const api = buildScriptAPI({ gpu: context.gpu, defaultSize: context.outputSize, arena })
    const scopedMagerie = makeScopedMagerie(api)

    // Before running: a throwing setup still leaves an (errored) arm instead
    // of re-running every execute.
    const armed: ArmedNode = {
        nonce, epoch: playEpoch, inputHandles, outputHandles, arena,
        onFrame: null, lastTime: time, errored: false,
    }
    armStash.set(nodeId, armed)

    const inputNames = directives.inputs.map(d => d.name)
    const outputNames = directives.outputs.map(d => d.name)
    const fn = compileSetup(code, inputNames, outputNames)
    if (!fn) {
        armed.errored = true
        reportRuntimeError(nodeId, "setup", compileErrorCache.get(code) ?? "Compile failed")
        return armed
    }
    try {
        // compileSetup's param order.
        const args: unknown[] = [register, scopedMagerie]
        for (const def of directives.inputs) args.push(inputHandles.get(def.name))
        for (const def of directives.outputs) args.push(outputHandles.get(def.name))
        fn(...args)
        armed.onFrame = onFrame
        clearRuntimeError(nodeId)
    } catch (e) {
        armed.errored = true
        reportRuntimeError(nodeId, "setup", e)
    }
    return armed
}

function makeOutputHandle(def: DirectiveOutput): OutputHandle {
    if (def.type === "renderer2d") {
        const res = def.resolution ?? DEFAULT_RESOLUTION
        const h: RendererHandle = {
            width: res.width,
            height: res.height,
            _fn: null,
            draw(fn: PaintFn) { if (typeof fn === "function") this._fn = fn },
        }
        return h
    }
    return { value: undefined }
}

function warnUser(e: unknown): void {
    if (typeof console !== "undefined") {
        console.warn("[JavaScript node]", e instanceof Error ? e.message : String(e))
    }
}

/** resolveBinding builds literals in a fixed key order, so JSON.stringify is
 *  deterministic. Images contribute their textureId, which changes on an
 *  upstream re-render, like the pipeline's content token. */
function inputValuesToken(inputs: DirectiveInput[], handles: Map<string, InputHandle>): string {
    if (inputs.length === 0) return "0"
    let s = ""
    for (const def of inputs) {
        s += def.name + ":" + JSON.stringify(handles.get(def.name)?.value) + ";"
    }
    return String(fnv1aHash(s))
}

function resolveBinding(input: DirectiveInput, context: ExecutionContext): unknown {
    const portInput = context.getInput(`in-${input.name}`)
    if (input.type === "frames") {
        return framesBinding(input.name, portInput?.type === "imageArray" ? portInput.descriptor : null, context)
    }
    if (input.type === "image") {
        if (portInput && portInput.type === "image" && portInput.handle.isGPU) {
            return {
                textureId: portInput.handle.textureId,
                width: portInput.handle.width,
                height: portInput.handle.height,
            }
        }
        return { textureId: "", width: 0, height: 0 }
    }
    const def = input.default ?? []
    switch (input.type) {
        case "float":
            return portInput?.type === "number" ? portInput.value : (def[0] ?? 0)
        case "vec2":
            return portInput?.type === "vector2"
                ? { x: portInput.x, y: portInput.y }
                : { x: def[0] ?? 0, y: def[1] ?? 0 }
        case "vec3":
            return portInput?.type === "vector3"
                ? { x: portInput.x, y: portInput.y, z: portInput.z }
                : { x: def[0] ?? 0, y: def[1] ?? 0, z: def[2] ?? 0 }
        case "vec4":
            return portInput?.type === "vector4"
                ? { x: portInput.x, y: portInput.y, z: portInput.z, w: portInput.w }
                : { x: def[0] ?? 0, y: def[1] ?? 0, z: def[2] ?? 0, w: def[3] ?? 0 }
        case "color":
            return portInput?.type === "color"
                ? { r: portInput.r, g: portInput.g, b: portInput.b, a: portInput.a }
                : { r: def[0] ?? 0, g: def[1] ?? 0, b: def[2] ?? 0, a: def[3] ?? 1 }
    }
    return undefined
}

/** A frames input's `value`: the list, and `frame(i)` for one frame's
 *  texture. A saved frame is decoded when it is read and released once the
 *  call that read it (setup, onFrame, a draw) is done: a microtask, so it
 *  outlives Renderer2D's replay of a recorded draw, which runs in the same
 *  turn. A live Flipbook frame is the canvas's own texture, borrowed.
 *  JSON (inputValuesToken) sees the list and `revision`, so a repainted
 *  frame moves the arm id. */
function framesBinding(name: string, desc: ImageArrayDesc | null, context: ExecutionContext): unknown {
    const frames = desc?.frames ?? []
    const gpu = context.gpu
    const held = new Map<number, MaterializedFrame>()
    let releaseQueued = false
    const releaseHeld = () => {
        releaseQueued = false
        if (gpu) for (const f of held.values()) releaseMaterializedFrame(f, gpu)
        held.clear()
    }
    return {
        count: frames.length,
        width: desc?.width ?? 0,
        height: desc?.height ?? 0,
        holds: frames.map(f => f.hold ?? 1),
        revision: desc?.revision ?? 0,
        frame(i: number) {
            if (!Number.isInteger(i) || i < 0 || i >= frames.length) {
                throw new RangeError(`${name} has ${frames.length} frames; frame(${String(i)}) is not one of them (0 to ${frames.length - 1}).`)
            }
            let f = held.get(i)
            if (!f) {
                const made = gpu ? materializeImageArrayFrame(frames[i], { readAsset: (ref: string) => context.readAsset(ref), gpu }) : null
                if (!made) return { textureId: "", width: 0, height: 0 }
                f = made
                held.set(i, f)
                if (!releaseQueued) {
                    releaseQueued = true
                    Promise.resolve().then(releaseHeld)
                }
            }
            return { textureId: f.textureId, width: f.width, height: f.height }
        },
    }
}

function wrapOutput(
    def: DirectiveOutput,
    handle: OutputHandle | undefined,
    nodeId: string,
    armId: string,
    context: ExecutionContext,
): NodeOutput {
    if (!handle) return { type: "empty" }

    if (def.type === "renderer2d") {
        const h = handle as RendererHandle
        if (typeof h._fn !== "function") return { type: "empty" }
        const paintFn = h._fn
        const renderable: Canvas2DRenderable<CanvasRenderingContext2D> = {
            kind: "canvas2d",
            // Stable across ticks (the Renderer2D repaints each frame from the
            // closure's live state); a fresh arm or an input change moves
            // armId, so a stopped board repaints too.
            id: fnv1aHash(`js-r2d|${nodeId}|${def.name}|${armId}`),
            // Report and rethrow: the Renderer2D's catch cleans up textures,
            // but the error belongs on THIS node's strip.
            paint: (ctx, opts) => {
                try {
                    paintFn(ctx, opts.time, opts)
                    clearRuntimeError(nodeId, "draw")
                } catch (e) {
                    reportRuntimeError(nodeId, "draw", e)
                    throw e
                }
            },
        }
        const metadata: Renderer2DMetadata = {
            suggestedResolution: { width: h.width, height: h.height },
        }
        return { type: "renderer2d", renderable, metadata }
    }

    const raw = (handle as DataHandle).value
    if (raw === undefined || raw === null) return { type: "empty" }
    switch (def.type) {
        case "image": {
            const src = raw as { textureId?: unknown; width?: unknown; height?: unknown }
            const gpu = context.gpu
            if (!gpu || !src || typeof src.textureId !== "string" || src.textureId.length === 0) {
                return { type: "empty" }
            }
            // The pipeline's own reference, apart from whatever the script keeps.
            const imgHandle = retainAndWrapGPUTexture(
                "js-out", src.textureId, toNum(src.width), toNum(src.height), gpu,
            )
            return { type: "image", handle: imgHandle }
        }
        case "text":
            return { type: "text", value: String(raw) }
        case "float":
            return { type: "number", value: toNum(raw) }
        case "vec2": {
            const v = toVec(raw)
            return { type: "vector2", x: v[0], y: v[1] }
        }
        case "vec3": {
            const v = toVec(raw)
            return { type: "vector3", x: v[0], y: v[1], z: v[2] }
        }
        case "vec4": {
            const v = toVec(raw)
            return { type: "vector4", x: v[0], y: v[1], z: v[2], w: v[3] }
        }
        case "color": {
            if (Array.isArray(raw)) {
                const v = toVec(raw)
                return { type: "color", r: v[0], g: v[1], b: v[2], a: raw.length > 3 ? v[3] : 1 }
            }
            const c = raw as { r?: unknown; g?: unknown; b?: unknown; a?: unknown }
            return {
                type: "color",
                r: toNum(c.r), g: toNum(c.g), b: toNum(c.b),
                a: c.a === undefined ? 1 : toNum(c.a),
            }
        }
    }
    return { type: "empty" }
}

function toNum(v: unknown): number {
    const n = typeof v === "number" ? v : Number(v)
    return isFinite(n) ? n : 0
}

function toVec(raw: unknown): number[] {
    if (Array.isArray(raw)) return [toNum(raw[0]), toNum(raw[1]), toNum(raw[2]), toNum(raw[3])]
    if (raw && typeof raw === "object") {
        const o = raw as { x?: unknown; y?: unknown; z?: unknown; w?: unknown }
        return [toNum(o.x), toNum(o.y), toNum(o.z), toNum(o.w)]
    }
    const n = toNum(raw)
    return [n, n, n, n]
}

function emptyOutputs(outputDefs: readonly DirectiveOutput[]): PortOutput[] {
    return outputDefs.map(def => ({
        portId: `out-${def.name}`,
        output: { type: "empty" } as NodeOutput,
    }))
}

const parseCache = new Map<string, DirectiveParseResult>()
const PARSE_CACHE_MAX = 16

function parseDirectivesCached(code: string): DirectiveParseResult {
    const hit = parseCache.get(code)
    if (hit) return hit
    const parsed = parseDirectives(code)
    if (parseCache.size >= PARSE_CACHE_MAX) {
        const k = parseCache.keys().next().value
        if (k !== undefined) parseCache.delete(k)
    }
    parseCache.set(code, parsed)
    return parsed
}

// Keyed by source alone and shared across nodes: the param list derives from
// the code, and per-node state lives in the closure made when the compiled
// function is called.
const compileCache = new Map<string, SetupFn | null>()
// So a later arm of a cached-null source can still surface its error.
const compileErrorCache = new Map<string, string>()
const COMPILE_CACHE_MAX = 16

function compileSetup(code: string, inputNames: string[], outputNames: string[]): SetupFn | null {
    if (compileCache.has(code)) return compileCache.get(code) ?? null
    let fn: SetupFn | null = null
    try {
        // "magerie" shadows the global with the node-scoped proxy.
        fn = new Function("onFrame", "magerie", ...inputNames, ...outputNames, code) as SetupFn
    } catch (e) {
        const message = describeCompileError(e, code)
        compileErrorCache.set(code, message)
        warnUser(message)
        fn = null
    }
    if (compileCache.size >= COMPILE_CACHE_MAX) {
        const k = compileCache.keys().next().value
        if (k !== undefined) {
            compileCache.delete(k)
            compileErrorCache.delete(k)
        }
    }
    compileCache.set(code, fn)
    return fn
}

// Compile errors at sync time, for the editor overlay. Same parameter list as
// the executor, so an invalid directive name surfaces here too.

// A directive name becomes a `new Function` parameter, where a reserved word
// throws a SyntaxError with no line; the directive parser checks only shape.
const JS_RESERVED_WORDS = new Set<string>([
    "break", "case", "catch", "class", "const", "continue", "debugger",
    "default", "delete", "do", "else", "enum", "export", "extends", "false",
    "finally", "for", "function", "if", "import", "in", "instanceof", "new",
    "null", "return", "super", "switch", "this", "throw", "true", "try",
    "typeof", "var", "void", "while", "with", "yield",
    "let", "static", "implements", "interface", "package", "private",
    "protected", "public", "await",
])

/** QuickJS syntax errors carry the position in the stack
 *  ("at <anonymous>:N[:C]"), not the message. */
function extractErrorLine(e: unknown): number | null {
    const stack = e instanceof Error && typeof e.stack === "string" ? e.stack : ""
    const m = stack.match(/:(\d+)(?::\d+)?\)?\s*$|:(\d+)(?::\d+)?\n/m) ?? stack.match(/:(\d+)/)
    const n = m ? Number(m[1] ?? m[2]) : NaN
    return Number.isFinite(n) && n > 0 ? n : null
}

// `new Function`'s generated header shifts line numbers by an engine-defined
// offset: measured once from a known line-1 error, not hardcoded.
let fnHeaderLineOffset: number | null = null
function functionHeaderLineOffset(): number {
    if (fnHeaderLineOffset !== null) return fnHeaderLineOffset
    fnHeaderLineOffset = 0
    try {
        new Function("onFrame", "magerie", "@")
    } catch (e) {
        const line = extractErrorLine(e)
        if (line !== null && line > 1) fnHeaderLineOffset = line - 1
    }
    return fnHeaderLineOffset
}

/** "Line N: <message>" when the user-code line is recoverable. */
function describeCompileError(e: unknown, code: string): string {
    const message = e instanceof Error ? e.message : String(e)
    const reported = extractErrorLine(e)
    if (reported === null) return message
    const userLine = reported - functionHeaderLineOffset()
    const totalLines = code.split("\n").length
    if (userLine < 1 || userLine > totalLines) return message
    return `Line ${userLine}: ${message}`
}

export function probeJSCompile(code: string): { error: string } {
    if (!code.trim()) return { error: "" }
    const directives = parseDirectivesCached(code)
    const names = [
        ...directives.inputs.map(d => d.name),
        ...directives.outputs.map(d => d.name),
    ]
    for (const name of names) {
        if (JS_RESERVED_WORDS.has(name)) {
            return { error: `"${name}" is a reserved JavaScript word and cannot be a directive name` }
        }
    }
    try {
        new Function("onFrame", "magerie", ...names, code)
        return { error: "" }
    } catch (e) {
        return { error: describeCompileError(e, code) }
    }
}

export { DEFAULT_RESOLUTION }
