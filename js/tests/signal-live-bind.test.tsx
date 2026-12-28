// Applying a signal subgraph is a PARAM CHANGE, and a param change has to
// re-resolve (docs/signal-design.md).
//
// Reported after the load-race fix: "I got the signals workflow to work once.
// But I can't anymore. Like it never worked the first time I set Opacity to
// Narration. I had to disconnect the video clip, redrag it back in, move the
// playhead, etc. And that made it work once."
//
// That reads as a race and is not one. The resolved-graph map was only ever
// rebuilt in `setPipelineGraph`, which runs on a TOPOLOGY change - nodes or
// connections. Alt-dropping a Speech Gate onto a clip writes `tracks`; so does
// binding a field. Neither pushes the graph, so neither re-resolved, and the
// timeline kept executing against the map from the last topology change - which
// is empty on a fresh board. Disconnecting the video clip and redragging it IS
// a topology change, which is exactly why the fiddling worked once and why
// repeating the workflow without it never did.
//
// The fix mirrors what `layers` already does three lines away in the same
// switch: a targeted sync on the param change, without a full setPipelineGraph.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, advanceFrames, wallSleep, settle, stubNative, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import { useGraphPipelineSync, useTimelineSignalGraphs } from "../src/app"
import { installChildGraphSyncProvider, getChildGraphId } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { _resetAudioEnvelopeCacheForTests } from "../src/video/testing"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { getAudioEnvelope } from "../src/video"
import type { Graph } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph"
import type { DocumentHandle } from "../src/document"

const DUR = 12, EW = 64, EH = 48, EFPS = 8
function writeWav(path: string, seconds: number): boolean {
    const rate = 44100, n = Math.round(seconds * rate)
    const bytes = new Uint8Array(44 + n * 2), view = new DataView(bytes.buffer)
    const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE"); ascii(12, "fmt ")
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true)
    view.setUint16(34, 16, true); ascii(36, "data"); view.setUint32(40, n * 2, true)
    const cyc = Math.round(rate / 300), wave = new Int16Array(cyc)
    for (let i = 0; i < cyc; i++) wave[i] = Math.round(Math.sin((2 * Math.PI * i) / cyc) * 32000)
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, wave[i % cyc], true)
    return magerie.fs.writeFileBuffer(path, bytes.buffer as ArrayBuffer).ok === true
}


/** Clips for the narration lane: the gate is applied only when `gated`. */
function narrationClips(presetId: string, gated: boolean) {
    return [
        { id: "n1", sourceGuid: "gAudio", timelineStart: 0, duration: 4, sourceIn: 0, speed: 1, kind: "audio",
            ...(gated ? { signalGraph: { ref: presetId } } : {}) },
        { id: "n2", sourceGuid: "gAudio", timelineStart: 8, duration: 4, sourceIn: 8, speed: 1, kind: "audio",
            ...(gated ? { signalGraph: { ref: presetId } } : {}) },
    ]
}

/** The reported live sequence, mounted the way index.tsx mounts it: usePipeline +
 *  useGraphPipelineSync + useTimelineSignalGraphs, a real WAV through the real
 *  Speech Gate, and the Alt-drop fired as the `tracks` paramChange it actually
 *  is. Returns once the binding has produced keys.
 *
 *  Shared by both tests here: the second one needs exactly this board still
 *  live so it can edit the subgraph's interior and watch what happens. */
async function runLiveBindHarness(): Promise<{
    keys: () => number
    editInterior: () => void
    presetId: string
    cleanup: () => void
} | null> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
    magerie.fs.mkdir(dir, true)
    const wav = magerie.fs.join(dir, `live-${Date.now()}.wav`)
    expect(writeWav(wav, DUR)).toBe(true)

    _resetChildGraphsForTests(); _resetRootGraphHandleForTests(); _resetAudioEnvelopeCacheForTests()
    installChildGraphSyncProvider()
    const preset = buildSpeechGateSubgraph(0, 400)

    let keysNow = -1
    let engineKeys: () => number = () => -1
    let fireDrop: (() => void) | null = null
    let editInterior: (() => void) | null = null
    const graph: Graph = {
        nodes: [
            preset,
            { id: "as1", type: "videoProxy", x: 0, y: 0, label: "Audio", inputs: [], width: 100, height: 60,
                outputs: [{ id: "as1-out-video", name: "Video", type: "video" }],
                params: { sourcePath: wav, sourceGuid: "gAudio", duration: DUR, fps: 0, width: 0, height: 0,
                    rotation: 0, hasAudio: true, codec: "lpcm" } },
            { id: "vt1", type: "videoTimeline", x: 0, y: 0, label: "Timeline", width: 400, height: 200,
                inputs: [{ id: "vt1-in-video-1", name: "V1", type: "video" }],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: { width: EW, height: EH, fps: EFPS, tracks: [
                    // The gate is NOT applied yet: a fresh board.
                    { clips: narrationClips(preset.id, false) },
                    { clips: [{ id: "graphic", sourceGuid: "gAudio", timelineStart: 0, duration: DUR,
                        sourceIn: 0, speed: 1, signalBindings: [{ param: "opacity", channel: "Narration" }] }] },
                ] } },
        ],
        connections: [{ id: "c1", fromNodeId: "as1", fromPortId: "as1-out-video",
            toNodeId: "vt1", toPortId: "vt1-in-video-1" }],
    } as unknown as Graph

    function Harness() {
        const graphRef = useRef<Graph>(graph)
        // autoExecute like production: the invalidate SCHEDULES, and whether that
        // schedule actually re-runs the node is the thing under test.
        const pipe = usePipeline({ autoExecute: true, debounceMs: 0 })
        const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
        const docHandleRef = useRef<DocumentHandle | null>(null)
        const { setPipelineGraph, handleAction } = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
        // The app mounts BOTH hooks (index.tsx): the resolve lives in the
        // pipeline sync, the envelope re-dirty lives here. Without this one
        // a decode landing never brings the timeline back round.
        const signalNodesRef = useRef(graphRef.current.nodes as ReadonlyArray<{ id: string; type: string }>)
        signalNodesRef.current = graphRef.current.nodes as ReadonlyArray<{ id: string; type: string }>
        useTimelineSignalGraphs({ pipelineEngine: pipe.engine, nodesRef: signalNodesRef })

        const armed = useRef(false)
        useEffect(() => {
            if (armed.current) return
            armed.current = true
            // The push a fresh board gets. No clip carries the gate yet, so
            // the resolved map is legitimately empty here.
            setPipelineGraph(toExecutableNodes(graphRef.current.nodes), graphRef.current.connections)
            editInterior = () => {
                // Open the subgraph, change the Gate, come back. The TUNING
                // LOOP - the primary authoring loop for this feature.
                const sg = (preset as unknown as { subgraph?: { nodes: Array<{ type: string; params?: Record<string, unknown> }> } }).subgraph
                const gate = sg?.nodes.find(n => n.type === "gate")
                if (gate) gate.params = { ...(gate.params ?? {}), auto: false, threshold: 1, hysteresis: 0 }
                // Exiting a subgraph re-pushes the graph. Nothing else
                // changed: same nodes, same connections, same tracks.
                setPipelineGraph(toExecutableNodes(graphRef.current.nodes), graphRef.current.connections)
            }
            fireDrop = () => {
                // THE ALT-DROP. A `tracks` param change, nothing else: no
                // node added, no connection touched.
                const tracks = [
                    { clips: narrationClips(preset.id, true) },
                    { clips: [{ id: "graphic", sourceGuid: "gAudio", timelineStart: 0, duration: DUR,
                        sourceIn: 0, speed: 1, signalBindings: [{ param: "opacity", channel: "Narration" }] }] },
                ]
                const vt = graphRef.current.nodes.find(n => n.id === "vt1")!
                ;(vt.params as Record<string, unknown>).tracks = tracks
                handleAction({ type: "paramChange", nodeId: "vt1", paramKey: "tracks", value: tracks } as never)
            }
        }, [setPipelineGraph, handleAction])
        engineKeys = () => {
            const out = pipe.engine?.getNodeOutput("vt1", "out-video")
            return out && out.type === "video" ? (out.descriptor.tracks[1]?.clips[0]?.transformKeys?.length ?? 0) : -1
        }
        // Report the timeline's key count as each pipeline flush delivers it:
        // the store's listeners, as the board's own readers get it (a flush
        // re-renders nothing here, #1054).
        useEffect(() => {
            const read = () => {
                const out = pipe.engine?.getNodeOutput("vt1", "out-video")
                keysNow = out && out.type === "video"
                    ? (out.descriptor.tracks[1]?.clips[0]?.transformKeys?.length ?? 0) : -1
            }
            read()
            return pipe.playbackStore.subscribe(read)
        }, [pipe.engine, pipe.playbackStore])
        return <></>
    }
    mountTestHarness(<Harness />)
    advanceFrames(3)
    await settle("the drop handler", () => fireDrop !== null, { budgetMs: 5000 })
    fireDrop!()
    advanceFrames(3)
    // Warm the decode the way a real session does, then let the envelope
    // landing and the resolve settle.
    await settle("both envelopes", () =>
        getAudioEnvelope(wav, 0, 4, 30, "rms") !== null && getAudioEnvelope(wav, 8, 4, 30, "rms") !== null)
    await settle("keys from the gate", () => { advanceFrames(2); return keysNow > 2 }, { budgetMs: 15000, diagnose: () => `${keysNow} keys rendered, ${engineKeys()} in the engine, envelopes ${getAudioEnvelope(wav, 0, 4, 30, "rms")?.length}/${getAudioEnvelope(wav, 8, 4, 30, "rms")?.length} samples` })
    return {
        keys: () => keysNow,
        editInterior: () => editInterior!(),
        presetId: preset.id,
        cleanup: () => { try { magerie.fs.delete(wav) } catch { /* sweep */ } },
    }
}

describe("signal: applying a subgraph is a param change", () => {
    test("Alt-dropping the gate re-resolves WITHOUT a topology change, all the way to keys", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu || !magerie.graph) return skip(missing("video", "gpu", "graph"))
        const r = await runLiveBindHarness()
        // THE CLAIM: keys arrive from a param change alone. Before the fix this
        // stays at 0 forever, because nothing re-resolved the map.
        expect(r !== null).toBe(true)
        if (!r) return
        try {
            expect(r.keys() > 2).toBe(true)
            // Liveness: the gate really is mirrored, so "keys appeared" is the
            // resolve working rather than something incidental.
            expect(getChildGraphId(r.presetId) !== undefined).toBe(true)
        } finally { r.cleanup() }
    })
})

describe("signal: a decode that fails once still drives the gate (#901)", () => {
    test("each window's first decode fails; the retry brings the keys", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu || !magerie.graph) return skip(missing("video", "gpu", "graph"))
        // What native answers when a decode fails: null. Once it read as no
        // audio for the session, and the keys never came.
        const failed = new Set<number>()
        const real = magerie.video.audioEnvelope
        stubNative(magerie.video, "audioEnvelope", ((path, start, dur, hz, mode, cb) => {
            if (failed.has(start)) return real(path, start, dur, hz, mode, cb)
            failed.add(start)
            real(path, start, dur, hz, mode, () => cb(null))
        }) as typeof real)
        const r = await runLiveBindHarness()
        if (!r) return skip(missing("video", "gpu"))
        try {
            // Liveness: both windows failed once.
            expect(failed.size).toBe(2)
            expect(r.keys()).toBeGreaterThan(2)
        } finally { r.cleanup() }
    })
})

describe("signal: editing a subgraph's interior re-dirties the timeline", () => {
    // B1, found in review at 8969c5bb. The resolved map held only IDS -
    // childGraphId, inNodeId, outNodeId, name - and all four are stable across
    // an interior edit. So the map came back byte-identical, the JSON diff saw
    // no change, nothing invalidated, and the graphic kept following the OLD
    // gate settings until something unrelated re-dirtied the timeline.
    //
    // That is the tuning loop: apply the gate, bind opacity, open the subgraph,
    // change the threshold, come back. Silent.
    //
    // The same class was already solved once for filters - #440, where a Video
    // Baker's stale cue keyed on `filters.join(",")` and missed interior edits -
    // so the map now carries the same kind of CONTENT hash
    // (computeFilterChainHash), and the existing diff catches it.
    test("changing the Gate's threshold changes the keys, with nothing else touched", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu || !magerie.graph) return skip(missing("video", "gpu", "graph"))
        const r = await runLiveBindHarness()
        // NOT a skip: a harness that could not produce keys means the bind path
        // is broken, which is a failure and not an absent capability.
        expect(r !== null).toBe(true)
        if (!r) return
        try {
            // Bound and working: keys from the gate as the preset ships.
            expect(r.keys() > 2).toBe(true)
            const before = r.keys()

            // THE EDIT. Threshold 1 with auto off means the gate can never
            // open, so a live timeline must collapse to a flat channel.
            r.editInterior()
            await settle("the keys to change", () => { advanceFrames(2); return r.keys() !== before }, { budgetMs: 15000, diagnose: () => `before ${before}, now ${r.keys()}` })
            // And specifically COLLAPSED, not merely different: a gate that
            // never opens is a flat channel, which prunes to a handful.
            expect(r.keys() < before).toBe(true)
        } finally { r.cleanup() }
    })
})
