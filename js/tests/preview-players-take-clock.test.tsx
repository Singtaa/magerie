// The two node-local players under a recorded take: the Image node history
// popover's Play, and the Flipbook preview.
//
// Both used to COUNT TIMER FIRES: one step per setInterval fire. Native
// `magerie.advanceTime` ticks the same timer queue the real frame loop does,
// so inside a take the fire count is part virtual clock and part "how fast did
// this machine render" - #674's species. Measured in a `timelapse` take: the
// history replay stepped every 2 frames (33ms of take time) where PLAY_FPS 10
// says every 6, so seven strokes replayed in a quarter of a second.
//
// Both now step on ELAPSED time read from a clock the host can supply - the
// same `previewClock` seam #670 gave the Frame States preview - and the timer
// only samples. These pin, for each player:
//   - driven, the frame shown is a closed-form function of the supplied clock;
//   - two runs whose frames cost different REAL time show the same frames.
//
// Confirmed RED on the fire counters (git stash the two components): the
// closed-form assertions fail from the first frame past a step boundary.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, click, getText, wallSleep } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import { HistoryPopover } from "../src/node-graph/HistoryPopover"
import type { Graph } from "../src/graph-model"

const FPS = 60
const FRAME_MS = 1000 / FPS

/** An arbitrary epoch, so a stray Date.now() cannot pass by coincidence. */
const EPOCH = 7_000_000

/** Take time `f` frames after Play. Half a frame off the grid on purpose:
 *  both players' step boundaries (100ms, 166.7ms) otherwise land exactly on
 *  a frame, where float rounding decides which side the sample falls. */
const at = (f: number) => (f + 0.5) * FRAME_MS

/**
 * The recorder's per-frame rhythm, in miniature: set the take clock, flush,
 * advance the virtual clock by exactly one frame, flush, burn `settleMs` of
 * REAL time, sample.
 */
async function recordFrames<T>(opts: {
    frames: number
    settleMs: number
    setClock: (ms: number) => void
    sample: () => T
}): Promise<T[]> {
    const out: T[] = []
    for (let f = 1; f <= opts.frames; f++) {
        opts.setClock(EPOCH + at(f))
        flushAll()
        magerie.advanceTime(FRAME_MS)
        flushAll()
        if (opts.settleMs > 0) await wallSleep(opts.settleMs)
        out.push(opts.sample())
    }
    return out
}

// History popover

const HISTORY = 7
/** Matches HistoryPopover's PLAY_FPS. */
const PLAY_FPS = 10

function PopoverHost({ clock, onPreview }: { clock: () => number; onPreview: (c: number | null) => void }) {
    const [cursor, setCursor] = useState(HISTORY)
    return (
        <View testID="root" style={{ width: 600, height: 100 }}>
            <HistoryPopover
                imageNodeId="img1"
                historySize={HISTORY}
                localCursor={cursor}
                onLocalCursorChange={setCursor}
                onPreviewCursor={onPreview}
                previewTextureId={null}
                clock={clock}
            />
        </View>
    )
}

async function playHistory(settleMs: number): Promise<Array<number | null>> {
    let clockMs = EPOCH
    let previewed = null as number | null
    mountTestHarness(<PopoverHost clock={() => clockMs} onPreview={c => { previewed = c }} />)
    flushAll()
    click("history-play")
    flushAll()
    // Liveness: Play from the end restarts as a preview at 0.
    expect(previewed).toBe(0)
    return recordFrames({
        frames: 54,
        settleMs,
        setClock: ms => { clockMs = ms },
        sample: () => previewed,
    })
}

/** What PLAY_FPS says the preview is at `f` frames after Play: one step per
 *  100ms, and past the last step the preview ends (null). */
function expectedHistory(frames: number): Array<number | null> {
    const out: Array<number | null> = []
    for (let f = 1; f <= frames; f++) {
        const step = Math.floor(at(f) * PLAY_FPS / 1000)
        out.push(step > HISTORY ? null : step)
    }
    return out
}

describe("history popover Play on a supplied clock", () => {
    test("the previewed step is a closed-form function of the clock", async () => {
        const got = await playHistory(0)
        expect(JSON.stringify(got)).toBe(JSON.stringify(expectedHistory(got.length)))
    })

    test("two runs whose frames cost different real time preview the same steps", async () => {
        const fast = await playHistory(0)
        const slow = await playHistory(30)
        expect(JSON.stringify(slow)).toBe(JSON.stringify(fast))
    })
})

// Flipbook

const FLIP_FPS = 6
const FLIP_FRAMES = 3

function flipbookGraph(): Graph {
    const base = createGraphNode({ type: "flipbook", id: "fb1", x: 200, y: 120 })
    return {
        nodes: [{
            ...base,
            params: {
                ...(base.params as Record<string, unknown>),
                fps: FLIP_FPS,
                loop: true,
                frames: [{ id: "f1", hold: 1 }, { id: "f2", hold: 1 }, { id: "f3", hold: 1 }],
                activeFrame: FLIP_FRAMES - 1,
            },
        }],
        connections: [],
    }
}

async function playFlipbook(settleMs: number): Promise<string[]> {
    let clockMs = EPOCH
    mountTestHarness(<NodeGraphTestWrapper initialGraph={flipbookGraph()} previewClock={() => clockMs} />)
    flushAll()
    // Liveness: at rest the counter shows the ACTIVE frame, the last one.
    expect(getText("flipbook-counter-fb1")).toBe(`${FLIP_FRAMES}/${FLIP_FRAMES}`)
    click("flipbook-play-fb1")
    flushAll()
    expect(getText("flipbook-counter-fb1")).toBe(`1/${FLIP_FRAMES}`)
    return recordFrames({
        frames: 75,
        settleMs,
        setClock: ms => { clockMs = ms },
        sample: () => getText("flipbook-counter-fb1") ?? "",
    })
}

/** One frame per 1/FLIP_FPS s, looping. */
function expectedFlipbook(frames: number): string[] {
    const out: string[] = []
    for (let f = 1; f <= frames; f++) {
        const step = Math.floor(at(f) * FLIP_FPS / 1000)
        out.push(`${(step % FLIP_FRAMES) + 1}/${FLIP_FRAMES}`)
    }
    return out
}

describe("flipbook preview on a supplied clock", () => {
    test("the shown frame is a closed-form function of the clock", async () => {
        const got = await playFlipbook(0)
        expect(JSON.stringify(got)).toBe(JSON.stringify(expectedFlipbook(got.length)))
    })

    test("two runs whose frames cost different real time show the same frames", async () => {
        const fast = await playFlipbook(0)
        const slow = await playFlipbook(30)
        expect(JSON.stringify(slow)).toBe(JSON.stringify(fast))
    })
})
