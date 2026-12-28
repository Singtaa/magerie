// Timelapse dab-level recording (#554 Phase C) — native contract + wiring.
//
// "Record brush motion": opt-in frame-paced DabDelta capture while a
// stroke is in flight, so an As-drawn bake replays the stroke FORMING
// instead of popping in whole. Pins: intra-stroke deltas + partial-stroke
// replay, tick coalescing (skip-safety, D4), the opt-out default, the
// CancelStroke revert patch, long-stroke replay exactness under pacing,
// the serialize round-trip of the new event kind, the timelapseControls
// param+session wiring, and the History popover's nested toggle.
//
// Tick determinism: the first tick after arming fires immediately
// (pacing anchor starts at 0); later ticks need the 33ms interval, which
// tests guarantee with a synchronous spin — no env overrides, no sleeps.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, click, getText, expectElement } from "./framework"
import { HistoryPopover } from "../src/node-graph/HistoryPopover"
import { buildTimelapseControlProps } from "../src/node-graph/timelapseControls"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses } from "../src/canvas"
import type { NativeSessionEntry } from "../src/node-graph/hooks/usePainting"
import type { GraphNode } from "../src/node-graph/types"
import type { CanvasStrokeOpts } from "../src/magerie"

const opts = (color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
})

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const pixelAt = (texId: string, x: number, y: number) => {
    const rb = magerie.gpu!.readbackTexture(texId)!
    const i = (y * rb.width + x) * 4
    return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
}

const spin = (ms: number) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { /* wait out the tick interval */ } }

describe("timelapse dab capture (#554 Phase C)", () => {
    test("intra-stroke DabDeltas record; replay shows the stroke forming", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        expect(handle.isTimelapseDabCapture()).toBe(false)   // opt-in
        handle.setTimelapseDabCapture(true)
        expect(handle.isTimelapseDabCapture()).toBe(true)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        handle.dab(10, 10, 4, 1, 0)
        magerie.forceRender()                                // tick 1: delta over dab 1
        handle.dab(50, 50, 4, 1, 0)
        spin(40)                                             // clear the 33ms pacing interval
        magerie.forceRender()                                // tick 2: delta over dab 2
        handle.commitStroke()

        // Base, delta 1, delta 2, Stroke.
        expect(handle.timelapseFrameCount()).toBe(4)
        // Frame 1: only the first dab exists — the stroke is FORMING.
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 10, 10)[3]).toBeGreaterThan(0)
        expect(pixelAt(f1, 50, 50)[3]).toBe(0)
        // Frame 2: both dabs.
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 10, 10)[3]).toBeGreaterThan(0)
        expect(pixelAt(f2, 50, 50)[3]).toBeGreaterThan(0)
        // Final frame agrees with the live canvas.
        const last = handle.renderTimelapseFrame(3)
        expect(pixelAt(last, 10, 10)[3]).toBeGreaterThan(0)
        expect(pixelAt(last, 50, 50)[3]).toBeGreaterThan(0)
        handle.release()
    })

    test("dabs between ticks coalesce into ONE union delta (skip-safety, D4)", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        handle.setTimelapseDabCapture(true)

        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }))
        handle.dab(12, 12, 4, 1, 0)
        handle.dab(52, 12, 4, 1, 0)   // no frame between: same dirty union
        magerie.forceRender()          // one tick covers BOTH
        handle.commitStroke()

        expect(handle.timelapseFrameCount()).toBe(3)   // Base, union delta, Stroke
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 12, 12)[3]).toBeGreaterThan(0)
        expect(pixelAt(f1, 52, 12)[3]).toBeGreaterThan(0)
        handle.release()
    })

    test("without the opt-in, strokes record stroke-level only", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()   // recording ON, dab capture default OFF

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        handle.dab(10, 10, 4, 1, 0)
        magerie.forceRender()
        handle.dab(50, 50, 4, 1, 0)
        spin(40)
        magerie.forceRender()
        handle.commitStroke()

        expect(handle.timelapseFrameCount()).toBe(2)   // Base + Stroke, no deltas
        handle.release()
    })

    test("cancel un-draws captured deltas (the revert patch)", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        handle.setTimelapseDabCapture(true)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        handle.dab(20, 20, 5, 1, 0)
        magerie.forceRender()          // delta 1 shows the partial stroke
        handle.cancelStroke()          // no history entry — the revert patch is the only cover

        expect(handle.timelapseFrameCount()).toBe(3)   // Base, delta, revert delta
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 20, 20)[3]).toBeGreaterThan(0)   // mid-stroke: ink visible
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 20, 20)[3]).toBe(0)              // cancel: ink un-drawn
        // Replay end agrees with the (blank) live canvas.
        expect(pixelAt(handle.compositeTextureId(), 20, 20)[3]).toBe(0)
        handle.release()
    })

    test("long paced stroke replays exactly (queue pressure never corrupts)", () => {
        const SIZE = 64
        const handle = magerie.canvas!.create(SIZE, SIZE)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        handle.setTimelapseDabCapture(true)

        // A diagonal scribble with a frame per dab and NO spins: pacing
        // skips most ticks (the union just grows — always safe), captures
        // a few, and the commit patch is the exact backstop.
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }))
        for (let i = 0; i < 24; i++) {
            handle.dab(4 + i * 2.4, 4 + i * 2.4, 3, 1, 0)
            magerie.forceRender()
        }
        handle.commitStroke()

        const frames = handle.timelapseFrameCount()
        expect(frames).toBeGreaterThanOrEqual(3)   // liveness: at least one delta fired
        // Byte-exact end state at probes along the diagonal + a blank corner.
        const replay = magerie.gpu!.readbackTexture(handle.renderTimelapseFrame(frames - 1))!
        const live = magerie.gpu!.readbackTexture(handle.compositeTextureId())!
        for (const [x, y] of [[6, 6], [30, 30], [56, 56], [60, 4]] as Array<[number, number]>) {
            const i = (y * SIZE + x) * 4
            expect(Math.abs(replay.data[i] - live.data[i]) <= 1).toBe(true)
            expect(Math.abs(replay.data[i + 3] - live.data[i + 3]) <= 1).toBe(true)
        }
        handle.release()
    })

    test("DabDelta events serialize and replay after a load", () => {
        const src = magerie.canvas!.create(64, 64)!
        const layer = src.addLayer()
        src.startTimelapseRecording()
        src.setTimelapseDabCapture(true)
        src.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        src.dab(10, 10, 4, 1, 0)
        magerie.forceRender()
        src.dab(50, 50, 4, 1, 0)
        spin(40)
        magerie.forceRender()
        src.commitStroke()
        const count = src.timelapseFrameCount()
        expect(count).toBe(4)
        const bytes = src.serializeTimelapse()!

        const dst = magerie.canvas!.create(64, 64)!
        expect(dst.loadTimelapse(bytes)).toBe(true)
        expect(dst.timelapseFrameCount()).toBe(count)
        expect(dst.timelapseEventTimesMs()).toHaveLength(count)
        const f1 = dst.renderTimelapseFrame(1)
        expect(pixelAt(f1, 10, 10)[3]).toBeGreaterThan(0)
        expect(pixelAt(f1, 50, 50)[3]).toBe(0)
        dst.release()
        src.release()
    })

    test("controls wiring: the toggle persists the param and flips the session", () => {
        clearPendingTimelapses()
        const session = createNativeStrokeSession(32, 32)!
        session.startTimelapseRecording()
        registerPaintSession("imgDab", session)
        const changes: Array<[string, unknown]> = []
        const node = { id: "imgDab", params: { timelapseRecording: true } } as unknown as GraphNode
        const sessionsRef = {
            current: new Map<string, NativeSessionEntry>([
                ["imgDab", { session, layerMap: new Map() } as NativeSessionEntry],
            ]),
        } as React.MutableRefObject<Map<string, NativeSessionEntry>>
        const props = buildTimelapseControlProps(node, {
            onParamChange: (_id, paramId, value) => changes.push([paramId, value]),
        }, sessionsRef)

        expect(props.getTimelapseInfo().dabRecording).toBe(false)
        props.onToggleTimelapseDabRecording(true)
        expect(session.isTimelapseDabCapture()).toBe(true)
        expect(props.getTimelapseInfo().dabRecording).toBe(true)
        expect(changes).toEqual([["timelapseDabRecording", true]])

        // Recording toggle OFF pauses everything; ON re-arms brush motion
        // from the saved preference.
        ;(node.params as Record<string, unknown>).timelapseDabRecording = true
        props.onToggleTimelapseRecording(false)
        expect(session.isTimelapseRecording()).toBe(false)
        props.onToggleTimelapseRecording(true)
        expect(session.isTimelapseRecording()).toBe(true)
        expect(session.isTimelapseDabCapture()).toBe(true)

        unregisterPaintSession("imgDab")
        session.release()
    })

    test("popover: Record brush motion nests under the record toggle", () => {
        let recording = true
        let dab = false
        mountWithProviders(
            <HistoryPopover
                imageNodeId="imgP"
                historySize={2}
                localCursor={2}
                onLocalCursorChange={() => {}}
                onPreviewCursor={() => {}}
                getTimelapseInfo={() => ({ recording, byteSize: 2048, dabRecording: dab })}
                onToggleTimelapseRecording={(on) => { recording = on }}
                onToggleTimelapseDabRecording={(on) => { dab = on }}
                previewTextureId={null}
            />,
        )
        flushAll()
        click("history-settings-toggle")
        flushAll()
        expect(!!magerie.findElementByTestId("history-timelapse-dab-toggle")).toBe(true)
        click("history-timelapse-dab-toggle")
        flushAll()
        expect(dab).toBe(true)
        // Recording off hides the nested toggle (stopping pauses both).
        click("history-timelapse-record-toggle")
        flushAll()
        expect(recording).toBe(false)
        expect(!!magerie.findElementByTestId("history-timelapse-dab-toggle")).toBe(false)
    })

    test("popover: an oversized log shows the size warning (500 MB threshold)", () => {
        const mount = (byteSize: number) => {
            mountWithProviders(
                <HistoryPopover
                    imageNodeId="imgW"
                    historySize={2}
                    localCursor={2}
                    onLocalCursorChange={() => {}}
                    onPreviewCursor={() => {}}
                    getTimelapseInfo={() => ({ recording: true, byteSize, dabRecording: false })}
                    onToggleTimelapseRecording={() => {}}
                    onPurgeTimelapse={() => {}}
                    previewTextureId={null}
                />,
            )
            flushAll()
            click("history-settings-toggle")
            flushAll()
        }
        // Under the threshold: the row is live (size label renders — the
        // liveness gate for the absence assert), no warning.
        mount(100 * 1024 * 1024)
        expect(getText("history-timelapse-size")).toBe("100.0 MB")
        expect(!!magerie.findElementByTestId("history-timelapse-size-warning")).toBe(false)
        // Past 500 MB: the caution line appears.
        mount(600 * 1024 * 1024)
        expectElement("history-timelapse-size-warning").toBeVisible()
        expect(getText("history-timelapse-size-warning").startsWith("Large recording")).toBe(true)
    })
})
