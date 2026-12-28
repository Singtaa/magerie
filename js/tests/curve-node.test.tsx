// Curve node (#466 K1)
//
// Keyframes as a graph citizen: { t, v } points sampled at the driving
// clock (shared L1 evaluator), number out. The e2e composes K1 with K0:
// a Curve node wired into blur's in-param-radius must repaint the output
// when the clock moves — which also pins the evict-self time registration
// (time is not in the cache key; without capabilities.timeDependent the
// curve would cache-hit forever and the output would never change).

import { describe, test, expect, mountTestHarness, rightClick, clickAt, getElement, advanceFrames, pointerSequence } from "./framework"
import { PlaybackStore, NativePipelineEngine } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { sampleEnvelope } from "../src/pipeline-core"
import { NodeParameters } from "../src/node-graph/controls"
import type { Connection } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"

// Helpers (same harness shape as param-driven-ports.test)

function execNode(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function connect(fromId: string, fromPort: string, toId: string, toPort: string): Connection {
    return { id: `${fromId}:${fromPort}->${toId}:${toPort}`, fromNodeId: fromId, fromPortId: fromPort, toNodeId: toId, toPortId: toPort }
}

function samplePixels(engine: NativePipelineEngine, nodeId: string, stride = 32): number[] {
    const out = engine.getNodeOutput(nodeId, "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU || !out.handle.textureId) {
        throw new Error(`no GPU image output on ${nodeId} (got ${out?.type})`)
    }
    const rb = magerie.gpu?.readbackTexture(out.handle.textureId)
    if (!rb) throw new Error(`readback failed for ${nodeId}`)
    const samples: number[] = []
    for (let y = 0; y < rb.height; y += stride) {
        for (let x = 0; x < rb.width; x += stride) {
            const i = (y * rb.width + x) * 4
            samples.push(rb.data[i], rb.data[i + 1], rb.data[i + 2])
        }
    }
    return samples
}

function countDiffs(a: number[], b: number[], tolerance = 2): number {
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tolerance) n++
    return n
}

// Shared evaluator

describe("curve node: sampleEnvelope evaluator (#466 K1)", () => {
    const pts = [{ t: 1, v: 10 }, { t: 3, v: 30 }, { t: 5, v: 20 }]

    test("holds before the first and after the last point", () => {
        expect(sampleEnvelope(pts, -5)).toBe(10)
        expect(sampleEnvelope(pts, 1)).toBe(10)
        expect(sampleEnvelope(pts, 5)).toBe(20)
        expect(sampleEnvelope(pts, 99)).toBe(20)
    })

    test("lerps between points", () => {
        expect(sampleEnvelope(pts, 2)).toBe(20)     // midway 10 -> 30
        expect(sampleEnvelope(pts, 4)).toBe(25)     // midway 30 -> 20
    })

    test("empty/missing points return the fallback", () => {
        expect(sampleEnvelope([], 2, 7)).toBe(7)
        expect(sampleEnvelope(undefined, 2, 7)).toBe(7)
    })

    test("single point holds everywhere", () => {
        expect(sampleEnvelope([{ t: 2, v: 4 }], 0)).toBe(4)
        expect(sampleEnvelope([{ t: 2, v: 4 }], 9)).toBe(4)
    })
})

// Registry

describe("curve node: registration (#466 K1)", () => {
    test("registered with time capability, number ports, curve param", () => {
        const def = getNodeRegistry().get("curve")!
        expect(def).toBeTruthy()
        expect(def.capabilities?.timeDependent).toBe(true)
        expect(def.ports.inputs.some(p => p.id === "in-time" && p.type === "number")).toBe(true)
        expect(def.ports.outputs.some(p => p.id === "out-value" && p.type === "number")).toBe(true)
        expect(def.parameters.points.type).toBe("curve")
    })
})

// e2e: K1 composes K0

describe("curve node e2e: drives a param over time (#466 K1 x #465 K0)", () => {
    test("clock moves -> curve re-samples -> driven blur repaints; display channel follows", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const noise = execNode("n1", "noise", { type: "white", width: 256, height: 256 })
            const blur = execNode("b1", "blur", { radius: 0 })
            const curve = execNode("c1", "curve", {
                points: [{ t: 0, v: 0 }, { t: 10, v: 60 }],
                duration: 10, vMin: 0, vMax: 60,
            })
            engine.setGraph([noise, blur, curve], [
                connect("n1", "n1-out-image", "b1", "b1-in-image"),
                connect("c1", "c1-out-value", "b1", "b1-in-param-radius"),
            ])

            engine.setTime(0)
            await engine.execute()
            const sharp = samplePixels(engine, "b1")
            expect(engine.getDrivenParamDisplayValues().get("b1")?.radius).toBe(0)

            // Move the clock the way production does (setManualTime/seek):
            // set time, evict the time-driven seeds, re-execute. Without the
            // curve's evict-self registration this pass cache-hits and the
            // assertion below fails.
            engine.setTime(10)
            engine.invalidateTimeNodes()
            await engine.execute()
            const blurred = samplePixels(engine, "b1")

            expect(countDiffs(sharp, blurred)).toBeGreaterThan(sharp.length / 4)
            const driven = engine.getDrivenParamDisplayValues()
            expect(driven.get("b1")?.radius).toBe(60)
            // The curve node's own display channel (currentOutput).
            expect(driven.get("c1")?.value).toBe(60)
        } finally {
            engine.dispose()
        }
    })

    test("wired in-time overrides the clock", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const num = {
                id: "v1", type: "number", x: 0, y: 0, label: "v1",
                inputs: [{ id: "in-value", name: "Value", type: "number" }],
                outputs: [{ id: "out-value", name: "Value", type: "number" }],
                params: { mode: "scalar", value: 3, x: 0, y: 0, z: 0, w: 0 },
            } as unknown as ExecutableNode
            const curve = execNode("c1", "curve", {
                points: [{ t: 0, v: 5 }, { t: 10, v: 25 }],
            })
            engine.setGraph([num, curve], [
                connect("v1", "out-value", "c1", "c1-in-time"),
            ])
            engine.setTime(0)  // the clock says 0; the wire says 3
            await engine.execute()
            const out = engine.getNodeOutput("c1", "out-value")
            expect(out?.type).toBe("number")
            expect(out?.type === "number" ? out.value : NaN).toBe(11)  // 5 + (25-5) * 3/10
        } finally {
            engine.dispose()
        }
    })
})

// Editor UI

describe("curve node: points editor UI (#466 K1)", () => {
    test("renders canvas + point handles; right-click deletes; canvas press adds", () => {
        const changes: Array<{ points: Array<{ t: number; v: number }>; interim: boolean }> = []
        mountTestHarness(
            <NodeParameters
                nodeId="c1"
                nodeType="curve"
                params={{
                    // INTERIOR points: a point at the exact window edge (t=5
                    // of 5s) centers its handle on the canvas boundary, and
                    // injectClickOnElement's rect-center click lands on the
                    // exclusive edge — hitting nothing. Real pointers can
                    // grab the inner half; the injected probe cannot.
                    points: [{ t: 1, v: 0.3 }, { t: 4, v: 0.8 }],
                    duration: 5, vMin: 0, vMax: 1,
                }}
                onChange={(key, value, phase) => {
                    if (key === "points") changes.push({ points: value as Array<{ t: number; v: number }>, interim: phase === "live" })
                }}
            />,
        )
        // Two frames: layout pass fires the canvas onLayout, whose setState
        // re-renders the handles at their measured positions (clicking
        // before that lands on stale zero rects).
        advanceFrames(2)
        expect(magerie.findElementByTestId("curve-editor-c1-points-canvas")).toBeTruthy()
        expect(magerie.findElementByTestId("curve-editor-c1-points-point-0")).toBeTruthy()
        expect(magerie.findElementByTestId("curve-editor-c1-points-point-1")).toBeTruthy()

        // Right-click the second point: one final commit with the point gone.
        rightClick("curve-editor-c1-points-point-1")
        expect(changes.length).toBe(1)
        expect(changes[0].interim).toBe(false)
        expect(changes[0].points.length).toBe(1)

        // Press the canvas center: inserts a point there (interim), release
        // commits final. The harness is uncontrolled (params prop is static),
        // so the add is computed against the ORIGINAL two points.
        const rect = getElement("curve-editor-c1-points-canvas")!.getScreenRect()
        clickAt(rect.x + rect.width / 2, rect.y + rect.height / 2)
        const last = changes[changes.length - 1]
        expect(last.interim).toBe(false)
        expect(last.points.length).toBe(3)
        // The inserted point lands mid-window (t ~2.5 of 5s) mid-value (~0.5).
        const added = last.points[1]
        expect(Math.abs(added.t - 2.5)).toBeLessThan(0.6)
        expect(Math.abs(added.v - 0.5)).toBeLessThan(0.2)
    })

    test("point drags render live during the gesture (local working copy)", () => {
        // Interim paramChange commits do NOT rebuild React graph state
        // mid-gesture (the value prop freezes until release) — the editor
        // must render its own working copy or handles only move on mouse-up
        // (user-reported regression).
        mountTestHarness(
            <NodeParameters
                nodeId="c1"
                nodeType="curve"
                params={{ points: [{ t: 1, v: 0.3 }, { t: 4, v: 0.8 }], duration: 5, vMin: 0, vMax: 1 }}
                onChange={() => {}}
            />,
        )
        advanceFrames(2)
        const before = getElement("curve-editor-c1-points-point-0")!.getScreenRect()
        const cx = before.x + before.width / 2
        const cy = before.y + before.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "move", x: cx + 30, y: cy }])
        // Mid-gesture, before any release: the handle has moved.
        const during = getElement("curve-editor-c1-points-point-0")!.getScreenRect()
        expect(during.x - before.x).toBeGreaterThan(15)
        pointerSequence([{ type: "up", x: cx + 30, y: cy }])
    })

    test("playhead line renders at the store's currentTime", () => {
        const store = new PlaybackStore()
        store.update({ ...store.getSnapshot(), currentTime: 2.5 })
        mountTestHarness(
            <NodeParameters
                nodeId="c1"
                nodeType="curve"
                params={{ points: [{ t: 0, v: 0 }], duration: 5, vMin: 0, vMax: 1 }}
                playbackStore={store}
                onChange={() => {}}
            />,
        )
        advanceFrames(2)
        const canvas = getElement("curve-editor-c1-points-canvas")!.getScreenRect()
        const line = getElement("curve-editor-c1-points-playhead")!.getScreenRect()
        // t=2.5 of a 5s window: mid-canvas.
        expect(Math.abs(line.x - (canvas.x + canvas.width / 2))).toBeLessThan(4)
    })

    test("last point cannot be deleted", () => {
        const changes: unknown[] = []
        mountTestHarness(
            <NodeParameters
                nodeId="c1"
                nodeType="curve"
                params={{ points: [{ t: 1, v: 0.5 }], duration: 5, vMin: 0, vMax: 1 }}
                onChange={() => changes.push(1)}
            />,
        )
        advanceFrames(2)
        rightClick("curve-editor-c1-points-point-0")
        expect(changes.length).toBe(0)
    })
})
