// The Brush node's auto-preview renders in place (#547 item 3).
//
// Every regen used to copy the preview canvas's composite into a fresh
// texture (~3 MB at the node's 1024 px preview size, about 30 a second during
// a slider drag), hand the board the copy, and free the previous one a tick
// later. The canvas is persistent and has one layer at full opacity, so its
// composite is that layer: one texture id for the canvas's life. The node now
// shows it directly. These tests hold:
//
// 1. the pixels: the hot path's texture is byte for byte what the copying
//    path makes, across the brush features that change how dabs are made
//    (shape and grain textures, wet terms, end taper, recorded stroke);
// 2. no leftovers: rendering in place clears the previous regen;
// 3. the cost: no texture made per regen, the same id every time;
// 4. the screen: a regen that changes the texture in place reaches the
//    board (the node shows the new pixels, not the old frame).

import React, { useRef } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, flushAll, drag } from "./framework"
import { View } from "magerie-react"
import { createGPUContext, getGPUTextureCount, isGPUAvailable } from "../src/pipeline"
import {
    NodeGraph, createGraphNode, generateAutoPreview, acquirePreviewCanvas, collectDabsForPath,
} from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { DEFAULT_BRUSH_PRESETS, brushNodeParamsToBrushSettings } from "../src/brush-library"
import type { BrushGPU, BrushSettings } from "../src/brush"
import type { BrushNodeParams } from "../src/document"

const ready = isGPUAvailable() && typeof magerie !== "undefined" && !!magerie.canvas

// The node's preview texture size for a 292 x 200 preview (BrushNode texW/texH).
const W = 1024
const H = Math.round(200 * 1024 / 292)

function gpu(): BrushGPU {
    return createGPUContext() as unknown as BrushGPU
}

function charcoal(over: Partial<BrushSettings> = {}): BrushSettings {
    const s = brushNodeParamsToBrushSettings({ ...DEFAULT_BRUSH_PRESETS[0].definition } as unknown as BrushNodeParams)
    s.size = 0.06 * W
    return { ...s, ...over }
}

/** A recorded stroke in BrushNode's 0-1 space, with time, pressure and tilt. */
function recorded(): Array<{ x: number; y: number; pressure: number; t: number; tiltX: number; tiltY: number }> {
    const pts = []
    for (let i = 0; i < 120; i++) {
        const u = i / 119
        pts.push({
            x: 0.1 + 0.8 * u, y: 0.5 + 0.25 * Math.sin(u * Math.PI * 4),
            pressure: 0.2 + 0.7 * Math.sin(u * Math.PI), t: i * 1000 / 120,
            tiltX: 0.3 * Math.cos(u * Math.PI), tiltY: 0.2,
        })
    }
    return pts
}

function bytes(tex: string): Uint8Array {
    const rb = magerie.gpu!.readbackTexture(tex)
    if (!rb) throw new Error(`no readback for ${tex}`)
    return rb.data
}

function inkPixels(data: Uint8Array): number {
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] < 200) n++
    return n
}

function firstDiff(a: Uint8Array, b: Uint8Array): string {
    if (a.length !== b.length) return `lengths ${a.length} vs ${b.length}`
    let count = 0, first = -1
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) { count++; if (first < 0) first = i }
    }
    return count === 0 ? "identical" : `${count} bytes differ, first at pixel ${Math.floor(first / 4)}`
}

interface Case {
    name: string
    settings: BrushSettings
    path?: ReturnType<typeof recorded>
    /** A property of the dabs the case is there for (liveness). */
    check?: (dabs: ReturnType<typeof collectDabsForPath>) => boolean
}

function cases(): Case[] {
    const rec = recorded()
    return [
        { name: "charcoal (shape + grain), default stroke", settings: charcoal() },
        { name: "charcoal, recorded stroke with tilt", settings: charcoal(), path: rec },
        { name: "wet mix (8 floats per dab)", settings: charcoal({ pull: 0.6 }), path: rec, check: d => d.some(x => x.wet != null) },
        { name: "end taper (re-stamped at lift)", settings: charcoal({ taperEndLength: 0.4 } as Partial<BrushSettings>), path: rec },
    ]
}

describeIf(ready, "brush auto-preview renders in place (#547 item 3)", () => {
    test("the node's in-place preview is byte for byte the copy path's, for every case", () => {
        const g = gpu()
        const cache = acquirePreviewCanvas(W, H, null)!
        for (const c of cases()) {
            if (c.check) {
                const pts = (c.path ?? []).map(p => ({ ...p, x: p.x * W, y: p.y * H }))
                // Liveness: the case really exercises what it names.
                expect(c.check(collectDabsForPath(pts, c.settings, "pin"))).toBe(true)
            }
            const owned = generateAutoPreview(g, W, H, c.settings, c.path, undefined, "pin")!
            const hot = generateAutoPreview(g, W, H, c.settings, c.path, cache, "pin")!
            const a = bytes(owned), b = bytes(hot)
            // Liveness: there is a stroke to compare.
            expect(inkPixels(a)).toBeGreaterThan(2000)
            const diff = firstDiff(a, b)
            if (diff !== "identical") throw new Error(`${c.name}: in-place preview differs from the copy path: ${diff}`)
            magerie.gpu!.releaseTexture(owned)
            if (hot !== cache.handle.layerTextureId(cache.layerId)) magerie.gpu!.releaseTexture(hot)
        }
        cache.handle.release()
    })

    test("rendering in place leaves nothing of the previous regen", () => {
        const g = gpu()
        const cache = acquirePreviewCanvas(W, H, null)!
        const path = recorded()
        const first = bytes(generateAutoPreview(g, W, H, charcoal(), path, cache, "pin")!).slice()
        const other = bytes(generateAutoPreview(g, W, H, charcoal({ size: 0.15 * W }), path, cache, "pin")!).slice()
        const again = bytes(generateAutoPreview(g, W, H, charcoal(), path, cache, "pin")!)
        // Liveness: the middle regen really drew something else.
        expect(firstDiff(first, other) !== "identical").toBe(true)
        const diff = firstDiff(first, again)
        if (diff !== "identical") throw new Error(`the third regen kept pixels from the second: ${diff}`)
        cache.handle.release()
    })

    test("a regen makes no texture: the preview is the canvas's own layer, the same id every time", () => {
        const g = gpu()
        const cache = acquirePreviewCanvas(W, H, null)!
        const own = cache.handle.layerTextureId(cache.layerId)
        const path = recorded()
        const ids = new Set<string>()
        const before = getGPUTextureCount()
        for (let i = 0; i < 10; i++) {
            const tex = generateAutoPreview(g, W, H, charcoal({ flow: 0.5 + i * 0.05 }), path, cache, "pin")
            // Liveness: every regen produced a preview.
            expect(tex !== undefined).toBe(true)
            ids.add(tex!)
        }
        const made = getGPUTextureCount() - before
        const list = [...ids]
        for (const id of list) if (id !== own) magerie.gpu!.releaseTexture(id)
        cache.handle.release()
        expect(list.join(",")).toBe(own)
        expect(made).toBe(0)
    })
})

// On screen: an in-place regen reaches the board

const emptyRegistry = new CommandRegistry<{}>()

function Board() {
    const graph = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", x: 200, y: 120, id: "inplace", params: { uiMode: "advanced" } })],
        connections: [],
    }).current
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="inplace-root" style={{ width: 800, height: 1000 }}>
                    <NodeGraph initialGraph={graph} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function version(): number {
    const el = magerie.findElementByTestId("debug-brush-preview-version-inplace") as unknown as { getText(): string } | undefined
    return el ? parseInt(el.getText() || "0", 10) : -1
}

/** Luminance of a 32 x 16 grid over the preview as drawn on screen. */
function screenGrid(): number[] {
    magerie.forceRender?.()
    const el = magerie.findElementByTestId("playback-image-inplace")
    if (!el) throw new Error("no preview image on the board")
    const r = el.getScreenRect()
    const out: number[] = []
    for (let j = 1; j <= 16; j++) {
        for (let i = 1; i <= 32; i++) {
            const p = magerie.readPixel!(Math.round(r.x + r.width * i / 33), Math.round(r.y + r.height * j / 17))
            out.push(p ? p.r : -1)
        }
    }
    return out
}

function settle(): void {
    for (let k = 0; k < 20; k++) { advanceFrames(2); flushAll() }
}

describeIf(ready && typeof magerie.readPixel === "function", "an in-place preview regen reaches the board (#547 item 3)", () => {
    test("dragging Size changes the preview on screen, not just its version", () => {
        mountTestHarness(<Board />)
        settle()
        const v0 = version()
        // Liveness: the mount's regen landed and drew a stroke.
        expect(v0).toBeGreaterThan(0)
        const before = screenGrid()
        expect(before.filter(v => v >= 0 && v < 200).length).toBeGreaterThan(5)

        expect(drag("brush-slider-size-inplace", 120, 0)).toBe(true)
        settle()
        // Liveness: the drag regenerated the preview.
        expect(version()).toBeGreaterThan(v0)
        const after = screenGrid()
        const changed = after.filter((v, i) => v !== before[i]).length
        if (changed === 0) throw new Error("the preview regenerated but the board still shows the old pixels")
    })
})
