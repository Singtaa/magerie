// Clip channels (docs/signal-design.md v2): the cases the model exists for.
//
// v1's wart was that a channel carried the FILE's clock, so trimming,
// splitting, moving or deleting the narration left the signal firing where the
// words were in the file. v2 builds each clip's channel over that clip's own
// source window and places it at that clip's timelineStart, and these are the
// edits that proves it for.
//
// The clip subgraph is stubbed at the runSignalChildGraph seam rather than
// mounted: what is under test is the PLACEMENT and the MERGE, and the native
// seam has its own coverage in the audio e2e.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"
import {
    mergeChannels, placeChannelAt, wiredPortChannelName, channelNames,
    SIGNAL_GRAPHS_STATE_KEY, splitClipAt, trimClipStart, moveClip, deleteClip, findClip,
} from "../src/video"
import type { ChannelContribution, ResolvedSignalGraphs, TimelineClip, TimelineTrack, VideoCompositionDesc } from "../src/video"
import { makeChannel, sampleChannel, isUsableChannel } from "../src/signal"
import type { SignalChannel } from "../src/signal"
import type { NodeOutput, PortOutput } from "../src/pipeline"
import { lowerSignalBindings } from "../src/video"

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol

/** A channel that is 1 over the second half of its span and 0 over the first -
 *  "the speaking starts halfway through this clip". */
function halfLoud(durationSec: number, hz = 30): SignalChannel {
    const n = Math.round(durationSec * hz)
    return makeChannel(Array.from({ length: n }, (_, i) => (i < n / 2 ? 0 : 1)), hz)
}

// Merge semantics

describe("clip channels: merge", () => {
    test("one name, several contributors: max at each time", () => {
        const a: ChannelContribution = { name: "Narration", channel: makeChannel([1, 0, 0, 0], 1, 0) }
        const b: ChannelContribution = { name: "Narration", channel: makeChannel([0, 0, 1, 0], 1, 0) }
        const merged = mergeChannels([a, b]).get("Narration")!
        expect(sampleChannel(merged, 0)).toBe(1)
        expect(sampleChannel(merged, 1)).toBe(0)
        expect(sampleChannel(merged, 2)).toBe(1)
    })

    test("OUTSIDE a contributor's span it contributes zero, not its held value", () => {
        // The difference between "silence between the words" and "the last
        // syllable forever". A single contributor ending at 1.0 loud must not
        // hold that level across the gap before the next one starts.
        const first: ChannelContribution = { name: "N", channel: makeChannel([1, 1], 1, 0) }   // 0..2
        const second: ChannelContribution = { name: "N", channel: makeChannel([1, 1], 1, 6) }  // 6..8
        const merged = mergeChannels([first, second]).get("N")!
        expect(sampleChannel(merged, 0.5)).toBe(1)
        expect(near(sampleChannel(merged, 4), 0)).toBe(true)     // the gap is SILENT
        expect(sampleChannel(merged, 6.5)).toBe(1)
    })

    test("different names stay different channels; unusable ones are dropped", () => {
        const map = mergeChannels([
            { name: "Narration", channel: makeChannel([1], 1) },
            { name: "Music", channel: makeChannel([0.5], 1) },
            { name: "Empty", channel: makeChannel([], 1) },
            { name: "", channel: makeChannel([1], 1) },
        ])
        expect(channelNames(map)).toEqual(["Music", "Narration"])
    })

    test("a lone contributor passes through untouched (no resampling churn)", () => {
        const only = makeChannel([0, 1], 7, 3)
        const merged = mergeChannels([{ name: "N", channel: only }]).get("N")!
        expect(merged).toBe(only)
    })

    test("a wired port publishes 'Signal N', in either port-id form", () => {
        expect(wiredPortChannelName("in-signal-2")).toBe("Signal 2")
        expect(wiredPortChannelName("vt1-in-signal-3")).toBe("Signal 3")
    })
})

// Placement: the edits v2 exists for

const GUID = "gA"
function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: GUID, timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

/** Run the Video Timeline executor with each clip's subgraph stubbed: the stub
 *  returns a channel shaped by the WINDOW it was asked for, so a wrong window
 *  or a wrong placement shows up in the output. */
async function runTimeline(tracks: TimelineTrack[], opts?: { channelName?: string }) {
    const name = opts?.channelName ?? "Narration"
    const def = getNodeRegistry().get("videoTimeline")!
    const videoIn: NodeOutput = {
        type: "video",
        descriptor: {
            schemaVersion: 2, width: 64, height: 48, fps: 30, duration: 60,
            tracks: [{ clips: [{ sourceRef: { path: "/n.m4a", guid: GUID }, timelineStart: 0, duration: 60, sourceIn: 0, speed: 1, kind: "audio" }] }],
        } as never,
    }
    const resolved: ResolvedSignalGraphs = {
        // `token` is the interior's content hash; the executor never reads it
        // (it exists so the app's diff notices an interior edit), so any stable
        // value does here.
        sg1: { childGraphId: "cg1", inNodeId: "in1", outNodeId: "out1", name, token: "t" },
    }
    // Record what each run was asked for, so the WINDOW is assertable too.
    const asked: Array<{ duration: number; sourceIn: number }> = []
    const ctx = createMockContext({
        getInput: (p: string) => (p === "in-video-1" ? videoIn : null),
        getState: <T,>(k: string): T | undefined =>
            (k === SIGNAL_GRAPHS_STATE_KEY ? (resolved as unknown as T) : undefined),
        runSignalChildGraph: (_cg: string, _in: string, inValueJson: string) => {
            const comp = JSON.parse(inValueJson) as { duration: number; tracks: Array<{ clips: Array<{ sourceIn: number }> }> }
            asked.push({ duration: comp.duration, sourceIn: comp.tracks[0].clips[0].sourceIn })
            return JSON.stringify(halfLoud(comp.duration))
        },
    })
    const params = {
        ...(def.getDefaultParams() as unknown as Record<string, unknown>),
        width: 64, height: 48, fps: 30, tracks,
    }
    const outs = await def.execute(params as never, ctx) as PortOutput[]
    const out = outs.find(o => o.portId === "out-video")!.output
    if (out.type !== "video") throw new Error(`timeline produced ${out.type}`)
    return { desc: out.descriptor, asked }
}

/** Opacity of the graphic clip at a TIMELINE time, read out of the descriptor
 *  the executor produced. */
function opacityAt(desc: VideoCompositionDesc, clipIndexTrack: number, tAbs: number): number {
    const clip = desc.tracks[clipIndexTrack].clips[0] as unknown as {
        timelineStart: number; duration: number
        transformKeys?: Array<{ t: number; opacity: number }>
        transform?: { opacity?: number }
    }
    const keys = clip.transformKeys
    if (!keys || keys.length === 0) return clip.transform?.opacity ?? 1
    const tRel = tAbs - clip.timelineStart
    if (tRel <= keys[0].t) return keys[0].opacity
    const last = keys[keys.length - 1]
    if (tRel >= last.t) return last.opacity
    for (let i = 0; i + 1 < keys.length; i++) {
        const a = keys[i], b = keys[i + 1]
        if (tRel >= a.t && tRel <= b.t) {
            const f = (b.t - a.t) <= 0 ? 1 : (tRel - a.t) / (b.t - a.t)
            return a.opacity + (b.opacity - a.opacity) * f
        }
    }
    return last.opacity
}

/** narration clip carrying the subgraph + a graphic clip bound to the channel,
 *  on separate lanes. */
function scene(narration: TimelineClip, graphic: TimelineClip): TimelineTrack[] {
    return [
        { clips: [{ ...narration, kind: "audio", signalGraph: { ref: "sg1" } }] },
        { clips: [graphic] },
    ]
}

describe("clip channels: the channel follows the clip", () => {
    const boundGraphic = (start: number, dur: number) =>
        tclip("g1", start, dur, { signalBindings: [{ param: "opacity", channel: "Narration" }] })

    test("baseline: the graphic follows the words where the narration sits", async () => {
        // Narration 0..8, loud from 4. Graphic spans the whole thing.
        const { desc, asked } = await runTimeline(scene(tclip("n1", 0, 8), boundGraphic(0, 8)))
        expect(asked).toEqual([{ duration: 8, sourceIn: 0 }])
        expect(near(opacityAt(desc, 1, 2), 0, 0.05)).toBe(true)
        expect(near(opacityAt(desc, 1, 6), 1, 0.05)).toBe(true)
    })

    test("MOVE the narration later and the graphic follows it", async () => {
        // Same clip, now at 10..18: loud from 14, not from 4.
        const { desc } = await runTimeline(scene(tclip("n1", 10, 8), boundGraphic(0, 20)))
        expect(near(opacityAt(desc, 1, 6), 0, 0.05)).toBe(true)    // was loud here before the move
        expect(near(opacityAt(desc, 1, 16), 1, 0.05)).toBe(true)   // loud where the clip now sits
    })

    test("TRIM the front and the decoded window moves with sourceIn", async () => {
        let tracks = scene(tclip("n1", 0, 8), boundGraphic(0, 8))
        tracks = trimClipStart(tracks, "n1", 3) ?? tracks
        const { asked } = await runTimeline(tracks)
        // The subgraph is asked for the window that actually plays, not the
        // whole file: sourceIn advanced, duration shrank.
        expect(asked.length).toBe(1)
        expect(near(asked[0].sourceIn, 3, 1e-6)).toBe(true)
        expect(near(asked[0].duration, 5, 1e-6)).toBe(true)
    })

    test("SPLIT and move the second half: the graphic follows the words at the new place", async () => {
        let tracks = scene(tclip("n1", 0, 8), boundGraphic(0, 30))
        tracks = splitClipAt(tracks, "n1", 4) ?? tracks
        const second = tracks[0].clips[1]
        expect(second).toBeTruthy()
        // The design says a split clip keeps the subgraph on BOTH halves;
        // assert it rather than inferring it from the opacities below.
        expect(tracks[0].clips[0].signalGraph?.ref).toBe("sg1")
        expect(second.signalGraph?.ref).toBe("sg1")
        tracks = moveClip(tracks, second.id, 20) ?? tracks

        const { desc, asked } = await runTimeline(tracks)
        // Two pieces, two windows, both halves of the original.
        expect(asked.length).toBe(2)
        // First piece 0..4 is the QUIET half of the original -> its own stub
        // makes it loud in its own second half (2..4).
        expect(near(opacityAt(desc, 1, 1), 0, 0.05)).toBe(true)
        expect(near(opacityAt(desc, 1, 3.5), 1, 0.05)).toBe(true)
        // Second piece now at 20..24, loud in ITS second half (22..24).
        expect(near(opacityAt(desc, 1, 21), 0, 0.05)).toBe(true)
        expect(near(opacityAt(desc, 1, 23.5), 1, 0.05)).toBe(true)
        // ...and the place it used to be is silent.
        expect(near(opacityAt(desc, 1, 7), 0, 0.05)).toBe(true)
    })

    test("DELETE a piece and its contribution disappears", async () => {
        let tracks = scene(tclip("n1", 0, 8), boundGraphic(0, 30))
        tracks = splitClipAt(tracks, "n1", 4) ?? tracks
        const second = tracks[0].clips[1]
        tracks = moveClip(tracks, second.id, 20) ?? tracks
        const withBoth = await runTimeline(tracks)
        expect(near(opacityAt(withBoth.desc, 1, 23.5), 1, 0.05)).toBe(true)

        tracks = deleteClip(tracks, second.id) ?? tracks
        const { desc, asked } = await runTimeline(tracks)
        expect(asked.length).toBe(1)
        expect(near(opacityAt(desc, 1, 23.5), 0, 0.05)).toBe(true)
        // The surviving piece still drives where IT sits.
        expect(near(opacityAt(desc, 1, 3.5), 1, 0.05)).toBe(true)
    })

    test("THREE pieces publishing one name are one channel", async () => {
        const narration = (id: string, start: number) =>
            ({ ...tclip(id, start, 4), kind: "audio" as const, signalGraph: { ref: "sg1" } })
        const tracks: TimelineTrack[] = [
            { clips: [narration("n1", 0), narration("n2", 10), narration("n3", 20)] },
            { clips: [boundGraphic(0, 30)] },
        ]
        const { desc, asked } = await runTimeline(tracks)
        expect(asked.length).toBe(3)
        // Each piece is loud in its own second half, and the graphic follows
        // all three - which is the "split the narration and it still works"
        // claim, stated as pixels-worth-of-opacity.
        for (const loudAt of [3.5, 13.5, 23.5]) {
            expect(near(opacityAt(desc, 1, loudAt), 1, 0.05)).toBe(true)
        }
        for (const quietAt of [1, 6, 11, 16]) {
            expect(near(opacityAt(desc, 1, quietAt), 0, 0.05)).toBe(true)
        }
    })

    test("a binding naming a channel with NO contributors is inert, not zero", () => {
        // The break-it case. The graphic keeps the static opacity it was given
        // rather than going dark, so deleting the last narration clip does not
        // black out the thing that was following it.
        const clip = tclip("g1", 0, 4, {
            transform: { opacity: 0.8 },
            signalBindings: [{ param: "opacity", channel: "Ghost" }],
        })
        const merged = mergeChannels([{ name: "Narration", channel: makeChannel([1], 1) }])
        expect(merged.has("Ghost")).toBe(false)
        expect(isUsableChannel(merged.get("Ghost"))).toBe(false)
        // The comment used to say "lowerSignalBindings returns null" and then
        // assert the clip's opacity was still the value set four lines above,
        // which is true of any object nobody touched. Assert the claim itself.
        expect(lowerSignalBindings(clip, merged, 30)).toBe(null)
    })
})

describe("clip channels: past the end of a channel reads ZERO", () => {
    test("a graphic outliving its narration goes away, it does not hold the last syllable", async () => {
        // sampleChannel HOLDS outside a span - correct for reading a curve at
        // an instant, wrong for driving across a timeline. A 4s narration under
        // a 30s graphic must leave the graphic dark from 4 on.
        const tracks = scene(tclip("n1", 0, 4), tclip("g1", 0, 30, {
            signalBindings: [{ param: "opacity", channel: "Narration" }],
        }))
        const { desc } = await runTimeline(tracks)
        expect(near(opacityAt(desc, 1, 3.5), 1, 0.05)).toBe(true)     // the loud half
        expect(near(opacityAt(desc, 1, 10), 0, 0.05)).toBe(true)      // past the end
        expect(near(opacityAt(desc, 1, 28), 0, 0.05)).toBe(true)
    })
})

describe("clip channels: the sink did not move", () => {
    // An audit item, confirmed rather than assumed. v2 changed WHERE the
    // numbers come from; the sink is still transformKeys on the descriptor,
    // which both native engines already interpolate per frame in preview AND
    // in export. So the claim to check is that the clip path and the wired
    // path, given channels that say the same thing, emit the SAME descriptor -
    // if they did, preview-equals-export is inherited unchanged from #448.
    test("the clip path and the wired path emit the same descriptor", async () => {
        const graphic = tclip("g1", 0, 8, { signalBindings: [{ param: "opacity", channel: "Narration" }] })

        // (a) via a clip subgraph: the narration clip publishes "Narration".
        const viaClip = await runTimeline(scene(tclip("n1", 0, 8), graphic))

        // (b) via a wired port carrying the IDENTICAL channel, renamed to
        // match. halfLoud(8) is exactly what the stub returned for the clip,
        // placed at the same timelineStart (0).
        const def = getNodeRegistry().get("videoTimeline")!
        const videoIn: NodeOutput = {
            type: "video",
            descriptor: {
                schemaVersion: 2, width: 64, height: 48, fps: 30, duration: 60,
                tracks: [{ clips: [{ sourceRef: { path: "/n.m4a", guid: GUID }, timelineStart: 0, duration: 60, sourceIn: 0, speed: 1, kind: "audio" }] }],
            } as never,
        }
        const wiredCtx = createMockContext({
            getInput: (p: string) => {
                if (p === "in-video-1") return videoIn
                if (p === "in-signal-1") return { type: "signal", channel: halfLoud(8) } as NodeOutput
                return null
            },
        })
        const wiredGraphic = tclip("g1", 0, 8, { signalBindings: [{ param: "opacity", channel: "Signal 1" }] })
        const wiredParams = {
            ...(def.getDefaultParams() as unknown as Record<string, unknown>),
            width: 64, height: 48, fps: 30,
            tracks: [{ clips: [{ ...tclip("n1", 0, 8), kind: "audio" }] }, { clips: [wiredGraphic] }],
        }
        const wiredOuts = await def.execute(wiredParams as never, wiredCtx) as PortOutput[]
        const wiredOut = wiredOuts.find(o => o.portId === "out-video")!.output
        if (wiredOut.type !== "video") throw new Error("no descriptor")

        // Same keys, same times, same opacities - one artifact, so preview and
        // export cannot disagree about it.
        const a = viaClip.desc.tracks[1].clips[0].transformKeys
        const b = wiredOut.descriptor.tracks[1].clips[0].transformKeys
        expect((a?.length ?? 0) > 1).toBe(true)
        expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    })

    test("the descriptor still carries no signal concept at all", async () => {
        const { desc } = await runTimeline(scene(tclip("n1", 0, 8), tclip("g1", 0, 8, {
            signalBindings: [{ param: "opacity", channel: "Narration" }],
        })))
        const json = JSON.stringify(desc)
        expect(json.includes("signalBinding")).toBe(false)
        expect(json.includes("signalGraph")).toBe(false)
        expect(desc.schemaVersion).toBe(2)
    })
})

describe("clip channels: placement helper", () => {
    test("placeChannelAt moves the span without touching the samples", () => {
        const ch = makeChannel([0, 1], 2, 0)
        const placed = placeChannelAt(ch, 7)
        expect(placed.start).toBe(7)
        expect(placed.values).toBe(ch.values)
        expect(placed.duration).toBe(ch.duration)
    })
})
