// Video Monitor transform gizmo (#419 V1.5)
//
// clipRectInRaster is the JS mirror of the native ClipLayerTransform
// (AppleVideoEngine.mm). These cases pin the JS/native semantics per fit mode +
// user transform so the gizmo draws exactly where the compositor renders.

import { describe, test, expect, pointerSequence } from "./framework"
import { clipRectInRaster } from "../src/video"
import { PlaybackStore } from "../src/pipeline"
import type { ChangePhase } from "../src/utils"

const RASTER = { width: 1000, height: 1000 }        // square composition
const SRC_169 = { width: 1920, height: 1080 }       // 16:9 source

describe("clipRectInRaster - fit modes (#419 V1.5)", () => {
    test("fit: aspect-fit letterbox, centered", () => {
        const r = clipRectInRaster("fit", {}, SRC_169, RASTER)
        // s = min(1000/1920, 1000/1080) = 0.5208; fittedW = 1000, fittedH = 562.5
        expect(Math.abs(r.width - 1000) < 0.5).toBe(true)
        expect(Math.abs(r.height - 562.5) < 0.5).toBe(true)
        expect(r.cx).toBe(500)          // centered
        expect(r.cy).toBe(500)
        expect(r.rotationDeg).toBe(0)
    })

    test("fill: aspect-fill crop (overflows the short axis)", () => {
        const r = clipRectInRaster("fill", {}, SRC_169, RASTER)
        // s = max(0.5208, 0.9259) = 0.9259; fittedW = 1777.8, fittedH = 1000
        expect(Math.abs(r.width - 1777.78) < 0.5).toBe(true)
        expect(Math.abs(r.height - 1000) < 0.5).toBe(true)
        expect(r.cx).toBe(500)
    })

    test("stretch: fills the raster exactly (non-uniform)", () => {
        const r = clipRectInRaster("stretch", {}, SRC_169, RASTER)
        expect(r.width).toBe(1000)
        expect(r.height).toBe(1000)
    })

    test("source: 1:1, the source's own pixel size, centered", () => {
        const r = clipRectInRaster("source", {}, SRC_169, RASTER)
        expect(r.width).toBe(1920)
        expect(r.height).toBe(1080)
        expect(r.cx).toBe(500)
        expect(r.cy).toBe(500)
    })
})

describe("clipRectInRaster - user transform (#419 V1.5)", () => {
    test("scale shrinks the rect about the center", () => {
        const base = clipRectInRaster("fit", {}, SRC_169, RASTER)
        const r = clipRectInRaster("fit", { scale: 0.5 }, SRC_169, RASTER)
        expect(Math.abs(r.width - base.width * 0.5) < 0.5).toBe(true)
        expect(Math.abs(r.height - base.height * 0.5) < 0.5).toBe(true)
        expect(r.cx).toBe(500)   // scale is about center: position unchanged
        expect(r.cy).toBe(500)
    })

    test("x/y are raster-FRACTION offsets from center", () => {
        const r = clipRectInRaster("fit", { x: 0.25, y: -0.1 }, SRC_169, RASTER)
        expect(r.cx).toBe(500 + 0.25 * 1000)   // 750
        expect(r.cy).toBe(500 + -0.1 * 1000)   // 400
    })

    test("rotation rides through as clockwise degrees", () => {
        expect(clipRectInRaster("fit", { rotation: 90 }, SRC_169, RASTER).rotationDeg).toBe(90)
    })

    test("identity transform == the plain fitted rect", () => {
        const a = clipRectInRaster("fit", {}, SRC_169, RASTER)
        const b = clipRectInRaster("fit", { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, SRC_169, RASTER)
        expect(b).toEqual(a)
    })

    test("a portrait source into a landscape raster fits by height", () => {
        const r = clipRectInRaster("fit", {}, { width: 1080, height: 1920 }, { width: 1600, height: 900 })
        // s = min(1600/1080, 900/1920) = min(1.481, 0.469) = 0.469
        expect(Math.abs(r.height - 900) < 0.5).toBe(true)       // fits height
        expect(Math.abs(r.width - 506.25) < 0.5).toBe(true)     // 1080 * 0.469
    })
})

describe("PlaybackStore - video gizmo context registry (#419 V1.5)", () => {
    test("publish / get / clear + count + notifies subscribers", () => {
        const store = new PlaybackStore()
        let notified = 0
        const un = store.subscribeVideoGizmo(() => { notified++ })
        expect(store.getVideoGizmoContext("mon1")).toBe(undefined)
        expect(store.videoGizmoContextCount()).toBe(0)
        const ctx = {
            timelineNodeId: "tl1", selectedClipId: "c1", clipRange: { start: 0, end: 4 },
            fit: "fit" as const, transform: { scale: 0.5 },
            sourceSize: { width: 1920, height: 1080 }, raster: { width: 1000, height: 1000 },
            onTransformChange: () => {},
        }
        store.publishVideoGizmoContext("mon1", ctx)
        expect(store.getVideoGizmoContext("mon1")).toBe(ctx)
        expect(store.videoGizmoContextCount()).toBe(1)
        expect(notified).toBe(1)
        store.publishVideoGizmoContext("mon1", null)   // clear
        expect(store.getVideoGizmoContext("mon1")).toBe(undefined)
        expect(store.videoGizmoContextCount()).toBe(0)
        expect(notified).toBe(2)
        un()
    })

    test("video PICK registry: register / get / count + last-writer-wins unregister (#419 V1f)", () => {
        const store = new PlaybackStore()
        expect(store.getVideoPick("mon1")).toBe(undefined)
        expect(store.videoPickCount()).toBe(0)
        const cb1 = () => {}
        const un1 = store.registerVideoPick("mon1", cb1)
        expect(store.getVideoPick("mon1")).toBe(cb1)
        expect(store.videoPickCount()).toBe(1)
        // A second register for the same monitor replaces the slot; the first
        // unregister must NOT clobber the newer callback.
        const cb2 = () => {}
        store.registerVideoPick("mon1", cb2)
        expect(store.getVideoPick("mon1")).toBe(cb2)
        un1()   // stale unregister: cb2 is current, so it stays
        expect(store.getVideoPick("mon1")).toBe(cb2)
        expect(store.videoPickCount()).toBe(1)
    })
})

// MonitorGizmoOverlay: presence + interactions (#419 V1.5)
import { mountTestHarness, getRect, dragFromTo, elementExists, expectElement, click, rightClick } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { MonitorGizmoOverlay } from "../src/node-graph/video/MonitorGizmoOverlay"

type GizmoCall = { p: Record<string, number>; f: boolean }
function gizmoCtx(onChange?: (p: Record<string, number>, f: boolean) => void, tf: Record<string, number> = { scale: 0.5 }) {
    return {
        timelineNodeId: "tl1", selectedClipId: "c1", clipRange: { start: 0, end: 5 },
        fit: "fit" as const, transform: tf,
        sourceSize: { width: 640, height: 360 }, raster: { width: 640, height: 360 },
        onTransformChange: (p: Record<string, number>, phase: ChangePhase) => onChange?.(p, phase === "commit"),
    }
}

describe("MonitorGizmoOverlay - presence gate (#419 V1.5)", () => {
    test("renders the rect + handles when the playhead is IN the clip range", () => {
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx()} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        expectElement("video-gizmo-m1").toHaveNonZeroSize()
        expectElement("video-gizmo-rect-m1").toHaveNonZeroSize()
        expectElement("video-gizmo-corner-0-m1").toHaveNonZeroSize()
        expectElement("video-gizmo-rotate-m1").toHaveNonZeroSize()
    })
    test("playhead OUT of range: no gizmo layer at all (zero-cost inert)", () => {
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx()} currentTime={9} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        expect(elementExists("video-gizmo-m1")).toBe(false)
    })
})

describe("MonitorGizmoOverlay - fit menu (#446 follow-up)", () => {
    test("fit items are ACTIONS: fire even when the mode is already current", () => {
        const fits: string[] = []
        const ctx = { ...gizmoCtx(), onFitChange: (f: string) => fits.push(f) }
        mountTestHarness(
            <ContextMenuProvider>
                <MonitorGizmoOverlay ctx={ctx as Parameters<typeof MonitorGizmoOverlay>[0]["ctx"]} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />
            </ContextMenuProvider>,
        )
        // Menu: Fit(0), Fill(1), Stretch(2), Source(3) - verbs, no checkmarks.
        rightClick("video-gizmo-rect-m1")
        expect(elementExists("context-menu")).toBe(true)
        click("context-menu-item-1")
        expect(fits).toEqual(["fill"])
        // ctx.fit is "fit"; the "Fit" item must STILL fire (re-fit after a
        // manual drag - the user-tested action-not-toggle semantics).
        rightClick("video-gizmo-rect-m1")
        click("context-menu-item-0")
        expect(fits).toEqual(["fill", "fit"])
    })
})

describe("MonitorGizmoOverlay - interactions (#419 V1.5)", () => {
    test("body drag commits x/y raster-fraction deltas (one final)", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        dragFromTo(r.x + 320, r.y + 180, r.x + 384, r.y + 180)   // center (move region), +64px
        const final = calls.filter(c => c.f).pop()
        expect(final !== undefined).toBe(true)
        expect(Math.abs((final!.p.x ?? 0) - 0.1) < 0.02).toBe(true)   // 64 / visibleWidth(640)
    })
    test("corner drag commits uniform scale about center", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        // scale 0.5 rect center (320,180), corners at (160,90)/(480,270); grab BR, drag out.
        dragFromTo(r.x + 480, r.y + 270, r.x + 560, r.y + 315)
        const final = calls.filter(c => c.f).pop()
        expect(final !== undefined).toBe(true)
        expect((final!.p.scale ?? 0) > 0.5).toBe(true)   // grew
    })
    test("rotation handle + Shift snaps to 15 degrees", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        // rotation handle at (320, 66) for the scale-0.5 rect; drag around the center.
        dragFromTo(r.x + 320, r.y + 66, r.x + 450, r.y + 210, { modifiers: magerie.Modifier.Shift })
        const final = calls.filter(c => c.f && c.p.rotation !== undefined).pop()
        expect(final !== undefined).toBe(true)
        expect(Math.abs((final!.p.rotation ?? 0) % 15) < 0.001).toBe(true)   // snapped
    })
})

import { pressKey, flushAll, mountWithProviders } from "./framework"
import { scopesForTests } from "../src/keybindings/testing"

describe("MonitorGizmoOverlay - Esc cancels a drag (#419 V1.5)", () => {
    test("Esc mid-drag restores the pre-drag transform (one final commit)", () => {
        const calls: GizmoCall[] = []
        // mountWithProviders => the KeybindingsProvider is present so useShortcut fires.
        mountWithProviders(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }), { scale: 0.5, x: 0.2 })} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        pointerSequence([{ type: "down", x: r.x + 448, y: r.y + 180 }], { flush: "none" })   // rect center (x=0.2 shifts it)
        pointerSequence([{ type: "move", x: r.x + 520, y: r.y + 180 }])
        // Mid-drag the gizmo is the edit:gizmo scope, where its Escape lives.
        expect(scopesForTests()).toContain("edit:gizmo")
        calls.length = 0
        pressKey("Escape")
        flushAll()
        const restore = calls.filter(c => c.f).pop()
        expect(restore !== undefined).toBe(true)
        expect(restore!.p.x).toBe(0.2)       // restored to pre-drag x
        expect(restore!.p.scale).toBe(0.5)
        // The pointer is still down: release it, so no capture outlives the
        // test (a held capture keeps the frame loop running for every suite
        // after it: batch 30, 2026-10-10).
        pointerSequence([{ type: "up", x: r.x + 520, y: r.y + 180 }])
        expect(magerie._pointerCapturedForTests()).toBe(false)
    })
})

import { screenshot } from "./framework"
import { View } from "../src/components"

describe("MonitorGizmoOverlay - visual (#419 V1.5)", () => {
    test("renders a transformed gizmo (screenshot for eyeball alignment check)", () => {
        mountTestHarness(
            <View style={{ width: 640, height: 360, backgroundColor: "#1a1a1a" }}>
                <MonitorGizmoOverlay
                    ctx={gizmoCtx(undefined, { scale: 0.5, x: 0.15, rotation: 20 })}
                    currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="viz" />
            </View>,
        )
        const path = screenshot("gizmo-transformed")
        expect(typeof path).toBe("string")
    })
})

describe("MonitorGizmoOverlay - gesture ends on release (stuck-capture regression #419 V1e)", () => {
    test("moves AFTER pointerup do not keep following (gesture ended, one final)", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        pointerSequence([
            { type: "down", x: r.x + 320, y: r.y + 180 },
            { type: "move", x: r.x + 380, y: r.y + 180 },
            { type: "up", x: r.x + 380, y: r.y + 180 },
        ])
        const afterRelease = calls.length
        expect(afterRelease > 0).toBe(true)
        expect(calls[calls.length - 1].f).toBe(true)   // release committed once (final)
        // A move AFTER release must NOT produce another transform edit.
        pointerSequence([{ type: "move", x: r.x + 520, y: r.y + 180 }])
        expect(calls.length).toBe(afterRelease)        // no follow -> handle not glued
    })
})

// Capture-residual fail-safes (#419 V1f)
import { gestureEndsOnButtonlessMove } from "../src/node-graph/video/MonitorGizmoOverlay"

describe("MonitorGizmoOverlay - capture-residual fail-safes (#419 V1f)", () => {
    test("gestureEndsOnButtonlessMove: a button-less move ends an active gesture", () => {
        expect(gestureEndsOnButtonlessMove(0)).toBe(true)    // no buttons -> lost up
        expect(gestureEndsOnButtonlessMove(1)).toBe(false)   // left held -> real drag
        expect(gestureEndsOnButtonlessMove(2)).toBe(false)
    })

    test("a fresh press while a gesture is active self-heals (commits the old first)", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        // Begin a body (move) gesture; drag; then WITHOUT releasing, press again.
        pointerSequence([
            { type: "down", x: r.x + 320, y: r.y + 180 },
            { type: "move", x: r.x + 384, y: r.y + 180 },
        ])
        expect(calls.some(c => !c.f)).toBe(true)             // interim happened
        expect(calls.some(c => c.f)).toBe(false)             // nothing committed yet
        pointerSequence([{ type: "down", x: r.x + 320, y: r.y + 180 }], { flush: "none" })   // second press mid-gesture
        flushAll()
        // The stranded gesture was committed (one final) rather than left glued.
        expect(calls.filter(c => c.f).length).toBe(1)
        // Release the second press, so no capture outlives the test.
        pointerSequence([{ type: "up", x: r.x + 320, y: r.y + 180 }])
        expect(magerie._pointerCapturedForTests()).toBe(false)
    })
})

describe("MonitorGizmoOverlay - non-handle press is inert / bubbles (#419 V1h)", () => {
    // Select-then-manipulate: the overlay captures ONLY the selected clip's rect +
    // handles. A press+drag OUTSIDE them must NOT produce a transform edit - the
    // overlay stays inert so the press bubbles to the body (node drag / click pick).
    test("a press+drag OUTSIDE the selected rect commits NO transform", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        // (30, 300) is outside the scale-0.5 rect (x[160,480], y[90,270]) and away
        // from every handle -> the overlay ignores it entirely.
        dragFromTo(r.x + 30, r.y + 300, r.x + 120, r.y + 320)
        expect(calls.length).toBe(0)   // no transform: the body owns this area
    })

    test("a handle drag still commits a transform (selected rect stays interactive)", () => {
        const calls: GizmoCall[] = []
        mountTestHarness(<MonitorGizmoOverlay ctx={gizmoCtx((p, f) => calls.push({ p, f }))} currentTime={2} bodyWidth={640} bodyHeight={360} nodeId="m1" />)
        const r = getRect("video-gizmo-m1")
        dragFromTo(r.x + 480, r.y + 270, r.x + 560, r.y + 315)   // BR corner scale drag
        expect(calls.some(c => c.f && (c.p.scale ?? 0) > 0.5)).toBe(true)
    })
})
