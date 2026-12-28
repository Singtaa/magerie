// An audio envelope landing re-runs the nodes that asked for it at every
// level (#894 sweep, item 9).
//
// Audio Level never awaits, so its first pass reads "not yet" and the App
// re-runs the Timelines and Audio Levels once an envelope lands
// (useTimelineSignalGraphs). It named them by the level on screen only. A
// Subgraph's inside runs as part of its Subgraph node and shares the root's
// cache, so one inside a Subgraph nobody entered kept its empty channel. It
// re-runs by its path (engine.invalidateInteriorNode: evicts it and the
// wrappers on its path, invalidates the wrapper on the board).

import React, { useEffect, useRef } from "react"
import { describe, test, expect, skip, beforeEach, mountTestHarness, flushAll, wallSleep, settle, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { useGraphPipelineSync, useTimelineSignalGraphs } from "../src/app"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { convertSelectionToSubgraph } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { _resetAudioEnvelopeCacheForTests, _seedAudioEnvelopeForTests } from "../src/video/testing"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { DocumentHandle } from "../src/document"

interface Shape { id: string; type: string; params?: unknown; subgraph?: { nodes: Shape[]; connections: unknown[] } }

function mountEnvelopeHook(nodes: Shape[]): string[] {
    const invalidated: string[] = []
    const engine = {
        invalidateNodeOutput: (id: string) => { invalidated.push(id) },
        invalidateInteriorNode: (path: readonly string[], id: string) => { invalidated.push([...path, id].join("/")) },
    }
    const nodesRef = { current: nodes }
    function Probe() { useTimelineSignalGraphs({ pipelineEngine: engine, nodesRef }); return null }
    mountTestHarness(<Probe />)
    flushAll()
    return invalidated
}

const land = () => _seedAudioEnvelopeForTests(`/tmp/envelope-depth-${Date.now()}.wav`, 0, 1, 30, "rms", [0.5])

describe("an envelope landing re-runs its nodes at every level", () => {
    beforeEach(() => _resetAudioEnvelopeCacheForTests())

    test("control, on the board: the Audio Level and the Timeline re-run", () => {
        const invalidated = mountEnvelopeHook([{ id: "al", type: "audioLevel" }, { id: "vt", type: "videoTimeline" }])
        land()
        expect(invalidated.sort()).toEqual(["al", "vt"])
    })

    test("inside a Subgraph nobody entered: they re-run by their path", () => {
        const invalidated = mountEnvelopeHook([
            { id: "top", type: "videoTimeline" },
            { id: "sg", type: "subgraph", subgraph: { nodes: [{ id: "al", type: "audioLevel" }, { id: "vt", type: "videoTimeline" }], connections: [] } },
        ])
        land()
        // Liveness: the landing reached the hook (the root's own Timeline).
        expect(invalidated.includes("top")).toBe(true)
        expect([...new Set(invalidated)].sort()).toEqual(["sg/al", "sg/vt", "top"])
    })
})

// By value: the channel fills once the decode lands

const DUR = 4

/** A 300 Hz tone, as signal-live-bind.test.tsx writes it. */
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

/** as1 (a Video Proxy of the WAV) -> al (Audio Level). */
function levelChain(wav: string): Graph {
    return {
        nodes: [
            { id: "as1", type: "videoProxy", x: 0, y: 0, label: "Audio", inputs: [], width: 100, height: 60,
                outputs: [{ id: "as1-out-video", name: "Video", type: "video" }],
                params: { sourcePath: wav, sourceGuid: "gEnvDepth", duration: DUR, fps: 0, width: 0, height: 0,
                    rotation: 0, hasAudio: true, codec: "lpcm" } },
            { id: "al", type: "audioLevel", x: 200, y: 0, label: "Level", width: 220, height: 120,
                inputs: [{ id: "al-in-video", name: "Audio", type: "video" }],
                outputs: [{ id: "al-out-signal", name: "Signal", type: "signal" }],
                params: { hz: 30, mode: "peak", gain: 1, offset: 0 } },
        ],
        connections: [{ id: "c1", fromNodeId: "as1", fromPortId: "as1-out-video", toNodeId: "al", toPortId: "al-in-video" }],
    } as unknown as Graph
}

/** usePipeline + useGraphPipelineSync + useTimelineSignalGraphs, as index.tsx
 *  mounts them; autoExecute, so the landing's invalidate is what re-runs. */
function mountBoard(graph: Graph): UsePipelineResult {
    let out: UsePipelineResult | null = null
    function Harness() {
        const graphRef = useRef<Graph>(graph)
        const pipe = usePipeline({ autoExecute: true, debounceMs: 0 })
        const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
        const docHandleRef = useRef<DocumentHandle | null>(null)
        const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
        const nodesRef = useRef(graphRef.current.nodes as ReadonlyArray<{ id: string; type: string }>)
        nodesRef.current = graphRef.current.nodes as ReadonlyArray<{ id: string; type: string }>
        useTimelineSignalGraphs({ pipelineEngine: pipe.engine, nodesRef })
        const ready = useRef(false)
        useEffect(() => {
            if (ready.current) return
            ready.current = true
            sync.setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
            out = pipe
        })
        return null
    }
    mountTestHarness(<Harness />)
    flushAll()
    if (!out) throw new Error("harness")
    return out
}

function samples(o: ReturnType<UsePipelineResult["engine"]["getNodeOutput"]>): number {
    return o?.type === "signal" ? o.channel.values.length : -1
}

type SchedulerHandle = { getSchedulerStats(): { epochsStarted: number; slicesRun: number } }

/** #980: node states, scheduler and frame loop since the wait began. */
function pipelineStage(pipe: UsePipelineResult): () => string {
    const handle = (pipe.engine as unknown as { handle: SchedulerHandle }).handle
    const loop = () => magerie._frameLoopCountsForTests?.() ?? { updates: 0, services: 0, renders: 0 }
    const s0 = handle.getSchedulerStats(), l0 = loop()
    return () => {
        const s = handle.getSchedulerStats(), l = loop()
        const nodes = [...pipe.engine.getState().nodeStates].map(([id, st]) => `${id} ${st}`).join(", ")
        return `${nodes}; epochs +${s.epochsStarted - s0.epochsStarted} slices +${s.slicesRun - s0.slicesRun}; `
            + `loop updates +${l.updates - l0.updates} services +${l.services - l0.services} renders +${l.renders - l0.renders}; `
            + `wants ${magerie._frameWantsReasonForTests?.() ?? "none"}`
    }
}

describe("an envelope landing fills the channel at every level, by value", () => {
    beforeEach(() => {
        _resetChildGraphsForTests()
        _resetRootGraphHandleForTests()
        _resetAudioEnvelopeCacheForTests()
    })

    for (const inside of [false, true]) {
        test(inside ? "inside a Subgraph nobody entered: the Audio Level's channel fills" : "control, on the board: the Audio Level's channel fills", async () => {
            if (!magerie.video?.isAvailable()) return skip(missing("video"))
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-envelope-depth")
            magerie.fs.mkdir(dir, true)
            const wav = magerie.fs.join(dir, `tone-${Date.now()}.wav`)
            expect(writeWav(wav, DUR)).toBe(true)
            try {
                let graph = levelChain(wav)
                let wrapperId = ""
                if (inside) {
                    const g = convertSelectionToSubgraph(graph, new Set(["as1", "al"]))
                    if (!g) throw new Error("group")
                    graph = g.graph
                    wrapperId = g.wrapperId
                }
                const pipe = mountBoard(graph)
                const level = () => inside
                    ? pipe.engine.getInteriorOutput([wrapperId], "al", "out-signal")
                    : pipe.engine.getNodeOutput("al", "out-signal")
                // Liveness: the Audio Level ran where it sits (its first pass
                // reads "not yet": an empty channel, not no output).
                await settle("the Audio Level ran", () => samples(level()) >= 0, { budgetMs: 3000, diagnose: pipelineStage(pipe) })
                await settle("the level channel filled", () => samples(level()) > 0, { diagnose: () => `${samples(level())} samples` })
            } finally {
                magerie.fs.delete(wav)
            }
        })
    }
})
