// Canvas resize / crop / rotate — #333.
//
// The image-node "Resize" (and crop / non-square rotate) actions used
// to silently no-op: they built a new-size temp canvas and called
// `clonePixels` into the OLD-size session canvas, which the native
// `ClonePixels` rejects on a dimension mismatch — so neither the pixels
// nor the displayed node size ever changed. The fix adds a native
// `Canvas::ResizeCanvas` (bound as `canvasHandle.resizeCanvas`) that
// installs caller-produced new-size layer textures, changes the canvas
// dimensions, and records a single undoable history entry.
//
// Part A pins the native binding directly (dims + pixels + undo/redo).
// Part B drives the full image-action chain through `usePainting` and
// asserts the native canvas dimensions actually change — the exact
// thing the bug report said "does nothing".

import { useMemo, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"

// Part A: native resizeCanvas binding

describe("canvasHandle.resizeCanvas (#333)", () => {
    // Fill a layer with a solid colour so resize/undo have identifiable
    // pixels to move around.
    const fillLayer = (layerTex: string, w: number, h: number,
                       r: number, g: number, b: number) => {
        const src = magerie.gpu!.createBlankTexture(w, h, r, g, b, 1)
        magerie.gpu!.blitTexture(layerTex, src, 0, 0, 0, 0, w, h, 0, 1.0)
        magerie.gpu!.releaseTexture(src)
    }

    test("grow: dims + pixels change; undo restores; redo re-applies", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        fillLayer(handle.layerTextureId(layer), 64, 64, 1, 0, 0)

        const before = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
        expect(before.width).toBe(64)
        const beforeCenter = (32 * before.width + 32) * 4
        expect(before.data[beforeCenter + 0]).toBeGreaterThan(200)  // red
        expect(before.data[beforeCenter + 3]).toBeGreaterThan(200)  // opaque

        // Caller produces the resampled texture (as the JS image-action
        // path does via gpu.resizeTexture), then hands it to the canvas.
        const resized = magerie.gpu!.resizeTexture(handle.layerTextureId(layer), 128, 96)
        const ok = handle.resizeCanvas(128, 96, [layer, resized])
        magerie.gpu!.releaseTexture(resized)
        expect(ok).toBe(true)
        expect(handle.width).toBe(128)
        expect(handle.height).toBe(96)

        const after = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
        expect(after.width).toBe(128)
        expect(after.height).toBe(96)
        const afterCenter = (48 * after.width + 64) * 4
        expect(after.data[afterCenter + 0]).toBeGreaterThan(200)  // still red
        expect(after.data[afterCenter + 3]).toBeGreaterThan(200)

        // Undo restores the original size AND the original (byte-identical)
        // texture — the resize entry swaps the layer textures back.
        expect(handle.undo()).toBe(true)
        expect(handle.width).toBe(64)
        expect(handle.height).toBe(64)
        const restored = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
        expect(restored.width).toBe(64)
        expect(restored.height).toBe(64)
        expect(restored.data[beforeCenter + 0]).toBe(before.data[beforeCenter + 0])
        expect(restored.data[beforeCenter + 3]).toBe(before.data[beforeCenter + 3])

        // Redo re-applies the new size.
        expect(handle.redo()).toBe(true)
        expect(handle.width).toBe(128)
        expect(handle.height).toBe(96)

        handle.release()
    })

    test("shrink: dims change to smaller; undo restores", () => {
        const handle = magerie.canvas!.create(100, 80)!
        const layer = handle.addLayer()
        fillLayer(handle.layerTextureId(layer), 100, 80, 0, 1, 0)

        const resized = magerie.gpu!.resizeTexture(handle.layerTextureId(layer), 40, 24)
        expect(handle.resizeCanvas(40, 24, [layer, resized])).toBe(true)
        magerie.gpu!.releaseTexture(resized)
        expect(handle.width).toBe(40)
        expect(handle.height).toBe(24)

        expect(handle.undo()).toBe(true)
        expect(handle.width).toBe(100)
        expect(handle.height).toBe(80)
        handle.release()
    })

    test("crop: anchored extend installs at new dims; undo restores", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        fillLayer(handle.layerTextureId(layer), 32, 32, 0, 0, 1)

        // Extend to 48x48 with the old content offset by (8,8) — the crop
        // image-action's anchored path.
        const r = magerie.gpu!.cropExtendTexture(handle.layerTextureId(layer), 48, 48, 8, 8)!
        expect(r).toBeDefined()
        expect(handle.resizeCanvas(r.width, r.height, [layer, r.textureId])).toBe(true)
        magerie.gpu!.releaseTexture(r.textureId)
        expect(handle.width).toBe(48)
        expect(handle.height).toBe(48)

        expect(handle.undo()).toBe(true)
        expect(handle.width).toBe(32)
        expect(handle.height).toBe(32)
        handle.release()
    })

    test("rotate: non-square 90° swaps dims; undo restores", () => {
        const handle = magerie.canvas!.create(64, 32)!
        const layer = handle.addLayer()
        fillLayer(handle.layerTextureId(layer), 64, 32, 1, 1, 0)

        const rotated = magerie.gpu!.rotateTexture90(handle.layerTextureId(layer), 1)
        expect(handle.resizeCanvas(32, 64, [layer, rotated])).toBe(true)
        magerie.gpu!.releaseTexture(rotated)
        expect(handle.width).toBe(32)
        expect(handle.height).toBe(64)

        expect(handle.undo()).toBe(true)
        expect(handle.width).toBe(64)
        expect(handle.height).toBe(32)
        handle.release()
    })

    test("multi-layer: every layer is resized + restored together", () => {
        const handle = magerie.canvas!.create(50, 50)!
        const a = handle.addLayer({ name: "A" })
        const b = handle.addLayer({ name: "B" })
        fillLayer(handle.layerTextureId(a), 50, 50, 1, 0, 0)
        fillLayer(handle.layerTextureId(b), 50, 50, 0, 1, 0)

        const ra = magerie.gpu!.resizeTexture(handle.layerTextureId(a), 25, 25)
        const rb = magerie.gpu!.resizeTexture(handle.layerTextureId(b), 25, 25)
        expect(handle.resizeCanvas(25, 25, [a, ra, b, rb])).toBe(true)
        magerie.gpu!.releaseTexture(ra)
        magerie.gpu!.releaseTexture(rb)

        const ta = magerie.gpu!.readbackTexture(handle.layerTextureId(a))!
        const tb = magerie.gpu!.readbackTexture(handle.layerTextureId(b))!
        expect(ta.width).toBe(25)
        expect(tb.width).toBe(25)

        expect(handle.undo()).toBe(true)
        expect(handle.width).toBe(50)
        expect(magerie.gpu!.readbackTexture(handle.layerTextureId(a))!.width).toBe(50)
        expect(magerie.gpu!.readbackTexture(handle.layerTextureId(b))!.width).toBe(50)
        handle.release()
    })

    test("validation: rejects zero dims, no layers, mid-stroke", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()

        // Zero dimension.
        expect(handle.resizeCanvas(0, 16, [layer, handle.layerTextureId(layer)])).toBe(false)
        expect(handle.resizeCanvas(16, 0, [layer, handle.layerTextureId(layer)])).toBe(false)

        // No layers.
        const empty = magerie.canvas!.create(16, 16)!
        expect(empty.resizeCanvas(32, 32, [])).toBe(false)
        empty.release()

        // Mid-stroke.
        handle.beginStroke(layer, {
            size: 8, opacity: 1, flow: 1, spacing: 0.1,
            blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 },
        })
        const resized = magerie.gpu!.resizeTexture(handle.layerTextureId(layer), 32, 32)
        expect(handle.resizeCanvas(32, 32, [layer, resized])).toBe(false)
        magerie.gpu!.releaseTexture(resized)
        handle.cancelStroke()
        expect(handle.width).toBe(16)
        handle.release()
    })
})

// Part B: full image-action chain through usePainting

const NODE_ID = "test-image"

function makeLayer(id: string, name: string): Layer {
    return {
        id, name, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(layers: Layer[]): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: 32, canvasHeight: 32, layers,
            activeLayerId: layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

function ResizeChainHarness() {
    const latestNodesRef = useRef<GraphNode[]>([makeNode([makeLayer("L1", "First")])])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const paramsRef = useRef<Record<string, unknown>>({})

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: (x: number, y: number) => ({ x, y }),
        handleParamChange: (_id: string, key: string, val: unknown) => { paramsRef.current[key] = val },
        actionLog,
    })

    const [, setTick] = useState(0)
    const bump = () => setTick(t => t + 1)

    const paint = () => { painting.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, 32, 32); bump() }
    const resize = () => { painting.handleImageAction(NODE_ID, { type: "resize", width: 64, height: 48 }); bump() }
    const undo = () => { actionLog.undo(); bump() }
    const redo = () => { actionLog.redo(); bump() }

    const entry = painting.nativeSessionsRef.current.get(NODE_ID)
    const dims = (() => {
        if (!entry) return "no-session"
        const h = magerie.canvas!.get(entry.session.canvasId)
        return h ? `${h.width}x${h.height}` : "no-handle"
    })()
    const paramDims = `${paramsRef.current.canvasWidth ?? "?"}x${paramsRef.current.canvasHeight ?? "?"}`

    return (
        <View>
            <Pressable testID="paint" onPress={paint}><Text>p</Text></Pressable>
            <Pressable testID="resize" onPress={resize}><Text>r</Text></Pressable>
            <Pressable testID="undo" onPress={undo}><Text>u</Text></Pressable>
            <Pressable testID="redo" onPress={redo}><Text>y</Text></Pressable>
            <Text testID="dims">{dims}</Text>
            <Text testID="param-dims">{paramDims}</Text>
        </View>
    )
}

describe("image resize action — full chain (#333)", () => {
    test("resize changes the native canvas dims; undo/redo round-trips", () => {
        saveSettings(getDefaultSettings())
        mountTestHarness(<SettingsProvider><ResizeChainHarness /></SettingsProvider>)

        click("paint")
        flushAll()
        expect(getText("dims")).toBe("32x32")

        // The bug: this used to leave the canvas at 32x32.
        click("resize")
        flushAll()
        expect(getText("dims")).toBe("64x48")
        // Params are synced from the native dims (so getImageNodeDisplaySize
        // + downstream consumers agree even on the fallback path).
        expect(getText("param-dims")).toBe("64x48")

        click("undo")
        flushAll()
        expect(getText("dims")).toBe("32x32")
        expect(getText("param-dims")).toBe("32x32")

        click("redo")
        flushAll()
        expect(getText("dims")).toBe("64x48")
    })
})
