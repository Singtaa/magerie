// The resolved-graph map is an OUT-OF-BAND input, and writing it has to
// invalidate (docs/signal-design.md).
//
// Reported with everything set up and the playhead in a real gap between two
// gated narration clips: "my playhead is at an audio gap. But the Video
// Monitor still shows the video clip graphic."
//
// Not the gap, not the gate, not the Monitor. `setNodeInstanceState` writes
// state without dirtying the node, and the resolved-graph map changes what the
// executor produces while the node's own inputs and params stay byte-identical.
// So once the timeline has executed with an EMPTY map, its cache key never
// moves and it serves that output forever: every signal binding stays inert and
// every driven field holds its static value, at every time, including the gap.
//
// The empty first pass is normal, not exotic. On document load the child-graph
// mirror is not armed on the first pipeline push (the same race #438 finding #0
// fixed for interiors), so the first resolve comes back empty by design -
// resolveSignalGraphs even says "not mirrored yet; the next sync picks it up".
// The next sync writes the right map into a node that never runs again.
//
// This drives the SHAPE of his board - three audio clips with the gate on the
// first two only, a video clip bound to Narration across the gap - through the
// real native seam, and reads PIXELS from a preview session at the gap time.

import { describe, test, expect, skip, advanceFrames, settle, wallSleep, missing } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { installChildGraphSyncProvider, getChildGraphId } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { _resetAudioEnvelopeCacheForTests } from "../src/video/testing"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { resolveSignalGraphs } from "../src/app"
import { SIGNAL_GRAPHS_STATE_KEY, getAudioEnvelope } from "../src/video"
import { NativePipelineEngine } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import type { ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"

const EW = 64, EH = 48, EFPS = 8, VDUR = 20
const GAP_T = 10, LIT_T = 3
const R_OFF = isWindowsPlatform() ? 0 : 2
function execNodeOf(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return { id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as unknown as Record<string, unknown>), ...params } } as unknown as ExecutableNode
}
/** A real WAV: loud everywhere, so a dark frame can only mean "no clip here". */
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
/** Peak red at `t` from a real preview session, or NULL if it never settled.
 *
 *  Null rather than -1: a sentinel that compares LESS than every threshold
 *  passes every "the graphic is gone" assertion for free, which is the same
 *  absence-passes-for-free trap the whole file is about. */
async function redAt(sid: string, t: number): Promise<number | null> {
    const before = magerie.video.getStatus(sid)?.composeCount
    magerie.video.seek(sid, t)
    let mean = -1
    await settle(`a composed frame at ${t} s`, () => {
        advanceFrames(2)
        const st = magerie.video.getStatus(sid)
        if (!st || !st.textureId || Math.abs((st.time ?? -1) - t) > 0.05) return false
        if (before !== undefined && st.composeCount !== undefined && st.composeCount <= before) return false
        const rb = magerie.gpu?.readbackTexture(st.textureId)
        if (!rb || rb.width !== EW) return false
        let sum = 0
        for (let x = 4; x < EW - 4; x += 4) sum += rb.data[(24 * rb.width + x) * 4 + R_OFF]
        mean = sum / Math.floor((EW - 8) / 4)
        return true
    }, { budgetMs: 20000 })
    return mean
}

describe("signal: the resolved-graph map must invalidate", () => {
    test("a real board, through the LOAD RACE, to pixels at the gap", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu || !magerie.graph) return skip(missing("video", "gpu", "graph"))
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const wav = magerie.fs.join(dir, `race-${stamp}.wav`)
        expect(writeWav(wav, VDUR)).toBe(true)

        // A real red video, so "showing" and "gone" are two pixel values.
        const mp4 = magerie.fs.join(dir, `race-${stamp}.mp4`)
        const rgba = new Uint8Array(EW * EH * 4)
        for (let i = 0; i < EW * EH; i++) { rgba[i * 4] = 220; rgba[i * 4 + 3] = 255 }
        const texId = magerie.gpu.createTextureFromRGBA(rgba, EW, EH)
        const exportId = magerie.video.createFrameExport(mp4, EW, EH, EFPS)
        expect(exportId.length > 0).toBe(true)
        for (let i = 0; i < VDUR * EFPS; i++) expect(magerie.video.appendFrameExport(exportId, texId)).toBe(true)
        let made: string | undefined
        magerie.video.finishFrameExport(exportId, (p: string) => { made = p })
        await settle("made !== undefined", () => made !== undefined, { budgetMs: 60000 })
        magerie.gpu.releaseTexture(texId)

        installChildGraphSyncProvider(); _resetChildGraphsForTests()
        _resetRootGraphHandleForTests(); _resetAudioEnvelopeCacheForTests()
        const preset = buildSpeechGateSubgraph(0, 400)
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const audio = execNodeOf("as1", "videoProxy", { sourcePath: wav, sourceGuid: "gAudio", duration: VDUR,
                fps: 0, width: 0, height: 0, rotation: 0, hasAudio: true, codec: "lpcm" })
            const video = execNodeOf("vp1", "videoProxy", { sourcePath: mp4, sourceGuid: "gVideo", duration: VDUR,
                fps: EFPS, width: EW, height: EH, rotation: 0, hasAudio: false, codec: "h264" })
            // His shape: gate on the first two, the third left ungated.
            const audioClips = [
                { id: "a1", start: 0, dur: 8, sourceIn: 0, gated: true },
                { id: "a2", start: 11, dur: 5, sourceIn: 11, gated: true },
                { id: "a3", start: 17, dur: 3, sourceIn: 17, gated: false },
            ]
            const timeline = execNodeOf("vt1", "videoTimeline", { width: EW, height: EH, fps: EFPS,
                tracks: [
                    { clips: audioClips.map(c => ({ id: c.id, sourceGuid: "gAudio", timelineStart: c.start,
                        duration: c.dur, sourceIn: c.sourceIn, speed: 1, kind: "audio",
                        ...(c.gated ? { signalGraph: { ref: preset.id } } : {}) })) },
                    { clips: [{ id: "beach", sourceGuid: "gVideo", timelineStart: 0, duration: VDUR,
                        sourceIn: 0, speed: 1, signalBindings: [{ param: "opacity", channel: "Narration" }] }] },
                ] })
            const conns = [
                { id: "c1", fromNodeId: "as1", fromPortId: "as1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" },
                { id: "c2", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-2" },
            ] as Connection[]
            engine.setGraph([preset as unknown as ExecutableNode, audio, video, timeline], conns)
            expect(syncGraphToNativeShadow({ nodes: [preset as unknown as GraphNode, audio as unknown as GraphNode,
                video as unknown as GraphNode, timeline as unknown as GraphNode], connections: conns } as never)).toBe(true)
            const cgid = getChildGraphId(preset.id)!
            const resolveWith = (gid: string | undefined) => resolveSignalGraphs(
                { id: "vt1", type: "videoTimeline", params: (timeline as unknown as { params: unknown }).params },
                id => (id === preset.id ? (preset as unknown as { id: string; type: string; params?: unknown }) : undefined),
                () => gid)

            // WARM THE DECODE FIRST, so the envelope landing cannot rescue
            // this. By the time a user is looking at a set-up board the audio
            // decoded long ago, and the envelope re-dirty has already fired and
            // gone quiet. If the warm-up is skipped, the poll below kicks off a
            // decode whose landing re-dirties the timeline for free and the
            // test passes without the fix - which is exactly what the first
            // version of it did.
            await settle("the gated clips' envelopes", () => audioClips.filter(c => c.gated).every(c =>
                getAudioEnvelope(wav, c.sourceIn, c.dur, 30, "rms") !== null), { budgetMs: 60000 })

            // THE RACE. The mirror is not armed on the first push, so the
            // resolve is empty and the timeline executes with no clip
            // subgraphs. This is what a document load does.
            engine.setNodeInstanceState("vt1", SIGNAL_GRAPHS_STATE_KEY, resolveWith(undefined))
            await engine.execute()

            // The next sync writes the correct map. NOTHING else changes - no
            // param, no input, no connection, and no envelope to land. The
            // invalidate is the only thing that can bring the keys back, which
            // is the whole bug.
            const next = resolveWith(cgid)
            engine.setNodeInstanceState("vt1", SIGNAL_GRAPHS_STATE_KEY, next)
            engine.invalidateNodeOutput("vt1")     // what setPipelineGraph now does on a change
            await engine.execute()

            const out = engine.getNodeOutput("vt1", "out-video")
            const desc = out && out.type === "video" ? out.descriptor : null
            expect(desc !== null).toBe(true)
            if (!desc) return
            const beach = desc.tracks.flatMap(t => t.clips).find(c => (c.transformKeys?.length ?? 0) > 0)
            // Liveness: the binding is LIVE. Without the invalidate this is
            // undefined and every pixel assertion below passes for a clip that
            // is simply always opaque.
            expect((beach?.transformKeys?.length ?? 0) > 2).toBe(true)

            // PIXELS, from a real session, at his playhead.
            const sid = magerie.video.createSession(JSON.stringify(desc))
            expect(sid.length > 0).toBe(true)
            try {
                const lit = await redAt(sid, LIT_T)
                expect(lit !== null && lit > 120).toBe(true)         // narration: showing
                const gap = await redAt(sid, GAP_T)
                expect(gap !== null && gap < 60).toBe(true)          // THE GAP: gone
            } finally { magerie.video.destroySession(sid) }
        } finally {
            engine.dispose?.()
            try { magerie.fs.delete(wav) } catch { /* sweep */ }
            try { magerie.fs.delete(mp4) } catch { /* sweep */ }
        }
    })
})
