// Brush Cursor Tests
// Verifies that the brush cursor overlay shows/hides correctly with tool mode.
// The cursor uses a hybrid approach:
// - Small brushes (≤128px): Hardware cursor (no software element rendered)
// - Large brushes (>128px): Hardware crosshair + software circle overlay

import React, { useState } from "react"
import { View, Pressable } from "magerie-react"
import { describe, test, expect, beforeEach, advanceFrames, expectElement, flushAll, getTextElement, pointerSequence } from "./framework"
import { mountTestHarness, getElement, getRect, getText, click } from "./framework/utils"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import { getShapeOutline, transformOutline } from "../src/brush"
import { livePointerCatchup } from "../src/node-graph/hooks/paintLivePointer"

// Test Graph

function createImageTestGraph(): Graph {
    // createGraphNode, not a hand-rolled literal: image nodes need their
    // default params (layers) for the paint session to bootstrap in the
    // e2e painted-width test.
    const img = createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 })
    return { nodes: [img], connections: [] }
}

// Test Wrapper with Tool Mode Toggle

function BrushCursorTestHarness({
    initialToolMode = "select" as ToolMode,
    brushSettings,
    brushShapeCursor,
    softwareBrushCursor,
}: {
    initialToolMode?: ToolMode
    brushSettings?: BrushSettings
    brushShapeCursor?: boolean
    softwareBrushCursor?: boolean
}) {
    const [toolMode, setToolMode] = useState<ToolMode>(initialToolMode)

    return (
        <View style={{ flex: 1 }}>
            <NodeGraph
                initialGraph={createImageTestGraph()}
                toolMode={toolMode}
                brushSettings={brushSettings}
                brushShapeCursor={brushShapeCursor}
                softwareBrushCursor={softwareBrushCursor}
            />
            {/* Pressable buttons to toggle tool mode from tests */}
            <Pressable testID="set-brush" onPress={() => setToolMode("brush")}>
                <View style={{ width: 1, height: 1 }} />
            </Pressable>
            <Pressable testID="set-select" onPress={() => setToolMode("select")}>
                <View style={{ width: 1, height: 1 }} />
            </Pressable>
        </View>
    )
}

/** Under the 128px hardware-cursor ceiling, so the hardware path claims it and
 *  no software element renders - which is exactly the case a captured frame
 *  cannot use. Radius 15 = the stroke-feel demo's ink brush. */
const SMALL_BRUSH: BrushSettings = {
    size: 15,
    color: { r: 0.1, g: 0.11, b: 0.14 },
    opacity: 1.0,
    spacing: 0.05,
    blendMode: "normal",
}

// Large brush settings to force software cursor path (>128px at scale 1)
const LARGE_BRUSH: BrushSettings = {
    size: 200,
    color: { r: 0, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.15,
    blendMode: "normal",
}

// Tests

describe("BrushCursor", () => {
    beforeEach(() => {
        mountTestHarness(<BrushCursorTestHarness />)
    })

    test("cursor is hidden in select mode", () => {
        const debugEl = getTextElement("debug-brush-cursor")
        expect(debugEl.getText()).toBe("hidden")
    })

    test("cursor element does not render in select mode", () => {
        const cursorEl = magerie.findElementByTestId("brush-cursor")
        expect(cursorEl).toBe(undefined)
    })

    test("cursor becomes visible when switching to brush mode", () => {
        click("set-brush")
        const debugEl = getTextElement("debug-brush-cursor")
        expect(debugEl.getText()).toBe("visible")
    })

    test("small brush uses hardware cursor (no software element)", () => {
        // Default brush size (12px) is below hardware cursor threshold (128px)
        click("set-brush")
        const cursorEl = magerie.findElementByTestId("brush-cursor")
        // Software element should NOT render — hardware cursor handles it
        expect(cursorEl).toBe(undefined)
        // But debug state still shows "visible" (brush mode is active)
        expect(getText("debug-brush-cursor")).toBe("visible")
    })

    test("cursor hides when switching back to select mode", () => {
        click("set-brush")
        expect(getText("debug-brush-cursor")).toBe("visible")

        click("set-select")
        expect(getText("debug-brush-cursor")).toBe("hidden")
    })
})

describe("BrushCursor initial state", () => {
    test("starts visible when initial toolMode is brush", () => {
        mountTestHarness(<BrushCursorTestHarness initialToolMode="brush" />)
        expect(getText("debug-brush-cursor")).toBe("visible")
    })

    test("small brush starts with hardware cursor (no software element)", () => {
        mountTestHarness(<BrushCursorTestHarness initialToolMode="brush" />)
        // Hardware cursor active, no software element
        const cursorEl = magerie.findElementByTestId("brush-cursor")
        expect(cursorEl).toBe(undefined)
        expect(getText("debug-brush-cursor")).toBe("visible")
    })
})

describe("BrushCursor software fallback", () => {
    test("large brush renders software cursor element", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={LARGE_BRUSH} />
        )
        // Large brush (200px) exceeds hardware cursor threshold, so software element renders
        const cursorEl = magerie.findElementByTestId("brush-cursor")
        expect(cursorEl).not.toBe(undefined)
    })

    test("large brush software cursor takes no press: a hit-test at its centre reaches the board under it", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={LARGE_BRUSH} />
        )
        const node = getElement("node-img1").getScreenRect()
        const x = node.x + node.width / 2, y = node.y + node.height / 2
        pointerSequence([{ type: "move", x, y }])
        flushAll()
        advanceFrames(2)
        // Liveness: the software cursor is drawn, over the point.
        const ring = getElement("brush-cursor").getScreenRect()
        expect(ring.width > 100 && x > ring.x && x < ring.x + ring.width && y > ring.y && y < ring.y + ring.height
            ? "over the point" : `ring at ${JSON.stringify(ring)}, point ${x},${y}`).toBe("over the point")
        // Under a paint tool a node's body stands down, so the press is the
        // board's: the cursor must not take it first.
        const path = magerie.hitTestPath(x, y)
        expect(path.some(id => id.startsWith("brush-cursor")) || !path.includes("node-graph")
            ? `the press hits ${path.join(" > ")}` : "through the cursor to the board").toBe("through the cursor to the board")
    })
})

// The software ring and a delivery backlog (#767). macOS can replay a pointer
// backlog after a stroke (docs/stroke-input-pipeline.md); a replayed move
// describes where the pointer WAS. The OS-drawn small-brush cursor is always
// live; the software ring placed from replayed moves walked back along the
// stroke after every lift ("only at very large sizes"). A replayed move must
// put the ring at the live pointer; a fresh one at the event.

describe("BrushCursor and a replayed pointer backlog (#767)", () => {
    test("a replayed move puts the ring at the live pointer, a fresh move at the event", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={LARGE_BRUSH} />
        )
        const center = () => {
            magerie.forceRender()
            const r = getRect("brush-cursor")
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        }
        // Same clock for "now" and the event timestamps (seconds since boot).
        livePointerCatchup._setUptimeForTests(() => 1000)
        livePointerCatchup.setPointerSource(() => ({ x: 600, y: 300, buttons: 0 }))
        try {
            // Liveness: a fresh move (age 0) places the ring at the event,
            // so the probe reads where the ring is.
            pointerSequence([{ type: "move", x: 400, y: 420, timestamp: 1000 }])
            expect(center()).toEqual({ x: 400, y: 420 })
            // A move delivered half a second late (replay): the ring goes to
            // the live pointer, not back to where the pointer was.
            pointerSequence([{ type: "move", x: 380, y: 440, timestamp: 999.5 }])
            expect(center()).toEqual({ x: 600, y: 300 })
            // Delivery catches up: fresh again, the event places the ring.
            pointerSequence([{ type: "move", x: 610, y: 310, timestamp: 1000 }])
            expect(center()).toEqual({ x: 610, y: 310 })
        } finally {
            livePointerCatchup._setUptimeForTests(null)
            livePointerCatchup.setPointerSource(null)
        }
    })
})

// A stroke whose pointer capture is lost (the window lost focus, a modal took
// the pointer) gets no Up. Before #767 nothing ended it off the Mac physical-
// lift path: undo stayed swallowed, autosave deferred, and the hover path kept
// painting. It must end at the loss, keeping what was painted.

describe("A stroke ends when its pointer capture is lost (#767)", () => {
    test("the stroke ends at the loss: the ring returns and later moves paint nothing", () => {
        const red: BrushSettings = { size: 70, color: { r: 255, g: 0, b: 0 }, opacity: 1.0, spacing: 0.05, blendMode: "normal" }
        mountTestHarness(<BrushCursorTestHarness initialToolMode="brush" brushSettings={red} />)
        const node = getRect("node-img1")
        const y = node.y + node.height / 2
        const pen = { pressure: 1, tiltX: 0.0001 }
        const redColumns = (): number => {
            const ids = JSON.parse((getElement("debug-native-canvas-ids") as unknown as { getText(): string }).getText() || "{}") as Record<string, string>
            if (!ids["img1"]) return -1
            const px = magerie.gpu!.readbackTexture(magerie.canvas!.get(ids["img1"])!.compositeTextureId())!
            const row = Math.round(px.height / 2)
            let n = 0
            for (let x = Math.round(px.width * 0.75); x < px.width; x++) {
                const i = (row * px.width + x) * 4
                if (px.data[i + 1] < 100 && Math.max(px.data[i], px.data[i + 2]) > 150) n++
            }
            return n
        }
        pointerSequence([{ type: "down", x: node.x + 20, y, ...pen }])
        pointerSequence([{ type: "move", x: node.x + 30, y, ...pen }])
        magerie.forceRender()
        // Liveness: a stroke is live and the right quarter of the canvas is
        // still unpainted.
        expect(getText("debug-brush-stroking")).toBe("true")
        expect(redColumns()).toBe(0)

        magerie.injectPointerCaptureLoss()
        flushAll()
        advanceFrames(2)
        pointerSequence([{ type: "move", x: node.x + node.width - 10, y, ...pen }])
        magerie.forceRender()
        advanceFrames(2)
        expect(getText("debug-brush-stroking")).toBe("false")
        expect(magerie.findElementByTestId("brush-cursor")).not.toBe(undefined)
        expect(redColumns()).toBe(0)
    })
})

// Size Max dynamics: the ring must reflect the largest dab the brush lays
// down. BrushSettings.size is a RADIUS (StrokeCoordinator resolves dab radius
// = size * evalMapping(dynamics.size, p); native Canvas dab() takes a radius),
// so ring diameter = 2 * size * sizeMax. Stay on the software-cursor path
// (diameter > 128px) so the element renders and its width is measurable.

// Base 300px keeps both the full ring (300) and the 0.5× ring (150) above the
// 128px hardware/software threshold, so both render a measurable element.
const sizedBrush = (size: number, sizeMax?: number): BrushSettings => ({
    size,
    color: { r: 0, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.15,
    blendMode: "normal",
    ...(sizeMax !== undefined
        ? { dynamics: { size: { min: 0.2, max: sizeMax, curve: 1 } } }
        : {}),
})

describe("BrushCursor Size Max dynamics", () => {
    test("Size Max scales the cursor footprint relative to no dynamics", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(300)} />
        )
        const full = getRect("brush-cursor").width

        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(300, 0.5)} />
        )
        const half = getRect("brush-cursor").width

        // Same base size + viewport scale; only Size Max differs. Before the fix
        // both rendered identical rings (dynamics ignored) → ratio 1.0.
        expect(half / full).toBeCloseTo(0.5, 2)
    })

    test("Size Max 1.0 leaves the default footprint unchanged", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(300)} />
        )
        const noDynamics = getRect("brush-cursor").width

        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(300, 1)} />
        )
        const maxOne = getRect("brush-cursor").width

        // sizeMax 1 (the default) must not shrink the ring vs. no dynamics.
        expect(maxOne).toBeCloseTo(noDynamics, 2)
    })
})

// Cursor matches the painted footprint (the "ring lies" bug): size is a
// screen-px RADIUS and painting is screen-constant (stroke start divides size
// by viewportScale — usePainting), so the ring must be diameter = 2 * size *
// sizeMax with NO viewportScale factor. The old formula (size * sizeMax *
// viewportScale) was half the painted width at zoom 1 and drifted with zoom.

describe("BrushCursor matches the painted footprint", () => {
    test("software ring diameter is 2 x size (radius -> diameter)", () => {
        // No dynamics -> multiplier 1. Radius 100 must render a 200px ring.
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(100)} />
        )
        expect(getRect("brush-cursor").width).toBeCloseTo(200, 0)
    })

    test("ring is zoom-invariant, matching screen-constant painting", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(100)} />
        )
        const before = getRect("brush-cursor").width
        const nodeBefore = getRect("node-img1").width

        // Zoom in 50% through the real magnify path...
        magerie.injectMagnifyOnElement("node-graph", 0.5)
        advanceFrames(3)
        // ...liveness gate: the zoom actually happened (node grew on screen).
        const nodeAfter = getRect("node-img1").width
        if (nodeAfter <= nodeBefore * 1.2) {
            throw new Error(
                `magnify did not zoom the viewport (node width ${nodeBefore} -> ${nodeAfter})`
            )
        }

        // Force a BrushCursor re-render so a scale-dependent formula would
        // recompute (the old bug also went STALE between renders — without
        // this toggle the old code passes for free).
        click("set-select")
        click("set-brush")

        const after = getRect("brush-cursor").width
        // Painted strokes are screen-constant under zoom, so the ring must be
        // too. The old formula multiplied viewportScale -> 1.5x here.
        expect(after).toBeCloseTo(before, 0)
    })

    test("e2e: painted stroke width equals the ring formula", () => {
        // Radius 20, no dynamics, full pressure -> painted diameter 40 screen
        // px on the image node. Measured in the native session's composite
        // texture (the debug-native-canvas-ids pattern) and converted to
        // screen px via the node's uniform letterbox scale at zoom 1.
        const red: BrushSettings = {
            size: 20,
            color: { r: 255, g: 0, b: 0 },
            opacity: 1.0,
            spacing: 0.05,
            blendMode: "normal",
        }
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={red} />
        )
        // Horizontal stroke through the node center at full pressure. The
        // sub-threshold tilt classifies the stroke as PEN: mouse strokes get
        // the synthetic taper whose width-catch-up floor never converges in
        // an instant injected stroke (paints ~75% width in tests only).
        paintStrokeOnNode("img1", 120, 0, { pressure: 1, steps: 20, tiltX: 0.0001 })
        advanceFrames(3)

        // Liveness gate: the stroke actually spun up a native session.
        const idsEl = getTextElement("debug-native-canvas-ids") as unknown as { getText(): string }
        const ids = JSON.parse(idsEl.getText() || "{}") as Record<string, string>
        const canvasId = ids["img1"]
        if (!canvasId) {
            throw new Error("liveness: no native canvas session on img1 — the stroke never fired")
        }
        const texId = magerie.canvas!.get(canvasId)!.compositeTextureId()
        const pixels = magerie.gpu!.readbackTexture(texId)
        if (!pixels) throw new Error("composite readback failed")

        // Scan the vertical column at the texture's center. Channel-ORDER-
        // INVARIANT red detector (Windows readback returns RGBA, Mac raw
        // BGRA — see the BGRA readback seam note): red has one high chroma
        // channel and a low green either way.
        const cx = Math.round(pixels.width / 2)
        let minY = -1
        let maxY = -1
        for (let y = 0; y < pixels.height; y++) {
            const idx = (y * pixels.width + cx) * 4
            const c0 = pixels.data[idx]
            const g = pixels.data[idx + 1]
            const c2 = pixels.data[idx + 2]
            if (g < 100 && Math.max(c0, c2) > 150) {
                if (minY < 0) minY = y
                maxY = y
            }
        }
        if (minY < 0) throw new Error("liveness: session exists but no red pixels in the composite")

        // Node is 200 world px; texture spans it uniformly; zoom 1.
        const paintedWidth = (maxY - minY + 1) * (200 / pixels.width)

        // Ring formula: 2 * size * sizeMax = 40. Band tolerates dab-edge AA /
        // softness but cleanly rejects the old half-size ring (20) and any
        // future radius<->diameter drift (80).
        if (paintedWidth < 32 || paintedWidth > 48) {
            throw new Error(
                `painted stroke width ${paintedWidth.toFixed(1)}px does not match the cursor ` +
                `ring formula (2 x size = 40px). Cursor and painted footprint have drifted.`
            )
        }
    })
})

// Shape-outline cursor: with a shape texture the cursor shows the dab
// silhouette (50%-of-max level set of the mask, GREEN channel — matches the
// stamp kernel's red-channel mask on grayscale assets and survives the
// RGBA/BGRA readback seam) instead of a circle.

/** Synthetic shape: a 64x64 texture with a filled 32x32 white square in the
 *  middle (borders transparent black). Outline should hug the square. */
function makeSquareShapeTexture(): string {
    const w = 64
    const bytes = new Uint8Array(w * w * 4)
    for (let y = 16; y < 48; y++) {
        for (let x = 16; x < 48; x++) {
            const i = (y * w + x) * 4
            bytes[i] = 255; bytes[i + 1] = 255; bytes[i + 2] = 255; bytes[i + 3] = 255
        }
    }
    return magerie.gpu!.createTextureFromRGBA(bytes, w, w)
}

describe("BrushCursor shape outline", () => {
    test("outline extraction hugs the mask's level set", () => {
        const texId = makeSquareShapeTexture()
        const outline = getShapeOutline(texId)
        if (!outline || outline.length === 0) throw new Error("no outline extracted from square shape")
        let maxAbs = 0
        let maxX = 0
        for (const loop of outline) {
            for (let i = 0; i < loop.length; i += 2) {
                maxAbs = Math.max(maxAbs, Math.abs(loop[i]), Math.abs(loop[i + 1]))
                maxX = Math.max(maxX, Math.abs(loop[i]))
            }
        }
        // Square spans ±0.25 of the quad; allow one grid cell of slack.
        if (maxAbs > 0.3) throw new Error(`outline escapes the mask (maxAbs ${maxAbs.toFixed(3)} > 0.3)`)
        if (maxX < 0.2) throw new Error(`outline did not reach the square edge (maxX ${maxX.toFixed(3)} < 0.2)`)
    })

    test("a Shape texture over 1024 is read through a downsize: the same outline, no full readback (#1310)", () => {
        const gpu = magerie.gpu!
        const small = makeSquareShapeTexture()
        const big = gpu.resizeTexture(small, 4096, 4096)
        expect(gpu.getTextureSize(big)).toEqual({ width: 4096, height: 4096 })
        const read: number[] = []
        const real = gpu.readbackTexture
        gpu.readbackTexture = ((id: string) => {
            const s = gpu.getTextureSize(id)
            read.push(s ? Math.max(s.width, s.height) : -1)
            return real.call(gpu, id)
        }) as typeof gpu.readbackTexture
        let outline: ReturnType<typeof getShapeOutline> = null
        try {
            outline = getShapeOutline(big)
        } finally {
            gpu.readbackTexture = real
            gpu.releaseTexture(big)
        }
        // Liveness: the outline was built, from one read at the cap.
        expect(read).toEqual([1024])
        const extent = (o: NonNullable<typeof outline>) => Math.max(...o.flatMap(loop => [...loop].map(Math.abs)))
        const reference = getShapeOutline(small)!
        expect(Math.abs(extent(outline!) - extent(reference)) < 0.03).toBe(true)
    })

    test("transformOutline applies roundness and rotation", () => {
        const texId = makeSquareShapeTexture()
        const outline = getShapeOutline(texId)!
        const extents = (loops: ReturnType<typeof transformOutline>) => {
            let ex = 0, ey = 0
            for (const loop of loops) {
                for (let i = 0; i < loop.length; i += 2) {
                    ex = Math.max(ex, Math.abs(loop[i]))
                    ey = Math.max(ey, Math.abs(loop[i + 1]))
                }
            }
            return { ex, ey }
        }
        const base = extents(outline)
        const squashed = extents(transformOutline(outline, { roundness: 0.5 }))
        expect(squashed.ey / base.ey).toBeCloseTo(0.5, 1)
        expect(squashed.ex).toBeCloseTo(base.ex, 1)
        // 90° rotation swaps the squashed axes.
        const rotated = extents(transformOutline(outline, { roundness: 0.5, rotation: Math.PI / 2 }))
        expect(rotated.ex / base.ex).toBeCloseTo(0.5, 1)
    })

    test("software cursor renders the shape path for a shape brush, circle otherwise", () => {
        const texId = makeSquareShapeTexture()
        const shapeBrush: BrushSettings = {
            ...sizedBrush(100),
            shapeTextureId: texId,
        }
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={shapeBrush} />
        )
        if (!magerie.findElementByTestId("brush-cursor-shape-path")) {
            throw new Error("shape brush did not render the shape outline cursor path")
        }

        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={sizedBrush(100)} />
        )
        if (!magerie.findElementByTestId("brush-cursor-circle-path")) {
            throw new Error("plain brush did not render the circle cursor path")
        }
    })

    test("Shape Cursor setting off forces the circle even for a shape brush", () => {
        const texId = makeSquareShapeTexture()
        const shapeBrush: BrushSettings = {
            ...sizedBrush(100),
            shapeTextureId: texId,
        }
        mountTestHarness(
            <BrushCursorTestHarness
                initialToolMode="brush"
                brushSettings={shapeBrush}
                brushShapeCursor={false}
            />
        )
        if (!magerie.findElementByTestId("brush-cursor-circle-path")) {
            throw new Error("brushShapeCursor=false did not fall back to the circle cursor")
        }
        if (magerie.findElementByTestId("brush-cursor-shape-path")) {
            throw new Error("shape outline still rendered with brushShapeCursor=false")
        }
    })

    test("unresolvable shape texture falls back to the circle", () => {
        const ghost: BrushSettings = {
            ...sizedBrush(100),
            shapeTextureId: "no-such-texture-id",
        }
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={ghost} />
        )
        if (!magerie.findElementByTestId("brush-cursor-circle-path")) {
            throw new Error("fallback circle cursor missing for unresolvable shape texture")
        }
    })
})

// softwareOnly: the ring a CAPTURED frame needs
//
// An OS cursor is composited after the framebuffer is read back, so anything
// that captures its own frames (the demo-video recorder) gets no brush
// indicator from the hardware path, and the software one draws only above
// 128 px. `softwareBrushCursor` draws the app's own ring in-frame instead, at
// every size and during the stroke. Without these the recorded Handbook clips
// show a bare arrow.

describe("BrushCursor softwareOnly", () => {
    test("small brush renders the software ring, where the hardware path renders none", () => {
        // Control: the SAME brush without the flag is the hardware path, and
        // pins that this test is not just measuring a large brush.
        mountTestHarness(<BrushCursorTestHarness initialToolMode="brush" brushSettings={SMALL_BRUSH} />)
        expect(magerie.findElementByTestId("brush-cursor")).toBe(undefined)

        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={SMALL_BRUSH} softwareBrushCursor />
        )
        expect(magerie.findElementByTestId("brush-cursor")).not.toBe(undefined)

        // ...and it TRACKS the pointer: the ring sits at the origin until a
        // move writes the SharedValues, so a bare "the element exists" would
        // pass on a ring stranded in the corner of every recorded frame.
        // (`toBeVisible` is not usable on it - the occlusion heuristic counts
        // the full-bleed `node-graph-world` as covering a later sibling - which
        // is why the large-brush tests above measure rects too.)
        expectElement("brush-cursor").toHaveNonZeroSize()
        const r = getRect("node-img1")
        const px = r.x + r.width / 2
        const py = r.y + r.height / 2
        pointerSequence([{ type: "move", x: px, y: py }], { flush: "none" })
        advanceFrames(2)
        const ring = getRect("brush-cursor")
        expect(Math.round(ring.x + ring.width / 2)).toBe(Math.round(px))
        expect(Math.round(ring.y + ring.height / 2)).toBe(Math.round(py))
    })

    test("ring diameter is 2 x size, same as the painted footprint", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={SMALL_BRUSH} softwareBrushCursor />
        )
        // SMALL_BRUSH.size is a RADIUS; dynamics.size.max is 1 here.
        expect(Math.round(getRect("brush-cursor").width)).toBe(SMALL_BRUSH.size * 2)
    })

    test("ring stays up DURING a stroke", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="brush" brushSettings={SMALL_BRUSH} softwareBrushCursor />
        )
        // Liveness: the stroke has to actually start, or "still visible" is
        // true for free. brushStroking is only set by a real press.
        const r = getRect("node-img1")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 12, y: cy + 8 },
        ], { flush: "none" })
        advanceFrames(2)
        expect(getText("debug-brush-stroking")).toBe("true")
        expect(magerie.findElementByTestId("brush-cursor")).not.toBe(undefined)

        pointerSequence([{ type: "up", x: cx + 12, y: cy + 8 }], { flush: "none" })
        advanceFrames(2)
    })

    test("select mode still has no ring", () => {
        mountTestHarness(
            <BrushCursorTestHarness initialToolMode="select" brushSettings={SMALL_BRUSH} softwareBrushCursor />
        )
        expect(magerie.findElementByTestId("brush-cursor")).toBe(undefined)
    })
})

// The ring follows the pointer under EVERY brush tool. NodeGraph draws it for
// the whole brush-tool set, but the pointer-move handler that positions it kept
// its own copy of the list and left out "spot": under Spot Removal (J) the ring
// froze wherever the previous tool left it (found recording the retouch clip).
// Both now read one list (document/toolMode.ts), and this walks all of it.

describe("BrushCursor follows the pointer under every brush tool", () => {
    for (const mode of ["brush", "eraser", "smudge", "clone", "heal", "spot"] as ToolMode[]) {
        test(`${mode}: the ring tracks a pointer move`, () => {
            mountTestHarness(
                <BrushCursorTestHarness initialToolMode={mode} brushSettings={LARGE_BRUSH} softwareBrushCursor />
            )
            advanceFrames(2)
            const centre = () => {
                const r = getRect("brush-cursor")
                return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
            }
            pointerSequence([{ type: "move", x: 300, y: 260 }], { flush: "none" })
            advanceFrames(2)
            const a = centre()
            pointerSequence([{ type: "move", x: 420, y: 340 }], { flush: "none" })
            advanceFrames(2)
            const b = centre()
            // Liveness: the ring is on screen under this tool at all.
            expect(getText("debug-brush-cursor")).toBe("visible")
            // It moved by the pointer's delta, not a frozen position.
            expect(Math.abs((b.x - a.x) - 120) < 2).toBe(true)
            expect(Math.abs((b.y - a.y) - 80) < 2).toBe(true)
        })
    }
})
