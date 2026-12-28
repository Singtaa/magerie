// Native canvas binding: N1 acceptance.
//
// Pins the end-to-end behavior of `magerie.canvas.*`: handle lifecycle
// (create/get/release), layer ops (add/list/move/props), active-layer state,
// and texture-id passthrough, against the real native binding (no mock), so a
// regression in the C++ side or the binding glue fails here loudly.
//
// Later phases (N2 paint, N4 history, N5 selection, N6 persistence) add their
// acceptance tests as those slots fill in.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

describe("magerie.canvas (N1)", () => {
    test("binding is registered on the magerie global", () => {
        // If this fires, either the C++ build didn't pick up
        // CanvasBindings.cpp or CanvasRegistry isn't wired into App.
        expect(typeof magerie).not.toBe("undefined")
        expect(magerie.canvas).toBeDefined()
    })

    test("create() returns a handle with stable id and dimensions", () => {
        const handle = magerie.canvas!.create(256, 128)
        expect(handle).not.toBeNull()
        // Id prefix is part of the contract — see `CanvasRegistry::CreateCanvas`.
        expect(handle!.id.startsWith("canvas-")).toBe(true)
        expect(handle!.width).toBe(256)
        expect(handle!.height).toBe(128)
        handle!.release()
    })

    test("get() resolves the same canvas by id; null after release", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const id = handle.id
        const second = magerie.canvas!.get(id)
        expect(second).not.toBeNull()
        expect(second!.id).toBe(id)
        handle.release()
        expect(magerie.canvas!.get(id)).toBeNull()
    })

    test("list() includes the canvas while live, excludes after release", () => {
        const handle = magerie.canvas!.create(8, 8)!
        expect(magerie.canvas!.list()).toContain(handle.id)
        handle.release()
        expect(magerie.canvas!.list()).not.toContain(handle.id)
    })

    test("create() rejects non-positive dimensions", () => {
        expect(magerie.canvas!.create(0, 16)).toBeNull()
        expect(magerie.canvas!.create(16, 0)).toBeNull()
        expect(magerie.canvas!.create(-1, 16)).toBeNull()
    })

    test("addLayer assigns a unique id and seeds defaults", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layerId = handle.addLayer()
        // Id format is `<canvasId>:layer-<n>` — see `Canvas::AddLayer`.
        expect(layerId.includes(":layer-")).toBe(true)
        const props = handle.getLayerProps(layerId)
        expect(props).not.toBeNull()
        expect(props!.visible).toBe(true)
        expect(props!.opacity).toBe(1)
        expect(props!.blendMode).toBe("normal")
        expect(props!.locked).toBe(false)
        expect(props!.alphaLock).toBe(false)
        expect(props!.clippingMask).toBe(false)
        handle.release()
    })

    test("addLayer with explicit props uses them; missing fields default", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layerId = handle.addLayer({ name: "Background", opacity: 0.5, blendMode: "multiply" })
        const props = handle.getLayerProps(layerId)!
        expect(props.name).toBe("Background")
        expect(props.opacity).toBe(0.5)
        expect(props.blendMode).toBe("multiply")
        expect(props.visible).toBe(true)  // default
        handle.release()
    })

    test("listLayers returns layers in insertion order; bottom→top", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const a = handle.addLayer({ name: "A" })
        const b = handle.addLayer({ name: "B" })
        const c = handle.addLayer({ name: "C" })
        expect(handle.listLayers()).toEqual([a, b, c])
        handle.release()
    })

    test("removeLayer drops the entry; listLayers reflects it", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const a = handle.addLayer()
        const b = handle.addLayer()
        expect(handle.removeLayer(a)).toBe(true)
        expect(handle.listLayers()).toEqual([b])
        expect(handle.getLayerProps(a)).toBeNull()
        handle.release()
    })

    test("moveLayer reorders without changing layer ids", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const a = handle.addLayer()
        const b = handle.addLayer()
        const c = handle.addLayer()
        handle.moveLayer(a, 2)  // move A to top
        expect(handle.listLayers()).toEqual([b, c, a])
        handle.release()
    })

    test("setLayerProps merges partial updates", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layerId = handle.addLayer({ name: "Original", opacity: 1.0 })
        handle.setLayerProps(layerId, { opacity: 0.25 })
        const props = handle.getLayerProps(layerId)!
        expect(props.opacity).toBe(0.25)
        expect(props.name).toBe("Original")  // preserved across merge
        handle.release()
    })

    test("activeLayer defaults to first added; setActiveLayer changes it", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const a = handle.addLayer()
        const b = handle.addLayer()
        expect(handle.activeLayer()).toBe(a)
        handle.setActiveLayer(b)
        expect(handle.activeLayer()).toBe(b)
        handle.release()
    })

    test("layerTextureId returns a non-empty id; compositeTextureId mirrors topmost", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layerId = handle.addLayer()
        const layerTex = handle.layerTextureId(layerId)
        expect(layerTex).not.toBe("")
        // N1: composite is the topmost layer's texture (real
        // compositing lands in N3). With a single layer they
        // coincide.
        expect(handle.compositeTextureId()).toBe(layerTex)
        handle.release()
    })

    test("history stubs return safe defaults until N4", () => {
        const handle = magerie.canvas!.create(16, 16)!
        // N4 stubs: undo/redo return false; history is empty.
        expect(handle.undo()).toBe(false)
        expect(handle.redo()).toBe(false)
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(0)
        handle.release()
    })

    // N2a: round-brush stroke pipeline

    // Shared helper to keep stroke options concise. Defaults match
    // the most common "basic round brush" config; tests override via
    // `extras` for the cases that exercise specific fields.
    const opts = (color: { r: number; g: number; b: number; a: number },
                  extras: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
        size: 12, opacity: 1, flow: 1, spacing: 0.1,
        blendMode: "normal",
        color,
        ...extras,
    })

    test("N2a: beginStroke succeeds on an existing unlocked layer", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const ok = handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        expect(ok).toBe(true)
        expect(handle.isStrokeInProgress()).toBe(true)
        handle.cancelStroke()
        expect(handle.isStrokeInProgress()).toBe(false)
        handle.release()
    })

    test("N2a: beginStroke returns false if one is already in progress", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const o = opts({ r: 1, g: 0, b: 0, a: 1 })
        expect(handle.beginStroke(layer, o)).toBe(true)
        expect(handle.beginStroke(layer, o)).toBe(false)
        handle.cancelStroke()
        handle.release()
    })

    test("N2a: beginStroke returns false on a locked layer", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer({ locked: true })
        const ok = handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        expect(ok).toBe(false)
        expect(handle.isStrokeInProgress()).toBe(false)
        handle.release()
    })

    test("N2a: stroke paints non-transparent pixels at the dab center", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Pre-stroke: layer is transparent.
        const before = magerie.gpu!.readbackTexture(layerTex)!
        const centerIdx = (32 * before.width + 32) * 4
        expect(before.data[centerIdx + 3]).toBe(0)

        const ok = handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 24 }))
        expect(ok).toBe(true)
        // Resolved dab: radius=12 (no pressure dynamics here), opacity=1, rotation=0.
        handle.dab(32, 32, 12, 1, 0)
        const result = handle.commitStroke()
        expect(result).not.toBeNull()
        expect(result!.layerId).toBe(layer)

        // Post-stroke: dab center is red, alpha non-zero.
        const after = magerie.gpu!.readbackTexture(layerTex)!
        expect(after.data[centerIdx + 3]).toBeGreaterThan(0)
        expect(after.data[centerIdx + 0]).toBeGreaterThan(0)
        handle.release()
    })

    test("N2a: cancelStroke restores pre-stroke pixels in place", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 16 }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()
        const baseline = magerie.gpu!.readbackTexture(layerTex)!
        const baselineCenter = baseline.data.slice((16 * baseline.width + 16) * 4,
                                                     (16 * baseline.width + 16) * 4 + 4)
        expect(baselineCenter[1]).toBeGreaterThan(0)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 24 }))
        handle.dab(16, 16, 12, 1, 0)
        handle.cancelStroke()

        const restored = magerie.gpu!.readbackTexture(layerTex)!
        const restoredCenter = restored.data.slice((16 * restored.width + 16) * 4,
                                                     (16 * restored.width + 16) * 4 + 4)
        expect(restoredCenter[0]).toBe(baselineCenter[0])
        expect(restoredCenter[1]).toBe(baselineCenter[1])
        expect(restoredCenter[2]).toBe(baselineCenter[2])
        expect(restoredCenter[3]).toBe(baselineCenter[3])
        handle.release()
    })

    test("N2c: clearStrokeLayer drops in-flight dabs so only post-clear dabs commit", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 16 }))
        // Stamp at (16,16), reset the stroke layer, then stamp at (48,48).
        handle.dab(16, 16, 8, 1, 0)
        handle.clearStrokeLayer()
        handle.dab(48, 48, 8, 1, 0)
        handle.commitStroke()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        const at = (y: number, x: number) => (y * after.width + x) * 4
        // The pre-clear dab at (16,16) was wiped — still transparent.
        expect(after.data[at(16, 16) + 3]).toBe(0)
        // The post-clear dab at (48,48) committed.
        expect(after.data[at(48, 48) + 3]).toBeGreaterThan(0)
        handle.release()
    })

    test("N2a: commitStroke returns null when no stroke is in progress", () => {
        const handle = magerie.canvas!.create(16, 16)!
        expect(handle.commitStroke()).toBeNull()
        handle.release()
    })

    test("N2a: dab outside a stroke is a no-op", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.dab(8, 8, 4, 1, 0)
        const tex = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
        expect(tex.data[3]).toBe(0)
        expect(tex.data[(8 * tex.width + 8) * 4 + 3]).toBe(0)
        handle.release()
    })

    // N2b: brush shape texture path

    test("N2b: stroke with a brush shape texture stamps pixels", () => {
        // Synthesize a 4×4 fully opaque white brush head so we can
        // exercise the BrushStampTextured path without depending on
        // a preset / asset file.
        const shapeTex = magerie.gpu!.createBlankTexture(4, 4, 1, 1, 1, 1)
        expect(shapeTex).not.toBe("")

        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, {
            brushShapeTextureId: shapeTex,
            size: 16,
            // Rotation only matters for textured stamps. 0 = pinned.
        }))
        handle.dab(16, 16, 8, 1, 0)
        const result = handle.commitStroke()
        expect(result).not.toBeNull()

        // Verify the dab actually landed via the textured path.
        const tex = magerie.gpu!.readbackTexture(layerTex)!
        const centerIdx = (16 * tex.width + 16) * 4
        expect(tex.data[centerIdx + 2]).toBeGreaterThan(0)  // blue channel
        expect(tex.data[centerIdx + 3]).toBeGreaterThan(0)  // alpha

        magerie.gpu!.releaseTexture(shapeTex)
        handle.release()
    })

    test("N2b: rotation argument is accepted on dab without error", () => {
        const shapeTex = magerie.gpu!.createBlankTexture(4, 4, 1, 1, 1, 1)
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, {
            brushShapeTextureId: shapeTex, size: 8,
        }))
        // π/4 radians — verifies the binding parses the optional 5th arg.
        handle.dab(8, 8, 4, 1, Math.PI / 4)
        const r = handle.commitStroke()
        expect(r).not.toBeNull()

        magerie.gpu!.releaseTexture(shapeTex)
        handle.release()
    })

    // N2c-essentials: per-stroke settings flow through

    test("N2c: renderingMode default 'lightGlaze' paints; explicit value also works", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // No explicit renderingMode — defaults to lightGlaze.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 }))
        handle.dab(8, 8, 6, 1, 0)
        handle.commitStroke()
        const after1 = magerie.gpu!.readbackTexture(layerTex)!
        expect(after1.data[(8 * after1.width + 8) * 4 + 0]).toBeGreaterThan(0)

        // Explicit "intenseGlaze" should also stamp without error.
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, {
            size: 12, renderingMode: "intenseGlaze",
        }))
        handle.dab(8, 8, 6, 1, 0)
        handle.commitStroke()
        handle.release()
    })

    test("N2c: opacity scales the dab — half opacity yields half alpha", () => {
        // Fresh blank canvas → dab at full opacity → readback alpha A.
        const h1 = magerie.canvas!.create(16, 16)!
        const l1 = h1.addLayer()
        h1.beginStroke(l1, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 }))
        h1.dab(8, 8, 6, 1, 0)
        h1.commitStroke()
        const t1 = magerie.gpu!.readbackTexture(h1.layerTextureId(l1))!
        const fullAlpha = t1.data[(8 * t1.width + 8) * 4 + 3]
        h1.release()

        // Fresh blank canvas → dab at half opacity → readback alpha B.
        const h2 = magerie.canvas!.create(16, 16)!
        const l2 = h2.addLayer()
        h2.beginStroke(l2, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 }))
        h2.dab(8, 8, 6, 0.5, 0)
        h2.commitStroke()
        const t2 = magerie.gpu!.readbackTexture(h2.layerTextureId(l2))!
        const halfAlpha = t2.data[(8 * t2.width + 8) * 4 + 3]
        h2.release()

        // Half should be meaningfully less than full. Exact ratio is
        // sub-shader so we just assert ordering with a margin.
        expect(halfAlpha).toBeGreaterThan(0)
        expect(halfAlpha).toBeLessThan(fullAlpha)
    })

    test("N2c: hardness is plumbed through the stroke without error", () => {
        // We don't read back hardness directly — it's a shader-side
        // sigmoid steepness — but we verify the field flows through
        // and the dab still paints. A regression where the binding
        // dropped the field would silently default to 0.5 here, so
        // this acts as a smoke test for the param plumbing.
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, {
            size: 12, hardness: 0.9,
        }))
        handle.dab(8, 8, 6, 1, 0)
        const r = handle.commitStroke()
        expect(r).not.toBeNull()
        handle.release()
    })

    test("N2c: grain texture id flows through (no crash, dab still paints)", () => {
        const grainTex = magerie.gpu!.createBlankTexture(8, 8, 1, 1, 1, 1)
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, {
            size: 12,
            grainTextureId: grainTex,
            grainMode: "texturized",
            grainDepth: 0.5,
            grainScale: 1.0,
            grade: 0.0,
        }))
        handle.dab(8, 8, 6, 1, 0)
        handle.commitStroke()

        const tex = magerie.gpu!.readbackTexture(layerTex)!
        expect(tex.data[(8 * tex.width + 8) * 4 + 0]).toBeGreaterThan(0)
        magerie.gpu!.releaseTexture(grainTex)
        handle.release()
    })

    test("N2c: alphaLock=true is accepted; stroke completes without error", () => {
        // N2c-essentials snapshots the alpha but doesn't yet restore
        // it post-stroke (the GPU restore step lands with the
        // strokeLayer-composite pattern in N2c-advanced). This test
        // pins that the lifecycle works — snapshot is captured at
        // begin and released at commit — even if the visual effect
        // isn't yet final.
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const opt = opts({ r: 1, g: 0, b: 0, a: 1 }, {
            size: 12,
            alphaLock: true,
        })
        const ok = handle.beginStroke(layer, opt)
        expect(ok).toBe(true)
        handle.dab(8, 8, 6, 1, 0)
        const r = handle.commitStroke()
        expect(r).not.toBeNull()
        handle.release()
    })

    // N4: paint history

    test("N4: undo on empty canvas returns false, leaves canvas blank", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        expect(handle.undo()).toBe(false)
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(0)
        const tex = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
        expect(tex.data[3]).toBe(0)
        handle.release()
    })

    test("N4: single stroke + undo restores pre-stroke pixels", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 }))
        handle.dab(8, 8, 6, 1, 0)
        handle.commitStroke()
        const after = magerie.gpu!.readbackTexture(layerTex)!
        expect(after.data[(8 * after.width + 8) * 4 + 0]).toBeGreaterThan(100)
        expect(handle.historyCursor()).toBe(1)
        expect(handle.historySize()).toBe(1)

        expect(handle.undo()).toBe(true)
        const undone = magerie.gpu!.readbackTexture(layerTex)!
        expect(undone.data[(8 * undone.width + 8) * 4 + 3]).toBe(0)  // back to transparent
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(1)  // entry moved to redoStack
        handle.release()
    })

    test("N4: undo then redo round-trips the stroke", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 12 }))
        handle.dab(8, 8, 6, 1, 0)
        handle.commitStroke()
        const post = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (8 * post.width + 8) * 4
        const postG = post.data[idx + 1]
        const postA = post.data[idx + 3]

        handle.undo()
        expect(handle.redo()).toBe(true)
        const redone = magerie.gpu!.readbackTexture(layerTex)!
        expect(Math.abs(redone.data[idx + 1] - postG)).toBeLessThan(3)
        expect(Math.abs(redone.data[idx + 3] - postA)).toBeLessThan(3)
        expect(handle.historyCursor()).toBe(1)
        handle.release()
    })

    test("N4: multi-stroke undo walks back through history", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Three strokes, each in a different colour.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        expect(handle.historyCursor()).toBe(3)

        // After 1 undo: blue is gone, green dominant (was painted on top of red).
        handle.undo()
        const undo1 = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (8 * undo1.width + 8) * 4
        expect(undo1.data[idx + 1]).toBeGreaterThan(undo1.data[idx + 2])

        // After 2 undos: only red remains.
        handle.undo()
        const undo2 = magerie.gpu!.readbackTexture(layerTex)!
        expect(undo2.data[idx + 0]).toBeGreaterThan(undo2.data[idx + 1] + 20)

        // After 3 undos: blank canvas.
        handle.undo()
        const undo3 = magerie.gpu!.readbackTexture(layerTex)!
        expect(undo3.data[idx + 3]).toBe(0)
        expect(handle.undo()).toBe(false)
        expect(handle.historyCursor()).toBe(0)
        handle.release()
    })

    test("N4: new commit clears the redo stack", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.undo()  // green is now redoable
        expect(handle.historySize()).toBe(2)

        // New commit — the redoable green should be discarded.
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        expect(handle.historyCursor()).toBe(2)  // red + new blue
        expect(handle.historySize()).toBe(2)    // redo stack cleared
        expect(handle.redo()).toBe(false)
        handle.release()
    })

    test("N4: cancelled strokes don't push to history", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0)
        handle.cancelStroke()
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(0)
        handle.release()
    })

    test("N4: clearHistory empties both stacks", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.undo()
        expect(handle.historyCursor()).toBe(1)
        expect(handle.historySize()).toBe(2)

        handle.clearHistory()
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(0)
        expect(handle.undo()).toBe(false)
        expect(handle.redo()).toBe(false)
        handle.release()
    })

    test("N4: undo refused mid-stroke (would corrupt strokeLayer)", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()

        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0)
        // Stroke still in progress — undo must refuse.
        expect(handle.undo()).toBe(false)
        handle.commitStroke()
        // Now it should work.
        expect(handle.undo()).toBe(true)
        handle.release()
    })

    // N4: seekHistory (random-access scrub)

    test("seekHistory: out-of-range target returns false", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        expect(handle.seekHistory(5)).toBe(false)
        expect(handle.seekHistory(-1 as unknown as number)).toBe(false)
        expect(handle.historyCursor()).toBe(1)
        handle.release()
    })

    test("seekHistory: target === cursor is a no-op (returns true)", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        expect(handle.seekHistory(1)).toBe(true)
        expect(handle.historyCursor()).toBe(1)
        handle.release()
    })

    test("seekHistory: refused mid-stroke", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0)
        expect(handle.seekHistory(0)).toBe(false)
        handle.commitStroke()
        expect(handle.seekHistory(0)).toBe(true)
        handle.release()
    })

    test("seekHistory: skip-to-start from k strokes matches k undos", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Capture pre-stroke pixels.
        const blank = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (8 * blank.width + 8) * 4

        // Paint 5 strokes, each a different color.
        for (let i = 0; i < 5; i++) {
            const c = { r: i / 5, g: 0.5, b: 1 - i / 5, a: 1 }
            handle.beginStroke(layer, opts(c, { size: 10 }))
            handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        }
        expect(handle.historyCursor()).toBe(5)
        expect(handle.historySize()).toBe(5)

        // Skip-to-start.
        expect(handle.seekHistory(0)).toBe(true)
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(5)  // entries moved to redo stack

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // Pixels match the blank pre-stroke state.
        for (let c = 0; c < 4; c++) {
            expect(Math.abs(after.data[idx + c] - blank.data[idx + c])).toBeLessThan(3)
        }
        handle.release()
    })

    test("seekHistory: skip-to-end after undoing equals never-having-undone", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        for (let i = 0; i < 4; i++) {
            const c = { r: i / 4, g: 0.5, b: 1 - i / 4, a: 1 }
            handle.beginStroke(layer, opts(c, { size: 10 }))
            handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        }
        const endPixels = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (8 * endPixels.width + 8) * 4
        const r = endPixels.data[idx + 0]
        const g = endPixels.data[idx + 1]
        const b = endPixels.data[idx + 2]
        const a = endPixels.data[idx + 3]

        // Walk all the way back, then skip-to-end via seekHistory.
        for (let i = 0; i < 4; i++) handle.undo()
        expect(handle.historyCursor()).toBe(0)
        expect(handle.seekHistory(4)).toBe(true)
        expect(handle.historyCursor()).toBe(4)

        const replayed = magerie.gpu!.readbackTexture(layerTex)!
        expect(Math.abs(replayed.data[idx + 0] - r)).toBeLessThan(3)
        expect(Math.abs(replayed.data[idx + 1] - g)).toBeLessThan(3)
        expect(Math.abs(replayed.data[idx + 2] - b)).toBeLessThan(3)
        expect(Math.abs(replayed.data[idx + 3] - a)).toBeLessThan(3)
        handle.release()
    })

    test("seekHistory: arbitrary back-then-forward matches sequential undo/redo", () => {
        // Compare seekHistory results against the slow-path Undo/Redo
        // loop. Equivalence proves the optimized path doesn't drift.
        const handleA = magerie.canvas!.create(16, 16)!
        const layerA = handleA.addLayer()
        const handleB = magerie.canvas!.create(16, 16)!
        const layerB = handleB.addLayer()

        const colors = [
            { r: 1, g: 0, b: 0, a: 1 },
            { r: 0, g: 1, b: 0, a: 1 },
            { r: 0, g: 0, b: 1, a: 1 },
            { r: 1, g: 1, b: 0, a: 1 },
            { r: 1, g: 0, b: 1, a: 1 },
            { r: 0, g: 1, b: 1, a: 1 },
        ]
        for (const c of colors) {
            handleA.beginStroke(layerA, opts(c, { size: 10 }))
            handleA.dab(8, 8, 5, 1, 0); handleA.commitStroke()
            handleB.beginStroke(layerB, opts(c, { size: 10 }))
            handleB.dab(8, 8, 5, 1, 0); handleB.commitStroke()
        }

        // A: seekHistory(2) — direct jump
        handleA.seekHistory(2)
        // B: 4 sequential undos
        for (let i = 0; i < 4; i++) handleB.undo()

        const ta = magerie.gpu!.readbackTexture(handleA.layerTextureId(layerA))!
        const tb = magerie.gpu!.readbackTexture(handleB.layerTextureId(layerB))!
        const idx = (8 * ta.width + 8) * 4
        for (let c = 0; c < 4; c++) {
            expect(Math.abs(ta.data[idx + c] - tb.data[idx + c])).toBeLessThan(3)
        }
        expect(handleA.historyCursor()).toBe(handleB.historyCursor())
        expect(handleA.historySize()).toBe(handleB.historySize())

        // Now seek forward to 5 on A, 3 redos on B.
        handleA.seekHistory(5)
        for (let i = 0; i < 3; i++) handleB.redo()
        const ta2 = magerie.gpu!.readbackTexture(handleA.layerTextureId(layerA))!
        const tb2 = magerie.gpu!.readbackTexture(handleB.layerTextureId(layerB))!
        for (let c = 0; c < 4; c++) {
            expect(Math.abs(ta2.data[idx + c] - tb2.data[idx + c])).toBeLessThan(3)
        }
        expect(handleA.historyCursor()).toBe(handleB.historyCursor())

        handleA.release()
        handleB.release()
    })

    test("seekHistory: round-trips cursor through redo+undo arithmetic", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        for (let i = 0; i < 4; i++) {
            const c = { r: i / 4, g: 0.5, b: 1 - i / 4, a: 1 }
            handle.beginStroke(layer, opts(c, { size: 10 }))
            handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        }
        // historyCursor must stay consistent across multiple seeks
        // (no entry duplication or loss).
        handle.seekHistory(0)
        expect(handle.historyCursor()).toBe(0)
        expect(handle.historySize()).toBe(4)
        handle.seekHistory(4)
        expect(handle.historyCursor()).toBe(4)
        expect(handle.historySize()).toBe(4)
        handle.seekHistory(2)
        expect(handle.historyCursor()).toBe(2)
        expect(handle.historySize()).toBe(4)
        handle.seekHistory(3)
        expect(handle.historyCursor()).toBe(3)
        expect(handle.historySize()).toBe(4)
        handle.release()
    })

    test("seekHistory: multi-layer scrub keeps each layer's pixels coherent", () => {
        // Painting alternates between two layers; seek backward should
        // restore BOTH layers to their pre-stroke states correctly.
        const handle = magerie.canvas!.create(16, 16)!
        const layerA = handle.addLayer()
        const layerB = handle.addLayer()
        const texA = handle.layerTextureId(layerA)
        const texB = handle.layerTextureId(layerB)

        const blankA = magerie.gpu!.readbackTexture(texA)!
        const blankB = magerie.gpu!.readbackTexture(texB)!
        const idx = (8 * blankA.width + 8) * 4

        // Sequence: A red, B green, A blue, B yellow.
        handle.beginStroke(layerA, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layerB, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layerA, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        handle.beginStroke(layerB, opts({ r: 1, g: 1, b: 0, a: 1 }, { size: 10 }))
        handle.dab(8, 8, 5, 1, 0); handle.commitStroke()
        expect(handle.historyCursor()).toBe(4)

        // Seek to start — both layers should be blank.
        handle.seekHistory(0)
        const afterA = magerie.gpu!.readbackTexture(texA)!
        const afterB = magerie.gpu!.readbackTexture(texB)!
        for (let c = 0; c < 4; c++) {
            expect(Math.abs(afterA.data[idx + c] - blankA.data[idx + c])).toBeLessThan(3)
            expect(Math.abs(afterB.data[idx + c] - blankB.data[idx + c])).toBeLessThan(3)
        }

        // Seek to end — both layers should match what they were after
        // the last stroke on each.
        handle.seekHistory(4)
        const endA = magerie.gpu!.readbackTexture(texA)!
        const endB = magerie.gpu!.readbackTexture(texB)!
        // A's last color was blue (stroke #3 on layer A).
        expect(endA.data[idx + 2]).toBeGreaterThan(endA.data[idx + 0] + 20)
        // B's last color was yellow.
        expect(endB.data[idx + 0]).toBeGreaterThan(50)
        expect(endB.data[idx + 1]).toBeGreaterThan(50)
        handle.release()
    })

    // N5: cross-canvas ops

    test("N5: clonePixels copies one layer onto another and pushes undo", () => {
        // Two canvases, same dims. Paint red into A; clone A's layer
        // into B's layer. Verify B has red. Then undo on B: blank again.
        const a = magerie.canvas!.create(16, 16)!
        const b = magerie.canvas!.create(16, 16)!
        const aLayer = a.addLayer()
        const bLayer = b.addLayer()

        a.beginStroke(aLayer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        a.dab(8, 8, 5, 1, 0); a.commitStroke()

        const ok = magerie.canvas!.clonePixels(a.id, aLayer, b.id, bLayer)
        expect(ok).toBe(true)
        const bTex = magerie.gpu!.readbackTexture(b.layerTextureId(bLayer))!
        const idx = (8 * bTex.width + 8) * 4
        expect(bTex.data[idx + 0]).toBeGreaterThan(100)
        expect(b.historyCursor()).toBe(1)  // undo entry on dst

        b.undo()
        const after = magerie.gpu!.readbackTexture(b.layerTextureId(bLayer))!
        expect(after.data[idx + 3]).toBe(0)  // back to transparent

        a.release(); b.release()
    })

    test("N5: clonePixels refuses on dimension mismatch", () => {
        const a = magerie.canvas!.create(16, 16)!
        const b = magerie.canvas!.create(32, 32)!
        const aLayer = a.addLayer()
        const bLayer = b.addLayer()
        expect(magerie.canvas!.clonePixels(a.id, aLayer, b.id, bLayer)).toBe(false)
        a.release(); b.release()
    })

    test("N5: clonePixels refuses while a stroke is in progress", () => {
        const a = magerie.canvas!.create(16, 16)!
        const b = magerie.canvas!.create(16, 16)!
        const aLayer = a.addLayer()
        const bLayer = b.addLayer()
        a.beginStroke(aLayer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        expect(magerie.canvas!.clonePixels(a.id, aLayer, b.id, bLayer)).toBe(false)
        a.cancelStroke()
        a.release(); b.release()
    })

    test("release() makes subsequent methods on the same handle return safe values", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const id = handle.id
        handle.release()
        // After release the registry lookup fails; methods that look
        // up the canvas return their "no canvas" safe values.
        expect(handle.activeLayer()).toBe("")
        expect(handle.listLayers()).toEqual([])
        expect(handle.layerTextureId("anything")).toBe("")
        // And the registry agrees the id is gone.
        expect(magerie.canvas!.get(id)).toBeNull()
    })
})

// N2c-advanced
//
// Stroke-layer composite pattern: dabs paint to a transparent
// strokeLayer texture; CommitStroke composites it onto the active
// layer using opts.blendMode + opts.opacity. Unlocks: correct
// brush blend modes (multiply / erase / etc. were misinterpreted
// at the dab level pre-N2c-advanced), alphaLock proper restore,
// edge effects, wet-blur, and Glaze flatness at opacity<1.0.

describe("magerie.canvas N2c-advanced — stroke-layer composite", () => {
    const opts = (color: { r: number; g: number; b: number; a: number },
                  extras: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
        size: 12, opacity: 1, flow: 1, spacing: 0.1,
        blendMode: "normal",
        color,
        ...extras,
    })

    test("live preview — layer texture shows the stroke as dabs land, before commit", () => {
        // Regression test for the strokeLayer pattern: dabs go to a
        // separate strokeLayer texture, but we composite back onto
        // the layer texture per-dab so the displayed pixels mutate
        // mid-stroke (the user sees the stroke as they paint).
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        const before = magerie.gpu!.readbackTexture(layerTex)!
        const centerIdx = (16 * before.width + 16) * 4
        expect(before.data[centerIdx + 3]).toBe(0)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 16 }))
        handle.dab(16, 16, 8, 1, 0)
        // NO commit — we want to see the in-flight state.
        const midStroke = magerie.gpu!.readbackTexture(layerTex)!
        expect(midStroke.data[centerIdx + 3]).toBeGreaterThan(100)
        expect(midStroke.data[centerIdx + 0]).toBeGreaterThan(100)
        handle.commitStroke()
        handle.release()
    })

    test("cancel restores layer pixels after live-preview composite", () => {
        // Live preview now modifies the layer in place — cancel must
        // restore from snapshot or the user sees their abandoned
        // stroke stuck on the canvas.
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Lay a green dab and commit so we have a non-blank baseline.
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 16 }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()
        const baseline = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (16 * baseline.width + 16) * 4

        // Start a red stroke, dab into the same region, then CANCEL.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 24 }))
        handle.dab(16, 16, 12, 1, 0)
        // Live preview should make the texture red-ish here.
        const midRed = magerie.gpu!.readbackTexture(layerTex)!
        expect(midRed.data[idx + 0]).toBeGreaterThan(midRed.data[idx + 1])
        handle.cancelStroke()

        const restored = magerie.gpu!.readbackTexture(layerTex)!
        // After cancel: green dominates again (back to baseline).
        expect(restored.data[idx + 1]).toBeGreaterThan(restored.data[idx + 0])
        expect(Math.abs(restored.data[idx + 1] - baseline.data[idx + 1])).toBeLessThan(5)
        handle.release()
    })

    test("erase blend mode subtracts alpha from previously-painted region", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Lay down opaque green at the center.
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 16 }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()
        const painted = magerie.gpu!.readbackTexture(layerTex)!
        const centerIdx = (16 * painted.width + 16) * 4
        expect(painted.data[centerIdx + 3]).toBeGreaterThan(200)  // opaque-ish green

        // Now stroke with erase blend mode over the same spot.
        handle.beginStroke(layer, opts({ r: 1, g: 1, b: 1, a: 1 }, {
            size: 16, blendMode: "erase",
        }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()

        const erased = magerie.gpu!.readbackTexture(layerTex)!
        // Center alpha should drop dramatically — full erase opacity
        // over full alpha = near zero.
        expect(erased.data[centerIdx + 3]).toBeLessThan(painted.data[centerIdx + 3] / 4)
        handle.release()
    })

    test("multiply on a TRANSPARENT canvas yields the source color (W3C source-over)", () => {
        // Regression for the blendTexturesRegion / blitTexture gap:
        // those kernels were missing the W3C source-over fallback
        // that the blendTextures kernel had. Result: painting any
        // blend-mode brush onto a transparent region produced
        // black-with-stamp-alpha instead of the source color. The
        // user saw "multiply drawing black under existing strokes".
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Pre-condition: canvas is fully transparent.
        const before = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (16 * before.width + 16) * 4
        expect(before.data[idx + 3]).toBe(0)

        // Stroke with multiply + opaque green on a transparent canvas.
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, {
            size: 16, blendMode: "multiply",
        }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // Result must be GREEN, not black. R and B near zero; G high.
        expect(after.data[idx + 0]).toBeLessThan(30)   // R low
        expect(after.data[idx + 1]).toBeGreaterThan(180) // G high
        expect(after.data[idx + 2]).toBeLessThan(30)   // B low
        expect(after.data[idx + 3]).toBeGreaterThan(180) // alpha high
        handle.release()
    })

    test("multiply blend mode composes — not erased nor identity", () => {
        // Pre-N2c-advanced, native dab passed BlendModeToRenderInt to
        // brushStamp directly. brushStamp's kernel only knows
        // {0=normal, 1=erase, 2=stroke-layer}, so "multiply" (=1)
        // silently meant erase. The strokeLayer pattern routes the
        // brush blend mode through the BlendTextures composite where
        // it's interpreted correctly.
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Lay down opaque red.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 20 }))
        handle.dab(16, 16, 10, 1, 0)
        handle.commitStroke()
        const red = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (16 * red.width + 16) * 4
        const redR = red.data[idx + 0]
        const redG = red.data[idx + 1]
        expect(redR).toBeGreaterThan(200)
        expect(redG).toBeLessThan(20)

        // Multiply pure green onto pure red. Result on the red region
        // should be ~black (R*0=0, G stays low since red had no green).
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, {
            size: 20, blendMode: "multiply",
        }))
        handle.dab(16, 16, 10, 1, 0)
        handle.commitStroke()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // R should drop substantially (red * green = ~0 for r).
        expect(after.data[idx + 0]).toBeLessThan(redR / 3)
        // Alpha must NOT be erased — multiply preserves alpha, erase
        // would have killed it (this is the regression pinning).
        expect(after.data[idx + 3]).toBeGreaterThan(180)
        handle.release()
    })

    test("opts.opacity scales the strokeLayer composite at commit", () => {
        // Full-opacity stroke baseline.
        const h1 = magerie.canvas!.create(16, 16)!
        const l1 = h1.addLayer()
        h1.beginStroke(l1, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12, opacity: 1.0 }))
        h1.dab(8, 8, 6, 1, 0)
        h1.commitStroke()
        const full = magerie.gpu!.readbackTexture(h1.layerTextureId(l1))!
        const fullA = full.data[(8 * full.width + 8) * 4 + 3]
        h1.release()

        // Half opts.opacity should yield less alpha after composite.
        const h2 = magerie.canvas!.create(16, 16)!
        const l2 = h2.addLayer()
        h2.beginStroke(l2, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12, opacity: 0.5 }))
        h2.dab(8, 8, 6, 1, 0)
        h2.commitStroke()
        const half = magerie.gpu!.readbackTexture(h2.layerTextureId(l2))!
        const halfA = half.data[(8 * half.width + 8) * 4 + 3]
        h2.release()

        expect(halfA).toBeGreaterThan(0)
        expect(halfA).toBeLessThan(fullA)
        // Halving opts.opacity should approximately halve final alpha.
        expect(halfA).toBeLessThan(fullA * 0.75)
    })

    test("alphaLock restores original alpha — strokes can't expand transparent region", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Plant an opaque green disc at (10, 16); leave (24, 16) transparent.
        handle.beginStroke(layer, opts({ r: 0, g: 1, b: 0, a: 1 }, { size: 12 }))
        handle.dab(10, 16, 6, 1, 0)
        handle.commitStroke()
        const baseline = magerie.gpu!.readbackTexture(layerTex)!
        const opaqueIdx       = (16 * baseline.width + 10) * 4
        const transparentIdx  = (16 * baseline.width + 24) * 4
        const baselineAlpha = baseline.data[opaqueIdx + 3]
        expect(baselineAlpha).toBeGreaterThan(200)
        expect(baseline.data[transparentIdx + 3]).toBe(0)

        // Now stroke red across both regions WITH alphaLock=true.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, {
            size: 30, alphaLock: true,
        }))
        handle.dab(10, 16, 15, 1, 0)
        handle.dab(24, 16, 15, 1, 0)
        handle.commitStroke()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // Originally opaque region: red should overlay it (the dab
        // landed inside the alpha mask).
        expect(after.data[opaqueIdx + 0]).toBeGreaterThan(100)
        // Alpha must be PRESERVED at the original level — alphaLock
        // is not supposed to dim what was already opaque.
        expect(Math.abs(after.data[opaqueIdx + 3] - baselineAlpha)).toBeLessThan(5)
        // Originally transparent region: must still be transparent,
        // even though a dab landed there.
        expect(after.data[transparentIdx + 3]).toBeLessThan(5)
        handle.release()
    })

    test("alphaLock survives many repeated strokes without fading", () => {
        // Regression for the ApplyMask-uses-luminance bug: with a
        // colored mask, each alphaLock commit scaled the layer's
        // alpha by the mask's luminance (red=0.299, green=0.587),
        // so a few strokes brought the canvas toward zero.
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Plant opaque RED (luminance 0.299 — the worst case).
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 16 }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()
        const baseline = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (16 * baseline.width + 16) * 4
        const baselineAlpha = baseline.data[idx + 3]
        expect(baselineAlpha).toBeGreaterThan(220)

        // Do FIVE alphaLock strokes in a row painting different colors.
        for (let i = 0; i < 5; i++) {
            handle.beginStroke(layer, opts(
                { r: i % 2 === 0 ? 1 : 0, g: 1, b: i % 2 === 0 ? 0 : 1, a: 1 },
                { size: 16, alphaLock: true }
            ))
            handle.dab(16, 16, 8, 1, 0)
            handle.commitStroke()
        }

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // Alpha must NOT have eroded over the repeated commits.
        // Pre-fix, this would be ~baselineAlpha * 0.299^5 ≈ 0.5.
        expect(after.data[idx + 3]).toBeGreaterThan(220)
        expect(Math.abs(after.data[idx + 3] - baselineAlpha)).toBeLessThan(10)
        handle.release()
    })

    test("wet-blur affects only the under-stroke region, not the whole canvas", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Paint a hard-edged red square at the LEFT (10, 32).
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, {
            size: 8, hardness: 1.0,
        }))
        handle.dab(10, 32, 4, 1, 0)
        handle.commitStroke()
        const beforeBlur = magerie.gpu!.readbackTexture(layerTex)!
        // Sample a pixel just outside the red square (1 pixel right
        // of its edge). On a hard-edged dab this should be ~0 alpha.
        const outsideLeftIdx = (32 * beforeBlur.width + 15) * 4
        const leftBefore = beforeBlur.data[outsideLeftIdx + 3]

        // Now run a wet-blur stroke at the RIGHT (50, 32). The under-
        // stroke region (around x=50) should get blurred; the left
        // square at (10, 32) must remain UNTOUCHED.
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 0, a: 1 }, {
            size: 8, wetBlur: 1.0, opacity: 0.01,
        }))
        handle.dab(50, 32, 4, 0.01, 0)
        handle.commitStroke()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // Outside the left square (should remain sharp; no blur from a
        // stroke that's on the OTHER side of the canvas):
        expect(Math.abs(after.data[outsideLeftIdx + 3] - leftBefore)).toBeLessThan(5)
        // Inside the left square — should still be opaque red.
        const insideLeftIdx = (32 * after.width + 10) * 4
        expect(after.data[insideLeftIdx + 0]).toBeGreaterThan(200)
        expect(after.data[insideLeftIdx + 3]).toBeGreaterThan(200)
        handle.release()
    })

    test("wetEdges + burntEdges + burntEdgesBlendMode fields plumb through without error", () => {
        // Edge-effect primitives are renderer-side; the test pins that
        // the bindings route the strings + the floats end-to-end.
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        for (const mode of ["multiply", "colorBurn", "linearBurn"] as const) {
            const ok = handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, {
                size: 12,
                wetEdges: 0.5,
                burntEdges: 0.5,
                burntEdgesBlendMode: mode,
            }))
            expect(ok).toBe(true)
            handle.dab(8, 8, 6, 1, 0)
            const r = handle.commitStroke()
            expect(r).not.toBeNull()
        }
        handle.release()
    })

    test("rendering modes — Glaze flat max-alpha; Blending pressure-gated build-up", () => {
        // Pins compositeStrokeLayer. The four GLAZE modes (0..3) render a FLAT
        // (capped) stroke via max-alpha (the envelope of overlapping dabs) with
        // boost = 1 + mode*0.15 (1.00 .. 1.45). They form a lightest->strongest
        // strength spectrum and NEVER accumulate within one stroke when it
        // crosses itself — confirmed against Procreate (a dry Glaze brush shows
        // no within-stroke build-up).
        //
        // The two BLENDING modes (4 = Uniform, 5 = Intense) are a pressure-gated
        // blend of max-alpha and Porter-Duff "over". The per-dab opacity is the
        // pressure proxy; the over-blend fraction k = smoothstep(kThresh, 1, p)
        // with kThresh 0.6 (Uniform) / 0.5 (Intense). So build-up ONLY engages at
        // HARD pressure: at normal/medium pressure k≈0 and the mode is flat
        // max-alpha (same as Glaze); only near full pressure does crossing the
        // stroke over itself deepen toward solid. Intense engages a bit earlier.
        //
        // Geometry: radius 8 (diameter 16). LOW pressure FLOW=0.3 (< kThresh) is
        // the flat regime; HIGH pressure 0.9 (> kThresh) is the build-up regime.
        const R = 8, FLOW = 0.3
        // `crossings` straight horizontal passes (dabs at y=16); centerline
        // alpha at (32,16). spacing matches the realized step (stepPx/16). The
        // optional `dabOpacity` is the per-dab opacity (pressure proxy), default
        // the low FLOW so the existing Glaze calls are unchanged.
        const pass = (mode: NonNullable<CanvasStrokeOpts["renderingMode"]>, stepPx: number, crossings: number, dabOpacity = FLOW): number => {
            const h = magerie.canvas!.create(64, 32)!
            const l = h.addLayer()
            h.beginStroke(l, opts({ r: 1, g: 0, b: 0, a: 1 }, {
                size: 16, renderingMode: mode, spacing: stepPx / 16,
            }))
            for (let c = 0; c < crossings; c++)
                for (let x = 8; x <= 56; x += stepPx) h.dab(x, 16, R, dabOpacity, 0)
            h.commitStroke()
            const tex = magerie.gpu!.readbackTexture(h.layerTextureId(l))!
            const a = tex.data[(16 * tex.width + 32) * 4 + 3]
            h.release()
            return a
        }

        const GLAZE = ["lightGlaze", "uniformGlaze", "intenseGlaze",
            "heavyGlaze"] as const
        const BLENDING = ["uniformBlending", "intenseBlending"] as const

        // Glaze is FLAT: one pass == three crossing passes (max-alpha never
        // accumulates), and spacing-independent (dense step 1 == sparse step 4).
        for (const m of GLAZE) {
            const one = pass(m, 1, 1)
            expect(Math.abs(pass(m, 1, 3) - one)).toBeLessThan(8)  // crossings don't build
            expect(Math.abs(pass(m, 4, 1) - one)).toBeLessThan(8)  // spacing-independent
        }

        // Glaze monotonic intensity: each mode is at least as strong as the
        // previous (boost steps of 0.15).
        const glazeLevels = GLAZE.map(m => pass(m, 1, 1))
        for (let i = 1; i < glazeLevels.length; i++)
            expect(glazeLevels[i]).toBeGreaterThanOrEqual(glazeLevels[i - 1] - 3)

        // Blending at LOW/normal pressure (FLOW=0.3 < kThresh) is now FLAT, just
        // like Glaze: k≈0, so it's pure max-alpha. One pass == three crossing
        // passes (no within-stroke build-up) and spacing-independent. This is the
        // fix — normal-pressure strokes no longer darken on crossings.
        for (const m of BLENDING) {
            const one = pass(m, 1, 1)
            expect(Math.abs(pass(m, 1, 3) - one)).toBeLessThan(8)  // crossings don't build at low pressure
            expect(Math.abs(pass(m, 4, 1) - one)).toBeLessThan(8)  // spacing-independent
        }

        // Build-up requires HARD pressure (opacity 0.9 > kThresh, so k is large).
        // A dense pass would already saturate within one pass, so use a sparse
        // step (8 px, just-overlapping dabs) where a single hard pass leaves
        // headroom and crossing the stroke over itself deepens it toward solid.
        // Glaze never does this regardless of pressure (it has no `over` term).
        for (const m of BLENDING) {
            const oneHard = pass(m, 8, 1, 0.9)
            expect(oneHard).toBeLessThan(248)                       // single hard pass not yet solid
            expect(pass(m, 8, 3, 0.9)).toBeGreaterThan(oneHard + 15) // crossings build up toward solid
        }
    })

    // The wet path itself (pull / dilution / charge / blur) is pinned in
    // wet-mix.test.tsx; this keeps the DRY path's guard: a pull of 0 must not
    // route through BrushStampWet.
    test("pull = 0 leaves the brush color unmodified (regression: wet path not silently active)", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Lay down opaque red.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 24 }))
        handle.dab(16, 16, 12, 1, 0)
        handle.commitStroke()

        // Stroke with blue brush, NO pull. Result should be blue
        // (not pull-tinted with red).
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 1, a: 1 }, { size: 16 }))
        handle.dab(16, 16, 8, 1, 0)
        handle.commitStroke()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        const idx = (16 * after.width + 16) * 4
        // B should dominate.
        expect(after.data[idx + 2]).toBeGreaterThan(150)
        handle.release()
    })

    test("smudge mode drags pixels from previous dab position into current footprint", () => {
        const handle = magerie.canvas!.create(48, 48)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Plant an opaque red blob on the left half, leave the right
        // half transparent. The smudge stroke will drag right.
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 16 }))
        for (let x = 8; x <= 16; x += 2) {
            handle.dab(x, 24, 8, 1, 0)
        }
        handle.commitStroke()
        const baseline = magerie.gpu!.readbackTexture(layerTex)!
        const sampleX = 30
        const sampleIdx = (24 * baseline.width + sampleX) * 4
        // Pre-smudge sample is in the transparent region.
        expect(baseline.data[sampleIdx + 3]).toBe(0)

        // Smudge stroke from inside the red blob outward into the
        // transparent region. Several dabs so BrushSmudge has carried
        // sample positions to pull pixels from.
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 0, a: 1 }, {
            size: 12, blendMode: "smudge", opacity: 1.0,
        }))
        handle.dab(12, 24, 6, 1, 0)
        handle.dab(18, 24, 6, 1, 0)
        handle.dab(24, 24, 6, 1, 0)
        handle.dab(30, 24, 6, 1, 0)
        const r = handle.commitStroke()
        expect(r).not.toBeNull()

        const after = magerie.gpu!.readbackTexture(layerTex)!
        // Red has been dragged toward the sample position — the pixel
        // at x=30 should now have non-zero alpha AND a red channel.
        expect(after.data[sampleIdx + 3]).toBeGreaterThan(0)
        expect(after.data[sampleIdx + 0]).toBeGreaterThan(0)
        handle.release()
    })

    // The selection mask clips smudge on BOTH sides (see the `brushSmudge`
    // MSL kernel and its HLSL twin): the WRITE side so pixels outside the
    // selection are untouched, and the SOURCE side so a smudge inside a
    // selection cannot drag in pixels from outside it. The source-side half
    // is the subtle one — without it, colour bleeds across the selection
    // boundary, which is exactly the artifact `mix(existing, sampled,
    // srcMask)` exists to prevent.
    //
    // Geometry: red blob at x∈[2,18]; ONE effective smudge dab centred at
    // x=30 with radius 10 (so it spans x∈[20,40]) whose previous centre is
    // x=12. Pixel x=30 therefore samples x=12 (deep in the red), and pixel
    // x=22 samples x=4 (also red) but sits OUTSIDE the mask.
    const paintRedBlobAndSmudge = (maskTextureId: string | null) => {
        const handle = magerie.canvas!.create(48, 48)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 }))
        handle.dab(8, 24, 6, 1, 0)
        handle.dab(12, 24, 6, 1, 0)
        handle.commitStroke()

        if (maskTextureId) handle.setSelectionMask(maskTextureId)
        handle.beginStroke(layer, opts({ r: 0, g: 0, b: 0, a: 1 }, {
            size: 20, blendMode: "smudge", opacity: 1.0,
        }))
        handle.dab(12, 24, 10, 1, 0)   // first dab: prev == cur, degenerate no-op
        handle.dab(30, 24, 10, 1, 0)   // samples from x=12 (red) for its centre
        handle.commitStroke()

        const px = magerie.gpu!.readbackTexture(layerTex)!
        const at = (x: number) => {
            const i = (24 * px.width + x) * 4
            return { r: px.data[i], a: px.data[i + 3] }
        }
        const result = { inside: at(30), outside: at(22) }
        handle.release()
        return result
    }

    test("smudge with no selection drags red into both sample points (mask control)", () => {
        const { inside, outside } = paintRedBlobAndSmudge(null)
        // Unmasked: both pixels pull red from the previous dab position.
        expect(inside.a).toBeGreaterThan(0)
        expect(inside.r).toBeGreaterThan(0)
        expect(outside.a).toBeGreaterThan(0)
        expect(outside.r).toBeGreaterThan(0)
    })

    test("selection mask clips smudge on both the write side and the source side", () => {
        // Mask is opaque only for x >= 24.
        const mw = 48, mh = 48
        const maskBytes = new Uint8Array(mw * mh * 4)
        for (let y = 0; y < mh; y++) {
            for (let x = 0; x < mw; x++) {
                const v = x >= 24 ? 255 : 0
                const i = (y * mw + x) * 4
                maskBytes[i] = v; maskBytes[i + 1] = v; maskBytes[i + 2] = v; maskBytes[i + 3] = v
            }
        }
        const maskId = magerie.gpu!.createTextureFromRGBA(maskBytes, mw, mh)
        const { inside, outside } = paintRedBlobAndSmudge(maskId)
        magerie.gpu!.releaseTexture(maskId)

        // WRITE side: x=22 is outside the selection, so the dab must not
        // touch it even though its source pixel (x=4) is solid red.
        expect(outside.a).toBe(0)
        expect(outside.r).toBe(0)

        // SOURCE side: x=30 IS inside the selection, but its source pixel
        // (x=12) is outside it — so no red may bleed across the boundary.
        expect(inside.a).toBe(0)
        expect(inside.r).toBe(0)
    })
})
