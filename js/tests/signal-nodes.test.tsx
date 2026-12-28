// Signal nodes (docs/signal-design.md): Audio Level, Gate, Sample Signal, the
// Curve node's signal output, and the Smooth / Remap signal overloads.
//
// Executor-level: each node is driven directly with a mock context, so what is
// under test is the node's contract rather than the pipeline's.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"
import { collectAudibleWindows } from "../src/nodes/generators/audioLevel"
import { makeChannel, sampleChannel, isUsableChannel } from "../src/signal"
import { _resetAudioEnvelopeCacheForTests, _seedAudioEnvelopeForTests } from "../src/video/testing"
import type { SignalChannel } from "../src/signal"
import type { NodeOutput, PortOutput, ExecutionContext } from "../src/pipeline"

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol

/** Run a registered node's executor with the given inputs. */
async function run(
    type: string,
    params: Record<string, unknown>,
    inputs: Record<string, NodeOutput>,
    ctxOverrides?: Partial<ExecutionContext>,
): Promise<Map<string, NodeOutput>> {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    const ctx = createMockContext({
        getInput: (portId: string) => inputs[portId] ?? null,
        ...ctxOverrides,
    })
    const merged = { ...(def.getDefaultParams() as unknown as Record<string, unknown>), ...params }
    const outs = await def.execute(merged as never, ctx) as PortOutput[]
    return new Map(outs.map(o => [o.portId, o.output]))
}

function signalOf(outs: Map<string, NodeOutput>, portId = "out-signal"): SignalChannel {
    const o = outs.get(portId)
    if (!o || o.type !== "signal") throw new Error(`no signal on ${portId} (got ${o?.type})`)
    return o.channel
}

/** A composition descriptor with one audible clip. */
function audioDesc(path: string, duration: number, extra?: Record<string, unknown>) {
    return {
        schemaVersion: 2, width: 2, height: 2, fps: 0, duration,
        tracks: [{ clips: [{
            sourceRef: { path, guid: "g1", hasAudio: true },
            timelineStart: 0, duration, sourceIn: 0, speed: 1, kind: "audio" as const,
            ...extra,
        }] }],
    }
}

// Registration

describe("signal nodes: registration", () => {
    test("Gate: signal in, signal out", () => {
        const def = getNodeRegistry().get("gate")!
        expect(def.ports.inputs.some(p => p.id === "in-signal" && p.type === "signal")).toBe(true)
        expect(def.ports.outputs.some(p => p.id === "out-signal" && p.type === "signal")).toBe(true)
        expect(def.capabilities?.timeDependent).toBeFalsy()
    })

    test("Sample Signal: signal in, number out, time-dependent", () => {
        const def = getNodeRegistry().get("sampleSignal")!
        expect(def.ports.inputs.some(p => p.id === "in-signal" && p.type === "signal")).toBe(true)
        expect(def.ports.outputs.some(p => p.id === "out-value" && p.type === "number")).toBe(true)
        // This one DOES read the clock, so it must evict itself per tick or it
        // would cache-hit forever and never re-sample.
        expect(def.capabilities?.timeDependent).toBe(true)
    })

    test("Curve, Smooth and Remap gained signal ports without losing their number ones", () => {
        for (const type of ["curve", "smooth", "remap"]) {
            const def = getNodeRegistry().get(type)!
            expect(def.ports.outputs.some(p => p.type === "signal")).toBe(true)
            expect(def.ports.outputs.some(p => p.type === "number")).toBe(true)
        }
        expect(getNodeRegistry().get("smooth")!.ports.inputs.some(p => p.id === "in-signal")).toBe(true)
        expect(getNodeRegistry().get("remap")!.ports.inputs.some(p => p.id === "in-signal")).toBe(true)
    })
})

// Audio Level

describe("Audio Level: registration", () => {
    test("video in, signal out, no time capability", () => {
        const def = getNodeRegistry().get("audioLevel")!
        expect(def).toBeTruthy()
        expect(def.ports.inputs.some(p => p.id === "in-video" && p.type === "video")).toBe(true)
        expect(def.ports.outputs.some(p => p.id === "out-signal" && p.type === "signal")).toBe(true)
        // A channel is a value: nothing about it depends on the clock, so it
        // must NOT register as time-dependent (that would evict it per tick).
        expect(def.capabilities?.timeDependent).toBeFalsy()
    })
})

describe("Audio Level: window collection", () => {
    test("collects an audible clip, skips muted / audio-disabled / silent sources", () => {
        const tracks = [{ clips: [
            { sourceRef: { path: "/a.m4a", guid: "a" }, timelineStart: 0, duration: 2, sourceIn: 0.5, speed: 1, kind: "audio" as const },
            { sourceRef: { path: "/b.m4a", guid: "b" }, timelineStart: 2, duration: 2, sourceIn: 0, speed: 1, kind: "audio" as const, muted: true },
            { sourceRef: { path: "/c.mp4", guid: "c" }, timelineStart: 4, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false },
            { sourceRef: { path: "/d.mp4", guid: "d", hasAudio: false }, timelineStart: 6, duration: 2, sourceIn: 0, speed: 1 },
        ] }]
        const ws = collectAudibleWindows(tracks as never)
        expect(ws.length).toBe(1)
        expect(ws[0].path).toBe("/a.m4a")
        expect(ws[0].sourceIn).toBe(0.5)
        expect(ws[0].timelineStart).toBe(0)
    })

    test("speed scales the SOURCE span, not the timeline window", () => {
        const tracks = [{ clips: [
            { sourceRef: { path: "/a.m4a", guid: "a" }, timelineStart: 1, duration: 2, sourceIn: 0, speed: 2, kind: "audio" as const },
        ] }]
        const [w] = collectAudibleWindows(tracks as never)
        expect(w.sourceSpan).toBe(4)          // 2 timeline-seconds at 2x consumes 4
        expect(w.timelineDuration).toBe(2)
        expect(w.timelineStart).toBe(1)
    })
})

describe("Audio Level: executor", () => {
    test("no input, or a composition with no audible clip, emits an unusable channel", async () => {
        const none = await run("audioLevel", {}, {})
        expect(isUsableChannel(signalOf(none))).toBe(false)

        const silent = await run("audioLevel", {}, {
            "in-video": { type: "video", descriptor: {
                schemaVersion: 2, width: 2, height: 2, fps: 0, duration: 2,
                tracks: [{ clips: [{ sourceRef: { path: "/x.mp4", guid: "x", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
            } as never },
        })
        expect(isUsableChannel(signalOf(silent))).toBe(false)
    })

    test("nothing decoded YET reads as inert, not as silence", async () => {
        // The distinction the whole fallback rule rests on: null (pending) must
        // not become a flat zero, or a bound field would be asserted dark while
        // the decode is still running.
        _resetAudioEnvelopeCacheForTests()
        const outs = await run("audioLevel", { hz: 10 }, {
            "in-video": { type: "video", descriptor: audioDesc("/pending.m4a", 2) as never },
        })
        expect(isUsableChannel(signalOf(outs))).toBe(false)
    })

    test("a decoded envelope lands on the composition's own timeline, gain applied", async () => {
        // Seed the cache rather than stubbing the binding: the decode is native
        // and covered by the audio e2e, and what is under test here is the
        // placement + gain.
        _resetAudioEnvelopeCacheForTests()
        _seedAudioEnvelopeForTests("/a.m4a", 0, 2, 10, "peak",
            Array.from({ length: 20 }, (_, i) => (i < 10 ? 0.1 : 0.4)))
        const outs = await run("audioLevel", { hz: 10, gain: 2 }, {
            "in-video": { type: "video", descriptor: audioDesc("/a.m4a", 2) as never },
        })
        const ch = signalOf(outs)
        expect(isUsableChannel(ch)).toBe(true)
        expect(near(sampleChannel(ch, 0.2), 0.2, 0.05)).toBe(true)     // 0.1 * gain 2
        expect(near(sampleChannel(ch, 1.7), 0.8, 0.05)).toBe(true)     // 0.4 * gain 2
    })

    test("offset shifts the whole channel onto the consumer's clock", async () => {
        _resetAudioEnvelopeCacheForTests()
        _seedAudioEnvelopeForTests("/b.m4a", 0, 2, 10, "peak",
            Array.from({ length: 20 }, (_, i) => (i === 0 ? 1 : 0)))
        const outs = await run("audioLevel", { hz: 10, offset: 5 }, {
            "in-video": { type: "video", descriptor: audioDesc("/b.m4a", 2) as never },
        })
        const ch = signalOf(outs)
        expect(ch.start).toBe(5)
        expect(sampleChannel(ch, 5)).toBe(1)
        expect(sampleChannel(ch, 6)).toBe(0)
    })
})

// Gate

describe("Gate: executor", () => {
    test("quiet stays shut, loud opens, and an unwired input is inert", async () => {
        const quiet = makeChannel(new Array(30).fill(0.02), 30)
        const loud = makeChannel(new Array(30).fill(0.8), 30)
        const shut = signalOf(await run("gate", { attackMs: 0, releaseMs: 0 }, {
            "in-signal": { type: "signal", channel: quiet },
        }))
        expect(shut.values.every(v => v === 0)).toBe(true)
        const open = signalOf(await run("gate", { attackMs: 0, releaseMs: 0 }, {
            "in-signal": { type: "signal", channel: loud },
        }))
        expect(open.values.every(v => v === 1)).toBe(true)
        expect(isUsableChannel(signalOf(await run("gate", {}, {})))).toBe(false)
    })
})

// Sample Signal

describe("Sample Signal: executor", () => {
    const ramp = makeChannel([0, 1], 1)     // 0 at t=0, 1 at t=1

    const numberOf = (outs: Map<string, NodeOutput>) => {
        const o = outs.get("out-value")
        if (!o || o.type !== "number") throw new Error(`no number out (got ${o?.type})`)
        return o.value
    }

    test("reads the channel at context.time", async () => {
        expect(numberOf(await run("sampleSignal", {}, { "in-signal": { type: "signal", channel: ramp } }, { time: 0 }))).toBe(0)
        expect(near(numberOf(await run("sampleSignal", {}, { "in-signal": { type: "signal", channel: ramp } }, { time: 0.5 })), 0.5)).toBe(true)
        expect(numberOf(await run("sampleSignal", {}, { "in-signal": { type: "signal", channel: ramp } }, { time: 1 }))).toBe(1)
    })

    test("a wired time wins over the request clock", async () => {
        const v = numberOf(await run("sampleSignal", {}, {
            "in-signal": { type: "signal", channel: ramp },
            "in-time": { type: "number", value: 1 },
        }, { time: 0 }))
        expect(v).toBe(1)
    })

    test("nothing wired emits the fallback, not a silent zero", async () => {
        expect(numberOf(await run("sampleSignal", { fallback: 0.25 }, {}))).toBe(0.25)
    })

    test("scrubbing backwards reads the same value as scrubbing forwards", async () => {
        const forward: number[] = []
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            forward.push(numberOf(await run("sampleSignal", {}, { "in-signal": { type: "signal", channel: ramp } }, { time: t })))
        }
        const backward: number[] = []
        for (const t of [1, 0.75, 0.5, 0.25, 0]) {
            backward.push(numberOf(await run("sampleSignal", {}, { "in-signal": { type: "signal", channel: ramp } }, { time: t })))
        }
        expect(backward.reverse()).toEqual(forward)
    })
})

// Curve / Smooth / Remap overloads

describe("signal overloads", () => {
    test("Curve bakes its points into a channel that matches its scalar output", async () => {
        const outs = await run("curve", {
            points: [{ t: 0, v: 0 }, { t: 4, v: 1 }], duration: 4, vMin: 0, vMax: 1,
        }, {}, { time: 2 })
        const ch = signalOf(outs)
        expect(isUsableChannel(ch)).toBe(true)
        expect(near(ch.duration, 4, 0.05)).toBe(true)
        const scalar = outs.get("out-value")
        expect(scalar?.type === "number" && near(scalar.value, 0.5, 1e-3)).toBe(true)
        // The channel agrees with the scalar at the same time.
        expect(near(sampleChannel(ch, 2), 0.5, 1e-3)).toBe(true)
    })

    test("Smooth on a signal is deterministic where the scalar path is not", async () => {
        const step = makeChannel([0, 0, 1, 1, 1, 1], 10)
        const a = signalOf(await run("smooth", { factor: 0.5 }, { "in-signal": { type: "signal", channel: step } }))
        const b = signalOf(await run("smooth", { factor: 0.5 }, { "in-signal": { type: "signal", channel: step } }))
        expect(a.values).toEqual(b.values)
        expect(a.values[2] < 1).toBe(true)

        // The scalar path, for contrast: the SAME input value produces a
        // different answer depending on what the node saw before it, because it
        // integrates instance state rather than reading a function of time.
        const def = getNodeRegistry().get("smooth")!
        const p = { ...(def.getDefaultParams() as unknown as Record<string, unknown>), factor: 0.5 }
        // A wire into Value arrives as the param (the native merge).
        let value = 0
        const ctx = createMockContext()
        const scalar = async () => {
            const o = (await def.execute({ ...p, value } as never, ctx) as PortOutput[]).find(x => x.portId === "out-result")!.output
            if (o.type !== "number") throw new Error("not a number")
            return o.value
        }
        await scalar()                 // settles at 0
        value = 1
        const firstAtOne = await scalar()
        const secondAtOne = await scalar()
        expect(firstAtOne).not.toBe(secondAtOne)
    })

    test("Remap on a signal maps the values and keeps the timing", async () => {
        const ch = makeChannel([0, 0.5, 1], 2)
        const outs = await run("remap", { inputMin: 0, inputMax: 1, outputMin: 0, outputMax: 100, clamp: true },
            { "in-signal": { type: "signal", channel: ch } })
        const out = signalOf(outs)
        expect(out.values).toEqual([0, 50, 100])
        expect(out.hz).toBe(2)
        // The scalar output still works alongside it.
        expect(outs.get("out-result")?.type).toBe("number")
    })
})
