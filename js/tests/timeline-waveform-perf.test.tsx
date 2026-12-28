// #647: a long audio clip on a Video Timeline made the board unusable.
//
// Reported with a real file: "as soon as I dragged my audio on the Timeline,
// everything became extremely laggy. I'm using ~/Downloads/Oakhaven.mp3".
//
// Two causes, both fixed, and either alone would have been enough to feel it:
//
//   1. An EMPTY timeline rests at MAX_PX_PER_SEC, because the fit divides by
//      `max(compDuration, 1)`. Three minutes of audio landing into that is
//      ~72,000 px of clip.
//   2. `WaveformBars` built one View per 2 px of CLIP width with no horizontal
//      culling - 36,000 Views, essentially all of them off-screen.
//
// The fix is a window (the filmstrip beside it has taken one since it was
// written) plus a fit on the empty -> non-empty transition. This file measures
// both on three minutes of audio it writes itself (#944), and pins the bar
// count - which is the thing that actually has to stay bounded, and unlike a
// duration is the same number on every machine.

import React from "react"
import { test, expect, skip, mountTestHarness, getRect, advanceFrames, elementExists, settle, wallSleep, getText, missing } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { getElement, click, describe } from "./framework"
import { nativePeaks, writeTestWav } from "./test-helpers"
import { Text, Pressable } from "../src/components"
import { useEmptyTimelineFit, saveTimelineViewState, markTimelineViewZoomed } from "../src/node-graph/video/timelineView"


import { WaveformBars, waveformBarHeights, waveformWindow, WAVEFORM_BINS } from "../src/node-graph/videoWaveform"
import { _resetAudioPeaksCacheForTests, _seedAudioPeaksForTests } from "../src/video/testing"
import type { Graph, GraphNode } from "../src/node-graph/types"

const DUR = 180            // three minutes, the length in the report
const NODE_W = 520

/** Decoded peaks of three minutes of speech-like audio this run writes (#944):
 *  half-second phrases at varying level, a quarter second between them. Null
 *  only without a video binding. Never a person's own file: a path outside the
 *  run's temp dir can wait on a TCC prompt and differs by machine. */
async function fixturePeaks(): Promise<number[] | null> {
    if (!magerie.video?.audioPeaks) return null
    const wav = writeTestWav(`${magerie.fs.tempDir}/timeline-waveform-perf-3min.wav`, DUR, {
        rate: 8000,
        amplitudeAt: t => (t % 0.75 < 0.5 ? 0.35 + 0.6 * Math.abs(Math.sin(t * 1.3)) : 0),
    })
    const peaks = await nativePeaks(wav, WAVEFORM_BINS)
    if (!peaks || peaks.length === 0) throw new Error(`the peaks of ${wav} came back ${JSON.stringify(peaks)}`)
    return peaks
}

/** Stand-in without a video binding. Same bin count the decoder returns. */
function syntheticPeaks(): number[] {
    return Array.from({ length: WAVEFORM_BINS }, (_, i) => Math.abs(Math.sin(i / 7)) * 0.9)
}

/** Width of whatever single clip pill is on the timeline, 0 if none. */
function clipPillWidth(): number {
    for (let i = 0; i < 40; i++) {
        const id = `timeline-clip-c${i}`
        if (elementExists(id)) return getRect(id).width
    }
    for (const id of ["timeline-clip-long", "timeline-clip-clip1"]) {
        if (elementExists(id)) return getRect(id).width
    }
    return 0
}

function timelineWith(clipDur: number, pxPerSecHint?: number): GraphNode {
    void pxPerSecHint
    return {
        id: "vt1", type: "videoTimeline", x: 40, y: 40, width: NODE_W, height: 200, label: "Timeline",
        inputs: [1, 2].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
        outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
        params: {
            tracks: [
                { clips: [{ id: "long", sourceGuid: "gA", timelineStart: 0, duration: clipDur, sourceIn: 0, speed: 1, kind: "audio" }] },
                { clips: [] },
            ],
            width: 1280, height: 720, fps: 30,
        },
    } as unknown as GraphNode
}

/** An audio source and an EMPTY timeline - the board as it was before the
 *  drag that made things laggy. */
function emptyBoard(): Graph {
    return {
        nodes: [
            {
                id: "as1", type: "audioSource", x: 40, y: 320, width: 200, height: 120, label: "Oakhaven",
                inputs: [], outputs: [{ id: "as1-out-video", name: "Audio", type: "video" as const }],
                params: { assetRef: "assets/a1", sourceGuid: "gA", duration: DUR, codec: "mp3" },
            },
            {
                id: "vt1", type: "videoTimeline", x: 320, y: 40, width: NODE_W, height: 200, label: "Timeline",
                inputs: [1, 2].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
                params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
            },
        ],
        connections: [],
    } as unknown as Graph
}
describe("#647: a long audio clip must not build a View per 2px of it", () => {
    test("THE BAR COUNT: windowed is bounded by the node, unwindowed by the clip", () => {
        // The measurement that matters and the one that is machine-independent.
        // 72,000 px is what a 3 minute clip becomes at the resting zoom of an
        // empty timeline (400 px/s x 180 s).
        const CLIP_W = 72000
        const VISIBLE = NODE_W

        // BEFORE: one bar per 2 px of the whole clip.
        const before = waveformBarHeights(syntheticPeaks(), 0, 1, Math.floor(CLIP_W / 2))
        expect(before.length).toBe(36000)

        // AFTER: the window is the node, so the count is the node's width.
        const win = waveformWindow(CLIP_W, 0, VISIBLE)
        expect(win !== null).toBe(true)
        if (!win) return
        const after = waveformBarHeights(syntheticPeaks(), 0, 1, Math.floor(win.width / 2))
        expect(after.length).toBe(Math.floor(VISIBLE / 2))
        // Two orders of magnitude, which is the difference between ~1 s per
        // render and not noticing.
        expect(before.length / after.length > 100).toBe(true)
    })

    test("the window tracks the SCROLL, so panning does not re-expand it", () => {
        // A window pinned to the clip's left edge would bound the count and
        // show the wrong bars the moment you scrolled.
        const CLIP_W = 72000
        const mid = waveformWindow(CLIP_W, 30000, 30000 + NODE_W)
        expect(mid !== null).toBe(true)
        if (!mid) return
        expect(mid.left).toBe(30000)
        expect(Math.round(mid.width)).toBe(NODE_W)
        expect(mid.startFrac > 0.41 && mid.startFrac < 0.42).toBe(true)
        // Fully off-screen to the left: nothing to draw.
        expect(waveformWindow(CLIP_W, -5000, -10)).toBe(null)
    })

    test("a clip that FITS is unchanged: the window is the whole clip", () => {
        // The fix must not alter the common case.
        const win = waveformWindow(400, 0, 400)
        expect(win?.left).toBe(0)
        expect(win?.width).toBe(400)
        expect(win?.startFrac).toBe(0)
        expect(win?.endFrac).toBe(1)
    })
})

describe("#647: the first clip on an empty timeline fits the view", () => {


    test("DROPPING 3 minutes of audio on an empty timeline lands it VISIBLE, not 72,000 px wide", async () => {
        // The actual gesture from the report: alt-drag the audio onto an empty
        // timeline. That is the empty -> non-empty transition, and it is the
        // only moment the view refits.
        _resetAudioPeaksCacheForTests()
        const peaks = (await fixturePeaks()) ?? syntheticPeaks()
        _seedAudioPeaksForTests("/tmp/oakhaven-stand-in.mp3", WAVEFORM_BINS, peaks)

        mountTestHarness(<NodeGraphWithProviders initialGraph={emptyBoard()} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 20000 })
        const src = getRect("node-as1"), vt = getRect("node-vt1")
        const tx = vt.x + vt.width * 0.3, ty = vt.y + vt.height * 0.62
        const tDrop = Date.now()
        for (const step of [
            { t: "down" as const, x: src.x + src.width / 2, y: src.y + src.height / 2 },
            { t: "move" as const, x: (src.x + tx) / 2, y: (src.y + ty) / 2 },
            { t: "move" as const, x: tx, y: ty },
            { t: "up" as const, x: tx, y: ty },
        ]) {
            magerie.injectPointerEvent(step.t, step.x, step.y, { modifiers: magerie.Modifier.Alt })
            advanceFrames(2)
        }
        await settle("getText('timeline-debug-clipcount-vt1') === '1'", () =>
            getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 4000 })

        // THE MEASUREMENT, read straight off the timeline's own zoom rather
        // than off a rect: px/s times duration IS the clip's drawn width, and
        // it is the same number on every machine.
        const settled = Date.now() - tDrop
        const pxPerSec = Number(getText("timeline-debug-pxpersec-vt1") || "0")
        void settled
        const clipW = pxPerSec * DUR
        const barsBefore = Math.floor((400 * DUR) / 2)          // the resting zoom, unwindowed
        const barsAfter = Math.floor(Math.min(clipW, vt.width) / 2)
        console.log(`[#647] DROP: ${pxPerSec} px/s, clip ${Math.round(clipW)} px, ~${barsAfter} bars, ${settled} ms to settle (baseline 400 px/s, 72000 px, ${barsBefore} bars)`)

        // It refit: nowhere near the MAX_PX_PER_SEC an empty timeline rests at.
        expect(pxPerSec < 20).toBe(true)
        // And the drawn clip is the same order as the node, not 138x it.
        expect(clipW < vt.width * 3).toBe(true)
    })

    test("a zoom the user chose on a NON-empty timeline is not stolen", async () => {
        // The fit fires on the empty -> non-empty transition only. Mounting
        // with a clip already present is not that transition, so nothing
        // refits out from under a view that was already meaningful.
        mountTestHarness(<NodeGraphWithProviders
            initialGraph={{ nodes: [timelineWith(8)], connections: [] } as unknown as Graph} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 20000 })
        await settle("elementExists('timeline-clip-long')", () => elementExists("timeline-clip-long"), { budgetMs: 4000 })
        const first = getRect("timeline-clip-long").width
        advanceFrames(6)
        expect(getRect("timeline-clip-long").width).toBe(first)
    })
})

/** Views built under the element carrying `testID` right now, off the native
 *  tree; -1 when it is not mounted. */
function builtChildren(testID: string): number {
    type Snap = { testId: string | null; children?: Snap[] }
    const find = (n: Snap): Snap | null => {
        if (n.testId === testID) return n
        for (const c of n.children ?? []) {
            const hit = find(c)
            if (hit) return hit
        }
        return null
    }
    const root = magerie.snapshotElementTree() as Snap | null
    const node = root ? find(root) : null
    return node ? (node.children ?? []).length : -1
}

describe("#647: the measured cost, on three minutes of decoded audio", () => {
    test("Views built per mount, unwindowed vs windowed, 3 minutes of audio", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        _resetAudioPeaksCacheForTests()
        const decoded = await fixturePeaks()
        const peaks = decoded ?? syntheticPeaks()
        const source = decoded ? "a written 3 min WAV (decoded peaks)" : "synthetic peaks (no video binding)"

        const CLIP_W = 400 * DUR          // what a 3 min clip becomes at the resting zoom
        const VISIBLE = NODE_W

        /** Time ONE build + paint of the waveform layer.
         *
         *  The build is the cost, not the steady state: an unchanged tree
         *  re-renders for free, while every edit that touches the timeline -
         *  a pan, a trim, a param write, a clip drag - rebuilds this. Mounting
         *  is the honest stand-in for that, and it is what the user pays on
         *  each of those. Each call gets a FRESH harness so neither side
         *  inherits the other's tree. */
        const timeBars = (windowed: boolean): { ms: number; views: number } => {
            const t0 = Date.now()
            mountTestHarness(
                <WaveformBars
                    testID="wf-bench"
                    peaks={peaks}
                    startFrac={0}
                    endFrac={1}
                    width={CLIP_W}
                    height={40}
                    color="#4f8"
                    visibleLeft={windowed ? 0 : undefined}
                    visibleRight={windowed ? VISIBLE : undefined}
                />
            )
            advanceFrames(2)
            const ms = Date.now() - t0
            return { ms, views: builtChildren("wf-bench") }
        }

        // One mount each. The time is LOGGED for a reader comparing runs; the
        // assertions are on the Views each mount built, which are the same
        // number on every machine under any load (#691). The time comparison
        // this replaced read the same thing through a shared machine's noise.
        const unwindowed = timeBars(false)
        const windowed = timeBars(true)
        console.log(`[#647] ${source}: clip ${CLIP_W} px -> unwindowed ${unwindowed.ms} ms/build (${unwindowed.views} Views), windowed ${windowed.ms} ms/build (${windowed.views} Views)`)

        // The windowed mount builds one bar per 2 px of the NODE, not of the
        // clip: the whole of #647, on the real component rather than on the
        // pure helpers the bar-count describe above pins.
        expect(windowed.views).toBe(Math.floor(VISIBLE / 2))
        // Liveness: the unwindowed mount really did build more, so the count
        // above is measuring the window and not a component that builds
        // nothing much either way. It is not 36,000: MAX_BARS caps a clip at
        // 1024 bars as a backstop, which is still four times the window.
        expect(unwindowed.views > windowed.views * 3).toBe(true)
    })
})

describe("#647: the fit must not throw away a zoom the user chose", () => {
    // "Always fit on the first clip" was too blunt. A zoom made ON the empty
    // timeline is intent, and an undo of a delete-all must come back to the
    // zoom in force before the delete.
    //
    // The transition is the thing under test, so these drive it inside ONE
    // mount. Mounting an empty timeline and then mounting a full one is two
    // mounts and no transition - which is how the first version of this passed
    // while testing nothing.
    const px = (): number => Number(getText("timeline-debug-pxpersec-vt1") || "0")

    test("a zoom the user set ON the empty timeline survives the first clip", async () => {
        const scope = 880002
        // The same store a wheel-zoom writes to, so this IS the user's zoom.
        saveTimelineViewState(scope, "vt1", 40, 0)
        markTimelineViewZoomed(scope, "vt1")     // the user zoomed it, earlier
        magerie.setWindowSize(1400, 1000)
        mountTestHarness(<NodeGraphWithProviders viewStateScope={scope} initialGraph={emptyBoard()} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 20000 })
        expect(px()).toBe(40)

        const src = getRect("node-as1"), vt = getRect("node-vt1")
        const tx = vt.x + vt.width * 0.3, ty = vt.y + vt.height * 0.62
        for (const st of [
            { t: "down" as const, x: src.x + src.width / 2, y: src.y + src.height / 2 },
            { t: "move" as const, x: (src.x + tx) / 2, y: (src.y + ty) / 2 },
            { t: "move" as const, x: tx, y: ty },
            { t: "up" as const, x: tx, y: ty },
        ]) { magerie.injectPointerEvent(st.t, st.x, st.y, { modifiers: magerie.Modifier.Alt }); advanceFrames(2) }
        await settle("getText('timeline-debug-clipcount-vt1') === '1'", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 4000 })

        // The clip landed at the zoom the user chose, not at a fit.
        expect(px()).toBe(40)
    })

    test("a saved timeline that opens WITH clips never fits", async () => {
        // It makes no empty -> non-empty transition, so nothing fires.
        const scope = 880003
        saveTimelineViewState(scope, "vt1", 25, 3)
        magerie.setWindowSize(1200, 900)
        const node = {
            id: "vt1", type: "videoTimeline", x: 40, y: 40, width: NODE_W, height: 200, label: "Timeline",
            inputs: [1, 2].map(i => ({ id: `vt1-in-video-${i}`, name: `V${i}`, type: "video" as const })),
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
            params: { tracks: [{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: DUR,
                sourceIn: 0, speed: 1, kind: "audio" }] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
        } as unknown as GraphNode
        mountTestHarness(<NodeGraphWithProviders viewStateScope={scope}
            initialGraph={{ nodes: [node], connections: [] } as unknown as Graph} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 20000 })
        await settle("getText('timeline-debug-clipcount-vt1') === '1'", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 4000 })
        expect(px()).toBe(25)
    })
})

describe("#647: the empty-timeline fit rule, directly", () => {
    // The transition rule on its own, so delete-all and undo can be driven
    // without a whole board: a probe that feeds the hook a duration and
    // reports what it did to the view.
    let probeId = 0
    function Probe({ steps }: { steps: number[] }) {
        const [i, setI] = React.useState(0)
        const [view, setView] = React.useState({ p: 400, o: 0 })
        useEmptyTimelineFit({
            compDuration: steps[Math.min(i, steps.length - 1)],
            pxPerSec: view.p, offsetSec: view.o,
            scope: undefined, nodeId: `probe-${probeId}`,
            fit: () => setView({ p: 7, o: 0 }),             // a "fit" is a distinctive number
            setView: (p, o) => setView({ p, o }),
        })
        return (
            <>
                <Text testID="probe-px">{String(view.p)}</Text>
                <Pressable testID="probe-next" onPress={() => setI(n => n + 1)}><Text>next</Text></Pressable>
                <Pressable testID="probe-zoom" onPress={() => setView({ p: 33, o: 0 })}><Text>zoom</Text></Pressable>
            </>
        )
    }
    const shown = (): number => Number(getText("probe-px") || "0")

    test("empty -> clips with nothing chosen: FIT", () => {
        mountTestHarness(<Probe steps={[0, 12]} />)
        advanceFrames(2)
        expect(shown()).toBe(400)
        click("probe-next"); advanceFrames(3)
        expect(shown()).toBe(7)
    })

    test("zoomed while empty, then clips: the zoom SURVIVES", () => {
        mountTestHarness(<Probe steps={[0, 12]} />)
        advanceFrames(2)
        click("probe-zoom"); advanceFrames(3)
        expect(shown()).toBe(33)
        click("probe-next"); advanceFrames(3)
        expect(shown()).toBe(33)      // not 7
    })

    test("delete-all then UNDO: the zoom from before the delete comes back", () => {
        // clips -> empty -> clips. The zoom in force before the delete is 33,
        // and the undo must return to it rather than fitting.
        mountTestHarness(<Probe steps={[12, 0, 12]} />)
        advanceFrames(2)
        click("probe-zoom"); advanceFrames(3)
        expect(shown()).toBe(33)
        click("probe-next"); advanceFrames(3)      // delete all
        expect(shown()).toBe(33)                   // nothing happens on going empty
        click("probe-next"); advanceFrames(3)      // undo
        expect(shown()).toBe(33)                   // restored, NOT 7
    })

    test("a zoom chosen while empty outranks the remembered one", () => {
        // clips@33 -> empty -> user zooms to 33->? -> clips. The fresh choice
        // wins, which is why touching clears what was remembered.
        mountTestHarness(<Probe steps={[12, 0, 12]} />)
        advanceFrames(2)
        click("probe-next"); advanceFrames(3)      // go empty (remembers 400)
        click("probe-zoom"); advanceFrames(3)      // user zooms while empty
        expect(shown()).toBe(33)
        click("probe-next"); advanceFrames(3)      // clips come back
        expect(shown()).toBe(33)
    })
})
