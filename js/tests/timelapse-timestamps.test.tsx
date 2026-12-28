// Timelapse event timestamps (#554 Phase A) — native contract.
//
// Every recorded event carries `timeMs` (ms since the log started, stamped
// at the crop = mutation time), exposed to JS as timelapseEventTimesMs(),
// index-aligned with timelapseFrameCount/renderTimelapseFrame. Pins: the
// Base lands at time 0, monotone non-decreasing stamps, the serialize-v2
// round-trip, v1-blob compat (all-zero times = "no timing data"), unknown-
// version rejection, clock continuation after load, and the deferred
// LayerOp's settled-tick stamp.
//
// Timing source is the real steady clock, so assertions are structural
// (zero start, monotonicity, continuation floors) — never exact deltas.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

describe("timelapse event timestamps (#554 Phase A)", () => {
    const opts = (color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts => ({
        size: 12, opacity: 1, flow: 1, spacing: 0.1,
        blendMode: "normal",
        color,
    })

    type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

    const stroke = (handle: Handle, layer: string,
                    color: { r: number; g: number; b: number; a: number },
                    x: number, y: number) => {
        handle.beginStroke(layer, opts(color))
        handle.dab(x, y, 4, 1, 0)
        handle.commitStroke()
    }

    const pixelAt = (texId: string, x: number, y: number) => {
        const rb = magerie.gpu!.readbackTexture(texId)!
        const i = (y * rb.width + x) * 4
        return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
    }

    const expectMonotone = (times: number[]) => {
        for (let i = 1; i < times.length; i++) {
            expect(times[i] >= times[i - 1]).toBe(true)
        }
    }

    test("every event is stamped; base is time 0; stamps are monotone", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        expect(handle.timelapseEventTimesMs()).toHaveLength(0)

        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)     // -> Base + Stroke
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)   // -> +Stroke
        handle.undo()                                                // -> +Undo

        const times = handle.timelapseEventTimesMs()
        // Liveness gate: the trigger really recorded 4 events before we
        // assert properties of their stamps.
        expect(handle.timelapseFrameCount()).toBe(4)
        expect(times).toHaveLength(4)
        expect(times[0]).toBe(0)   // the Base re-zeroes the log clock
        expectMonotone(times)
        handle.release()
    })

    test("stamps survive the deferred capture pipeline (crop-time, not drain-time)", () => {
        // Two commits queue pending crops; the flush at the count read
        // materializes them much later than the mutations. The stamps must
        // reflect capture order regardless. The synchronous readback path:
        // an async one that completes within the commit (D3D11) can land a
        // capture at the next one, and this pins the queued case (#766).
        magerie.canvas!.setTimelapseAsyncReadback(false)
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        expect(handle.timelapseByteSize()).toBe(0)   // still queued (#488 P2b)
        const times = handle.timelapseEventTimesMs() // flush boundary
        expect(times).toHaveLength(3)
        expect(times[0]).toBe(0)
        expectMonotone(times)
        handle.release()
        magerie.canvas!.setTimelapseAsyncReadback(true)
    })

    test("serialize v2 round-trips timestamps exactly", () => {
        const src = magerie.canvas!.create(32, 32)!
        const layer = src.addLayer()
        src.startTimelapseRecording()
        stroke(src, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(src, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        const times = src.timelapseEventTimesMs()
        expect(times).toHaveLength(3)
        const bytes = src.serializeTimelapse()!
        expect(bytes.byteLength).toBeGreaterThan(0)

        const dst = magerie.canvas!.create(32, 32)!
        expect(dst.loadTimelapse(bytes)).toBe(true)
        expect(dst.timelapseFrameCount()).toBe(3)
        expect(dst.timelapseEventTimesMs()).toEqual(times)
        dst.release()
        src.release()
    })

    test("appending after a load continues the clock past the loaded stamps", () => {
        const donor = magerie.canvas!.create(32, 32)!
        const dLayer = donor.addLayer()
        donor.startTimelapseRecording()
        stroke(donor, dLayer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(donor, dLayer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        const donorTimes = donor.timelapseEventTimesMs()
        const bytes = donor.serializeTimelapse()!

        // The doc-reopen shape: the canvas shows the saved pixels (the log's
        // last frame, so no Bridge), load, arm, keep drawing. The new event's
        // stamp must sit at or after the loaded log's last stamp (the
        // closed-doc gap collapses instead of restarting at 0).
        const fresh = magerie.canvas!.create(32, 32)!
        const fLayer = fresh.addLayer()
        expect(magerie.canvas!.clonePixels(donor.id, dLayer, fresh.id, fLayer)).toBe(true)
        donor.release()
        expect(fresh.loadTimelapse(bytes)).toBe(true)
        fresh.startTimelapseRecording()
        stroke(fresh, fLayer, { r: 0, g: 0, b: 1, a: 1 }, 16, 16)
        const times = fresh.timelapseEventTimesMs()
        expect(times).toHaveLength(4)
        expect(times[3] >= donorTimes[donorTimes.length - 1]).toBe(true)
        expectMonotone(times)
        fresh.release()
    })

    test("stop/start keeps stamps monotone across the bridge", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 4, 4)
        handle.stopTimelapseRecording()
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 12, 12)   // missed (stale)
        handle.startTimelapseRecording()                             // -> Bridge
        stroke(handle, layer, { r: 0, g: 0, b: 1, a: 1 }, 8, 8)
        const times = handle.timelapseEventTimesMs()
        expect(handle.timelapseFrameCount()).toBe(4)   // Base, Stroke, Bridge, Stroke
        expect(times).toHaveLength(4)
        expectMonotone(times)
        handle.release()
    })

    test("the deferred LayerOp stamps at its gesture, and the pending frame reports it", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const props = handle.getLayerProps(layer)!
        handle.setLayerProps(layer, { ...props, opacity: 0.5 })
        // Pending (un-materialized) LayerOp counts as the last frame with
        // its settled-tick stamp — index parity with timelapseFrameCount.
        expect(handle.timelapseFrameCount()).toBe(3)
        const pendingTimes = handle.timelapseEventTimesMs()
        expect(pendingTimes).toHaveLength(3)
        expectMonotone(pendingTimes)
        const layerOpStamp = pendingTimes[2]
        // The next boundary materializes the patch; the stamp must be the
        // gesture's, unmoved by however late the materialize ran.
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 4, 4)
        const times = handle.timelapseEventTimesMs()
        expect(times).toHaveLength(4)
        expect(times[2]).toBe(layerOpStamp)
        expectMonotone(times)
        handle.release()
    })

    test("purge resets the clock: the next log starts at 0 again", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        handle.purgeTimelapse()
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 4, 4)
        const times = handle.timelapseEventTimesMs()
        expect(times).toHaveLength(2)
        expect(times[0]).toBe(0)
        handle.release()
    })

    test("v1 blobs load with all-zero times and replay correctly (compat)", () => {
        // Hand-built v1 blob (pre-#554 format: no timeMs field), raw-RGBA
        // patches so no encoder is involved: an 8x8 transparent Base plus a
        // 2x2 red Stroke patch at (2,2).
        const W = 8, H = 8
        const baseBytes = W * H * 4
        const patchW = 2, patchH = 2
        const patchBytes = patchW * patchH * 4
        const total = 16 + (32 + baseBytes) + (32 + patchBytes)
        const blob = new Uint8Array(total)
        const dv = new DataView(blob.buffer)
        let o = 0
        dv.setUint32(o, 0x434c5254, true); o += 4   // 'TLRC' magic (LE)
        dv.setUint32(o, 1, true); o += 4            // version 1
        dv.setUint32(o, 0, true); o += 4            // flags
        dv.setUint32(o, 2, true); o += 4            // event count
        const eventHeader = (kind: number, x: number, y: number, w: number, h: number, len: number) => {
            dv.setUint8(o, kind); o += 1            // kind
            dv.setUint8(o, 0); o += 1               // png = 0 (raw RGBA)
            dv.setUint16(o, 0, true); o += 2        // reserved
            dv.setInt32(o, x, true); o += 4
            dv.setInt32(o, y, true); o += 4
            dv.setInt32(o, w, true); o += 4
            dv.setInt32(o, h, true); o += 4
            dv.setUint32(o, W, true); o += 4        // canvasW
            dv.setUint32(o, H, true); o += 4        // canvasH
            dv.setUint32(o, len, true); o += 4      // byteLen (v1: no timeMs)
        }
        eventHeader(0, 0, 0, W, H, baseBytes)       // Base: transparent
        o += baseBytes                               // (already zeroed)
        eventHeader(1, 2, 2, patchW, patchH, patchBytes)   // Stroke: red
        for (let i = 0; i < patchW * patchH; i++) {
            blob[o + i * 4 + 0] = 255
            blob[o + i * 4 + 3] = 255
        }
        o += patchBytes
        expect(o).toBe(total)   // layout self-check

        const handle = magerie.canvas!.create(W, H)!
        expect(handle.loadTimelapse(blob)).toBe(true)
        expect(handle.timelapseFrameCount()).toBe(2)
        expect(handle.timelapseEventTimesMs()).toEqual([0, 0])   // no timing data
        const f1 = handle.renderTimelapseFrame(1)
        expect(f1.length).toBeGreaterThan(0)
        expect(pixelAt(f1, 2, 2)[0]).toBeGreaterThan(200)
        expect(pixelAt(f1, 6, 6)[3]).toBe(0)
        handle.release()
    })

    test("unknown format versions are rejected cleanly", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const bytes = new Uint8Array(16)
        const dv = new DataView(bytes.buffer)
        dv.setUint32(0, 0x434c5254, true)   // valid magic
        dv.setUint32(4, 5, true)            // future version
        dv.setUint32(8, 0, true)
        dv.setUint32(12, 0, true)
        expect(handle.loadTimelapse(bytes)).toBe(false)
        expect(handle.timelapseFrameCount()).toBe(0)
        handle.release()
    })
})
