// One fetch per source path; a clip pill draws its source window
// (sourceIn .. sourceIn + duration*speed) sliced from the full-source peaks.

import React, { useEffect, useReducer } from "react"
import { View } from "../components"
import { getAudioPeaks, subscribeAudioPeaks as subscribePeakReads } from "../video"

/** The API caps this at 2048. */
export const WAVEFORM_BINS = 512

/** Fetches a source's peaks (video/audioReads.ts holds them and retries a
 *  failed decode); the callback fires when THIS source's peaks land. Each
 *  wake re-reads the source, which is also what asks a failed one again. */
export function subscribeAudioPeaks(path: string, cb: () => void): () => void {
    let last = getAudioPeaks(path, WAVEFORM_BINS)
    return subscribePeakReads(() => {
        const now = getAudioPeaks(path, WAVEFORM_BINS)
        if (now !== last) { last = now; cb() }
    })
}

/** null while pending; [] means "no audio track". */
export function getCachedPeaks(path: string): number[] | null {
    return getAudioPeaks(path, WAVEFORM_BINS)
}

/** Only paths that resolved WITH audio; re-renders when a fetch resolves. */
export function useSourcePeaks(paths: string[]): Map<string, number[]> {
    const [, bump] = useReducer((x: number) => x + 1, 0)
    const key = paths.join("|")
    useEffect(() => {
        const unsubs = paths.map(p => subscribeAudioPeaks(p, bump))
        return () => { for (const u of unsubs) u() }
        // key is the stable dep; `paths`/`bump` are derived from it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key])
    const map = new Map<string, number[]>()
    for (const p of paths) {
        const pk = getCachedPeaks(p)
        if (pk && pk.length > 0) map.set(p, pk)
    }
    return map
}

/** Bar heights in [0,1] for a clip's source window [startFrac, endFrac],
 *  max-abs per bar.
 *
 *  Each bar takes the bins its own slice overlaps, from the window's exact
 *  fractional bounds. Rounding the window out to whole bins first stretched
 *  up to ~40% more source into a small window at extreme zoom: scrolling froze
 *  then jumped, and a span drawn in halves did not match it drawn whole. */
export function waveformBarHeights(peaks: number[], startFrac: number, endFrac: number, barCount: number): number[] {
    if (peaks.length === 0 || barCount <= 0) return []
    const n = peaks.length
    const s = Math.max(0, Math.min(1, startFrac))
    const e = Math.max(s, Math.min(1, endFrac))
    const from = s * n
    const span = (e - s) * n
    const bars: number[] = []
    for (let i = 0; i < barCount; i++) {
        const x0 = from + (span * i) / barCount
        const x1 = from + (span * (i + 1)) / barCount
        // Float noise must not pull in the next bin when x1 lands on a bin edge.
        const a = Math.min(n - 1, Math.floor(x0))
        const b = Math.min(n, Math.max(a + 1, Math.ceil(x1 - 1e-9)))
        let mx = 0
        for (let j = a; j < b; j++) if (peaks[j] > mx) mx = peaks[j]
        bars.push(mx)
    }
    return bars
}

const PX_PER_BAR = 2

/** Backstop after culling, for a nonsense window (a stale rect mid-resize).
 *  2000 px is past any real node width. */
const MAX_BARS = 1024

/** The on-screen slice of a clip, in CLIP-LOCAL px. An empty timeline rests
 *  at MAX_PX_PER_SEC, so a 3 minute clip is ~72,000 px wide: unwindowed,
 *  36,000 off-screen Views and about a second per render. */
export function waveformWindow(clipW: number, visibleLeft: number, visibleRight: number): { left: number; width: number; startFrac: number; endFrac: number } | null {
    if (!(clipW > 0)) return null
    const l = Math.max(0, Math.min(clipW, visibleLeft))
    const r = Math.max(l, Math.min(clipW, visibleRight))
    if (r - l < 1) return null
    return { left: l, width: r - l, startFrac: l / clipW, endFrac: r / clipW }
}

// Builds only the visible span. `visibleLeft`/`visibleRight` are clip-local
// px, as the filmstrip takes them; omitted, the whole clip is drawn.
export function WaveformBars({ peaks, startFrac, endFrac, width, height, color, testID, visibleLeft, visibleRight }: {
    peaks: number[]; startFrac: number; endFrac: number; width: number; height: number; color: string; testID: string
    visibleLeft?: number; visibleRight?: number
}) {
    const win = waveformWindow(width, visibleLeft ?? 0, visibleRight ?? width)
    if (!win) return null
    // The clip's source window maps linearly across its width, so the visible
    // fraction of the WIDTH is the visible fraction of the source window.
    const span = endFrac - startFrac
    const vStart = startFrac + span * win.startFrac
    const vEnd = startFrac + span * win.endFrac
    const barCount = Math.max(1, Math.min(MAX_BARS, Math.floor(win.width / PX_PER_BAR)))
    const bars = waveformBarHeights(peaks, vStart, vEnd, barCount)
    if (bars.length === 0) return null
    return (
        <View testID={testID} style={{ position: "absolute", left: win.left, top: 0, width: win.width, bottom: 0, flexDirection: "row", alignItems: "center", overflow: "hidden", pointerEvents: "none" }}>
            {bars.map((hgt, i) => (
                <View key={i} style={{ flex: 1, marginHorizontal: 0.5, height: Math.max(1, hgt * height * 0.8), borderRadius: 1, backgroundColor: color }} />
            ))}
        </View>
    )
}
