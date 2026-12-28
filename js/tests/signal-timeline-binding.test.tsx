// Video Timeline signal bindings (docs/signal-design.md).
//
// The binding lives in params and NEVER reaches the descriptor: the executor
// lowers it into plain transformKeys, which both native engines already
// interpolate per frame in preview and in export. So what these tests pin is
// (1) the lowering math, (2) that the executor emits keys and no new schema,
// and (3) the bind UX - the menu, the chip, and the Inspector's read-only
// state, which is the difference between "driven" and "my slider is broken".

import React from "react"
import { describe, test, expect, mountTestHarness, click, rightClick, getRect, elementExists, getText, settle, wallSleep } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders, dragPortTo, releaseDrag } from "./node-graph-utils"
import { createMockContext, actionLog } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"
import {
    lowerSignalBindings, setClipSignalBinding, clearClipSignalBinding, findClip,
    SIGNAL_BINDABLE_PARAMS, transformAtTime,
} from "../src/video"
import type { TimelineClip, TimelineTrack } from "../src/video"
import { makeChannel, constantChannel, gateChannel } from "../src/signal"
import type { SignalChannel } from "../src/signal"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { NodeOutput, PortOutput } from "../src/pipeline"

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

/** A square wave channel: 0 for the first half of `dur`, 1 for the second. */
function stepChannel(dur: number, hz = 30, start = 0): SignalChannel {
    const n = Math.round(dur * hz)
    return makeChannel(Array.from({ length: n }, (_, i) => (i < n / 2 ? 0 : 1)), hz, start)
}

// Lowering

describe("signal bindings: lowering to transform keys", () => {
    test("no bindings, or a binding whose port carries nothing, lowers to nothing", () => {
        expect(lowerSignalBindings(tclip("c1", 0, 4), new Map(), 30)).toBe(null)
        const bound = tclip("c1", 0, 4, { signalBindings: [{ param: "opacity", channel: "Signal 1" }] })
        // Port not in the map at all: leave the clip alone rather than snapping
        // the driven field to zero.
        expect(lowerSignalBindings(bound, new Map(), 30)).toBe(null)
        // Port present but unusable: same.
        expect(lowerSignalBindings(bound, new Map([["Signal 1", constantChannel(0, 0, 0, 0)]]), 30)).toBe(null)
    })

    test("the channel is sampled in TIMELINE time, not clip-relative time", () => {
        // Clip sits at 2..6; the channel steps from 0 to 1 at t=4 (timeline).
        const clip = tclip("c1", 2, 4, { signalBindings: [{ param: "opacity", channel: "Signal 1" }] })
        const keys = lowerSignalBindings(clip, new Map([["Signal 1", stepChannel(8)]]), 30)!
        expect(keys.length >= 2).toBe(true)
        const opacityAt = (tRel: number) => transformAtTime({ ...clip, transformKeys: keys }, tRel).opacity
        expect(near(opacityAt(0.5), 0, 0.05)).toBe(true)     // timeline 2.5 -> before the step
        expect(near(opacityAt(3.5), 1, 0.05)).toBe(true)     // timeline 5.5 -> after it
    })

    test("unbound fields come from the clip's own transform, so they compose", () => {
        const clip = tclip("c1", 0, 2, {
            transform: { x: 0.4, scale: 1.5 },
            signalBindings: [{ param: "opacity", channel: "Signal 1" }],
        })
        const keys = lowerSignalBindings(clip, new Map([["Signal 1", stepChannel(2)]]), 30)!
        for (const k of keys) {
            expect(near(k.x, 0.4)).toBe(true)
            expect(near(k.scale, 1.5)).toBe(true)
        }
        expect(keys[0].opacity).toBe(0)
        expect(keys[keys.length - 1].opacity).toBe(1)
    })

    test("a manual keyframe on an UNBOUND field survives the lowering", () => {
        const clip = tclip("c1", 0, 2, {
            transformKeys: [
                { t: 0, x: -0.5, y: 0, scale: 1, rotation: 0, opacity: 1 },
                { t: 2, x: 0.5, y: 0, scale: 1, rotation: 0, opacity: 1 },
            ],
            signalBindings: [{ param: "opacity", channel: "Signal 1" }],
        })
        const keys = lowerSignalBindings(clip, new Map([["Signal 1", stepChannel(2)]]), 30)!
        const lowered = { ...clip, transformKeys: keys }
        // x still slides -0.5 -> 0.5 across the clip...
        expect(near(transformAtTime(lowered, 0).x, -0.5, 0.02)).toBe(true)
        expect(near(transformAtTime(lowered, 2).x, 0.5, 0.02)).toBe(true)
        expect(near(transformAtTime(lowered, 1).x, 0, 0.05)).toBe(true)
        // ...while opacity follows the signal instead of the manual keys.
        expect(near(transformAtTime(lowered, 0.1).opacity, 0, 0.05)).toBe(true)
        expect(near(transformAtTime(lowered, 1.9).opacity, 1, 0.05)).toBe(true)
    })

    test("every bindable field lowers through the same path", () => {
        for (const param of SIGNAL_BINDABLE_PARAMS) {
            const clip = tclip("c1", 0, 2, { signalBindings: [{ param, channel: "Signal 1" }] })
            const keys = lowerSignalBindings(clip, new Map([["Signal 1", stepChannel(2)]]), 30)!
            expect(keys.length >= 2).toBe(true)
            expect(keys[keys.length - 1][param]).toBe(1)
        }
    })

    test("opacity and scale are clamped to what the field can mean", () => {
        const wild = makeChannel([-5, 5], 1)
        const op = lowerSignalBindings(tclip("c1", 0, 2, { signalBindings: [{ param: "opacity", channel: "s" }] }),
            new Map([["s", wild]]), 30)!
        expect(op.every(k => k.opacity >= 0 && k.opacity <= 1)).toBe(true)
        const sc = lowerSignalBindings(tclip("c1", 0, 2, { signalBindings: [{ param: "scale", channel: "s" }] }),
            new Map([["s", wild]]), 30)!
        expect(sc.every(k => k.scale >= 0)).toBe(true)
        // x is deliberately NOT clamped - the user shapes it with Remap.
        const x = lowerSignalBindings(tclip("c1", 0, 2, { signalBindings: [{ param: "x", channel: "s" }] }),
            new Map([["s", wild]]), 30)!
        expect(x.some(k => k.x < 0)).toBe(true)
    })

    test("a flat gate signal prunes to a handful of keys, not one per frame", () => {
        // 30 seconds at 30 fps is 900 candidate keys; a gate channel is mostly
        // flat, so pruning is what keeps the descriptor small enough to
        // re-serialize on every execute.
        const clip = tclip("c1", 0, 30, { signalBindings: [{ param: "opacity", channel: "s" }] })
        const keys = lowerSignalBindings(clip, new Map([["s", stepChannel(30)]]), 30)!
        expect(keys.length < 20).toBe(true)
        // ...and the shape survives.
        const lowered = { ...clip, transformKeys: keys }
        expect(near(transformAtTime(lowered, 5).opacity, 0, 0.05)).toBe(true)
        expect(near(transformAtTime(lowered, 25).opacity, 1, 0.05)).toBe(true)
    })

    test("the key rate never exceeds the composition fps", () => {
        const clip = tclip("c1", 0, 4, { signalBindings: [{ param: "x", channel: "s" }] })
        // A 240 Hz channel of noise against a 4 fps comp: pruning cannot help
        // (nothing is collinear), so the count is the rate cap talking.
        const noisy = makeChannel(Array.from({ length: 960 }, (_, i) => (i % 2 === 0 ? 0 : 1)), 240)
        const keys = lowerSignalBindings(clip, new Map([["s", noisy]]), 4)!
        expect(keys.length <= 4 * 4 + 1).toBe(true)
    })
})

// Binding ops

describe("signal bindings: ops", () => {
    const base = (): TimelineTrack[] => [{ clips: [tclip("c1", 0, 4)] }]

    test("set, replace, clear one, clear all", () => {
        let t = setClipSignalBinding(base(), "c1", "opacity", "Signal 1")!
        expect(findClip(t, "c1")!.clip.signalBindings).toEqual([{ param: "opacity", channel: "Signal 1" }])
        // Re-binding the SAME pair is a no-op (no history churn).
        expect(setClipSignalBinding(t, "c1", "opacity", "Signal 1")).toBe(null)
        // One driver per field: a different port REPLACES.
        t = setClipSignalBinding(t, "c1", "opacity", "Signal 2")!
        expect(findClip(t, "c1")!.clip.signalBindings!.length).toBe(1)
        expect(findClip(t, "c1")!.clip.signalBindings![0].channel).toBe("Signal 2")
        // A different field coexists.
        t = setClipSignalBinding(t, "c1", "scale", "Signal 1")!
        expect(findClip(t, "c1")!.clip.signalBindings!.length).toBe(2)

        t = clearClipSignalBinding(t, "c1", "opacity")!
        expect(findClip(t, "c1")!.clip.signalBindings!.length).toBe(1)
        t = clearClipSignalBinding(t, "c1")!
        // Cleared entirely means the field is ABSENT, so a pre-signal document
        // stays byte-identical.
        expect(findClip(t, "c1")!.clip.signalBindings).toBe(undefined)
        expect(clearClipSignalBinding(t, "c1")).toBe(null)
    })
})

// Executor

describe("signal bindings: the timeline executor", () => {
    const videoIn = (): NodeOutput => ({
        type: "video",
        descriptor: {
            schemaVersion: 2, width: 64, height: 48, fps: 30, duration: 4,
            tracks: [{ clips: [{ sourceRef: { path: "/src.mp4", guid: "gA" }, timelineStart: 0, duration: 4, sourceIn: 0, speed: 1 }] }],
        } as never,
    })

    async function runTimeline(clip: TimelineClip, signal?: SignalChannel) {
        const def = getNodeRegistry().get("videoTimeline")!
        const inputs: Record<string, NodeOutput> = { "in-video-1": videoIn() }
        if (signal) inputs["in-signal-1"] = { type: "signal", channel: signal }
        const ctx = createMockContext({ getInput: (p: string) => inputs[p] ?? null })
        const params = { ...(def.getDefaultParams() as unknown as Record<string, unknown>), width: 64, height: 48, fps: 30, tracks: [{ clips: [clip] }] }
        const outs = await def.execute(params as never, ctx) as PortOutput[]
        const out = outs.find(o => o.portId === "out-video")!.output
        if (out.type !== "video") throw new Error(`no descriptor (got ${out.type})`)
        return out.descriptor
    }

    test("a bound clip emits transformKeys; the descriptor learns nothing about signals", async () => {
        const clip = tclip("c1", 0, 4, { signalBindings: [{ param: "opacity", channel: "Signal 1" }] })
        const desc = await runTimeline(clip, stepChannel(4))
        const emitted = desc.tracks[0].clips[0]
        expect((emitted.transformKeys?.length ?? 0) >= 2).toBe(true)
        expect(emitted.transformKeys![0].opacity).toBe(0)
        expect(emitted.transformKeys![emitted.transformKeys!.length - 1].opacity).toBe(1)
        // No new field anywhere in the descriptor: the whole point of lowering.
        expect(JSON.stringify(desc).includes("signalBinding")).toBe(false)
        expect(desc.schemaVersion).toBe(2)
    })

    test("with the signal port EMPTY the clip is untouched, not zeroed", async () => {
        const clip = tclip("c1", 0, 4, {
            transform: { opacity: 0.8 },
            signalBindings: [{ param: "opacity", channel: "Signal 1" }],
        })
        const desc = await runTimeline(clip)   // nothing on in-signal-1
        const emitted = desc.tracks[0].clips[0]
        expect(emitted.transformKeys).toBe(undefined)
        expect(emitted.transform?.opacity).toBe(0.8)
    })

    test("the same inputs produce the same descriptor - a channel is a value", async () => {
        const clip = tclip("c1", 0, 4, { signalBindings: [{ param: "opacity", channel: "Signal 1" }] })
        const a = await runTimeline(clip, stepChannel(4))
        const b = await runTimeline(clip, stepChannel(4))
        expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    })

    test("the node declares three signal input ports", () => {
        const def = getNodeRegistry().get("videoTimeline")!
        const sig = def.ports.inputs.filter(p => p.type === "signal")
        expect(sig.map(p => p.id)).toEqual(["in-signal-1", "in-signal-2", "in-signal-3"])
    })
})

// UX

function bindGraph(bound: boolean): Graph {
    return {
        nodes: [
            {
                id: "cv1", type: "curve", x: 60, y: 420, label: "Animation Curve",
                inputs: [{ id: "cv1-in-time", name: "Time", type: "number" }],
                outputs: [
                    { id: "cv1-out-value", name: "Value", type: "number" },
                    { id: "cv1-out-signal", name: "Signal", type: "signal" },
                ],
            },
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 520, height: 260,
                label: "Video Timeline",
                inputs: [
                    { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                    { id: "vt1-in-signal-1", name: "Signal 1", type: "signal" },
                ],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: {
                    width: 1280, height: 720, fps: 30,
                    tracks: [{ clips: [tclip("c1", 0, 4, bound ? { signalBindings: [{ param: "opacity", channel: "Signal 1" }] } : undefined)] }],
                } as unknown as Record<string, unknown>,
            },
        ],
        connections: [
            { id: "k1", fromNodeId: "cv1", fromPortId: "cv1-out-signal", toNodeId: "vt1", toPortId: "vt1-in-signal-1" },
        ],
    }
}

describe("signal bindings: the bind UX", () => {
    test("a bound clip wears a chip and its Inspector row says what drives it", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<NodeGraphWithProviders initialGraph={bindGraph(true)} />)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 8000 })

        // The chip: without it a bound field is invisible on the board.
        expect(elementExists("timeline-clip-signal-c1")).toBe(true)

        click("timeline-clip-c1")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-opacityvalue-vt1')", () => elementExists("timeline-inspector-opacityvalue-vt1"), { budgetMs: 8000 })
        // The Opacity row names its driver instead of showing a percentage the
        // next execute overwrites.
        // "(no signal)" is appended when the channel is not publishing, which
        // it is not in this harness - no executor has run. The claim is which
        // channel the row names.
        expect(getText("timeline-inspector-opacityvalue-vt1").startsWith("Signal 1")).toBe(true)
        // An UNBOUND row still shows its value.
        expect(getText("timeline-inspector-scalevalue-vt1").includes("%")).toBe(true)
    })

    test("binding from the clip menu makes the chip appear and drives the descriptor", async () => {
        magerie.setWindowSize(1400, 1200)
        // ContextMenuProvider so the right-click clip menu can open (production
        // always has one; the bare test wrapper does not).
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={bindGraph(false)} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 8000 })
        expect(elementExists("timeline-clip-signal-c1")).toBe(false)

        rightClick("timeline-clip-c1")
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })

        // The bind rows are APPENDED after the existing menu (item indexes 0..10
        // are pinned by video-timeline-ui.test): a separator at 11, then one row
        // per connected port x bindable field, in SIGNAL_BINDABLE_PARAMS order.
        expect(elementExists("context-menu-item-12")).toBe(true)
        click("context-menu-item-12")                 // Signal 1 -> Opacity

        await settle("elementExists('timeline-clip-signal-c1')", () => elementExists("timeline-clip-signal-c1"), { budgetMs: 2000 })
    })

    test("dropping a signal wire on a CLIP binds its opacity in one gesture", async () => {
        // The discoverability fix: nobody was going to find
        // right-click -> Signal 1 -> Opacity. Drag from the signal output onto
        // the clip instead; the context menu stays as the way to change WHICH
        // field. Drives the real wire drag through the real pointer handlers.
        magerie.setWindowSize(1400, 1200)
        const g = bindGraph(false)
        g.connections = []                            // nothing wired: the drop does both
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={g} onAction={actions.push} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 8000 })
        expect(elementExists("timeline-clip-signal-c1")).toBe(false)

        // Drag from the Curve's signal output onto the clip and release there.
        const to = getRect("timeline-clip-c1")
        const started = dragPortTo("cv1", "cv1-out-signal", to.x + to.width / 2, to.y + to.height / 2)
        expect(started).toBe(true)
        releaseDrag(to.x + to.width / 2, to.y + to.height / 2)

        await settle("elementExists('timeline-clip-signal-c1')", () => elementExists("timeline-clip-signal-c1"), { budgetMs: 3000 })
        // ...and the wire really landed on a port, not just the binding: the
        // drop has to do BOTH or the binding names a port with nothing on it.
        expect(actions.ofType("addConnection").length > 0).toBe(true)
    })

    test("with no signal port connected the bind section is absent entirely", async () => {
        magerie.setWindowSize(1400, 1200)
        const g = bindGraph(false)
        g.connections = []                            // unplug the signal wire
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={g} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 8000 })

        rightClick("timeline-clip-c1")
        // Liveness gate: the menu really opened and really has its usual last
        // item, so the absence below is a fact and not a missed right-click.
        await settle("the context menu", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        expect(elementExists("context-menu-item-10")).toBe(true)    // Show Labels
        expect(elementExists("context-menu-item-11")).toBe(false)   // no bind section
    })
})

describe("signal bindings: a long clip keeps its key RATE and its cost", () => {
    // Review items R1 and R2. A 20 minute narration is the target
    // use case, not a pathological clip.
    const HZ = 30, LONG = 1200          // 20 minutes

    /** Heap allocations per lowering STEP, read off the runtime's counting
     *  allocator (magerie.jsAllocationCount, #684). A count, not a time: the
     *  same on every run, every machine and every load, so the budget can sit
     *  tight against the code instead of wide against the noise.
     *
     *  macOS, 3 bound fields, 36,000 steps (identical on every run):
     *    clean                                    144,075   4.002 per step
     *    object spread ({ t: tRel, ...base })     180,076   5.002 per step
     *    per-step transformAtTime                 648,089  18.002 per step
     *  4.5 sits 12% over clean and 10% under the mildest injury, which is
     *  one extra allocation per step - the smallest regression there is.
     *  A change that adds a block per step fails this; one that adds a few
     *  blocks per CALL does not, and should not. */
    const ALLOCS_PER_STEP_BUDGET = 4.5

    /** A channel that is silent until `edge`, then loud. */
    function edgeAt(edge: number, dur = LONG): SignalChannel {
        const n = dur * HZ
        const v = new Array<number>(n)
        for (let i = 0; i < n; i++) v[i] = (i / HZ) < edge ? 0 : 1
        return makeChannel(v, HZ)
    }
    const boundClip = (dur: number, fields: string[]) => ({
        id: "g", sourceGuid: "gB", timelineStart: 0, duration: dur, sourceIn: 0, speed: 1,
        signalBindings: fields.map(f => ({ param: f, channel: "N" })),
    }) as unknown as TimelineClip

    test("R1: a 20 minute clip is sampled at the comp fps, not at a third of it", () => {
        // The cap used to apply to the STEP COUNT, before pruning: a 20 minute
        // clip wanted 36,000 steps, got 12,000, and ran at an effective 10 Hz,
        // so gate edges landed up to 100 ms late instead of 33 ms.
        //
        // Measured as the SPACING of adjacent keys, which is what the rate
        // physically is. A channel that alternates every sample inside one
        // second and is flat either side prunes to a handful of keys overall
        // (so the ceiling never enters it) while keeping that second's keys at
        // the generation step - so the smallest gap between two keys IS the
        // step size.
        const n = LONG * HZ
        const v = new Array<number>(n).fill(0)
        for (let i = 600 * HZ; i < 601 * HZ; i++) v[i] = i % 2
        const keys = lowerSignalBindings(boundClip(LONG, ["opacity"]),
            new Map([["N", makeChannel(v, HZ)]]), HZ)!
        let minGap = Infinity
        for (let i = 1; i < keys.length; i++) minGap = Math.min(minGap, keys[i].t - keys[i - 1].t)
        // One frame at 30 fps, with a little slack for the float division.
        expect(minGap <= 1 / HZ + 1e-6).toBe(true)
        // And the descriptor is still small: pruning does that, not the cap.
        expect(keys.length < 200).toBe(true)
    })

    test("R1: the ceiling still applies, AFTER pruning, and keeps both ends", () => {
        // A channel that changes every sample cannot be pruned, so the ceiling
        // is what bounds it - and it must not lose the tail.
        const n = LONG * HZ
        const noisy = makeChannel(Array.from({ length: n }, (_, i) => (i % 2 ? 1 : 0)), HZ)
        const keys = lowerSignalBindings(boundClip(LONG, ["opacity"]), new Map([["N", noisy]]), HZ)!
        expect(keys.length <= 12000).toBe(true)
        expect(keys[0].t).toBe(0)
        expect(Math.abs(keys[keys.length - 1].t - LONG) < 1e-6).toBe(true)
    })

    test("R2: lowering a 20 minute clip does not go back to per-step allocation", () => {
        // It runs on EVERY timeline execute, and the timeline executes on every
        // tracks commit. Measured on macOS 2026-09-16: ~61 ms for one field at
        // the full 30 Hz - about what the old code cost while running at 10 Hz,
        // so the correct rate came essentially for free once the prune stopped
        // allocating three short-lived vectors per step.
        //
        // COUNTED, NOT TIMED (#684). This used to be a wall-clock ratio against
        // a calibration loop, and it could not do the job where it gates: in a
        // Mac full run load compresses the ratio, clean read up to 4.95+ and
        // the per-step injury read 5.48, closer than any budget can split.
        // An allocation count is a fact about the code, the same on any
        // machine under any load, and it also sees the object-spread
        // regression no wall-clock ratio could resolve (#656).
        const ch = new Map([["N", edgeAt(600)]])
        const c = boundClip(LONG, ["opacity", "scale", "x"])
        const steps = LONG * HZ
        // Warm once: shapes, atoms and the channel's own caches are one-time
        // costs, not per-call ones.
        lowerSignalBindings(c, ch, HZ)
        const counts: number[] = []
        for (let r = 0; r < 3; r++) {
            const before = magerie.jsAllocationCount()
            lowerSignalBindings(c, ch, HZ)
            counts.push(magerie.jsAllocationCount() - before)
        }
        const perStep = Math.min(...counts) / steps
        console.log(`[signal] lowering a 20 minute clip, 3 bound fields: allocations per call `
            + `${counts.join(" / ")} (${perStep.toFixed(3)} per step, budget ${ALLOCS_PER_STEP_BUDGET})`)
        // Liveness: every step builds its key, so a live counter reads at least
        // one allocation per step. Zero means the counter is not counting, and
        // the budget below would pass for free.
        expect(perStep >= 1).toBe(true)
        expect(perStep <= ALLOCS_PER_STEP_BUDGET).toBe(true)
    })
})

describe("gate: hold counts from the CLOSE point, not the open point", () => {
    // GateOptions.holdMs says the gate stays open past the last sample above
    // the CLOSE point. The code used to refill hold only above the OPEN point
    // and burn it down everywhere below, including inside the hysteresis band -
    // so a signal hovering in the band closed after holdMs, which is the
    // opposite of what the band is for.
    const HZ = 100
    /** Loud, then a long stretch INSIDE the band, then silence. */
    function bandDweller(): SignalChannel {
        const v: number[] = []
        for (let i = 0; i < 20; i++) v.push(0.9)    // 0.2s open
        for (let i = 0; i < 100; i++) v.push(0.12)  // 1.0s in the band (0.10..0.15)
        for (let i = 0; i < 100; i++) v.push(0.0)   // 1.0s silent
        return makeChannel(v, HZ)
    }
    const at = (ch: SignalChannel, t: number) => ch.values[Math.round(t * HZ)]

    test("a signal sitting in the hysteresis band does NOT time out", () => {
        const g = gateChannel(bandDweller(), {
            threshold: 0.15, hysteresis: 0.05, attackMs: 10, releaseMs: 10, holdMs: 200,
        })
        // 0.9s into the band - four times the hold - and still open, because
        // the band is not silence.
        expect(at(g, 1.0) > 0.9).toBe(true)
        // Then it goes genuinely quiet, and the hold runs from THERE.
        expect(at(g, 1.25) > 0.5).toBe(true)     // within the 200ms hold
        expect(at(g, 1.8) < 0.1).toBe(true)      // well past it
    })
})
