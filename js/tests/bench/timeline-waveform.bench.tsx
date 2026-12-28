// The Video Timeline's waveform, the cost #647 was (#651: the bench had no
// timeline row, so neither the regression nor its fix could be read here).
// Three minutes of audio at an empty timeline's resting zoom (400 px/s, a
// 72,000 px clip) under a 520 px node: windowed, one build is one bar per
// 2 px of the node. A window that stops holding builds one per 2 px of the
// clip, capped at MAX_BARS, four times as many, and these rows move. The bar
// COUNT is pinned in js/tests/timeline-waveform-perf.test.tsx; this is the
// time. Synthetic peaks: a bench run is synchronous, and a decode is not.

import React from "react"
import { bench, benchSuite } from "./runner"
import { mountTestHarness, advanceFrames } from "../framework/utils"
import { WaveformBars, WAVEFORM_BINS } from "../../src/node-graph/videoWaveform"

const CLIP_W = 400 * 180
const NODE_W = 520
const PEAKS = Array.from({ length: WAVEFORM_BINS }, (_, i) => Math.abs(Math.sin(i / 7)) * 0.9)

function build(visibleLeft: number): void {
    mountTestHarness(
        <WaveformBars
            testID="wf-bench"
            peaks={PEAKS}
            startFrac={0}
            endFrac={1}
            width={CLIP_W}
            height={40}
            color="#44ff88"
            visibleLeft={visibleLeft}
            visibleRight={visibleLeft + NODE_W}
        />,
    )
    advanceFrames(2)
}

benchSuite("timeline-waveform", () => {
    bench("3min clip, one build", () => build(0))
    bench("3min clip scrolled to the middle, one build", () => build(CLIP_W / 2))
})
