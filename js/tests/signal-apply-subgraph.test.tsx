// Applying a signal subgraph to clips (docs/signal-design.md v2).
//
// The gesture rules, stated as the pure ops the drop commits through, plus
// the preset that makes the first-use story two sentences.
//
// THE DECISION this pins: plain Alt-drop-to-track REPLACES a different
// subgraph a clip already carries - "apply this to the track" should leave the
// track consistent - and Alt+Shift is the escape hatch that leaves existing
// ones alone. Getting that backwards is silent and only shows up later.

import { describe, test, expect } from "./framework"
import { applyGraphAction, loadSubgraphInternalGraph } from "../src/node-graph"
import { signalGraphInterface } from "../src/video"
import { SPEECH_GATE_CHANNEL_NAME, buildSpeechGateSubgraph, SIGNAL_PRESETS } from "../src/node-graph/signalPresets"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { mergeChannels, placeChannelAt, lowerSignalBindings } from "../src/video"
import type { TimelineClip, TransformKey } from "../src/video"
import {
    isValidSignalSubgraph, setClipSignalGraph, clearClipSignalGraph, setTrackSignalGraph, trackSignalGraphTargets,
} from "../src/video"
import { getNodeRegistry } from "../src/nodes"
import { resolveSignalGraphs } from "../src/app"

type ClipRow = Record<string, unknown>
const clip = (id: string, ref?: string): ClipRow => (ref ? { id, signalGraph: { ref } } : { id })
const refsOf = (tracks: ReadonlyArray<{ clips: ReadonlyArray<ClipRow> }>, ti: number) =>
    tracks[ti].clips.map(c => (c.signalGraph as { ref?: string } | undefined)?.ref)

describe("signal subgraph: the shape predicate", () => {
    test("needs BOTH a video input and a signal output", () => {
        const vIn = { type: "video", direction: "input" }
        const sOut = { type: "signal", direction: "output" }
        expect(isValidSignalSubgraph([vIn, sOut])).toBe(true)
        expect(isValidSignalSubgraph([vIn])).toBe(false)
        expect(isValidSignalSubgraph([sOut])).toBe(false)
        // Direction matters: a signal INPUT is not the output port.
        expect(isValidSignalSubgraph([vIn, { type: "signal", direction: "input" }])).toBe(false)
        // An image filter must not read as a signal subgraph.
        expect(isValidSignalSubgraph([
            { type: "image", direction: "input" }, { type: "image", direction: "output" },
        ])).toBe(false)
    })
})

describe("signal subgraph: applying to a clip", () => {
    const tracks = () => [{ clips: [clip("a"), clip("b", "other")] }]

    test("sets the ref on one clip, shared not copied", () => {
        const next = setClipSignalGraph(tracks(), "a", "sg1")!
        expect(refsOf(next, 0)).toEqual(["sg1", "other"])
    })

    test("re-dropping the SAME subgraph is a no-op, not a second copy", () => {
        const once = setClipSignalGraph(tracks(), "a", "sg1")!
        expect(setClipSignalGraph(once, "a", "sg1")).toBe(null)
    })

    test("dropping a different one on a clip that has one REPLACES it", () => {
        const next = setClipSignalGraph(tracks(), "b", "sg1")!
        expect(refsOf(next, 0)).toEqual([undefined, "sg1"])
    })
})

describe("signal subgraph: taking one back off a clip", () => {
    // Applying is an Alt-drop, a gesture with no inverse. Without a removal op
    // the only way back is an undo taken immediately, which is not a workflow -
    // every neighbouring feature has its pair (a clip filter has Remove, a
    // binding has Clear) and this one shipped without one.
    const tracks = () => [{ clips: [clip("a", "sg1"), clip("b", "other")] }]

    test("clears the ref on one clip and leaves its neighbour alone", () => {
        const next = clearClipSignalGraph(tracks(), "a")!
        expect(refsOf(next, 0)).toEqual([undefined, "other"])
    })

    test("a clip carrying none is a no-op, so nothing lands an undo entry", () => {
        expect(clearClipSignalGraph([{ clips: [clip("a")] }], "a")).toBe(null)
        expect(clearClipSignalGraph(tracks(), "nosuchclip")).toBe(null)
    })

    test("the KEY is dropped, not blanked - a round trip has to be exact", () => {
        // A clip that never had a subgraph and one that had it removed must
        // serialize identically; `{ ref: "" }` would survive a save and read
        // back as a dangling ref.
        const next = clearClipSignalGraph(tracks(), "a")!
        expect("signalGraph" in next[0].clips[0]).toBe(false)
    })
})

describe("signal subgraph: applying to a whole track", () => {
    const tracks = () => [
        { clips: [clip("a"), clip("b", "other"), clip("c")] },
        { clips: [clip("z")] },
    ]

    test("plain Alt REPLACES across the track, so the track ends up consistent", () => {
        const next = setTrackSignalGraph(tracks(), 0, "sg1", false)!
        expect(refsOf(next, 0)).toEqual(["sg1", "sg1", "sg1"])
        // ...and leaves other tracks alone.
        expect(refsOf(next, 1)).toEqual([undefined])
    })

    test("Alt+Shift leaves clips that already carry one alone", () => {
        const next = setTrackSignalGraph(tracks(), 0, "sg1", true)!
        expect(refsOf(next, 0)).toEqual(["sg1", "other", "sg1"])
    })

    test("a track already fully applied is a no-op (no undo entry for nothing)", () => {
        const once = setTrackSignalGraph(tracks(), 0, "sg1", false)!
        expect(setTrackSignalGraph(once, 0, "sg1", false)).toBe(null)
        expect(setTrackSignalGraph(tracks(), 9, "sg1", false)).toBe(null)   // no such track
    })

    test("the hover preview lights exactly what the drop would touch", () => {
        // This is what makes the Alt / Alt+Shift difference visible BEFORE
        // release; if it disagreed with the commit the preview would lie.
        expect(trackSignalGraphTargets(tracks(), 0, "sg1", false)).toEqual(["a", "b", "c"])
        expect(trackSignalGraphTargets(tracks(), 0, "sg1", true)).toEqual(["a", "c"])
        const applied = setTrackSignalGraph(tracks(), 0, "sg1", false)!
        expect(trackSignalGraphTargets(applied, 0, "sg1", false)).toEqual([])
    })
})

describe("Speech Gate preset", () => {
    test("is offered, and builds a subgraph that IS a valid clip subgraph", () => {
        expect(SIGNAL_PRESETS.some(p => p.id === "speechGate")).toBe(true)
        const wrapper = buildSpeechGateSubgraph(100, 100)
        expect(wrapper.type).toBe("subgraph")

        // The port shape the drop gesture tests for.
        const slots = (wrapper.params as { portSlots?: Array<{ type: string; direction: string }> }).portSlots ?? []
        expect(isValidSignalSubgraph(slots)).toBe(true)

        // ...and the interface the executor binds against, including the
        // channel NAME, which is the output port's label.
        const iface = signalGraphInterface(wrapper)
        expect(iface).toBeTruthy()
        expect(iface!.name).toBe("Narration")
    })

    test("the interior is the real chain, editable, not one opaque node", () => {
        const wrapper = buildSpeechGateSubgraph(0, 0)
        const sg = wrapper.subgraph as { nodes?: Array<{ type: string }> } | undefined
        const types = (sg?.nodes ?? []).map(n => n.type).sort()
        expect(types).toEqual(["audioLevel", "clipMedia", "gate", "signal", "smooth"])
    })

    test("resolveSignalGraphs turns a clip's ref into the executor's interface", () => {
        const wrapper = buildSpeechGateSubgraph(0, 0)
        const timeline = {
            id: "vt1", type: "videoTimeline",
            params: { tracks: [{ clips: [{ id: "c1", signalGraph: { ref: wrapper.id } }] }] },
        }
        const resolved = resolveSignalGraphs(timeline,
            id => (id === wrapper.id ? wrapper : undefined),
            () => "child-1")
        expect(resolved[wrapper.id]?.childGraphId).toBe("child-1")
        expect(resolved[wrapper.id]?.name).toBe("Narration")

        // A ref that does not resolve is ABSENT, not a zero channel: the
        // executor skips the clip and the binding stays inert.
        const missing = resolveSignalGraphs(timeline, () => undefined, () => "child-1")
        expect(Object.keys(missing).length).toBe(0)
        // ...and so is one the pipeline has not mirrored yet.
        const unmirrored = resolveSignalGraphs(timeline, id => (id === wrapper.id ? wrapper : undefined), () => undefined)
        expect(Object.keys(unmirrored).length).toBe(0)
    })

    test("the preset's nodes are all registered (it cannot build a dead interior)", () => {
        const reg = getNodeRegistry()
        for (const t of ["clipMedia", "audioLevel", "gate", "smooth", "signal"]) {
            expect(reg.has(t)).toBe(true)
        }
    })
})

describe("signal: a channel with contributors reads ZERO where none covers", () => {
    // The report: "during places where there's a gap in the audio (where I cut),
    // the video is still showing." The rule the design states, now pinned in every
    // shape a cut can produce - because the lowering was right in all of them
    // and nothing said so, which is why the report could not be answered from
    // the tests.
    //
    // THE RULE: while a channel has at least one contributor ANYWHERE on the
    // timeline, a time no contributor covers reads zero, across the whole
    // composition - before the first piece, between pieces, and after the last.
    // Only a channel with NO contributors at all is inert, and that case is
    // what keeps a graphic from blacking out when its narration is deleted
    // outright.
    const hz = 30
    /** A loud clip-local channel, placed at `at` on the timeline. */
    const piece = (at: number, dur: number) => ({
        name: "Narration",
        channel: placeChannelAt({ hz, start: 0, duration: dur, values: new Array(dur * hz).fill(1) }, at),
    })
    /** A graphic spanning 0..span, bound to Narration. */
    const graphic = (span: number) => ({
        id: "g", sourceGuid: "gB", timelineStart: 0, duration: span, sourceIn: 0, speed: 1,
        signalBindings: [{ param: "opacity", channel: "Narration" }],
    }) as unknown as TimelineClip
    /** Interpolate the lowered keys the way the native engines do. */
    function opacityAt(keys: TransformKey[], t: number): number {
        if (t <= keys[0].t) return keys[0].opacity ?? 1
        const last = keys[keys.length - 1]
        if (t >= last.t) return last.opacity ?? 1
        for (let i = 0; i + 1 < keys.length; i++) {
            const a = keys[i], b = keys[i + 1]
            if (t >= a.t && t <= b.t) {
                const f = (b.t - a.t) <= 0 ? 1 : (t - a.t) / (b.t - a.t)
                return (a.opacity ?? 1) + ((b.opacity ?? 1) - (a.opacity ?? 1)) * f
            }
        }
        return last.opacity ?? 1
    }

    test("split with the middle piece DELETED: the gap is dark, the pieces are lit", () => {
        const ch = mergeChannels([piece(0, 3), piece(8, 3)])
        const keys = lowerSignalBindings(graphic(12), ch, 30)!
        expect(opacityAt(keys, 1.5) > 0.9).toBe(true)     // piece A
        expect(opacityAt(keys, 5.5) < 0.05).toBe(true)    // THE GAP
        expect(opacityAt(keys, 9.5) > 0.9).toBe(true)     // piece B
    })

    test("BEFORE the first piece and AFTER the last, not just between", () => {
        // The half nothing asserted. A graphic that starts before the narration
        // must not open lit, and must not stay lit once the narration is over.
        const ch = mergeChannels([piece(4, 3), piece(12, 3)])
        const keys = lowerSignalBindings(graphic(20), ch, 30)!
        expect(opacityAt(keys, 0) < 0.05).toBe(true)      // before the first
        expect(opacityAt(keys, 2) < 0.05).toBe(true)
        expect(opacityAt(keys, 8) < 0.05).toBe(true)      // between
        expect(opacityAt(keys, 18) < 0.05).toBe(true)     // after the last
        expect(opacityAt(keys, 5) > 0.9).toBe(true)       // and lit on a piece
    })

    test("ONE piece: everything outside it is dark", () => {
        // mergeChannels short-circuits a single contributor, so this is a
        // different code path from the two-piece cases above.
        const ch = mergeChannels([piece(4, 3)])
        const keys = lowerSignalBindings(graphic(20), ch, 30)!
        expect(opacityAt(keys, 1) < 0.05).toBe(true)
        expect(opacityAt(keys, 5) > 0.9).toBe(true)
        expect(opacityAt(keys, 15) < 0.05).toBe(true)
    })

    test("NO contributors at all is INERT - the field keeps its static value", () => {
        // The one case that must NOT read zero, and the reason the rule above
        // says "while the channel has at least one contributor". Deleting the
        // last narration clip leaves the graphic as the user set it, rather
        // than blacking it out.
        expect(lowerSignalBindings(graphic(20), mergeChannels([]), 30)).toBe(null)
    })

    test("a long dark stretch stays a handful of keys", () => {
        // Collinear pruning still applies: the zero rule must not turn a two
        // minute gap into per-frame keys.
        const ch = mergeChannels([piece(0, 2), piece(118, 2)])
        const keys = lowerSignalBindings(graphic(120), ch, 30)!
        expect(keys.length < 24).toBe(true)
        expect(opacityAt(keys, 60) < 0.05).toBe(true)
    })
})

describe("signal subgraph: Make Unique", () => {
    // A clip subgraph is a shared REFERENCE - editing it changes every clip
    // that uses it, which IS the feature (docs/signal-design.md). Make Unique
    // is the escape hatch, the same affordance node instancing already offers,
    // and it is what you do BEFORE renaming a channel so the rename lands on
    // one clip instead of all of them.
    function board() {
        const preset = buildSpeechGateSubgraph(0, 400)
        const timeline = {
            id: "vt1", type: "videoTimeline", x: 0, y: 0, label: "Timeline",
            inputs: [], outputs: [],
            params: { tracks: [{ clips: [
                { id: "a", sourceGuid: "g", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, signalGraph: { ref: preset.id } },
                { id: "b", sourceGuid: "g", timelineStart: 4, duration: 2, sourceIn: 0, speed: 1, signalGraph: { ref: preset.id } },
            ] }] },
        } as unknown as GraphNode
        return { preset, graph: { nodes: [preset, timeline], connections: [] } as unknown as Graph }
    }
    const refsOfGraph = (g: Graph) => {
        const tl = g.nodes.find(n => n.id === "vt1")!
        return ((tl.params as { tracks: Array<{ clips: Array<{ id: string; signalGraph?: { ref: string } }> }> }).tracks[0].clips)
            .map(c => c.signalGraph?.ref)
    }

    test("one clip gets its own copy; the other keeps the original", () => {
        const { preset, graph } = board()
        const next = applyGraphAction(graph, { type: "makeClipSignalGraphUnique", nodeId: "vt1", clipId: "a" })
        expect(next.nodes.length).toBe(3)                       // the copy was added
        const [refA, refB] = refsOfGraph(next)
        expect(refB).toBe(preset.id)                            // untouched
        expect(refA !== preset.id && refA !== undefined).toBe(true)
        // The copy is named for a human, and its interior is a real copy with
        // its OWN ids - a shared interior would defeat the whole point.
        const copy = next.nodes.find(n => n.id === refA)!
        expect(copy.label).toBe(`${preset.label} 2`)
        const origIds = loadSubgraphInternalGraph(preset).nodes.map(n => n.id).sort()
        const copyIds = loadSubgraphInternalGraph(copy).nodes.map(n => n.id).sort()
        expect(copyIds.some(id => origIds.includes(id))).toBe(false)
        // And it still works as a clip subgraph: same shape, same channel name,
        // so the clip's existing binding survives until the user renames it.
        expect(signalGraphInterface(copy)?.name).toBe(signalGraphInterface(preset)?.name)
    })

    test("renaming inside the copy changes ONLY that clip's channel", () => {
        // The reason Make Unique exists.
        const { preset, graph } = board()
        const unique = applyGraphAction(graph, { type: "makeClipSignalGraphUnique", nodeId: "vt1", clipId: "a" })
        const copyId = refsOfGraph(unique)[0]!
        const copy = unique.nodes.find(n => n.id === copyId)!
        const sigId = loadSubgraphInternalGraph(copy).nodes.find(n => n.type === "signal")!.id

        const renamed = applyGraphAction(unique, {
            type: "renameSubgraphPort", nodeId: copyId, slotNodeId: sigId, label: "VO",
        })
        const after = renamed.nodes.find(n => n.id === copyId)!
        const original = renamed.nodes.find(n => n.id === preset.id)!
        expect(signalGraphInterface(after)?.name).toBe("VO")
        // THE CLAIM: the shared original is untouched, so clip b still
        // publishes what it always did.
        expect(signalGraphInterface(original)?.name).toBe(SPEECH_GATE_CHANNEL_NAME)
    })

    test("a clip carrying no subgraph is a no-op", () => {
        const { graph } = board()
        const tl = graph.nodes.find(n => n.id === "vt1")!
        ;(tl.params as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks[0].clips[0].signalGraph = undefined
        expect(applyGraphAction(graph, { type: "makeClipSignalGraphUnique", nodeId: "vt1", clipId: "a" })).toBe(graph)
    })
})
