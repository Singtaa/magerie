// Custom transition graphs INTEGRATION e2e (#456 / #419 V3b): the full
// production chain - a transition subgraph (2 image inputs + progress ->
// Blend) mirrored into the native pipeline, the PRODUCTION providers
// (useLiveFrameService), a real playback session whose descriptor carries
// transitionOut { type: "custom", graphRef }, pixels asserted through the
// real compositor.
//
// The graph is deliberately a REVERSED dissolve (blend base = INCOMING,
// top = OUTGOING, opacity = progress): early in the window the graph shows
// mostly the INCOMING color while the lowered dissolve fallback shows mostly
// the OUTGOING one - so the mid-window sample DISTINGUISHES "graph served"
// from "fallback rendered" instead of both looking like a mix. The dangling-
// graphRef control then pins the fallback branch.

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, flushAll, settle, wallSleep, stubNative, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { installChildGraphSyncProvider, getChildGraphId, getChildGraphPortSlots } from "../src/node-graph"
import { useLiveFrameService } from "../src/app"
import { isWindowsPlatform } from "../src/utils"
import type { Graph } from "../src/node-graph/types"
import type { SubgraphInternalGraph } from "../src/document"

const EW = 64
const EH = 48
const EFPS = 8
const TRANSITION_ID = "reverse-wipe"

// When the test bundle loaded (every test module loads at bundle start), so a
// failure can say how far into the suite it ran (#696).
const BUNDLE_LOADED_AT = Date.now()

/** Stage timer for the NEVER message (#696): the time each stage of the test
 *  took, so one failing line tells "the whole process was slow" (every stage
 *  long, the test far over a passing run's 0.3-0.9 s) from "only this session
 *  never opened" (quick stages, then the 10 s wait). */
function stageClock(): { mark: (name: string) => void; report: () => string } {
    const start = Date.now()
    let last = start
    const done: string[] = []
    return {
        mark(name: string) {
            const now = Date.now()
            done.push(`${name} ${now - last}ms`)
            last = now
        },
        report() {
            const now = Date.now()
            return `stages: ${done.join(", ")}, then ${now - last}ms in this wait`
                + ` | test so far ${now - start}ms (a passing run takes 0.3-0.9 s in full)`
                + ` | ${Math.round((now - BUNDLE_LOADED_AT) / 1000)}s since the bundle loaded`
        },
    }
}
// sampleAt's soft wait: on a timeout its verdict names what it saw.
async function pollUntil(check: () => boolean, timeoutMs = 10000): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        flushAll()
        if (check()) return true
        await wallSleep(16)
    }
    return check()
}

/** The canonical custom transition interior (K1's shape), inputs reversed:
 *  base = INCOMING, top = OUTGOING, opacity driven by exported progress. */
function transitionSubgraphNode(): Graph["nodes"][number] {
    return {
        id: TRANSITION_ID, type: "subgraph", x: 700, y: 50,
        inputs: [
            { id: "in-a", name: "Out Frame", type: "image" },
            { id: "in-b", name: "In Frame", type: "image" },
            { id: "in-p", name: "Progress", type: "number" },
        ],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {
            portSlots: [
                { nodeId: "t-a", label: "Out Frame", type: "image", direction: "input" },
                { nodeId: "t-b", label: "In Frame", type: "image", direction: "input" },
                { nodeId: "t-p", label: "Progress", type: "number", direction: "input" },
                { nodeId: "t-out", label: "Out", type: "image", direction: "output" },
            ],
        },
        subgraph: {
            nodes: [
                { id: "t-a", type: "image", label: "out frame", params: {}, exported: true },
                { id: "t-b", type: "image", label: "in frame", params: {}, exported: true },
                { id: "t-p", type: "number", label: "progress", params: { mode: "scalar", value: 0 }, exported: true },
                { id: "t-blend", type: "blend", label: "blend", params: { mode: "normal", opacity: 0 } },
                { id: "t-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                // REVERSED on purpose: incoming is the base, outgoing fades in
                // with progress - visually distinct from the dissolve fallback.
                { fromNodeId: "t-b", fromPortId: "out-image", toNodeId: "t-blend", toPortId: "in-a" },
                { fromNodeId: "t-a", fromPortId: "out-image", toNodeId: "t-blend", toPortId: "in-b" },
                { fromNodeId: "t-p", fromPortId: "out-value", toNodeId: "t-blend", toPortId: "in-param-opacity" },
                { fromNodeId: "t-blend", fromPortId: "out-image", toNodeId: "t-out", toPortId: "in-image" },
            ],
            layout: {
                "t-a": { x: 0, y: 0 }, "t-b": { x: 0, y: 160 }, "t-p": { x: 0, y: 320 },
                "t-blend": { x: 260, y: 80 }, "t-out": { x: 520, y: 80 },
            },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

let harnessReady = false
function TransitionHarness() {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => [transitionSubgraphNode()], [])
    // PRODUCTION provider registration - the same hook index.tsx mounts.
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(toExecutableNodes(nodes), [])
        harnessReady = true
    }, [])
    return null
}

const writeSolid = (path: string, rgb: [number, number, number], seconds: number) =>
    writeTestVideo(path, solidFrame(EW, EH, rgb), { width: EW, height: EH, fps: EFPS, frames: seconds * EFPS })

const R_OFF = isWindowsPlatform() ? 0 : 2
interface Px { red: number; green: number; blue: number }
// `settled` must describe the frame the caller EXPECTS at t: right after a
// seek the session can present an intermediate frame (the outgoing clip
// alone, before the transition composite lands), and on a fast idle machine
// the first poll catches it. On timeout the last non-black frame is returned
// so the caller's assertions fail with the actual stale content; the
// non-black gate stays as the liveness check.
// Live-frame answers seen while a sample runs: the test wraps
// completeLiveFrame (the service's only way to answer) to count them (#696).
const liveAnswers = { served: 0, failed: 0 }

// What the last sampleAt saw, so a poll that expires on black says why (#696):
// no texture at all, never the right size, or frames that stayed black, and
// whether the graph was ever served meanwhile.
let lastSample = ""

async function sampleAt(descJson: string, t: number, settled: (px: Px) => boolean): Promise<Px | null> {
    const sid = magerie.video.createSession(descJson)
    if (!sid) { lastSample = "createSession refused the descriptor"; return null }
    const seen = { polls: 0, noTexture: 0, wrongSize: 0, black: 0 }
    let raw: Px | null = null
    const answersBefore = { ...liveAnswers }
    try {
        magerie.video.seek(sid, t)
        let out: Px | null = null
        await pollUntil(() => {
            seen.polls++
            const s = magerie.video.getStatus(sid)
            if (!s || !s.textureId) { seen.noTexture++; return false }
            const rb = magerie.gpu?.readbackTexture(s.textureId)
            if (!rb || rb.width !== EW) { seen.wrongSize++; return false }
            const i = (18 * rb.width + 20) * 4
            const px = { red: rb.data[i + R_OFF], green: rb.data[i + 1], blue: rb.data[i + (2 - R_OFF)] }
            raw = px
            if (px.red + px.green + px.blue < 60) { seen.black++; return false }   // warmup frame
            out = px
            return settled(px)
        })
        const st = magerie.video.getStatus(sid)
        const last = raw as Px | null
        lastSample = `t=${t}: ${seen.polls} polls, ${seen.noTexture} no texture, ${seen.wrongSize} wrong size, ${seen.black} black`
            + `; last pixel ${last ? `${last.red}/${last.green}/${last.blue}` : "none"}`
            + `; session time=${st?.time ?? "?"} composeCount=${st?.composeCount ?? "?"}`
            + `; live answers served=${liveAnswers.served - answersBefore.served} failed=${liveAnswers.failed - answersBefore.failed}`
            + `; degraded refs=${magerie.video.getLiveDegradedRefs().length}`
        return out
    } finally {
        magerie.video.destroySession(sid)
    }
}

function makeDesc(redPath: string, bluePath: string, graphRef: string): string {
    // Red [0,1) with a 1 s tail handle; blue [1,2). Window = [1.0, 1.5).
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 2,
        tracks: [{ clips: [
            { sourceRef: { path: redPath, guid: "gR" }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1,
              transitionOut: { type: "custom", durationSec: 0.5, graphRef } },
            { sourceRef: { path: bluePath, guid: "gB" }, timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
        ] }],
    })
}

describe("Custom transition graph e2e (#456): reversed-dissolve subgraph through the production chain", () => {
    test("graph output composites the window; dangling graphRef falls back to dissolve", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const clock = stageClock()
        mountTestHarness(<TransitionHarness />)
        await settle("harnessReady", () => harnessReady, { budgetMs: 10000 })
        expect(`child graph: ${getChildGraphId(TRANSITION_ID) ? "mirrored" : "MISSING"}`).toBe("child graph: mirrored")
        expect(getChildGraphPortSlots(TRANSITION_ID)?.length).toBe(4)
        clock.mark("harness")

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-transition-e2e-456")
        magerie.fs.mkdir(dir, true)
        const stamp = String(Date.now())
        const redPath = await writeSolid(magerie.fs.join(dir, `red-${stamp}.mp4`), [200, 0, 0], 2)
        const bluePath = await writeSolid(magerie.fs.join(dir, `blue-${stamp}.mp4`), [0, 0, 200], 1)
        expect(`fixtures: red=${redPath ? "ok" : "EXPORT FAILED"} blue=${bluePath ? "ok" : "EXPORT FAILED"}`).toBe("fixtures: red=ok blue=ok")
        const desc = makeDesc(redPath, bluePath, TRANSITION_ID)
        const danglingDesc = makeDesc(redPath, bluePath, "no-such-graph")
        clock.mark("fixtures")
        // Wait on the GRAPH, not on the box (#671). A preview composite gives
        // the graph 66 ms of REAL time to answer and then renders the lowered
        // pair instead - the designed degrade, plus a cooldown that stops it
        // asking again for half a second of composition time. That budget is
        // right for playback and wrong for this test: what is asserted below
        // is that the graph's output reaches the window, not how fast this
        // machine runs it. Under load the serve misses, the compositor stops
        // asking, and the pixel poll waits out its whole 10 s cap for a frame
        // that is not coming - measured at 10151 ms in a full suite against
        // 576 ms alone, failing as a bare "Expected false to be true" (#671).
        //
        // Export already runs this way (no budget, no cooldown, #455), so
        // this is the preview path held to the export contract for the
        // duration of the test. It does NOT weaken the fallback assertions
        // below: those come from an EXPLICIT serve failure (a dangling ref, a
        // provider that answers ""), which returns immediately at any budget.
        magerie.video.setLivePreviewBudgetMs(5000)
        const realComplete = magerie.video.completeLiveFrame
        stubNative(magerie.video, "completeLiveFrame", (requestId: number, outputTextureId: string) => {
            if (outputTextureId) liveAnswers.served++
            else liveAnswers.failed++
            realComplete.call(magerie.video, requestId, outputTextureId)
        })
        try {
            // Every assertion from here reports the pixels it measured. This
            // test's field failures were bare "Expected false to be true"
            // (#671) and cost a suite run each to place; red-dominance here
            // has ONE meaning - the window rendered the dissolve fallback -
            // and saying so is the difference between a diagnosis and a hunt.
            const verdict = (label: string, px: Px | null, ok: (v: Px) => boolean, orElse: string): string =>
                px === null ? `${label}: no non-black frame at all - the poll expired (${lastSample})`
                    : ok(px) ? `${label}: ok`
                    : `${label}: ${orElse} (red=${px.red} green=${px.green} blue=${px.blue})`

            // Before the window: plain red.
            const before = await sampleAt(desc, 0.5, (px) => px.red > 140 && px.blue < 60)
            clock.mark("t=0.5")
            expect(verdict("t=0.5 plain red", before, (v) => v.red > 140 && v.blue < 60, "not plain red"))
                .toBe("t=0.5 plain red: ok")

            // The warm-up pass that used to sit here is gone with #671: it
            // existed because the first graph run in a process pays one-off
            // compile/alloc costs that can exceed 66 ms, so the cold window
            // rendered the fallback. The raised budget waits for that run
            // instead of racing it, which is the same fix one layer down.

            // Early in the window (t=1.1, progress 0.2): the REVERSED graph
            // shows mostly INCOMING blue (base) with a little outgoing red on
            // top. The dissolve fallback at the same t would be red-dominant,
            // so blue > red here proves the graph was served.
            const early = await sampleAt(desc, 1.1, (px) => px.blue > px.red + 30)
            clock.mark("t=1.1")
            expect(verdict("t=1.1 graph served", early, (v) => v.blue > v.red + 30,
                "red-dominant, so the window rendered the DISSOLVE FALLBACK, not the graph"))
                .toBe("t=1.1 graph served: ok")

            // After the window: plain blue.
            const after = await sampleAt(desc, 1.8, (px) => px.blue > 140 && px.red < 60)
            clock.mark("t=1.8")
            expect(verdict("t=1.8 plain blue", after, (v) => v.blue > 140 && v.red < 60, "not plain blue"))
                .toBe("t=1.8 plain blue: ok")

            // CONTROL - dangling graphRef: the serve fails, the lowered pair
            // renders = plain dissolve. Early window is red-dominant (incoming
            // still mostly transparent on top of the opaque tail), and the mix
            // conserves brightness (no dip toward black). The settled gate
            // additionally needs SOME blue: the raw outgoing frame (blue ~0)
            // is also red-dominant, so without it the poll accepts the
            // pre-composite frame and the assertions pass vacuously.
            const fallback = await sampleAt(danglingDesc, 1.1, (px) => px.red > px.blue + 30 && px.blue > 20)
            clock.mark("dangling")
            expect(verdict("t=1.1 dangling ref falls back", fallback,
                (v) => v.red > v.blue + 30 && v.red + v.blue > 120,
                "not the brightness-conserving red-over-blue mix the lowered pair makes"))
                .toBe("t=1.1 dangling ref falls back: ok")

            // ── Replay cooldown (#456 user report: "transition plays once,
            // replays show plain crossfade"). Miss cooldowns are composition-
            // time keyed, so a BACKWARD seek must clear them (a replay is
            // explicit retry) while a FORWARD seek inside the window keeps
            // the #455 hysteresis (no re-ask). Counting provider replaces
            // the production one (single slot; the pixel assertions above
            // are done with it). Every attempt explicit-fails -> each ask
            // renders the fallback and parks the cooldown, so the attempt
            // counter maps the hysteresis exactly. ──────────────────────────
            let attempts = 0
            magerie.video.setLiveTransitionProvider?.((requestId) => {
                attempts++
                magerie.video.completeLiveFrame(requestId, "")
            })
            const sid = magerie.video.createSession(desc)
            expect(`cooldown session: ${sid ? "open" : "createSession FAILED"}`).toBe("cooldown session: open")
            clock.mark("cooldown open")
            try {
                // Let the session's OPENING composite (t=0) land first (#696).
                // getStatus().time is the player's position, which reads the
                // seek target as soon as seek() returns, so a t=0 frame still
                // in flight when settleAt(1.1) snapshots composeCount lands
                // after the seek and passes for "the composite at 1.1" before
                // 1.1 was ever rendered - the provider not yet asked, the
                // counter still 0. Caught with a compositor stderr probe: the
                // failing runs render only t=0 in this session.
                // A NEVER places itself (#696): the stage times and the
                // session's status at expiry.
                const never = (): string => {
                    const st = magerie.video.getStatus(sid)
                    return `${clock.report()} | status: ${st
                        ? `time=${st.time} playing=${st.playing} composeCount=${st.composeCount ?? "?"} texture=${st.textureId || "none"} ${st.width}x${st.height}`
                        : "no such session"}`
                }
                await settle("the cooldown session's opening composite", () => (magerie.video.getStatus(sid)?.composeCount ?? 0) >= 1,
                    { budgetMs: 10000, diagnose: never })
                // Wait for the COMPOSITE AT t, not for a fixed number of frames
                // (#696). The compositor asks the provider while it renders t
                // and the frame lands only after the answer (an explicit ""
                // returns at once), so once a composite at t has landed since
                // the seek, whether this seek asked is decided and the counter
                // is final. The old wait - any texture, then 4 frames of real
                // time - read the counter before the ask under load and failed
                // as a bare "Expected false to be true".
                const settleAt = async (t: number) => {
                    const composedBefore = magerie.video.getStatus(sid)?.composeCount ?? 0
                    magerie.video.seek(sid, t)
                    await settle(`the cooldown session's composite at t=${t}`, () => {
                        const st = magerie.video.getStatus(sid)
                        return !!st?.textureId
                            && (st.composeCount ?? 0) > composedBefore
                            && Math.abs(st.time - t) < 0.5 / EFPS
                    }, { budgetMs: 10000, diagnose: () => {
                        const st = magerie.video.getStatus(sid)
                        return { t, time: st?.time ?? null, composeCount: st?.composeCount ?? null, composedBefore, attempts }
                    } })
                }
                await settleAt(1.1)                    // in window: ask -> fail -> cooldown
                expect(`t=1.1 asked the provider: ${attempts >= 1 ? "yes" : "NO (attempts=0)"}`).toBe("t=1.1 asked the provider: yes")
                const afterFirst = attempts
                await settleAt(1.3)                    // FORWARD, inside cooldown: no re-ask
                expect(`t=1.3 forward seek re-asked: ${attempts - afterFirst}`).toBe("t=1.3 forward seek re-asked: 0")
                await settleAt(1.05)                   // BACKWARD (replay): cooldown cleared -> re-ask
                expect(`t=1.05 backward seek re-asked: ${attempts > afterFirst ? "yes" : "NO"}`).toBe("t=1.05 backward seek re-asked: yes")
            } finally {
                magerie.video.destroySession(sid)
            }
        } finally {
            // Order matters with no semicolons: a call followed by a line
            // starting with `[` parses as an index, not a new statement.
            [redPath, bluePath].forEach(p => { try { magerie.fs.delete(p) } catch { /* temp sweep */ } })
            magerie.video.setLivePreviewBudgetMs(null)
        }
    })
})
