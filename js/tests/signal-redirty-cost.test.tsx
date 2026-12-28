// What an audio decode LANDING costs (docs/signal-design.md).
//
// Audio Level never awaits (a child-graph interior runs synchronously, so a
// parked node produces nothing), so the first pass over a clip reads "not
// yet" and the decode brings the graph back round afterwards. That second lap
// is the only cost this feature adds to a graph at rest, and it happens while
// the editor looks at the timeline, so it is the number worth defending.
//
// Measured on the worst ordinary shape, one 3 minute narration clip driving a
// graphic across the whole composition (macOS, 2026-09-16): ~32 ms from the
// envelope landing to the descriptor carrying its keys, with the native
// decode ~75 ms and OFF this thread. The time budget is loose on purpose (a
// loaded machine and Windows are slower); it catches a return to re-running
// the timeline the expensive way, which #647 measured at about a second.
//
// The tight pin is the WORK: a lap's heap blocks (magerie.jsAllocationCount,
// #684) are the same on every lap and under any load, so that budget can sit
// against the code; the time is a loose backstop for a slowdown that
// allocates nothing.
import { describe, test, expect, skip, settle, missing } from "./framework"
import { installChildGraphSyncProvider, getChildGraphId } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { _resetAudioEnvelopeCacheForTests } from "../src/video/testing"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { resolveSignalGraphs } from "../src/app"
import { SIGNAL_GRAPHS_STATE_KEY, getAudioEnvelope } from "../src/video"
import { NativePipelineEngine } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import type { ExecutableNode } from "../src/pipeline/types"
import type { Connection } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"

const DUR = 180
/** Composition steps the lap lowers: DUR seconds at the comp's 30 fps. */
const STEPS = DUR * 30
/** Heap blocks per composition step for one lap (invalidate + execute).
 *  macOS, identical on all five laps: 82,398 blocks, 15.26 per step. The
 *  lowering builds one key object per step, and the mildest injury there is
 *  one more: the object spread signalBinding.ts deliberately writes out
 *  (#656), which that comment calls too small for a wall-clock test to pin.
 *  It adds 5,401 blocks, 16.26 per step. 15.75 sits between the two. */
const ALLOCS_PER_STEP_BUDGET = 15.75
function writeWav(path: string, seconds: number): boolean {
    const rate = 44100
    const n = Math.round(seconds * rate)
    const bytes = new Uint8Array(44 + n * 2)
    const view = new DataView(bytes.buffer)
    const ascii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE")
    ascii(12, "fmt "); view.setUint32(16, 16, true)
    view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true)
    view.setUint16(32, 2, true); view.setUint16(34, 16, true)
    ascii(36, "data"); view.setUint32(40, n * 2, true)
    const cycle = Math.round(rate / 300)
    const wave = new Int16Array(cycle)
    for (let i = 0; i < cycle; i++) wave[i] = Math.round(Math.sin((2 * Math.PI * i) / cycle) * 32000)
    for (let i = 0; i < n; i++) {
        const talking = ((i / rate) % 6) >= 3
        view.setInt16(44 + i * 2, talking ? Math.round(wave[i % cycle] * 0.8) : 0, true)
    }
    return magerie.fs.writeFileBuffer(path, bytes.buffer as ArrayBuffer).ok === true
}
function execNodeOf(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return { id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as unknown as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

describe("signal: re-dirty cost", () => {
    test("what an envelope landing costs the timeline, 3 minute file", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!magerie.graph) throw new Error("no native graph binding")
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-signal-e2e")
        magerie.fs.mkdir(dir, true)
        const wav = magerie.fs.join(dir, `cost-${Date.now()}.wav`)
        if (!writeWav(wav, DUR)) throw new Error(`writeWav refused ${wav}`)

        installChildGraphSyncProvider(); _resetChildGraphsForTests()
        _resetRootGraphHandleForTests(); _resetAudioEnvelopeCacheForTests()
        const preset = buildSpeechGateSubgraph(0, 400)
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const src = execNodeOf("vp1", "videoProxy", { sourcePath: wav, sourceGuid: "gA", duration: DUR,
                fps: 0, width: 0, height: 0, rotation: 0, hasAudio: true, codec: "lpcm" })
            const timeline = execNodeOf("vt1", "videoTimeline", { width: 64, height: 48, fps: 30,
                tracks: [
                    { clips: [{ id: "narration", sourceGuid: "gA", timelineStart: 0, duration: DUR,
                        sourceIn: 0, speed: 1, kind: "audio", signalGraph: { ref: preset.id } }] },
                    { clips: [{ id: "graphic", sourceGuid: "gA", timelineStart: 0, duration: DUR,
                        sourceIn: 0, speed: 1,
                        signalBindings: [{ param: "opacity", channel: "Narration" }] }] },
                ] })
            const conns = [{ id: "c1", fromNodeId: "vp1", fromPortId: "vp1-out-video",
                toNodeId: "vt1", toPortId: "vt1-in-video-1" } as Connection]
            engine.setGraph([preset as unknown as ExecutableNode, src, timeline], conns)
            expect(syncGraphToNativeShadow({ nodes: [preset as unknown as GraphNode, src as unknown as GraphNode,
                timeline as unknown as GraphNode], connections: conns } as never)).toBe(true)
            const cgid = getChildGraphId(preset.id)!
            engine.setNodeInstanceState("vt1", SIGNAL_GRAPHS_STATE_KEY, resolveSignalGraphs(
                { id: "vt1", type: "videoTimeline", params: (timeline as unknown as { params: unknown }).params },
                id => (id === preset.id ? (preset as unknown as { id: string; type: string; params?: unknown }) : undefined),
                () => cgid))

            // First pass: the envelope is not there yet, so the channel is
            // empty and the graphic keeps its static opacity.
            await engine.execute()
            const first = engine.getNodeOutput("vt1", "out-video")
            expect(first && first.type === "video"
                ? first.descriptor.tracks[1].clips[0].transformKeys : undefined).toBe(undefined)
            await settle("getAudioEnvelope(wav, 0, DUR, 30, 'rms') !== null", () => getAudioEnvelope(wav, 0, DUR, 30, "rms") !== null, { budgetMs: 120000 })

            // THE NUMBER: envelope landed -> timeline settled, the MINIMUM of
            // several identical laps. The cost is a few tens of milliseconds on
            // a machine shared with the suite, so one sample is "the lap plus
            // whatever else ran": a budget on it fails on a busy machine and
            // says nothing about the code. Every lap does the same work (the
            // envelope is cached from here on, so each invalidate + execute
            // re-runs exactly the landing's path), and the fastest got the CPU
            // to itself.
            let settled = Infinity
            //
            // The blocks are the minimum too, for a different reason: a lap
            // is deterministic, but `await engine.execute()` yields, and any
            // timer another test left behind that fires inside the window is
            // counted with it. Those only ever ADD.
            let blocks = Infinity
            for (let i = 0; i < 5; i++) {
                const t0 = Date.now()
                const a0 = magerie.jsAllocationCount()
                engine.invalidateNodeOutput("vt1")
                await engine.execute()
                blocks = Math.min(blocks, magerie.jsAllocationCount() - a0)
                settled = Math.min(settled, Date.now() - t0)
            }

            const out = engine.getNodeOutput("vt1", "out-video")
            const keys = out && out.type === "video" ? out.descriptor.tracks[1].clips[0].transformKeys : undefined
            const perStep = blocks / STEPS
            console.log(`[signal] re-dirty to settled: ${settled}ms (best of 5), ${blocks} heap blocks `
                + `(${perStep.toFixed(3)} per step, budget ${ALLOCS_PER_STEP_BUDGET}), ${keys?.length ?? 0} keys, 3 minute file`)
            // Liveness: the lap has to have actually produced the channel, or
            // "it was fast" is just "it did nothing". 180s at 30 Hz is 5400
            // samples; collinear pruning takes that to a few hundred keys.
            expect((keys?.length ?? 0) > 100).toBe(true)
            // A live counter reads at least one block per step (the lowering
            // builds a key per step); zero would make the budget free.
            expect(perStep >= 1).toBe(true)
            expect(perStep <= ALLOCS_PER_STEP_BUDGET).toBe(true)
            // The backstop: 600, not the ~32 this measures. Best-of-5 in a
            // 10,000-test parallel suite still went red once at 250 while
            // measuring 32 alone. Its job is to catch a return to re-running
            // the timeline the expensive way (#647: about a second); a tight
            // budget that flakes is worse than none, since it trains people to
            // re-run rather than look.
            expect(settled < 600).toBe(true)
        } finally {
            engine.dispose?.()
            try { magerie.fs.delete(wav) } catch { /* sweep */ }
        }
    })
})
