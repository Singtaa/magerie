// Param-driving input ports (#465 K0)
//
// `animatable: true` numeric params gain a synthesized `in-param-<key>`
// input port (registry-level); a wired value DRIVES the param at execute
// time via the native request-build merge (MergeParamDrivingInputs in
// src/core/pipeline/Pipeline.cpp) — ONE seam that both executor kinds see.
//
// The e2e suites here are OUTPUT-MEASURING through the production pipeline
// path (readbackTexture on the real engine), per the #465 verification bar:
// executor-arg unit tests alone stay green over a dead override seam (the
// six-round noise-Aspect lesson). Two twins are covered deliberately:
//   - blur     — NATIVE executor (ExecutorRegistry.cpp) in production
//   - pixelate — JS executor (dispatchExecutor)

import React from "react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { NativePipelineEngine, usePipeline } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { NodeParameters } from "../src/node-graph/controls"
import type { Connection } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"

// Helpers

/** Build an ExecutableNode from the registry definition. `prefixPorts`
 *  mints production-style `<nodeId>-<portId>` runtime ids; short ids
 *  mirror the older harness form. Both must work (dual-form contract). */
function execNode(
    id: string,
    type: string,
    params?: Record<string, unknown>,
    prefixPorts = false,
): ExecutableNode {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    const mint = (pid: string) => (prefixPorts ? `${id}-${pid}` : pid)
    return {
        id,
        type,
        x: 0,
        y: 0,
        label: id,
        inputs: def.ports.inputs.map(p => ({ id: mint(p.id), name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: mint(p.id), name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function numberNode(id: string, value: number): ExecutableNode {
    return {
        id, type: "number", x: 0, y: 0, label: id,
        inputs: [{ id: "in-value", name: "Value", type: "number" }],
        outputs: [{ id: "out-value", name: "Value", type: "number" }],
        params: { mode: "scalar", value, x: 0, y: 0, z: 0, w: 0 },
    } as unknown as ExecutableNode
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

/** Read back a node's out-image texture and sample a pixel grid. */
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
    for (let i = 0; i < a.length; i++) {
        if (Math.abs(a[i] - b[i]) > tolerance) n++
    }
    return n
}

// Registry port synthesis

describe("param-driven ports: registry synthesis (#465 K0)", () => {
    test("animatable params gain an aligned in-param-<key> numeric port", () => {
        const blur = getNodeRegistry().get("blur")!
        const radiusPort = blur.ports.inputs.find(p => p.id === "in-param-radius")
        expect(radiusPort).toBeTruthy()
        expect(radiusPort!.type).toBe("number")
        expect(radiusPort!.alignWithParam).toBe("radius")

        const pixelate = getNodeRegistry().get("pixelate")!
        const bsPort = pixelate.ports.inputs.find(p => p.id === "in-param-blockSize")
        expect(bsPort).toBeTruthy()
        expect(bsPort!.alignWithParam).toBe("blockSize")
    })

    test("a declared in-param-<key> port is kept, no twin minted", () => {
        // Noise declares its Scale port (in-param-scale, formerly in-scale,
        // in place: port order is contract); the synthesizer mints no
        // second port for an already-aligned param.
        const noise = getNodeRegistry().get("noise")!
        expect(noise.ports.inputs.filter(p => p.id === "in-param-scale").map(p => p.formerIds)).toEqual([["in-scale"]])
        // Non-flagged params get no port.
        const blur = getNodeRegistry().get("blur")!
        expect(blur.ports.inputs.filter(p => p.id.startsWith("in-param-")).length).toBe(1)
    })
})

// e2e: NATIVE-executor twin (blur)

describe("param-driven ports e2e: native executor (blur)", () => {
    test("wired number drives radius; change propagates; unwire restores static", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            // White noise -> blur. Static radius is 0 (sharp); the wire says 30.
            // If the request-level merge is dead, every pass below renders with
            // radius 0 and the A/B assertion fails.
            const noise = execNode("n1", "noise", { type: "white", width: 256, height: 256 })
            const blur = execNode("b1", "blur", { radius: 0 }, /* prefixPorts */ true)
            const num = numberNode("v1", 30)
            const paramWire = connect("v1", "out-value", "b1", "b1-in-param-radius")
            const conns = [
                connect("n1", "out-image", "b1", "b1-in-image"),
                paramWire,
            ]
            engine.setGraph([noise, blur, num], conns)
            await engine.execute()
            const blurred = samplePixels(engine, "b1")

            // Drive the wire to 0: output must become the sharp image.
            engine.updateNodeParams("v1", { value: 0 } as never)
            await engine.execute()
            const sharp = samplePixels(engine, "b1")

            // Driven 30 vs driven 0 must differ across most of the frame —
            // proves the wired value (not the static 0) reached the NATIVE
            // executor, and that a driven change re-keys + re-executes.
            expect(countDiffs(blurred, sharp)).toBeGreaterThan(sharp.length / 4)

            // Unwire the param port the way production does (removeConnection
            // dirties the target; a whole-graph setGraph does NOT re-dirty
            // clean nodes and can serve the stale driven output — the review
            // round caught exactly that in the pixelate twin): static radius 0
            // rules again — output matches the driven-0 pass.
            engine.removeConnection(paramWire.id)
            await engine.execute()
            const unwired = samplePixels(engine, "b1")
            expect(countDiffs(unwired, sharp)).toBe(0)
        } finally {
            engine.dispose()
        }
    })
})

// e2e: scanner hard paths (review round: vector coercion, append, nesting)

describe("param-driven ports e2e: merge scanner hard paths", () => {
    test("vector2 output drives a numeric param (first-component downcast)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            // A vec2 number node: valueJson is {"x":..,"y":..} — exercises
            // ParseDrivenNumberJson's object branch through the real pipeline.
            const noise = execNode("n1", "noise", { type: "white", width: 256, height: 256 })
            const blur = execNode("b1", "blur", { radius: 0 }, true)
            const vec = {
                id: "v1", type: "number", x: 0, y: 0, label: "v1",
                inputs: [],
                outputs: [{ id: "out-vec2", name: "Vec2", type: "vector2" }],
                params: { mode: "vec2", value: 0, x: 0, y: 0, z: 0, w: 0 },
            } as unknown as ExecutableNode
            engine.setGraph([noise, blur, vec], [
                connect("n1", "out-image", "b1", "b1-in-image"),
                connect("v1", "out-vec2", "b1", "b1-in-param-radius"),
            ])
            await engine.execute()
            const sharp = samplePixels(engine, "b1")   // x=0 -> radius 0

            engine.updateNodeParams("v1", { x: 40 } as never)
            await engine.execute()
            const blurred = samplePixels(engine, "b1") // x=40 -> radius 40

            expect(countDiffs(sharp, blurred)).toBeGreaterThan(sharp.length / 4)
        } finally {
            engine.dispose()
        }
    })

    test("absent param key (append path) + nested array param beside it", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const noise = execNode("n1", "noise", { type: "white", width: 256, height: 256 })
            // radius OMITTED from params (JSON.stringify drops undefined) so
            // the merge must APPEND the key; the decoy array with braces,
            // brackets and quote-heavy strings sits before it so the
            // top-level scan must walk balanced nested content correctly.
            const blur = execNode("b1", "blur", {
                radius: undefined,
                _decoy: [{ a: 1, s: "}x{,\"q\"" }, [2, 3]],
            }, true)
            const num = numberNode("v1", 0)
            engine.setGraph([noise, blur, num], [
                connect("n1", "out-image", "b1", "b1-in-image"),
                connect("v1", "out-value", "b1", "b1-in-param-radius"),
            ])
            await engine.execute()
            const sharp = samplePixels(engine, "b1")

            engine.updateNodeParams("v1", { value: 40 } as never)
            await engine.execute()
            const blurred = samplePixels(engine, "b1")

            // If the append path or the nested-content walk broke, BOTH
            // passes would fall back to the blur default (radius 5) and the
            // outputs would be identical.
            expect(countDiffs(sharp, blurred)).toBeGreaterThan(sharp.length / 4)
        } finally {
            engine.dispose()
        }
    })
})

// e2e: JS-executor twin (pixelate)

describe("param-driven ports e2e: JS executor (pixelate)", () => {
    test("wired number drives blockSize through the same seam (short port ids)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            // Static blockSize 8; the wire says 48. Short-form port ids pin
            // the bare-id half of the dual-form contract. Scale 100: white
            // noise quantizes to ~2.5px cells (scale 8 gives ~32px cells,
            // too coarse to tell blockSize 8 from 4 at the sample grid).
            const noise = execNode("n1", "noise", { type: "white", scale: 100, scaleY: 100, width: 256, height: 256 })
            const px = execNode("p1", "pixelate", { blockSize: 8 })
            const num = numberNode("v1", 48)
            const paramWire = connect("v1", "out-value", "p1", "in-param-blockSize")
            engine.setGraph([noise, px, num], [
                connect("n1", "out-image", "p1", "in-image"),
                paramWire,
            ])
            await engine.execute()
            const coarse = samplePixels(engine, "p1", 8)

            engine.updateNodeParams("v1", { value: 4 } as never)
            await engine.execute()
            const fine = samplePixels(engine, "p1", 8)

            // 48px blocks vs 4px blocks over white noise: most samples differ.
            expect(countDiffs(coarse, fine)).toBeGreaterThan(fine.length / 4)

            // Unwire: the JS twin must restore the static blockSize too
            // (review round: only the native twin pinned unwire-restore).
            engine.removeConnection(paramWire.id)
            await engine.execute()
            const restored = samplePixels(engine, "p1", 8)
            expect(countDiffs(restored, fine)).toBeGreaterThan(0)   // no longer the driven 4
            expect(countDiffs(restored, coarse)).toBeGreaterThan(0) // nor the driven 48
        } finally {
            engine.dispose()
        }
    })
})

// Hook-level: the display channel through usePipeline (review M1)

describe("param-driven ports: usePipeline display plumbing", () => {
    test("paused flush delivers driven values into the playback store", async () => {
        // Drives the two hook blocks the engine-level tests bypass: the
        // number-output flush trigger in nodeComplete and the non-playing
        // driven refresh in flushPlaybackState (both now gated on the graph
        // having aligned wires).
        const captured: { store: import("../src/pipeline").PlaybackStore | null } = { store: null }
        function Harness() {
            const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            const readyRef = React.useRef(false)
            React.useEffect(() => {
                if (readyRef.current) return
                readyRef.current = true
                pipe.setGraph([
                    execNode("n1", "noise", { type: "white", width: 64, height: 64 }),
                    execNode("b1", "blur", { radius: 0 }, true),
                    numberNode("v1", 33),
                ] as never, [
                    connect("n1", "out-image", "b1", "b1-in-image"),
                    connect("v1", "out-value", "b1", "b1-in-param-radius"),
                ] as never)
                captured.store = pipe.playbackStore
                void pipe.execute()
            }, [])
            return null
        }
        mountTestHarness(<Harness />)
        const start = Date.now()
        let radius: number | undefined
        while (Date.now() - start < 5000) {
            flushAll()
            radius = captured.store?.getSnapshot().drivenParamValues.get("b1")?.radius
            if (radius !== undefined) break
            await new Promise<void>(r => setTimeout(r, 10))
        }
        expect(radius).toBe(33)
    })

    test("a paused param edit re-syncs driven values instead of clearing them", async () => {
        // Regression (crop Size -> Number Vec2 report): the paused
        // updateNodeParams path used to CLEAR drivenParamValues wholesale,
        // relying on the next flush's refresh to repopulate. A final gesture
        // commit whose value matches the last interim produces cache hits
        // with no flush, so wired controls snapped back to the raw params.
        // The path must sync from the settled cache, not clear.
        const captured: {
            store: import("../src/pipeline").PlaybackStore | null
            update: ((nodeId: string, params: Record<string, unknown>) => void) | null
        } = { store: null, update: null }
        function Harness() {
            const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            const readyRef = React.useRef(false)
            React.useEffect(() => {
                if (readyRef.current) return
                readyRef.current = true
                pipe.setGraph([
                    execNode("n1", "noise", { type: "white", width: 64, height: 64 }),
                    execNode("b1", "blur", { radius: 0 }, true),
                    numberNode("v1", 33),
                ] as never, [
                    connect("n1", "out-image", "b1", "b1-in-image"),
                    connect("v1", "out-value", "b1", "b1-in-param-radius"),
                ] as never)
                captured.store = pipe.playbackStore
                captured.update = pipe.updateNodeParams as never
                void pipe.execute()
            }, [])
            return null
        }
        mountTestHarness(<Harness />)
        const start = Date.now()
        let radius: number | undefined
        while (Date.now() - start < 5000) {
            flushAll()
            radius = captured.store?.getSnapshot().drivenParamValues.get("b1")?.radius
            if (radius !== undefined) break
            await new Promise<void>(r => setTimeout(r, 10))
        }
        expect(radius).toBe(33)

        // The "final commit" moment: a paused param edit with no follow-up
        // flush (autoExecute is off, nothing re-executes). Driven values
        // must survive it.
        captured.update!("b1", { radius: 0 })
        flushAll()
        expect(captured.store?.getSnapshot().drivenParamValues.get("b1")?.radius).toBe(33)
    })
})

// #1353, from a walk of the Handbook's The Board: a Number wired into the
// diamond of a Blur with NO picture in. The slider must read the Number's
// value, as it does with a picture in. On the board it kept the param's own
// 5px, and showed 0 for a second Number typed to 20: nothing refreshed the
// display after the wire changed. The engine is right (its cache holds the
// Number's value); the playback store, which the slider reads, was not told.
// Driven the way the app drives it: autoExecute on, App's 50 ms debounce,
// the board's add / connect / replace calls.

describe("param-driven ports: a wire into a node that cannot run (#1353)", () => {
    test("the slider reads the wired Number at once, and follows a replaced wire", async () => {
        const captured: { pipe: ReturnType<typeof usePipeline> | null } = { pipe: null }
        function Harness() {
            const pipe = usePipeline({ autoExecute: true, debounceMs: 50 })
            captured.pipe = pipe
            const readyRef = React.useRef(false)
            React.useEffect(() => {
                if (readyRef.current) return
                readyRef.current = true
                pipe.setGraph([execNode("b1", "blur", { radius: 5 }, true), numberNode("v1", 12)] as never, [])
            }, [])
            return null
        }
        mountTestHarness(<Harness />)
        const settle = async () => {
            const start = Date.now()
            while (Date.now() - start < 150) {
                flushAll()
                await new Promise<void>(r => setTimeout(r, 10))
            }
        }
        const radius = () => captured.pipe!.playbackStore.getSnapshot().drivenParamValues.get("b1")?.radius
        await settle()

        // A Number already at 12, wired into the diamond: the slider says 12.
        const first = connect("v1", "out-value", "b1", "b1-in-param-radius")
        captured.pipe!.addConnection(first)
        await settle()
        expect(radius()).toBe(12)

        // A second Number, added at 0 and typed to 20, replaces the wire.
        captured.pipe!.addNode(numberNode("v2", 0) as never)
        await settle()
        captured.pipe!.updateNodeParams("v2", { value: 20 } as never)
        await settle()
        captured.pipe!.replaceConnection(first.id, connect("v2", "out-value", "b1", "b1-in-param-radius"))
        await settle()
        expect(radius()).toBe(20)

        // Unwired: nothing drives the slider, so it shows its own 5 again.
        captured.pipe!.removeConnection("v2:out-value->b1:b1-in-param-radius")
        await settle()
        expect(radius()).toBe(undefined)
    })

    // A paste or a drop adds its wires one by one in a single pass
    // (useGraphPipelineSync's addNodes). The re-sync walks every wire on the
    // board, so once per wire would be N walks; it runs once, for the batch,
    // after it. A load is one setGraph and never takes this path.
    test("a batch of wires, as a paste adds them, re-syncs once after the batch", async () => {
        const captured: { pipe: ReturnType<typeof usePipeline> | null } = { pipe: null }
        const N = 8
        function Harness() {
            const pipe = usePipeline({ autoExecute: true, debounceMs: 50 })
            captured.pipe = pipe
            const readyRef = React.useRef(false)
            React.useEffect(() => {
                if (readyRef.current) return
                readyRef.current = true
                const nodes = []
                for (let i = 0; i < N; i++) nodes.push(execNode(`b${i}`, "blur", { radius: 5 }, true), numberNode(`v${i}`, 10 + i))
                pipe.setGraph(nodes as never, [])
            }, [])
            return null
        }
        mountTestHarness(<Harness />)
        const settle = async () => {
            const start = Date.now()
            while (Date.now() - start < 150) {
                flushAll()
                await new Promise<void>(r => setTimeout(r, 10))
            }
        }
        await settle()

        const proto = NativePipelineEngine.prototype
        const original = proto.getDrivenParamDisplayValues
        let calls = 0
        proto.getDrivenParamDisplayValues = function (this: NativePipelineEngine) {
            calls++
            return original.call(this)
        }
        try {
            for (let i = 0; i < N; i++) captured.pipe!.addConnection(connect(`v${i}`, "out-value", `b${i}`, `b${i}-in-param-radius`))
            await Promise.resolve()
            await Promise.resolve()
            expect(calls).toBe(1)
        } finally {
            proto.getDrivenParamDisplayValues = original
        }
        await settle()
        // Liveness: the one re-sync saw every wire of the batch.
        const driven = captured.pipe!.playbackStore.getSnapshot().drivenParamValues
        for (let i = 0; i < N; i++) expect(driven.get(`b${i}`)?.radius).toBe(10 + i)
    })
})

// Driven-value display channel (not playing)

describe("param-driven ports: driven display values (#465 K0)", () => {
    test("getDrivenParamDisplayValues surfaces wired values while paused", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const noise = execNode("n1", "noise", { type: "white", width: 64, height: 64 })
            const blur = execNode("b1", "blur", { radius: 0 }, true)
            const num = numberNode("v1", 21)
            engine.setGraph([noise, blur, num], [
                connect("n1", "out-image", "b1", "b1-in-image"),
                connect("v1", "out-value", "b1", "b1-in-param-radius"),
            ])
            await engine.execute()

            // Not playing: the playback channel stays empty (unchanged
            // contract) but the display channel sees the wired value.
            expect(engine.getTimeDrivenValues().size).toBe(0)
            const driven = engine.getDrivenParamDisplayValues()
            expect(driven.get("b1")?.radius).toBe(21)

            // Upstream change flows through on the next execute.
            engine.updateNodeParams("v1", { value: 55 } as never)
            await engine.execute()
            expect(engine.getDrivenParamDisplayValues().get("b1")?.radius).toBe(55)
        } finally {
            engine.dispose()
        }
    })
})

// Driven-state control UI

describe("param-driven ports: driven slider control (#465 K0)", () => {
    test("wired slider is read-only and shows the driven value", () => {
        mountTestHarness(
            <NodeParameters
                nodeId="b1"
                nodeType="blur"
                params={{ radius: 5, quality: "medium" }}
                connectedParamKeys={new Set(["radius"])}
                drivenParamValues={{ radius: 42 }}
                onChange={() => {}}
            />,
        )
        // The value text mirrors the DRIVEN value, not the static param.
        expect(getText("driven-value-b1-radius")).toBe("42px")
        // Clicking the value must NOT open the inline editor while driven.
        click("driven-value-b1-radius")
        expect(magerie.findElementByTestId("node-slider-edit")).toBeUndefined()
    })

    test("unwired slider stays editable (click value opens the editor)", () => {
        mountTestHarness(
            <NodeParameters
                nodeId="b1"
                nodeType="blur"
                params={{ radius: 5, quality: "medium" }}
                onChange={() => {}}
            />,
        )
        expect(getText("driven-value-b1-radius")).toBe("5px")
        click("driven-value-b1-radius")
        expect(magerie.findElementByTestId("node-slider-edit")).toBeTruthy()
    })
})
