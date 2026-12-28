// A board dragged by the hand, wired as the app wires it (usePipeline, the
// gesture fast lane, NodeGraph), for the upstream-drag pins (#1314):
// - DragBoard mounts a graph; dragBoardState holds its pipeline and the last
//   value each param was given (the board's final parameters);
// - recordChanges times each node's output changes;
// - dragParam drags a node's param track for a while and lets go;
// - freshBytes renders a graph once on a fresh engine and reads a node back.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View } from "magerie-react"
import { expect, wallSleep } from "../framework"
import { NodeGraph } from "../../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../../src/node-graph"
import { usePipeline, syncInstanceSharedState, NativePipelineEngine } from "../../src/pipeline"
import type { ExecutableNode, NodeResolver, UsePipelineResult } from "../../src/pipeline"
import { getInstancePhantomConnections } from "../../src/graph-model"
import type { Connection } from "../../src/graph-model"
import { createGestureFastLane } from "../../src/app/gestureFastLane"
import { CommandProvider, CommandRegistry } from "../../src/commands"
import { KeybindingsProvider } from "../../src/keybindings"
import { SettingsProvider } from "../../src/settings"
import { FixtureBuilder } from "../../src/fixtures/helpers"
import { getNodeRegistry } from "../../src/nodes"
import { asGPUHandle } from "./imageHandle"

export const PEN_HZ = 240
const emptyRegistry = new CommandRegistry<{}>()

export const dragBoardState: {
    pipe: UsePipelineResult | null
    paramChanges: number
    lastParams: Map<string, Record<string, unknown>>
    /** Remounts the board on `graph` (the pipeline keeps its own): a node
     *  gone from it unmounts under the hand, as an outside edit does. */
    showGraph: (graph: Graph) => void
} = { pipe: null, paramChanges: 0, lastParams: new Map(), showGraph: () => {} }

export function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

/** A 1024 Noise standing in for a painted layer, then eight JavaScript-
 *  executor filters into a Material Preview: 8 edges from source to end. */
export function buildPaintChain(): Graph {
    const g = new FixtureBuilder()
    const src = g.addNode({ type: "noise", x: 100, y: 200, label: "Layer", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 1024, height: 1024 } as never })
    const adj = g.addNode({ type: "colorAdjust", x: 400, y: 200, label: "Color" })
    const hsl = g.addNode({ type: "hslAdjust", x: 700, y: 200, label: "HSL" })
    const drop = g.addNode({ type: "dropShadow", x: 1000, y: 200, label: "Drop Shadow" })
    const inner = g.addNode({ type: "innerShadow", x: 1300, y: 200, label: "Inner Shadow" })
    const bevel = g.addNode({ type: "bevel", x: 1600, y: 200, label: "Bevel" })
    const ramp = g.addNode({ type: "gradientMap", x: 1900, y: 100, label: "Ramp" })
    const nrm = g.addNode({ type: "normalMap", x: 1900, y: 320, label: "Normal" })
    const mat = g.addNode({ type: "material", x: 2200, y: 200, label: "Material" })
    const prev = g.addNode({ type: "materialPreview", x: 2500, y: 200, label: "Preview" })
    g.connect(src, "out-image", adj, "in-image")
    g.connect(adj, "out-image", hsl, "in-image")
    g.connect(hsl, "out-image", drop, "in-image")
    g.connect(drop, "out-image", inner, "in-image")
    g.connect(inner, "out-image", bevel, "in-image")
    g.connect(bevel, "out-image", ramp, "in-image")
    g.connect(bevel, "out-image", nrm, "in-image")
    g.connect(ramp, "out-image", mat, "in-albedo")
    g.connect(nrm, "out-image", mat, "in-normal")
    g.connect(mat, "out-material", prev, "in-material")
    return g.build() as unknown as Graph
}

/** The board's gesture watchdog: a hand whose values stop this long has let
 *  go, so the release hops may run (createGestureFastLane). */
export const FAST_LANE_WATCHDOG_MS = 250

export function DragBoard({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: true, debounceMs: 50 })
    const fastLane = useRef(createGestureFastLane(pipe.engine, FAST_LANE_WATCHDOG_MS))
    const [shown, setShown] = useState({ graph, key: 0 })
    dragBoardState.pipe = pipe
    dragBoardState.showGraph = (g) => setShown(s => ({ graph: g, key: s.key + 1 }))
    useEffect(() => () => fastLane.current.dispose(), [])
    useEffect(() => {
        const nodes = graph.nodes.map(toExec)
        pipe.setGraph(nodes, [...graph.connections, ...getInstancePhantomConnections(graph.nodes)])
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }, [])
    const onAction = useCallback((a: NodeGraphAction) => {
        if (a.type !== "paramChange") return
        ++dragBoardState.paramChanges
        const lp = dragBoardState.lastParams
        lp.set(a.nodeId, { ...(lp.get(a.nodeId) ?? {}), [a.paramKey]: a.value })
        fastLane.current.onParamChange(a.interim === true)
        pipe.updateNodeParams(a.nodeId, { [a.paramKey]: a.value })
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View style={{ flex: 1 }}>
                        <NodeGraph
                            key={shown.key}
                            initialGraph={shown.graph}
                            toolMode="select"
                            onAction={onAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

export function frames(): number { return magerie.getActivityCounters?.()?.framesRendered ?? 0 }

/** The output's texture ids: a change means a new picture. */
function fingerprint(outputs: unknown): string {
    const s = JSON.stringify(outputs) ?? ""
    return (s.match(/"textureId":"[^"]*"/g) ?? []).join(",") || s
}

export type ChangeLog = {
    /** Changes of a node's output in (from, to]. */
    count(id: string, from: number, to: number): number
    /** When a node's output last changed (0: never). */
    last(id: string): number
    /** frames() when a node's output last changed (0: never). */
    lastFrame(id: string): number
    /** The longest run of frames in [f0, f1] with no change of a node's
     *  output: the most frames between two changes, or from an end to the
     *  nearest change (f1 - f0 with none). */
    frameGap(id: string, f0: number, f1: number): number
    /** Whether a node has produced an output yet. */
    seen(id: string): boolean
}

/** Times each node's output changes on the mounted board's engine. */
export function recordChanges(): ChangeLog {
    const changes = new Map<string, number[]>()
    const last = new Map<string, string>()
    const lastFrames = new Map<string, number>()
    const changeFrames = new Map<string, number[]>()
    dragBoardState.pipe!.engine.on("nodeComplete", (r: { nodeId: string, outputs: unknown }) => {
        const fp = fingerprint(r.outputs)
        if (fp === last.get(r.nodeId)) return
        last.set(r.nodeId, fp)
        const list = changes.get(r.nodeId) ?? []
        list.push(Date.now())
        changes.set(r.nodeId, list)
        const f = frames()
        lastFrames.set(r.nodeId, f)
        const fl = changeFrames.get(r.nodeId) ?? []
        fl.push(f)
        changeFrames.set(r.nodeId, fl)
    })
    return {
        count: (id, from, to) => (changes.get(id) ?? []).filter(t => t > from && t <= to).length,
        last: (id) => Math.max(0, ...(changes.get(id) ?? [])),
        lastFrame: (id) => lastFrames.get(id) ?? 0,
        frameGap: (id, f0, f1) => {
            const at = [f0, ...(changeFrames.get(id) ?? []).filter(f => f >= f0 && f <= f1), f1]
            let gap = 0
            for (let i = 1; i < at.length; i++) gap = Math.max(gap, at[i] - at[i - 1])
            return gap
        },
        seen: (id) => last.has(id),
    }
}

/** Whether the mounted board has nothing left to do: no pass scheduled or
 *  running, the gesture over (unless `gesture` is false: a test holding the
 *  flag on), every node clean (or in error). */
export function boardIdle(gesture = true): boolean {
    const engine = dragBoardState.pipe!.engine
    const a = engine.getActivity()
    if (a.scheduled || a.running || (gesture && engine.isGestureActive())) return false
    for (const s of engine.getState().nodeStates.values()) if (s === "dirty" || s === "executing") return false
    return true
}

/** After a release at `t1`: until the board has been idle for `idleMs` and
 *  none of `ends` changed for `quietMs`, or `capMs` after the release. A
 *  poll in place of a fixed wait: a board done 100 ms after release is read
 *  at about `quietMs`, not seconds later. Neither fault a read after it
 *  catches passes it: a node that went clean on a stale input (#1315) is
 *  idle and reads wrong; a lost wake-up leaves a node dirty to the cap and
 *  reads wrong. */
export async function settleAfterRelease(t1: number, log: ChangeLog, ends: readonly string[],
    { quietMs = 600, idleMs = 300, capMs = 5000, gesture = true }: { quietMs?: number, idleMs?: number, capMs?: number, gesture?: boolean } = {}): Promise<void> {
    let idleSince = 0
    while (Date.now() < t1 + capMs) {
        const now = Date.now()
        if (!boardIdle(gesture)) idleSince = 0
        else if (!idleSince) idleSince = now
        const quiet = now - t1 >= quietMs && ends.every(id => now - log.last(id) >= quietMs)
        if (quiet && idleSince && now - idleSince >= idleMs) return
        await wallSleep(20)
    }
}

/** capped: a DragLength's drag that let go at capMs short of its frames or `until`.
 *  f0, f1: frames() at the first and last move. */
export type Drag = { t0: number, t1: number, f0: number, f1: number, frames: number, paramChanges: number, capped: boolean }

/** A drag measured in the board's frames: `ms` and `frames` at least, or
 *  until `capMs` has passed since the press. What a drag's pins count (drag
 *  values, the waves that reach a node) comes a frame at a time: the hand
 *  moves once a frame (wallSleep's real-time timer fires on a frame), and a
 *  JS hop costs one. So counts over a fixed span read the box's frame rate.
 *  Measured on the edge cases (Mac, 16 Dec 2026): quiet or under 14 CPU
 *  burners 101-120 fps, 222-452 moves a drag; under two GPU burners 10-17
 *  fps, 22-41 moves, so 21-38 drag values where the pins ask 51. Over the
 *  same frames a loaded box meets them. `until`, when given, must also hold
 *  before the hand lets go: for a pin on what the board did in the drag. */
export type DragLength = { ms: number, frames: number, capMs: number, until?: () => boolean }

/** A quiet Mac draws about 110 frames a second; loaded, 10-17 (two GPU
 *  burners), which takes 200 frames 12-20 s. */
export const QUIET_FPS = 100
export const DRAG_CAP_MS = 25000

/** A drag as long, in frames, as `ms` is on a quiet box. */
export const quietSpan = (ms: number): DragLength => ({ ms, frames: Math.round(ms * QUIET_FPS / 1000), capMs: DRAG_CAP_MS })

/** A drag's pace in words, for a log line. */
export const dragPace = (d: Drag) => `${d.t1 - d.t0} ms, ${d.frames} frames, ${d.paramChanges} values${d.capped ? `, capped at ${DRAG_CAP_MS} ms` : ""}`

/** How the hand lets go: over the track, out past the window's top-left
 *  corner, never (the window lost focus, the OS sends no up), or with a
 *  last move to `upAt` of the track's width and the up there a frame later
 *  (sent in one frame, the move was dropped 1 arm in about 70, #1474).
 *  Past the sweep (0.2-0.8) that value is new, so its cone below still
 *  runs after the flag clears. */
export type DragEnd = "up" | "up outside the window" | "no up" | { upAt: number }

/** Drags `nodeId`'s `paramKey` track back and forth for `length` (ms, or a
 *  DragLength) at PEN_HZ, as a hand on a slider, one sweep each `ms`, and
 *  lets go as `end` says. `during` runs once, `duringAtMs` in; `everyMove`,
 *  before each move, with the ms since the first. */
export async function dragParam(nodeId: string, paramKey: string, length: number | DragLength,
                                during?: () => void, duringAtMs?: number, end: DragEnd = "up",
                                everyMove?: (elapsedMs: number) => void): Promise<Drag> {
    const ms = typeof length === "number" ? length : length.ms
    const runAt = duringAtMs ?? ms / 2
    const track = magerie.findElementByTestId(`param-track-${nodeId}-${paramKey}`)
    if (!track) throw new Error(`liveness: no ${paramKey} track on ${nodeId}`)
    const r = track.getScreenRect()
    const y = Math.round(r.y + r.height / 2)
    const a = Math.round(r.x + r.width * 0.2)
    const b = Math.round(r.x + r.width * 0.8)
    expect(magerie.injectPointerEvent("down", a, y, { deferred: true })).toBe(true)
    await wallSleep(20)
    const t0 = Date.now()
    const before = dragBoardState.paramChanges
    const f0 = frames()
    let ran = !during
    let capped = false
    for (;;) {
        await wallSleep(Math.max(0, Math.round(1000 / PEN_HZ) - 1))
        const el = Date.now() - t0
        if (!ran && el >= runAt) { ran = true; during!() }
        everyMove?.(el)
        // One sweep a -> b -> a each ms; a DragLength sweeps on past it.
        const f = typeof length === "number" ? Math.min(1, el / ms) : el / ms
        const p = f % 1
        const ph = p < 0.5 ? p * 2 : 2 - p * 2
        magerie.injectPointerEvent("move", a + (b - a) * ph, y, { deferred: true })
        if (typeof length === "number") { if (f >= 1) break; continue }
        if (el < ms) continue
        if (frames() - f0 >= length.frames && (length.until?.() ?? true)) break
        if (el >= length.capMs) { capped = true; break }
    }
    const t1 = Date.now()
    const f1 = frames()
    if (end === "up outside the window") {
        for (const [x, yy] of [[-60, y], [-120, -40]]) {
            magerie.injectPointerEvent("move", x, yy, { deferred: true })
            await wallSleep(20)
        }
        magerie.injectPointerEvent("up", -120, -40, { deferred: true })
    } else if (end === "up") {
        magerie.injectPointerEvent("up", a, y, { deferred: true })
    } else if (typeof end === "object") {
        const x = Math.round(r.x + r.width * end.upAt)
        magerie.injectPointerEvent("move", x, y, { deferred: true })
        await wallSleep(20)
        magerie.injectPointerEvent("up", x, y, { deferred: true })
    }
    return { t0, t1, f0, f1, frames: f1 - f0, paramChanges: dragBoardState.paramChanges - before, capped }
}

/** Edges on the longest path from `from` to `to`. */
export function depth(connections: readonly { fromNodeId: string, toNodeId: string }[], from: string, to: string): number {
    const memo = new Map<string, number>()
    const walk = (id: string): number => {
        if (id === to) return 0
        if (memo.has(id)) return memo.get(id)!
        let best = -Infinity
        for (const c of connections) if (c.fromNodeId === id) best = Math.max(best, 1 + walk(c.toNodeId))
        memo.set(id, best)
        return best
    }
    return walk(from)
}

/** A texture's 8-bit readback as one comparable string: its size and the
 *  bytes' native digest (FNV-1a, TextureTestBindings.cpp). Two are equal
 *  when the bytes are. The digest is native because the same bytes joined
 *  into a string in QuickJS cost about 0.3 s a 1024 px image, every read. */
export function bytesOf(textureId: string): string {
    const d = magerie._textureDigestForTests(textureId)
    if (!d) throw new Error("readback failed")
    return `${d.width}x${d.height} ${d.digest}`
}

/** The image `nodeId` shows on the mounted board, read back. */
export function shownBytes(nodeId: string): string {
    const shown = dragBoardState.pipe!.engine.getNodeOutput(nodeId, "out-image")
    if (shown?.type !== "image") throw new Error(`liveness: ${nodeId} shows ${shown?.type ?? "nothing"}`)
    return bytesOf(asGPUHandle(shown.handle, `${nodeId}'s output`).textureId)
}

/** `nodes` and `connections` at the board's final parameters, rendered once
 *  on a fresh engine: each of `ids`' images, read back. */
export async function freshBytes(nodes: readonly GraphNode[], connections: readonly Connection[], ids: readonly string[]): Promise<string[]> {
    const registry = getNodeRegistry()
    const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
    const fresh = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
    try {
        const lp = dragBoardState.lastParams
        const final = nodes.map(n => toExec({ ...n, params: { ...(n.params ?? {}), ...(lp.get(n.id) ?? {}) } }))
        fresh.setGraph(final, [...connections, ...getInstancePhantomConnections(nodes as GraphNode[])])
        await fresh.execute()
        return ids.map(id => {
            const want = fresh.getNodeOutput(id, "out-image")
            if (want?.type !== "image") throw new Error(`fresh ${id} output is ${want?.type ?? "missing"}`)
            return bytesOf(asGPUHandle(want.handle, `fresh ${id} output`).textureId)
        })
    } finally {
        fresh.dispose()
    }
}
