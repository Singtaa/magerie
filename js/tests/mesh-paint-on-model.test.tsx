// Paint on the model (docs/design/3d-paint-on-model.md): the 3D editor's
// Paint tool (B) paints with the board's own brush onto the picture wired
// as the material's Albedo. A stroke crosses a UV seam with no gap, faces
// turned away take no paint, Symmetry paints the other side too, the Pixel
// brush sets whole texels, one stroke is one undo step, and the picture's
// layers and alpha lock hold. Brushes that read their neighbours (smudge)
// and a material with nothing to paint say so.

import {
    describeIf, test, expect, afterEach, getText, pressKey, gesture, readTexture, diffPixels, Pixels,
    mountTestHarness, flushAll, advanceFrames, pointerSequence, stubNative, getRect, elementExists, expectElement, moveTo,
} from "./framework"
import React from "react"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import type { MeshSymmetry } from "../src/magerie-mesh"
import { releaseAllMeshes } from "../src/mesh"
import { releaseMeshPaintCache } from "../src/mesh-paint"
import { setBoardClock } from "../src/determinism"
import { MESH_VIEW, host, mountBoard, openEditor, centre, settle, view } from "./mesh-editor-harness"

/** The picture's size: 256 for a stroke, 32 for pixel art. */
let SIZE = 256

/** The Mesh node wired: Picture into Material's Albedo, Material into the Mesh. */
function mountPainted(wired = true, size = 256): void {
    SIZE = size
    const image = createGraphNode({ type: "image", x: 500, y: 400, id: "pic", label: "Skin" })
    image.params = { ...image.params, canvasWidth: SIZE, canvasHeight: SIZE }
    const material = createGraphNode({ type: "material", x: 900, y: 400, id: "mat", label: "Material" })
    const connections: Graph["connections"] = [
        { id: "c1", fromNodeId: "mat", fromPortId: "out-material", toNodeId: "m1", toPortId: "in-material" },
        ...(wired ? [{ id: "c2", fromNodeId: "pic", fromPortId: "out-image", toNodeId: "mat", toPortId: "in-albedo" }] : []),
    ]
    const meshId = mountBoard("m1", [image, material], connections, true)
    // The primitive's faces each cover the whole picture; laid out apart,
    // as a person unwraps before painting.
    if (!magerie.mesh!.apply(meshId, { op: "unwrap" })) throw new Error(magerie.mesh!.lastError() || "no unwrap")
    openEditor()
}

function usePaint(): void {
    pressKey("b", "KeyB")
    settle()
    expect(host.editor!.tool).toBe("paint")
}

/** The picture as the board shows it now. Before its first stroke the
 *  Image node has no canvas yet, and its picture is the new one's: clear. */
function picture(): Pixels {
    const id = host.bridge!.getPaintTarget("pic")?.texId
    return id ? readTexture(id) : new Pixels(SIZE, SIZE, new Uint8Array(SIZE * SIZE * 4), "the clear picture")
}

/** Texels that differ between two pictures. */
function changed(a: Pixels, b: Pixels): number {
    return diffPixels(a, b, 8).count
}

/** The picture's texel under a window point on the model (v runs up, rows down). */
function texelAt(x: number, y: number): { px: number; py: number } {
    const local = view().localPoint(x, y)!
    const hit = view().surfaceAt(local.x, local.y)
    if (!hit) throw new Error(`no surface at ${x}, ${y}`)
    const u = hit.u - Math.floor(hit.u), v = hit.v - Math.floor(hit.v)
    return { px: Math.min(SIZE - 1, Math.floor(u * SIZE)), py: Math.min(SIZE - 1, Math.floor((1 - v) * SIZE)) }
}

function rgbaAt(p: Pixels, t: { px: number; py: number }): [number, number, number, number] {
    const c = p.at(t.px, t.py)
    return [c.r, c.g, c.b, c.a]
}

/** "none", or where two pictures still differ and by how much, beside
 *  where the stroke went: a failure says whether the stray texels sit in
 *  the stroke's band or apart from it. */
function residue(now: Pixels, was: Pixels, stroke: Pixels): string {
    const d = diffPixels(now, was, 8)
    if (d.count === 0) return "none"
    const s = diffPixels(stroke, was, 8)
    const b = d.bounds!, sb = s.bounds
    let sample = ""
    for (let y = b.y; y < b.y + b.height && !sample; y++) {
        for (let x = b.x; x < b.x + b.width && !sample; x++) {
            const c = now.at(x, y), o = was.at(x, y)
            if (Math.max(Math.abs(c.r - o.r), Math.abs(c.g - o.g), Math.abs(c.b - o.b), Math.abs(c.a - o.a)) > 8) {
                sample = `(${x}, ${y}) ${c.r},${c.g},${c.b},${c.a} was ${o.r},${o.g},${o.b},${o.a}`
            }
        }
    }
    const strokeAt = sb ? `${sb.x},${sb.y} ${sb.width}x${sb.height}` : "none"
    return `${d.count} texels (max delta ${d.maxDelta}) in ${b.x},${b.y} ${b.width}x${b.height}, first ${sample}; the stroke: ${s.count} texels in ${strokeAt}`
}

/** Whether a texel moved between two readbacks. */
function moved(a: Pixels, b: Pixels, t: { px: number; py: number }): boolean {
    const x = rgbaAt(a, t), y = rgbaAt(b, t)
    return x.some((c, i) => Math.abs(c - y[i]) > 8)
}

/** The longest a stroke's taper settles after the lift, on the WALL clock
 *  (StrokeCoordinator's WIDTH_CATCHUP_MAX_MS, 150 ms), with room to spare. */
const SETTLE_WALL_MS = 300

/** A stroke, then time for its commit (a stroke settles before it commits,
 *  as on the board). The settle reads the wall clock, not the test's frames:
 *  on a fast box 20 frames pass in 60 ms (D3D11 runs), so it then
 *  waits out SETTLE_WALL_MS without moving the test's clock (a notice lasts
 *  4 s of it), and two more frames let the settle end. Throws when it is still in
 *  flight after that, or still settling (finishing the settle appends its
 *  undo step): a later pixel claim would read the live stroke, not the
 *  committed one. */
function stroke(from: { x: number; y: number }, to: { x: number; y: number }, steps = 16): void {
    gesture({ frameMs: 16 }).down(from.x, from.y).moveTo(to.x, to.y, { steps }).up().run()
    const t0 = Date.now()
    for (let i = 0; i < 20; i++) {
        magerie.advanceTime(50)
        settle()
    }
    if (Date.now() - t0 < SETTLE_WALL_MS) {
        while (Date.now() - t0 < SETTLE_WALL_MS) magerie.forceRender()
        settle()
        settle()
    }
    if (host.bridge!.isStroking()) {
        throw new Error(`the stroke is still in flight after its settle frames (${Date.now() - t0} ms on the wall clock)`)
    }
    const cursor = host.log!.getCursor()
    host.bridge!.finishPendingSettle!()
    settle()
    if (host.log!.getCursor() !== cursor) {
        throw new Error(`the stroke was still settling after its settle frames (${Date.now() - t0} ms on the wall clock)`)
    }
}

function brush(change: Partial<BrushSettings>): void {
    // A plain round brush, black, no pressure: what lands is where the pen went.
    host.brush = { size: 16, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.15, blendMode: "normal", smoothing: 0, ...change }
}

function setSymmetry(axis: MeshSymmetry): void {
    host.editor!.setSymmetry(axis)
    settle()
}

describeIf(MESH_VIEW, "3D editor - paint on the model", () => {
    afterEach(() => {
        host.brush = undefined
        setBoardClock(null)
        releaseMeshPaintCache()
        releaseAllMeshes()
    })

    test("B picks Paint; a stroke across the cube's edge paints both faces with no gap; one undo takes it all back", () => {
        brush({})
        mountPainted()
        usePaint()
        const before = picture()
        const c = centre()
        const steps = host.log!.getCursor()
        // The framed cube's front edge runs down the centre: its two faces
        // are two islands of the picture, so the stroke crosses a seam.
        stroke({ x: c.x - 60, y: c.y + 30 }, { x: c.x + 60, y: c.y + 30 })
        expect(host.log!.getCursor() - steps).toBe(1)
        const after = picture()
        const along: string[] = []
        for (let x = c.x - 45; x <= c.x + 45; x += 5) {
            const t = texelAt(x, c.y + 30)
            if (!moved(before, after, t)) along.push(`${x - c.x}`)
        }
        expect(along.length === 0 ? "painted all along" : `unpainted at ${along.join(", ")}`).toBe("painted all along")
        // Both faces: texels far apart in the picture.
        const left = texelAt(c.x - 40, c.y + 30), right = texelAt(c.x + 40, c.y + 30)
        expect(Math.abs(left.px - right.px) + Math.abs(left.py - right.py)).toBeGreaterThan(SIZE / 8)

        host.log!.undo()
        settle()
        expect(residue(picture(), before, after)).toBe("none")
    })

    test("faces turned away take no paint", () => {
        brush({ size: 40 })
        mountPainted()
        usePaint()
        view().turnTo("z")
        settle()
        const before = picture()
        const c = centre()
        stroke({ x: c.x - 20, y: c.y }, { x: c.x + 20, y: c.y })
        const after = picture()
        expect(moved(before, after, texelAt(c.x, c.y))).toBe(true)
        // The back, under the same screen point: untouched.
        view().turnTo("-z")
        settle()
        expect(moved(before, after, texelAt(c.x, c.y))).toBe(false)
    })

    test("with Symmetry X the stroke lands on the other side too; without, only where it went", () => {
        brush({})
        mountPainted()
        usePaint()
        view().turnTo("z")
        settle()
        const c = centre()
        const at = { x: c.x - 50, y: c.y + 20 }, mirrored = { x: c.x + 50, y: c.y + 20 }
        let before = picture()
        stroke({ x: at.x, y: at.y - 10 }, { x: at.x, y: at.y + 10 }, 6)
        let after = picture()
        expect(moved(before, after, texelAt(at.x, at.y))).toBe(true)
        expect(moved(before, after, texelAt(mirrored.x, mirrored.y))).toBe(false)
        host.log!.undo()
        settle()

        setSymmetry("x")
        before = picture()
        stroke({ x: at.x, y: at.y - 10 }, { x: at.x, y: at.y + 10 }, 6)
        after = picture()
        expect(moved(before, after, texelAt(at.x, at.y))).toBe(true)
        expect(moved(before, after, texelAt(mirrored.x, mirrored.y))).toBe(true)
    })

    test("the pen reaches the model as on the board: a light touch paints a thinner band, a tilted pen a wider one", () => {
        // Size follows pressure (0.2 at none) and grows with tilt (tiltSize 1).
        brush({ size: 10, dynamics: { size: { min: 0.2, max: 1, curve: 1 } }, tiltSize: 1, tiltAngle: 0 })
        mountPainted()
        usePaint()
        view().turnTo("z")
        settle()
        const c = centre()
        /** Texels one pen stroke across the front face changes. */
        const band = (y: number, pen: { pressure: number; tiltX?: number }): number => {
            const before = picture()
            gesture({ pointer: "pen", frameMs: 16 }).down(c.x - 50, y, pen).moveTo(c.x + 50, y, { steps: 16 }).up().run()
            for (let i = 0; i < 20; i++) {
                magerie.advanceTime(50)
                settle()
            }
            return changed(before, picture())
        }
        const light = band(c.y - 60, { pressure: 0.25, tiltX: 0 })
        const firm = band(c.y, { pressure: 1, tiltX: 0 })
        const tilted = band(c.y + 60, { pressure: 1, tiltX: 70 })
        expect(light).toBeGreaterThan(0)
        expect(firm).toBeGreaterThan(light * 1.8)
        expect(tilted).toBeGreaterThan(firm * 1.2)
    })

    test("the Pixel brush at size 1 sets the one texel under the pen of a 32 px picture, in the brush colour, unblended", () => {
        brush({ pixelShape: "square", size: 1, color: { r: 200 / 255, g: 30 / 255, b: 90 / 255 } })
        mountPainted(true, 32)
        usePaint()
        view().turnTo("z")
        settle()
        const c = centre()
        const at = { x: c.x - 30, y: c.y + 25 }
        const before = picture()
        stroke(at, at, 1)
        const after = picture()
        const t = texelAt(at.x, at.y)
        const got = rgbaAt(after, t)
        expect(Math.max(...got.map((c, i) => Math.abs(c - [200, 30, 90, 255][i])))).toBeLessThanOrEqual(1)
        let set = 0
        for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
            if (moved(before, after, { px: t.px + dx, py: t.py + dy })) set++
        }
        expect(set).toBe(1)
    })

    test("a stroke goes on the active layer, and an alpha-locked empty layer takes none", () => {
        brush({ size: 30 })
        mountPainted()
        usePaint()
        const c = centre()
        const shown = picture()
        // A new layer, active: the stroke lands there.
        host.bridge!.imageLayerAction("pic", { type: "add" })
        settle()
        const layers = () => (host.graph!.nodes.find(n => n.id === "pic")!.params as { layers: Array<{ id: string }>; activeLayerId?: string })
        const top = layers().layers[layers().layers.length - 1].id
        stroke({ x: c.x - 40, y: c.y + 30 }, { x: c.x + 40, y: c.y + 30 })
        const painted = picture()
        expect(changed(painted, shown)).toBeGreaterThan(100)
        // Hidden, the picture is as it was: the paint is all on that layer.
        host.bridge!.imageLayerAction("pic", { type: "toggleVisible", layerId: top })
        settle()
        expect(residue(picture(), shown, painted)).toBe("none")
        host.bridge!.imageLayerAction("pic", { type: "toggleVisible", layerId: top })
        // Another empty layer, alpha-locked: nothing to paint over.
        host.bridge!.imageLayerAction("pic", { type: "add" })
        settle()
        const locked = layers().layers[layers().layers.length - 1].id
        host.bridge!.imageLayerAction("pic", { type: "toggleAlphaLock", layerId: locked })
        settle()
        const withFirst = picture()
        expect(changed(withFirst, shown)).toBeGreaterThan(100)
        stroke({ x: c.x - 40, y: c.y + 60 }, { x: c.x + 40, y: c.y + 60 })
        expect(changed(picture(), withFirst)).toBe(0)
    })

    test("the board's brush ring is over the model before the first stroke, at the brush's size, and goes over empty space", () => {
        brush({ size: 20 })
        // A ring up to 128 px is the OS cursor bitmap BrushCursor hands the OS.
        const seen: { ring: number | null; cleared: number } = { ring: null, cleared: 0 }
        // Read through a call: a write inside the stub is one TS cannot see.
        const ringWidth = (): number | null => seen.ring
        const realSet = magerie.setCustomCursor
        const realClear = magerie.clearCustomCursor
        stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
            seen.ring = w
            realSet.call(magerie, buf, w, h, hx, hy, scale)
        })
        stubNative(magerie, "clearCustomCursor", () => {
            seen.cleared++
            realClear.call(magerie)
        })
        try {
            mountPainted()
            usePaint()
            const c = centre()
            moveTo(c.x, c.y)
            settle()
            // The bitmap is in device pixels; the diameter is twice the size.
            expect(ringWidth()).toBe(Math.round(20 * 2 * magerie.getDevicePixelRatio()))
            // Left of the framed cube, at its height: sky, no surface.
            const r = getRect("mesh-editor-viewport")
            expect(view().surfaceAt(60, c.y - r.y)).toBeNull()
            const before = seen.cleared
            moveTo(r.x + 60, c.y)
            settle()
            expect(seen.cleared).toBeGreaterThan(before)
            // And back over the model, the ring again.
            seen.ring = null
            moveTo(c.x, c.y)
            settle()
            expect(ringWidth()).toBe(Math.round(20 * 2 * magerie.getDevicePixelRatio()))
        } finally {
            magerie.clearCustomCursor()
        }
    })

    test("the board's colour swatch is in the editor's title bar while Paint is on, and only then", () => {
        brush({})
        mountPainted()
        // Select first: the editor's tools, no swatch.
        expect(host.editor!.tool).not.toBe("paint")
        expect(elementExists("titlebar-tools-pill")).toBe(true)
        expect(elementExists("titlebar-color-swatch")).toBe(false)
        usePaint()
        expectElement("titlebar-color-swatch").toBeVisible()
        expectElement("titlebar-color-swatch").toBeInsideOf("titlebar-tools-pill")
        pressKey("q", "KeyQ")
        settle()
        expect(host.editor!.tool).toBe("select")
        expect(elementExists("titlebar-color-swatch")).toBe(false)
    })

    test("the selected object's outline is off while Paint is on, and back after", () => {
        brush({})
        mountPainted()
        // Pixels of the outline's ink (MeshView.h, kInkSilhouette: 0.95,
        // 0.62, 0.13) on a row through the cube's left side.
        const outline = (): number => {
            const c = centre()
            const r = getRect("mesh-editor-viewport")
            let n = 0
            for (let x = Math.round(r.x + 20); x < Math.round(c.x); x++) {
                const p = magerie.readPixel(x, Math.round(c.y))
                if (p && Math.abs(p.r - 242) < 30 && Math.abs(p.g - 158) < 30 && Math.abs(p.b - 33) < 30) n++
            }
            return n
        }
        // The trigger: selected under Select, the outline drawn.
        expect(host.editor!.tool).not.toBe("paint")
        expect(outline()).toBeGreaterThan(0)
        usePaint()
        expect(outline()).toBe(0)
        pressKey("q", "KeyQ")
        settle()
        expect(host.editor!.tool).toBe("select")
        expect(outline()).toBeGreaterThan(0)
    })

    test("Smudge says it paints on the board only, and paints nothing", () => {
        brush({ blendMode: "smudge" })
        mountPainted()
        usePaint()
        const shown = picture()
        const c = centre()
        // The press says it. Read at once: the notice goes after 4 s, and a
        // stroke's settle frames on a loaded machine take that long.
        pointerSequence([{ type: "down", x: c.x - 40, y: c.y + 30, pressure: 1 }])
        settle()
        expect(getText("mesh-editor-notice-text")).toContain("Smudge")
        pointerSequence([{ type: "up", x: c.x - 40, y: c.y + 30, pressure: 1 }])
        stroke({ x: c.x - 40, y: c.y + 30 }, { x: c.x + 40, y: c.y + 30 })
        expect(changed(picture(), shown)).toBe(0)
    })

    test("with nothing wired into the material's Albedo the press says what to wire", () => {
        brush({})
        mountPainted(false)
        usePaint()
        const c = centre()
        stroke({ x: c.x - 40, y: c.y + 30 }, { x: c.x + 40, y: c.y + 30 })
        expect(getText("mesh-editor-notice-text")).toContain("Albedo")
    })

    test("over a model with nothing to paint the arrow shows, not the ring; over a wired one, the ring", () => {
        brush({ size: 20 })
        const seen = { ring: 0, cleared: 0 }
        const counts = () => ({ ...seen })
        const realSet = magerie.setCustomCursor
        const realClear = magerie.clearCustomCursor
        stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
            seen.ring++
            realSet.call(magerie, buf, w, h, hx, hy, scale)
        })
        stubNative(magerie, "clearCustomCursor", () => {
            seen.cleared++
            realClear.call(magerie)
        })
        try {
            for (const wired of [false, true]) {
                mountPainted(wired)
                usePaint()
                const c = centre()
                const r = getRect("mesh-editor-viewport")
                // From the sky onto the model: the trigger is a surface under the pointer.
                moveTo(r.x + 60, c.y)
                settle()
                const local = view().localPoint(c.x, c.y)!
                expect(view().surfaceAt(local.x, local.y)).not.toBeNull()
                seen.ring = 0
                moveTo(c.x, c.y)
                settle()
                expect(counts().ring > 0 ? "ring" : "arrow").toBe(wired ? "ring" : "arrow")
                releaseAllMeshes()
            }
        } finally {
            magerie.clearCustomCursor()
        }
    })

    test("a stroke not yet committed when the board closes commits before the board's history goes", () => {
        brush({ size: 24 })
        mountPainted()
        usePaint()
        const c = centre()
        // The board's clock stands still. The taper ages each dab on it: with
        // the wall clock, samples slower than its 150 ms (a loaded machine's
        // readbacks) left no dab young at the lift, nothing to settle, and the
        // stroke committed at its end. Frozen, the settle waits for the close.
        const frozen = Date.now()
        setBoardClock(() => frozen)
        // Samples with no frame time between them: the stroke's end (read
        // from the live pointer at a frame) and its commit are still to come.
        const shown = picture()
        const steps = host.log!.getState().undoCount
        const sample = (kind: "down" | "move" | "up", x: number) => {
            pointerSequence([{ type: kind, x, y: c.y + 30, pressure: 1 }])
            magerie.forceRender()
            magerie.readPixel(Math.round(x), Math.round(c.y + 30))
        }
        sample("down", c.x - 40)
        for (let i = 1; i <= 16; i++) sample("move", c.x - 40 + 5 * i)
        sample("up", c.x + 40)
        advanceFrames(4)
        // The trigger: the stroke is on the picture, its undo step not yet made.
        expect(changed(shown, picture())).toBeGreaterThan(0)
        expect(host.log!.getState().undoCount).toBe(steps)
        let failure = ""
        try {
            mountTestHarness(<View />)
            flushAll()
        } catch (e) {
            failure = e instanceof Error ? e.message : String(e)
        }
        expect(failure).toBe("")
    })
}, { platformGated: !MESH_VIEW })
