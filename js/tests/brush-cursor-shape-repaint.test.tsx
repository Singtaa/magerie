// The brush cursor's tip outline and footprint are cached per texture
// (brush/cursorShape.ts). A Shape port fed by a painted Image hands them a
// texture that strokes repaint IN PLACE under the same id (#493:
// `magerie.canvas.contentRevisionForTexture` is the change signal, not the
// id). The cached outline must follow the pixels after such a repaint.

import React, { useMemo, useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, afterEach, advanceFrames, flushAll, getTextElement, getPathBounds, mountTestHarness, pointerSequence, stubNative } from "./framework"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { CanvasStrokeOpts } from "../src/magerie"
import type { BrushSettings } from "../src/brush"
import { getShapeOutline, getShapeFootprint, clearCursorImageCache } from "../src/brush"

const SIZE = 64

const WHITE_DAB = (size: number): CanvasStrokeOpts => ({
    size, opacity: 1, flow: 1, spacing: 0.1,
    blendMode: "normal",
    color: { r: 1, g: 1, b: 1, a: 1 },
})

/** Largest x over every loop (the dab quad spans [-0.5, 0.5]). */
function maxX(outline: Float32Array[]): number {
    let m = -Infinity
    for (const loop of outline) for (let i = 0; i < loop.length; i += 2) m = Math.max(m, loop[i])
    return m
}

describe("brush cursor shape: a Shape texture repainted in place", () => {
    test("the outline and footprint follow a stroke that repaints the texture under the same id", () => {
        const handle = magerie.canvas!.create(SIZE, SIZE)!
        const layer = handle.addLayer()
        try {
            // The tip starts as one blob in the left half.
            handle.beginStroke(layer, WHITE_DAB(16))
            handle.dab(16, 32, 8, 1, 0)
            handle.commitStroke()
            const tex = handle.layerTextureId(layer)
            const rev0 = magerie.canvas!.contentRevisionForTexture(tex)

            const before = getShapeOutline(tex)
            const fpBefore = getShapeFootprint(tex)
            // Liveness: the first read sees the blob.
            expect(before).not.toBeNull()
            expect(fpBefore).not.toBeNull()
            expect(maxX(before!)).toBeLessThan(0)

            // A second blob in the right half, painted into the same texture.
            handle.beginStroke(layer, WHITE_DAB(16))
            handle.dab(48, 32, 8, 1, 0)
            handle.commitStroke()
            // The premise: same id, new content revision.
            expect(handle.layerTextureId(layer)).toBe(tex)
            expect(magerie.canvas!.contentRevisionForTexture(tex)).not.toBe(rev0)

            // The target: both reads see the new right-hand blob.
            const after = getShapeOutline(tex)
            const fpAfter = getShapeFootprint(tex)
            expect(after).not.toBeNull()
            expect(maxX(after!)).toBeGreaterThan(0.2)
            expect(fpAfter!.core).toBeGreaterThan(fpBefore!.core * 1.5)
        } finally {
            handle.release()
        }
    })
})

// The same repaint, through the board. An Image node with one layer hands a
// Shape port that layer's own texture (composeLayers retains a lone opaque
// layer instead of compositing), so a brush whose Shape the Image feeds keeps
// one texture id while strokes repaint it. The cursor that brush shows has to
// follow those strokes: the in-frame ring and the OS cursor bitmap both.

let setBoardBrush: ((s: BrushSettings) => void) | null = null

function CursorBoard({ software }: { software: boolean }) {
    const [settings, setSettings] = useState<BrushSettings>(() => ink(6))
    setBoardBrush = setSettings
    const graph = useMemo(() => ({
        nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 400, height: 400 })],
        connections: [],
    }), [])
    return (
        <View style={{ flex: 1 }}>
            <NodeGraph initialGraph={graph} toolMode="brush" brushSettings={settings} softwareBrushCursor={software} />
        </View>
    )
}

/** White ink: a Shape tip is the texture's green channel (brush/cursorShape.ts),
 *  so a black line on the clear layer lays no tip and the cursor stays a circle. */
function ink(size: number, shapeTextureId?: string): BrushSettings {
    return { size, color: { r: 1, g: 1, b: 1 }, opacity: 1, spacing: 0.05, blendMode: "normal", shapeTextureId }
}

/** img1's paint layer: the texture its output port carries. */
function imageLayer(): { tex: string; rev: () => number } {
    const idsEl = getTextElement("debug-native-canvas-ids") as unknown as { getText(): string }
    const canvasId = (JSON.parse(idsEl.getText() || "{}") as Record<string, string>)["img1"]
    if (!canvasId) throw new Error("liveness: no paint session on img1, the first stroke never fired")
    const handle = magerie.canvas!.get(canvasId)!
    const tex = handle.layerTextureId(handle.activeLayer())
    return { tex, rev: () => magerie.canvas!.contentRevisionForTexture(tex) }
}

// Pen strokes (a sub-threshold tilt): a mouse stroke's taper tail can settle
// after the lift.
const PEN = { pressure: 1, steps: 20, tiltX: 0.0001 }

/** A short white line across img1's middle, then the brush the Image shapes.
 *  The tip's outline is one loop around that line. `beforeBrush` runs
 *  between the two. */
function paintLineThenTakeShapeBrush(size: number, beforeBrush?: () => void): { tex: string; rev: () => number } {
    paintStrokeOnNode("img1", 80, 0, PEN)
    advanceFrames(3)
    beforeBrush?.()
    const layer = imageLayer()
    setBoardBrush!(ink(size, layer.tex))
    flushAll()
    advanceFrames(2)
    return layer
}

/** The shape brush extends the line to most of the Image's width: the same
 *  texture, one loop still, three times as wide. */
function extendLineWithShapeBrush(layer: { tex: string; rev: () => number }): void {
    const rev0 = layer.rev()
    paintStrokeOnNode("img1", 240, 0, PEN)
    advanceFrames(3)
    // The premise: painted in place, under the same id.
    expect(imageLayer().tex).toBe(layer.tex)
    expect(layer.rev()).not.toBe(rev0)
}

/** The mouse moves over img1 again, as a person picks it back up after the
 *  pen. Windows draws no OS cursor after pen input until the mouse moves
 *  (#911): until then the ring is in the frame and no bitmap is set (#1073). */
function mouseBack(): void {
    const rect = magerie.findElementByTestId("node-img1")!.getScreenRect()
    pointerSequence([{ type: "move", x: rect.x + rect.width / 2 + 3, y: rect.y + rect.height / 2 + 3, buttons: 0, pointerType: "mouse" }])
    advanceFrames(2)
}

describe("brush cursor shape: a Shape-port Image painted on the board", () => {
    afterEach(() => {
        magerie.clearCustomCursor()
        magerie.setCursorOverride("")
    })

    test("the in-frame ring follows a stroke into the Image that shapes it", () => {
        clearCursorImageCache()
        mountTestHarness(<CursorBoard software={true} />)
        advanceFrames(2)
        const layer = paintLineThenTakeShapeBrush(24)
        // Liveness: the ring is the tip's outline, the short line.
        const before = getPathBounds("brush-cursor-shape-path")
        if (!before || before.width <= 0) throw new Error("liveness: the shape brush shows no outline ring")

        extendLineWithShapeBrush(layer)

        const after = getPathBounds("brush-cursor-shape-path")
        if (!after) throw new Error("the outline ring went away after the stroke")
        // The extension varies with the stroke (24 to 29 px against 13 in a
        // diagnostic x5); a cursor that missed the repaint keeps 13 exactly.
        expect(after.width).toBeGreaterThan(before.width * 1.5)
    })

    test("the OS cursor bitmap follows a stroke into the Image that shapes it", () => {
        clearCursorImageCache()
        let bitmaps: Uint8Array[] = []
        const realSet = magerie.setCustomCursor
        stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
            bitmaps.push(new Uint8Array(buf.slice(0)))
            realSet.call(magerie, buf, w, h, hx, hy, scale)
        })
        mountTestHarness(<CursorBoard software={false} />)
        advanceFrames(2)
        // Radius 24: a 48 px ring, inside the OS cursor's range. Only the
        // shape brush's bitmaps count: the size-6 circle before it inks 12
        // columns, under the guard below.
        const layer = paintLineThenTakeShapeBrush(24, () => { bitmaps = [] })
        mouseBack()
        // Liveness: the OS cursor took the tip's outline, the short line, not
        // the 48 px circle (which inks every column).
        const before = bitmaps[bitmaps.length - 1]
        if (!before || inkedColumns(before) === 0) throw new Error("liveness: the shape brush set no OS cursor bitmap")
        if (inkedColumns(before) >= 40) throw new Error(`liveness: the OS cursor is the circle (${inkedColumns(before)} columns), not the tip`)

        bitmaps = []
        extendLineWithShapeBrush(layer)
        mouseBack()

        const after = bitmaps[bitmaps.length - 1]
        if (!after) throw new Error("the OS cursor kept its bitmap after the stroke")
        // The extension varies with the stroke (21 to 29 columns against 12
        // across 8 runs); a cursor that missed the repaint sets no new bitmap.
        expect(inkedColumns(after)).toBeGreaterThan(inkedColumns(before) * 1.5)
    })
})

/** Columns of a square RGBA bitmap with any opaque-ish pixel. */
function inkedColumns(rgba: Uint8Array): number {
    const size = Math.round(Math.sqrt(rgba.length / 4))
    let n = 0
    for (let x = 0; x < size; x++) {
        for (let y = 0; y < size; y++) {
            if (rgba[(y * size + x) * 4 + 3] > 64) { n++; break }
        }
    }
    return n
}
