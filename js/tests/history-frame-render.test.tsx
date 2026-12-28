// renderHistoryFrame (#458 Phase 0) — read-only history-frame reconstruction.
//
// Pins the native `canvas.renderHistoryFrame(target)` contract: the returned
// texture composites the canvas as it looked at history cursor `target`
// WITHOUT moving the cursor or touching the live layer pixels, in both the
// backward (undo-stack) and forward (redo-stack) directions, for cropped and
// full-canvas snapshots. Also pins the #390 H3 byteSize fix: entries rebuilt
// by seekHistory's fast path must keep their snapshot byte sizes, or the
// 512MB byte-budget trim silently undercounts afterward.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

describe("canvas.renderHistoryFrame (#458)", () => {
    const opts = (color: { r: number; g: number; b: number; a: number },
                  extras: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
        size: 12, opacity: 1, flow: 1, spacing: 0.1,
        blendMode: "normal",
        color,
        ...extras,
    })

    // Paint one committed dab at (x, y) in the given color.
    const stroke = (handle: NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>,
                    layer: string,
                    color: { r: number; g: number; b: number; a: number },
                    x: number, y: number,
                    extras: Partial<CanvasStrokeOpts> = {}) => {
        handle.beginStroke(layer, opts(color, extras))
        handle.dab(x, y, 4, 1, 0)
        handle.commitStroke()
    }

    // Read RGBA at (x, y) from a texture.
    const pixelAt = (texId: string, x: number, y: number) => {
        const rb = magerie.gpu!.readbackTexture(texId)!
        const i = (y * rb.width + x) * 4
        return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
    }

    test("backward frames show partial history; cursor and pixels untouched", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)    // stroke 1: red @ (8,8)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)  // stroke 2: green @ (24,24)
        expect(handle.historyCursor()).toBe(2)

        // Frame 0 = pre-first-stroke: both spots blank.
        const f0 = handle.renderHistoryFrame(0)
        expect(f0.length > 0).toBe(true)
        expect(pixelAt(f0, 8, 8)[3]).toBe(0)
        expect(pixelAt(f0, 24, 24)[3]).toBe(0)

        // Frame 1 = after stroke 1: red present, green absent.
        const f1 = handle.renderHistoryFrame(1)
        expect(pixelAt(f1, 8, 8)[0] > 200).toBe(true)
        expect(pixelAt(f1, 24, 24)[3]).toBe(0)

        // Frame 2 = current state: both present.
        const f2 = handle.renderHistoryFrame(2)
        expect(pixelAt(f2, 8, 8)[0] > 200).toBe(true)
        expect(pixelAt(f2, 24, 24)[1] > 200).toBe(true)

        // Read-only: cursor unmoved, live layer still has both strokes.
        expect(handle.historyCursor()).toBe(2)
        const live = handle.layerTextureId(layer)
        expect(pixelAt(live, 8, 8)[0] > 200).toBe(true)
        expect(pixelAt(live, 24, 24)[1] > 200).toBe(true)
        handle.release()
    })

    test("forward frames reconstruct redo states without moving the cursor", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        handle.undo()
        handle.undo()
        expect(handle.historyCursor()).toBe(0)

        // Live state is blank; frame 2 must still show BOTH strokes.
        const f2 = handle.renderHistoryFrame(2)
        expect(pixelAt(f2, 8, 8)[0] > 200).toBe(true)
        expect(pixelAt(f2, 24, 24)[1] > 200).toBe(true)

        // Frame 1: only stroke 1.
        const f1 = handle.renderHistoryFrame(1)
        expect(pixelAt(f1, 8, 8)[0] > 200).toBe(true)
        expect(pixelAt(f1, 24, 24)[3]).toBe(0)

        // Cursor unmoved; live layer still blank at both spots.
        expect(handle.historyCursor()).toBe(0)
        const live = handle.layerTextureId(layer)
        expect(pixelAt(live, 8, 8)[3]).toBe(0)
        expect(pixelAt(live, 24, 24)[3]).toBe(0)
        handle.release()
    })

    test("returned id is stable across calls at unchanged dims", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const a = handle.renderHistoryFrame(0)
        const b = handle.renderHistoryFrame(1)
        expect(a.length > 0).toBe(true)
        expect(a).toBe(b)
        handle.release()
    })

    test("out-of-range target and mid-stroke calls return empty", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        expect(handle.renderHistoryFrame(5)).toBe("")
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }))
        handle.dab(8, 8, 4, 1, 0)
        expect(handle.renderHistoryFrame(0)).toBe("")
        handle.commitStroke()
        expect(handle.renderHistoryFrame(0).length > 0).toBe(true)
        handle.release()
    })

    test("multi-layer frame composites the historical pixels of BOTH layers", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const bottom = handle.addLayer()
        const top = handle.addLayer()
        stroke(handle, bottom, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)   // red on bottom
        stroke(handle, top, { r: 0, g: 0, b: 1, a: 1 }, 24, 24)    // blue on top
        // Frame 1: red only, even though the blue stroke lives on another layer.
        const f1 = handle.renderHistoryFrame(1)
        expect(pixelAt(f1, 8, 8)[0] > 200).toBe(true)
        expect(pixelAt(f1, 24, 24)[3]).toBe(0)
        handle.release()
    })

    // #390 H3: byteSize must survive seekHistory's fast path

    test("historyByteSize is preserved across a fast-path seek round-trip", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        // wetBlur strokes force FULL-CANVAS snapshots ("spreads" commit
        // path), which is the only shape the pointer-shift fast seek
        // accepts — cropped entries take the serial fallback, which
        // never had the defect.
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8, { wetBlur: 0.5 })
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 10, 10, { wetBlur: 0.5 })
        const before = handle.historyByteSize()
        // Two full-canvas 16x16 snapshots = 2 * 16*16*4 bytes.
        expect(before).toBe(2 * 16 * 16 * 4)
        expect(handle.seekHistory(0)).toBe(true)
        expect(handle.seekHistory(2)).toBe(true)
        // Before the fix the rebuilt entries carried byteSize 0.
        expect(handle.historyByteSize()).toBe(before)
        handle.release()
    })
})
