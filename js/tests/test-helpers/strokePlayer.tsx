// The stroke player (#770 P0): a case (nodes, a brush, pointer events with
// their times, frame ticks) played through a real usePainting with every
// machine read cut off. The paint clock is the case's, the strokes are named
// by the case (the per-stroke RNG seed), requestAnimationFrame is the
// player's queue, and nothing waits on a real frame, so a run is the same on
// every machine and behind a locked screen. The dab-stream oracle
// (dab-oracle.test.tsx) compares what it sends to the canvas.

import React, { useCallback, useRef, useState } from "react"
import { mountTestHarness, flushAll } from "../framework"
import { View } from "magerie-react"
import { usePainting } from "../../src/node-graph/hooks"
import { livePointerCatchup } from "../../src/node-graph/hooks/paintLivePointer"
import { generateAutoPreview } from "../../src/node-graph"
import { setStrokeIdSource, hasPressureCalibration, useBrushSettingsSource } from "../../src/brush"
import type { BrushSettings } from "../../src/brush"
import { brushNodeParamsToBrushSettings } from "../../src/brush-library"
import { ActionLog } from "../../src/actions"
import type { GraphNode, Connection } from "../../src/node-graph/types"
import type { Layer } from "../../src/nodes"
import type { Selection } from "../../src/lasso"
import type { BrushNodeParams } from "../../src/document"
import { tapOn, tapOff, tapMark } from "./dabOracle"

// Case data
export interface NodeSpec {
    id: string
    type: "image" | "brush"
    x: number
    y: number
    w: number
    h: number
    /** Image: the canvas side in pixels (square). Default: the node width. */
    canvas?: number
    /** Image: layer ids, the first active. Default ["L1"]. */
    layers?: string[]
    /** Brush: the node's params. */
    params?: BrushNodeParams
}

export interface Setup {
    nodes: NodeSpec[]
    brush: BrushSettings
    /** Post-lift taper settle (#552), the app's live default. */
    settle?: boolean
    /** A world-space lasso polygon (one replace op). */
    lasso?: Array<{ x: number; y: number }>
    /** A live cursor parked here (the injected-input case). Default: none. */
    cursor?: { x: number; y: number }
    /** The frame clock: tick k runs at anchor + k * 1000 / hz. */
    ticks: { anchor: number; hz: number }
    /** Bind a shape texture of this size made at run time (uploadedShapePixels),
     *  which the tap knows by its pixels rather than a file. */
    uploadedShape?: number
    /** Strokes are named `${strokeIds}#n`, which seeds each stroke's RNG.
     *  Default: the case name. A tick-rate family shares one, so every rate
     *  draws the same random rotations and only the timing can differ. */
    strokeIds?: string
}

export type OracleEvent =
    | { op: "down"; at: number; x: number; y: number; p: number; tx: number; ty: number; ts: number; device: "pen" | "mouse"; scale: number }
    | { op: "move"; at: number; x: number; y: number; p: number; tx: number; ty: number; ts: number; injected?: true }
    | { op: "up"; at: number }
    | { op: "tick"; at: number; k: number }
    | { op: "view"; at: number; scale: number; ox: number; oy: number }
    | { op: "layer"; at: number; node: string; layer: string }
    | { op: "preview"; at: number; node: string }

export interface OracleCase {
    name: string
    setup: Setup
    events: OracleEvent[]
}

/** The device clock (seconds since boot) at paint-clock 0. */
export const EPOCH_S = 4000
const MAX_DRAIN_TICKS = 600

/** Only + - * / here: generated input must be the same on every platform's
 *  libm, or the input check, not the engine, would be what differs. */
export type Path = (u: number) => [number, number]
export const bez = (x0: number, y0: number, cx: number, cy: number, x1: number, y1: number): Path => u => {
    const a = (1 - u) * (1 - u)
    const b = 2 * u * (1 - u)
    const c = u * u
    return [a * x0 + b * cx + c * x1, a * y0 + b * cy + c * y1]
}
export const hump = (u: number) => 0.2 + 0.8 * 4 * u * (1 - u)

/** A 240 Hz tablet's report gaps (ms): jitter and one dropped report. */
const PEN_GAPS = [4, 4, 5, 3, 4, 4, 9, 4, 4, 3, 5, 4, 4, 4, 2, 6, 4, 4]
export function penTimes(t0: number, n: number): number[] {
    const times = [t0]
    for (let i = 1; i < n; i++) times.push(times[i - 1] + PEN_GAPS[i % PEN_GAPS.length])
    return times
}

export interface StrokeSpec {
    at: number
    hz: number
    n: number
    path: Path
    pressure?: (u: number, i: number) => number
    tilt?: (u: number) => [number, number]
    device?: "pen" | "mouse"
    injected?: boolean
    scale?: number
    /** Sample i's time on the paint clock. Default: at + i * 1000 / hz. */
    time?: (i: number) => number
    /** Sample i's device timestamp (seconds), given its sample time. Default:
     *  EPOCH_S + time / 1000. */
    ts?: (i: number, at: number) => number
    /** Sample i reaches the app this long after it was taken (ms). Default 0. */
    delay?: (i: number) => number
    /** The up, this long after the last sample. Default: one sample period. */
    liftMs?: number
    /** No up: the stroke is abandoned by the next down. */
    noUp?: boolean
}

export function stroke(s: StrokeSpec): OracleEvent[] {
    const ev: OracleEvent[] = []
    let last = s.at
    for (let i = 0; i < s.n; i++) {
        const u = s.n > 1 ? i / (s.n - 1) : 0
        const t = s.time ? s.time(i) : s.at + (i * 1000) / s.hz
        const at = s.delay ? t + s.delay(i) : t
        const [x, y] = s.path(u)
        const p = s.pressure ? s.pressure(u, i) : hump(u)
        const [tx, ty] = s.tilt ? s.tilt(u) : [0, 0]
        const ts = s.ts ? s.ts(i, t) : EPOCH_S + t / 1000
        if (i === 0) ev.push({ op: "down", at, x, y, p, tx, ty, ts, device: s.device ?? "pen", scale: s.scale ?? 1 })
        else ev.push({ op: "move", at, x, y, p, tx, ty, ts, ...(s.injected ? { injected: true as const } : {}) })
        last = at
    }
    if (!s.noUp) ev.push({ op: "up", at: last + (s.liftMs ?? 1000 / s.hz) })
    return ev
}

/** Merge frame ticks (anchor + k * 1000 / hz, never accumulated) into input
 *  events, through the last event plus `tailMs`. Input before a tick at the
 *  same instant: it arrived before the frame ran. */
export function withTicks(input: OracleEvent[], ticks: Setup["ticks"], tailMs = 0): OracleEvent[] {
    let end = -Infinity
    for (const e of input) end = Math.max(end, e.at)
    end += tailMs
    const all: Array<{ e: OracleEvent; key: number; i: number }> = input.map((e, i) => ({ e, key: 0, i }))
    for (let k = 1; ; k++) {
        const at = ticks.anchor + (k * 1000) / ticks.hz
        if (at > end) break
        all.push({ e: { op: "tick", at, k }, key: 1, i: k })
    }
    all.sort((a, b) => a.e.at - b.e.at || a.key - b.key || a.i - b.i)
    return all.map(a => a.e)
}

export function describeEvent(e: OracleEvent): string {
    switch (e.op) {
        case "tick": return `tick ${e.k} at ${e.at} ms`
        case "down": return `${e.device} down at ${e.at} ms (${e.x}, ${e.y}) p ${e.p}`
        case "move": return `move at ${e.at} ms (${e.x}, ${e.y}) p ${e.p}`
        default: return `${e.op} at ${e.at} ms`
    }
}

export const imageNode = (id: string, x: number, y: number, w: number, h: number, extra: Partial<NodeSpec> = {}): NodeSpec =>
    ({ id, type: "image", x, y, w, h, ...extra })

// The harness
let clockMs = 0
let view = { scale: 1, ox: 0, oy: 0 }
let harnessSetup: Setup | null = null

export interface HarnessAPI {
    painting: ReturnType<typeof usePainting>
    setActiveLayer: (nodeId: string, layerId: string) => void
    preview: (nodeId: string) => void
}
let api: HarnessAPI | null = null

function makeNode(spec: NodeSpec): GraphNode {
    if (spec.type === "brush") {
        return { id: spec.id, type: "brush", x: spec.x, y: spec.y, width: spec.w, height: spec.h, params: spec.params } as unknown as GraphNode
    }
    const side = spec.canvas ?? spec.w
    const layers = (spec.layers ?? ["L1"]).map(id => ({
        id, name: id, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    } satisfies Layer))
    return {
        id: spec.id, type: "image", x: spec.x, y: spec.y, width: spec.w, height: spec.h,
        params: { canvasWidth: side, canvasHeight: side, layers, activeLayerId: layers[0].id },
    } as unknown as GraphNode
}

function Harness() {
    const setup = harnessSetup!
    const [nodes] = useState<GraphNode[]>(() => setup.nodes.map(makeNode))
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const lassoSelectionRef = useRef<Selection | null>(setup.lasso
        ? { ops: [{ type: "replace", polygon: setup.lasso }], version: 1 }
        : null)
    const actionLog = useRef(new ActionLog()).current
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        brushSettings: useBrushSettingsSource(setup.brush),
        paintClock: () => clockMs,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x: (x - view.ox) / view.scale, y: (y - view.oy) / view.scale }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
        lassoSelectionRef,
        strokeSettleEnabled: setup.settle === true,
    } as unknown as Parameters<typeof usePainting>[0])

    for (const node of latestNodesRef.current) {
        if (node.type !== "image") continue
        const p = node.params as { canvasWidth: number; canvasHeight: number; layers: Layer[]; activeLayerId: string }
        painting.getOrCreateBrushEngine(node.id, undefined, p.canvasWidth, p.canvasHeight)
        painting.syncNativeLayersForNode(node.id, p.layers, p.activeLayerId)
    }

    api = {
        painting,
        setActiveLayer: (nodeId, layerId) => {
            latestNodesRef.current = latestNodesRef.current.map(n => n.id !== nodeId ? n
                : { ...n, params: { ...n.params, activeLayerId: layerId } } as GraphNode)
            const node = latestNodesRef.current.find(n => n.id === nodeId)!
            painting.syncNativeLayersForNode(nodeId, (node.params as { layers: Layer[] }).layers, layerId)
        },
        preview: (nodeId) => {
            // What BrushNode's auto-preview regen does with the recorded
            // stroke: replay it through generateAutoPreview (RenderDabs).
            const rec = painting.getRecordedStroke(nodeId)
            if (!rec) throw new Error(`dab oracle: no recorded stroke on brush node ${nodeId}`)
            const node = latestNodesRef.current.find(n => n.id === nodeId)!
            const { texW, texH } = painting.resolveNodeTexture(node)
            const settings = brushNodeParamsToBrushSettings(node.params as unknown as BrushNodeParams)
            settings.size = rec.sizeRatio * texW
            settings.opacity = rec.opacity
            const gpu = magerie.gpu as unknown as Parameters<typeof generateAutoPreview>[0]
            const tex = generateAutoPreview(gpu, texW, texH, settings, rec.points, undefined, rec.strokeId)
            if (tex) magerie.gpu!.releaseTexture(tex)
        },
    }
    return <View testID="dab-oracle-harness" style={{ width: 400, height: 300 }} />
}

// The player's frame queue stands in for requestAnimationFrame: a tick runs
// what is queued, in order, and nothing runs between ticks.
type FrameCb = (t: number) => void
let rafQueue: Array<{ id: number; cb: FrameCb }> = []
let rafSeq = 0
const g = globalThis as unknown as {
    requestAnimationFrame: (cb: FrameCb) => number
    cancelAnimationFrame: (id: number) => void
}

function runFrame() {
    const due = rafQueue
    rafQueue = []
    for (const f of due) f.cb(clockMs)
}

export interface CaseRun {
    records: Uint32Array
    /** The setup and the events as played, drain ticks included. */
    input: { setup: Setup; events: OracleEvent[] }
    events: string[]
    /** With `readback`: each Image node's active layer after the last drain
     *  tick. The texture stays valid until the next mount. */
    canvases?: CanvasReadback[]
    /** With `readbackAfter`: the same, right after each listed event. */
    snapshots?: Array<{ event: number; canvases: CanvasReadback[] }>
}

export interface CanvasReadback {
    nodeId: string
    textureId: string
    width: number
    height: number
    /** RGBA, 4 bytes a pixel, rows top down. */
    data: Uint8Array
}

export interface PlayOptions {
    /** Read back every Image node's active layer once the case has played.
     *  Off by default: the oracle's run reads nothing back. */
    readback?: boolean
    /** Also read back right after these events (indexes into `c.events`).
     *  Mid-stroke, that is the live stroke over its pre-stroke snapshot. */
    readbackAfter?: number[]
}

/** Each Image node's active layer (its first, or the last `layer` event's),
 *  read from the node's native session. */
function readCanvases(painting: HarnessAPI["painting"], nodes: NodeSpec[], played: OracleEvent[]): CanvasReadback[] {
    const out: CanvasReadback[] = []
    for (const spec of nodes) {
        if (spec.type !== "image") continue
        let layer = (spec.layers ?? ["L1"])[0]
        for (const e of played) if (e.op === "layer" && e.node === spec.id) layer = e.layer
        const entry = painting.nativeSessionsRef.current.get(spec.id)
        const nativeId = entry?.layerMap.get(layer)
        const texId = entry && nativeId ? entry.session.layerTextureId(nativeId) : ""
        const px = texId ? magerie.gpu!.readbackTexture(texId) : undefined
        if (!px) throw new Error(`stroke player: no texture to read back for layer ${layer} of node ${spec.id}`)
        out.push({ nodeId: spec.id, textureId: texId, width: px.width, height: px.height, data: px.data })
    }
    return out
}

/** The setup as recorded: a texture path becomes its file name, since the
 *  library extracts textures into a per-process temp directory. */
function stableSetup(setup: Setup): Setup {
    const brush = { ...setup.brush }
    if (brush.shapeTexturePath) brush.shapeTexturePath = brush.shapeTexturePath.replace(/^.*[\\/]/, "")
    if (brush.grainTexturePath) brush.grainTexturePath = brush.grainTexturePath.replace(/^.*[\\/]/, "")
    return { ...setup, brush }
}

/** An opaque gray radial pattern from integer math: the same bytes, and so
 *  the same read-back hash, on every platform. */
function uploadedShapePixels(size: number): Uint8Array {
    const px = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const dx = 2 * x - (size - 1)
            const dy = 2 * y - (size - 1)
            const v = 255 - Math.min(255, Math.floor(((dx * dx + dy * dy) * 255) / (size * size)))
            const i = (y * size + x) * 4
            px[i] = v
            px[i + 1] = v
            px[i + 2] = v
            px[i + 3] = 255
        }
    }
    return px
}

export function playCase(c: OracleCase, opts: PlayOptions = {}): CaseRun {
    if (hasPressureCalibration()) throw new Error("dab oracle: a pressure calibration is installed; the input would be reshaped")
    let brush = c.setup.brush
    let uploaded = ""
    if (c.setup.uploadedShape) {
        const n = c.setup.uploadedShape
        uploaded = magerie.gpu!.createTextureFromRGBA(uploadedShapePixels(n), n, n)
        if (!uploaded) throw new Error(`dab oracle "${c.name}": createTextureFromRGBA failed`)
        brush = { ...brush, shapeTextureId: uploaded }
    }
    api = null
    harnessSetup = { ...c.setup, brush }
    view = { scale: 1, ox: 0, oy: 0 }
    clockMs = c.events[0]?.at ?? 0
    mountTestHarness(<Harness />)
    flushAll()
    if (!api) throw new Error("dab oracle: harness api not ready")
    const h = api as HarnessAPI

    const realRaf = g.requestAnimationFrame
    const realCancel = g.cancelAnimationFrame
    rafQueue = []
    g.requestAnimationFrame = (cb: FrameCb) => {
        const id = ++rafSeq
        rafQueue.push({ id, cb })
        return id
    }
    g.cancelAnimationFrame = (id: number) => { rafQueue = rafQueue.filter(f => f.id !== id) }
    const cursor = c.setup.cursor
    livePointerCatchup.setPointerSource(() => (cursor ? { x: cursor.x, y: cursor.y } : null))
    livePointerCatchup._setUptimeForTests(() => EPOCH_S + clockMs / 1000)
    let strokeN = 0
    const strokeIds = c.setup.strokeIds ?? c.name
    setStrokeIdSource(() => `${strokeIds}#${++strokeN}`)

    const executed: OracleEvent[] = []
    const readAfter = new Set(opts.readbackAfter ?? [])
    const snapshots: NonNullable<CaseRun["snapshots"]> = []
    let tapping = false
    try {
        tapOn()
        tapping = true
        const run = (e: OracleEvent) => {
            if (e.at < clockMs) throw new Error(`dab oracle "${c.name}": event ${executed.length} (${e.op}) runs the clock backwards`)
            tapMark(executed.length)
            executed.push(e)
            clockMs = e.at
            switch (e.op) {
                case "down":
                    h.painting.beginStroke(e.x, e.y, e.p, e.scale, e.tx, e.ty, e.ts, e.device, brush)
                    break
                case "move":
                    h.painting.continueStroke(e.x, e.y, e.p, undefined, e.tx, e.ty, e.ts, e.x, e.y, e.injected === true)
                    break
                case "up": h.painting.endStroke(); break
                case "tick": runFrame(); break
                case "view": view = { scale: e.scale, ox: e.ox, oy: e.oy }; break
                case "layer": h.setActiveLayer(e.node, e.layer); break
                case "preview": h.preview(e.node); break
            }
        }
        c.events.forEach((e, i) => {
            run(e)
            if (readAfter.has(i)) snapshots.push({ event: i, canvases: readCanvases(h.painting, c.setup.nodes, executed) })
        })
        // Keep the frame clock running until nothing is scheduled: the lift's
        // settle runs on frames.
        let k = 0
        for (const e of executed) if (e.op === "tick") k = e.k
        let drained = 0
        while (rafQueue.length > 0) {
            if (++drained > MAX_DRAIN_TICKS) throw new Error(`dab oracle "${c.name}": still scheduling frames after ${MAX_DRAIN_TICKS} drain ticks`)
            k++
            run({ op: "tick", at: c.setup.ticks.anchor + (k * 1000) / c.setup.ticks.hz, k })
        }
        tapping = false
        const records = tapOff()
        const result: CaseRun = { records, input: { setup: stableSetup(c.setup), events: executed }, events: executed.map(describeEvent) }
        if (opts.readback) result.canvases = readCanvases(h.painting, c.setup.nodes, executed)
        if (opts.readbackAfter) result.snapshots = snapshots
        return result
    } finally {
        if (tapping) tapOff()
        g.requestAnimationFrame = realRaf
        g.cancelAnimationFrame = realCancel
        rafQueue = []
        livePointerCatchup.setPointerSource(null)
        livePointerCatchup._setUptimeForTests(null)
        setStrokeIdSource(null)
        if (uploaded) magerie.gpu!.releaseTexture(uploaded)
    }
}
