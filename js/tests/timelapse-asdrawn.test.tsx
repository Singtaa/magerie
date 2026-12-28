// As-drawn timelapse pacing (#554 Phase B) — plan math + node UI.
//
// Pure plan pins (synthetic timestamps, exact): gap clamping, additive
// hold, frame-boundary exactness, the duration mirror's length parity,
// and the degenerate inputs. Node UI pins: the pacing toggle dispatches,
// the Duration/Trim-pauses slider swap, the derived-duration hint, and
// the honest "no recorded timing" fallback line. The full bake path is
// covered in timelapse-bake-e2e.test.tsx.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, getText, expectElement, click, auditLayout } from "./framework"
import { planTimelapseFramesAsDrawn, planAsDrawnDurationSec, hasTimelapseTiming, TIMELAPSE_FPS } from "../src/video"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { videoTimelapseNode } from "../src/nodes"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses } from "../src/canvas"
import type { GraphNode } from "../src/node-graph/types"
import type { CanvasStrokeOpts } from "../src/magerie"
import type { ChangePhase } from "../src/utils"

describe("planTimelapseFramesAsDrawn (#554 B)", () => {
    test("frame clock follows the timestamps; boundaries are exact", () => {
        // Events at 0s, 1s, 4s; no trimming (gaps under the clamp).
        const out = planTimelapseFramesAsDrawn([0, 1000, 4000], 10, 0)
        // Main run covers the 4s span inclusive: ceil(4*30)+1 frames.
        expect(out.length).toBe(4 * TIMELAPSE_FPS + 1)
        expect(out[0]).toBe(0)
        // Frame 29 (t=966.7ms) still shows event 0; frame 30 (t=1000ms)
        // flips to event 1 — the <= boundary is inclusive.
        expect(out[29]).toBe(0)
        expect(out[30]).toBe(1)
        expect(out[out.length - 1]).toBe(2)
        for (let i = 1; i < out.length; i++) expect(out[i] >= out[i - 1]).toBe(true)
    })

    test("pauses longer than maxGapSec are clamped to it", () => {
        // 61s pause trims to 3s: adjusted times 0s, 1s, 4s — identical
        // plan to the untrimmed 0/1/4 recording above.
        const trimmed = planTimelapseFramesAsDrawn([0, 1000, 62000], 3, 0)
        const reference = planTimelapseFramesAsDrawn([0, 1000, 4000], 3, 0)
        expect(trimmed).toEqual(reference)
    })

    test("hold is ADDITIVE and repeats the final event", () => {
        const noHold = planTimelapseFramesAsDrawn([0, 1000], 3, 0)
        const held = planTimelapseFramesAsDrawn([0, 1000], 3, 2)
        expect(held.length).toBe(noHold.length + 2 * TIMELAPSE_FPS)
        expect(held.slice(noHold.length).every(v => v === 1)).toBe(true)
    })

    test("duration mirror equals frames.length / fps", () => {
        const cases: Array<[number[], number, number]> = [
            [[0, 1000, 4000], 10, 0],
            [[0, 1000, 62000], 3, 2],
            [[0], 3, 1],
            [[0, 50, 80, 33000], 5, 0.5],
        ]
        for (const [times, gap, hold] of cases) {
            expect(planAsDrawnDurationSec(times, gap, hold))
                .toBe(planTimelapseFramesAsDrawn(times, gap, hold).length / TIMELAPSE_FPS)
        }
    })

    test("degenerate inputs: empty, single event, zero-span, gap floor", () => {
        expect(planTimelapseFramesAsDrawn([], 3, 2)).toEqual([])
        expect(planAsDrawnDurationSec([], 3, 2)).toBe(0)
        // Single event: one frame + hold.
        expect(planTimelapseFramesAsDrawn([0], 3, 1)).toEqual([0, ...Array(TIMELAPSE_FPS).fill(0)])
        // Zero-span log (all same ms): one main frame showing the final event.
        const flat = planTimelapseFramesAsDrawn([5, 5, 5], 3, 0)
        expect(flat).toEqual([2])
        // maxGapSec <= 0 clamps to the 0.1s floor instead of collapsing
        // all time: a 5s pause becomes 100ms -> ceil(0.1*30)+1 = 4 frames.
        expect(planTimelapseFramesAsDrawn([0, 5000], 0, 0).length).toBe(4)
    })

    test("hasTimelapseTiming: all-zero (v1) and trivial logs report no timing", () => {
        expect(hasTimelapseTiming([])).toBe(false)
        expect(hasTimelapseTiming([0])).toBe(false)
        expect(hasTimelapseTiming([0, 0, 0])).toBe(false)
        expect(hasTimelapseTiming([0, 5])).toBe(true)
    })
})

// Node UI

const strokeOpts = (color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
})

function timelapseNode(paramOverrides: Record<string, unknown> = {}): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x: 40, y: 40,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height,
        label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        params: { ...(videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>), ...paramOverrides },
    } as unknown as GraphNode
}

// Mount's world reset releases native canvases (the timelapse-bake-e2e
// gotcha), so sessions must be created AFTER mounting — and the node reads
// the session registry at render time, so the host exposes a re-render
// trigger to pick up a post-mount registration.
let rerenderNode: (() => void) | null = null
function NodeHost({ node, upstreamImageId, onParamChange }: {
    node: GraphNode
    upstreamImageId?: string
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
}) {
    const [, setTick] = React.useState(0)
    rerenderNode = () => setTick(t => t + 1)
    return (
        <VideoTimelapseNode node={node} getScale={() => 1} isSelected={false}
            upstreamImageId={upstreamImageId}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}}
            onParamChange={onParamChange ?? (() => {})} />
    )
}

describe("VideoTimelapseNode pacing UI (#554 B)", () => {
    test("fit (default): Duration slider + pacing toggle; picking As drawn dispatches", () => {
        const changes: Array<[string, unknown]> = []
        mountWithProviders(
            <VideoTimelapseNode node={timelapseNode()} getScale={() => 1} isSelected={false}
                chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}}
                onParamChange={(_id, key, value) => changes.push([key, value])} />,
        )
        flushAll()
        expectElement("timelapse-pacing-toggle-tl1").toBeVisible()
        expectElement("timelapse-pacing-toggle-tl1").toBeInsideOf("node-tl1")
        expectElement("timelapse-duration-value-tl1").toBeVisible()
        // getElement throws on missing ids — absence checks use the raw finder.
        expect(!magerie.findElementByTestId("timelapse-gap-value-tl1")).toBe(true)
        expect(auditLayout("node-tl1").filter(i => i.severity === "error")).toEqual([])
        click("timelapse-pacing-asDrawn-tl1")
        expect(changes).toEqual([["pacing", "asDrawn"]])
    })

    test("asDrawn without recorded timing: Trim pauses slider + honest fallback line", () => {
        // Undo-stack-only history (recording never armed): As drawn cannot
        // be honored — the coverage line must say so, and the slider row
        // still swaps to Trim pauses (the pick is remembered).
        clearPendingTimelapses()
        mountWithProviders(<NodeHost node={timelapseNode({ pacing: "asDrawn" })} upstreamImageId="imgU" />)
        flushAll()
        const session = createNativeStrokeSession(32, 32)!
        const layer = session.addLayer()
        session.begin(layer, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        session.dab(8, 8, 4, 1, 0)
        session.commit()
        registerPaintSession("imgU", session)
        rerenderNode!()
        flushAll()

        expectElement("timelapse-gap-value-tl1").toBeVisible()
        expectElement("timelapse-gap-track-tl1").toBeInsideOf("node-tl1")
        expect(!magerie.findElementByTestId("timelapse-duration-value-tl1")).toBe(true)
        expect(getText("timelapse-coverage-tl1")).toBe("No recorded timing. Renders as Fit duration")
        // The frames hint stays on the fit plan (what would actually bake).
        expect(getText("timelapse-frames-tl1").includes("frames @")).toBe(true)
        // Contrast class excluded — see the note in the fit test above.
        expect(auditLayout("node-tl1").filter(i => i.severity === "error")).toEqual([])

        unregisterPaintSession("imgU")
        session.release()
    })

    test("asDrawn with a timed recording: derived duration replaces the fit plan", () => {
        clearPendingTimelapses()
        mountWithProviders(<NodeHost node={timelapseNode({ pacing: "asDrawn" })} upstreamImageId="imgT" />)
        flushAll()
        const session = createNativeStrokeSession(32, 32)!
        session.startTimelapseRecording()
        const layer = session.addLayer()
        session.begin(layer, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        session.dab(8, 8, 4, 1, 0)
        session.commit()
        // Guarantee a nonzero stamp on the second event (two commits can
        // land inside the same millisecond).
        const t0 = Date.now()
        while (Date.now() - t0 < 8) { /* spin */ }
        session.begin(layer, strokeOpts({ r: 0, g: 1, b: 0, a: 1 }))
        session.dab(24, 24, 4, 1, 0)
        session.commit()
        expect(hasTimelapseTiming(session.timelapseEventTimesMs())).toBe(true)
        registerPaintSession("imgT", session)
        rerenderNode!()
        flushAll()

        // Liveness gate: the recording actually drives the hint (coverage
        // reports the whole session) before we assert the derived text.
        expect(getText("timelapse-coverage-tl1").startsWith("Covers the whole session")).toBe(true)
        expect(getText("timelapse-frames-tl1").includes("as drawn")).toBe(true)

        unregisterPaintSession("imgT")
        session.release()
    })
})
