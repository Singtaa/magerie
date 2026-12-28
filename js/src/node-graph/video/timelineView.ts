// Video Timeline view state (zoom and scroll), when it changes on its own,
// and the pure geometry derived from it: ruler ticks, the drop-preview
// resolver, driven channel values at the playhead.

import { useEffect, useMemo, useRef } from "react"
import type { MutableRefObject } from "react"
import { computeTimelineLaneLayout } from "../videoNodeShared"
import type { TimelineDropResolver } from "../videoNodeShared"
import { snapTime, collectSnapCandidates, SIGNAL_CHANNELS_STATE_KEY, hasPendingAudioEnvelopes } from "../../video"
import type { TimelineTrack } from "../../video"
import { sampleChannelInSpan } from "../../signal"
import type { SignalChannel } from "../../signal"

// View-state survival: entering/exiting a subgraph REMOUNTS the board, and
// zoom/offset are component state (not params: no undo churn), so they live in
// a process-lifetime map keyed by (scope, node id). Production passes NO
// scope: App's documentKey bumps on every enter/exit (a remount generation,
// not a document identity), and node ids are per-document GUIDs. Tests pass a
// per-mount scope, since fixtures reuse literal ids ("vt1").
interface TimelineViewState {
    pxPerSec: number
    offsetSec: number
    /** The user zoomed or panned. Persisted so a zoom restored at mount still
     *  counts as chosen and the empty -> non-empty fit leaves it. */
    userZoomed?: boolean
}
const sTimelineViewState = new Map<string, TimelineViewState>()

export function loadTimelineViewState(scope: number | undefined, nodeId: string): TimelineViewState | undefined {
    return sTimelineViewState.get(`${scope ?? "app"}/${nodeId}`)
}

export function saveTimelineViewState(scope: number | undefined, nodeId: string, pxPerSec: number, offsetSec: number): void {
    const key = `${scope ?? "app"}/${nodeId}`
    // Preserve userZoomed: this runs on every view change, including the fit's
    // own, and must not be what clears the user's mark.
    sTimelineViewState.set(key, { pxPerSec, offsetSec, userZoomed: sTimelineViewState.get(key)?.userZoomed })
}

export function markTimelineViewZoomed(scope: number | undefined, nodeId: string): void {
    const key = `${scope ?? "app"}/${nodeId}`
    const cur = sTimelineViewState.get(key)
    if (cur) sTimelineViewState.set(key, { ...cur, userZoomed: true })
}

/** Publishes this timeline's live drop geometry to the drag-preview overlay.
 *  The node stays frozen mid-drag (a drag doesn't re-render the board), so the
 *  resolver reads the LIVE view refs, not render-time values. */
export function useTimelineDropPreview(d: {
    registryRef?: MutableRefObject<Map<string, TimelineDropResolver>>
    nodeId: string
    nodeX: number
    nodeY: number
    width: number
    height: number
    gutter: number
    rulerHeight: number
    laneHeight: number
    tracksRef: MutableRefObject<TimelineTrack[]>
    offsetSecRef: MutableRefObject<number>
    pxPerSecRef: MutableRefObject<number>
    snapRef: MutableRefObject<boolean>
    playheadRef: MutableRefObject<number>
}): void {
    useEffect(() => {
        const registry = d.registryRef?.current
        if (!registry) return
        const resolver: TimelineDropResolver = (worldX, worldY, clipDurSec) => {
            const tks = d.tracksRef.current
            const localX = worldX - d.nodeX - d.gutter
            const localY = worldY - d.nodeY - d.rulerHeight
            const lay = computeTimelineLaneLayout(tks, d.laneHeight)
            if (localY < 0 || localY > lay.lanesHeight) return null   // not over the lanes
            const trackIndex = lay.trackAtY(localY)
            let ts = Math.max(0, d.offsetSecRef.current + localX / d.pxPerSecRef.current)
            if (d.snapRef.current) {
                ts = snapTime(ts, collectSnapCandidates(tks, { extra: [d.playheadRef.current] }), 8 / d.pxPerSecRef.current)
            }
            const laneTop = lay.laneTopForTrack(trackIndex)
            // Clip the ghost to the lanes viewport (a clip-wide ghost at high zoom
            // runs past the node's edge). Visual only: commit uses timeSec.
            const laneLeft = d.nodeX + d.gutter
            const laneRight = d.nodeX + d.width
            const rawLeft = laneLeft + (ts - d.offsetSecRef.current) * d.pxPerSecRef.current
            const rawWidth = Math.max(2, clipDurSec * d.pxPerSecRef.current)
            const gLeft = Math.max(laneLeft, Math.min(rawLeft, laneRight - 2))
            const gRight = Math.max(gLeft + 2, Math.min(rawLeft + rawWidth, laneRight))
            return {
                trackIndex, timeSec: ts,
                ghost: {
                    left: gLeft,
                    top: d.nodeY + d.rulerHeight + laneTop + 3,
                    width: gRight - gLeft,
                    height: d.laneHeight - 6,
                },
                body: { left: d.nodeX, top: d.nodeY, width: d.width, height: d.height },
            }
        }
        registry.set(d.nodeId, resolver)
        return () => { registry.delete(d.nodeId) }
    // Every field is a ref or a primitive, so this list is stable across
    // renders; the resolver reads `.current` at call time, which is the point.
    }, [d.registryRef, d.nodeId, d.nodeX, d.nodeY, d.width, d.height, d.gutter, d.rulerHeight,
        d.laneHeight, d.tracksRef, d.offsetSecRef, d.pxPerSecRef, d.snapRef, d.playheadRef])
}

/** What each signal channel reads AT THE PLAYHEAD, from the merged channels
 *  the executor publishes (downsampled) through instance state, so a driven
 *  Inspector row shows what the field does, not the static number it ignores. */
export function useDrivenChannelValues(
    getNodeInstanceState: (<T = unknown>(nodeId: string, key: string) => T | undefined) | undefined,
    nodeId: string,
    playheadSec: number,
    paramsDep: unknown,
): {
    /** Channel name -> its value at the playhead. */
    values: Map<string, number>
    /** A decode is in flight, so an absent channel may just not have arrived. */
    decodePending: boolean
    /** The channel a clip actually PUBLISHES, from the executor's output, not
     *  the subgraph's port label: a clip whose source has no audio carries a
     *  subgraph that names a channel and emits nothing. */
    publishedChannelOf: (clipId: string, names: Map<string, string> | undefined) => string | undefined
} {
    const values = useMemo(() => {
        const published = getNodeInstanceState?.<Record<string, SignalChannel>>(nodeId, SIGNAL_CHANNELS_STATE_KEY)
        const out = new Map<string, number>()
        for (const [name, ch] of Object.entries(published ?? {})) out.set(name, sampleChannelInSpan(ch, playheadSec))
        return out
        // playheadSec is the live dep: the readout's job is to track the
        // transport. paramsDep covers an edit that re-runs the executor.
    }, [getNodeInstanceState, nodeId, playheadSec, paramsDep])
    return {
        values,
        decodePending: hasPendingAudioEnvelopes(),
        publishedChannelOf: (clipId, names) => {
            const name = names?.get(clipId)
            return name !== undefined && values.has(name) ? name : undefined
        },
    }
}

/** What an empty timeline does when a clip lands. An untouched one fits:
 *  with no duration it rests at MAX_PX_PER_SEC, where three minutes of audio
 *  is ~72,000 px. But a zoom set ON the empty timeline is intent, and a
 *  delete-all then undo must return to the zoom before the delete. So going
 *  empty remembers the zoom; a landing clip keeps a zoom set while empty, else
 *  restores the remembered one, else fits. View state only, never a document
 *  field: a document opened with clips never makes the transition. */
export function useEmptyTimelineFit(d: {
    compDuration: number
    pxPerSec: number
    offsetSec: number
    /** View-state identity, so "the user zoomed this" survives a remount. */
    scope: number | undefined
    nodeId: string
    fit: () => void
    setView: (pxPerSec: number, offsetSec: number) => void
}): void {
    const fitRef = useRef(d.fit); fitRef.current = d.fit
    const setViewRef = useRef(d.setView); setViewRef.current = d.setView
    const viewRef = useRef({ p: d.pxPerSec, o: d.offsetSec })
    const wasEmptyRef = useRef(d.compDuration <= 0)
    /** The zoom in force when the timeline last went empty. */
    const beforeEmptyRef = useRef<{ p: number; o: number } | null>(null)
    /** The user zoomed or panned this timeline themselves, which outranks both.
     *  Seeded from the view state: a zoom restored at mount was still chosen by
     *  the user, and there is no change event to observe for it. */
    const touchedRef = useRef(loadTimelineViewState(d.scope, d.nodeId)?.userZoomed === true)
    const idRef = useRef({ scope: d.scope, nodeId: d.nodeId })
    idRef.current = { scope: d.scope, nodeId: d.nodeId }

    // Notice a view change made WHILE EMPTY. Nothing else moves the view then,
    // so a change there is the user's hand.
    const { pxPerSec, offsetSec } = d
    useEffect(() => {
        const moved = pxPerSec !== viewRef.current.p || offsetSec !== viewRef.current.o
        viewRef.current = { p: pxPerSec, o: offsetSec }
        if (moved && wasEmptyRef.current) {
            touchedRef.current = true
            markTimelineViewZoomed(idRef.current.scope, idRef.current.nodeId)
            // A fresh choice supersedes whatever was remembered.
            beforeEmptyRef.current = null
        }
    }, [pxPerSec, offsetSec])

    const { compDuration } = d
    useEffect(() => {
        const isEmpty = compDuration <= 0
        if (!wasEmptyRef.current && isEmpty) {
            // Going empty: this is the zoom an undo should come back to.
            beforeEmptyRef.current = { ...viewRef.current }
        } else if (wasEmptyRef.current && !isEmpty) {
            if (touchedRef.current) {
                // The user set this zoom on the empty timeline. Leave it.
            } else if (beforeEmptyRef.current) {
                setViewRef.current(beforeEmptyRef.current.p, beforeEmptyRef.current.o)
            } else {
                fitRef.current()
            }
        }
        wasEmptyRef.current = isEmpty
    }, [compDuration])
}

/** Frame one clip: zoom so it (plus 10% side padding) spans the content width,
 *  clamped to the zoom range, with the clip CENTERED in the visible span so a
 *  clamp still lands it mid-view rather than against an edge. */
export function frameClipView(
    clip: { timelineStart: number; duration: number },
    contentWidth: number,
    minPxPerSec: number,
    maxPxPerSec: number,
    setPxPerSec: (v: number) => void,
    setOffsetSec: (v: number) => void,
): void {
    const pad = Math.max(clip.duration * 0.1, 0.05)
    const span = Math.max(clip.duration + pad * 2, 0.01)
    const next = Math.max(minPxPerSec, Math.min(maxPxPerSec, contentWidth / span))
    setPxPerSec(next)
    setOffsetSec(Math.max(0, clip.timelineStart + clip.duration / 2 - contentWidth / next / 2))
}

/** The zoom-out floor: `floor` px per second, or lower when that is what it
 *  takes for the whole composition to fit the content width, so F and a
 *  pinch can always show all of a long one (#991: 19:42 of music on a 452 px
 *  Timeline) but never zoom past it. */
export function timelineZoomFloor(floor: number, contentWidth: number, compDuration: number): number {
    return Math.min(floor, contentWidth / Math.max(compDuration, 1))
}

/** Ruler tick steps, finest first, and the narrowest gap a label fits in. The
 *  coarse rungs keep an hour's ruler readable at the lowest zoom. */
const TICK_LADDER = [0.1, 0.5, 1, 5, 10, 30, 60, 300, 600, 1800, 3600]
const MIN_LABEL_PX = 40

/** The step is the coarsest rung whose labels fit; ticks walk it across the
 *  visible span. */
export function useRulerTicks(pxPerSec: number, offsetSec: number, secPerContent: number): {
    tickStep: number
    ticks: number[]
} {
    const tickStep = useMemo(() => {
        for (const s of TICK_LADDER) if (s * pxPerSec >= MIN_LABEL_PX) return s
        return TICK_LADDER[TICK_LADDER.length - 1]
    }, [pxPerSec])
    const ticks = useMemo(() => {
        const out: number[] = []
        const first = Math.ceil(offsetSec / tickStep) * tickStep
        for (let t = first; t <= offsetSec + secPerContent + 1e-6; t += tickStep) out.push(t)
        return out
    }, [offsetSec, tickStep, secPerContent])
    return { tickStep, ticks }
}
