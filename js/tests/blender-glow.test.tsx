// Two brushes join the Library (#962, the MAL was too small):
// Blender mixes and softens paint already down and lays none of its own; Glow
// adds light to what it crosses (linear dodge). Their recipes, what each does
// to pixels, their previews, the shipped MAL brushes, and Smudge starting on
// Blender.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, flushAll, advanceFrames, getText, mountTestHarness, repoPath } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { previewBackdropFor, collectDabsForPath, generateAutoPreview } from "../src/node-graph"
import { BRUSH_CATEGORIES, categoryParams } from "../src/brush-simple"
import { brushDefinitionToSettings } from "../src/brush-library"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import { MalProvider, getMalSingleton } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"
import { isGPUAvailable } from "../src/pipeline"
import type { BrushDefinition, BrushGPU, BrushSettings, Dab } from "../src/brush"

const recipe = (id: string) => categoryParams(BRUSH_CATEGORIES.find(c => c.id === id)!)
/** With its tip file, as the picker resolves it (a definition alone draws a
 *  procedural circle). */
const settingsOf = (id: string, size: number, color = { r: 0, g: 0, b: 0 }): BrushSettings => {
    const def = recipe(id) as unknown as BrushDefinition
    const s = brushDefinitionToSettings(def, size, color, 1)
    return def.shapeAssetPath ? { ...s, shapeTexturePath: repoPath(def.shapeAssetPath) } : s
}

describe("Blender and Glow recipes (#962)", () => {
    test("the Blender lays no paint: all water, a drag and a melt", () => {
        const p = recipe("blender")
        expect(p.dilution).toBe(1)
        expect(p.pull as number).toBeGreaterThan(0)
        expect(p.wetMixBlur as number).toBeGreaterThan(0)
        expect(p.blendMode).toBe("normal")
        expect(BRUSH_CATEGORIES.find(c => c.id === "blender")!.macros.map(m => m.key)).toEqual(["strength", "softness"])
    })

    test("Glow adds light (linear dodge) through the glow tip", () => {
        const p = recipe("glow")
        expect(p.blendMode).toBe("add")
        expect(p.shapeAssetPath).toBe("assets/brush-shapes/glow.png")
        expect(BRUSH_CATEGORIES.find(c => c.id === "glow")!.macros.map(m => m.key)).toEqual(["intensity", "sparkle"])
    })

    test("each previews on a scene its stroke shows on", () => {
        expect(previewBackdropFor(settingsOf("blender", 10))).toBe("paint")
        expect(previewBackdropFor(settingsOf("glow", 10))).toBe("dusk")
        expect(previewBackdropFor(settingsOf("airbrush", 10))).toBe("plain")
    })
})

// Pixels

const W = 200
const H = 120
type Rgba = { r: number; g: number; b: number; a: number }

/** A one-layer canvas cleared to `ground`, `under` laid as plain paint, then
 *  `settings` stroked along `points`; the composite read back, 0-1. */
function paint(ground: Rgba, under: Array<{ settings: BrushSettings; dabs: Dab[] }>, settings: BrushSettings, points: Array<{ x: number; y: number; pressure: number }>): (x: number, y: number) => Rgba {
    const gpu = magerie.gpu!
    const handle = magerie.canvas!.create(W, H)!
    try {
        const layerId = handle.addLayer()
        gpu.clearTexture(handle.layerTextureId(layerId)!, ground.r, ground.g, ground.b, ground.a)
        const pack = (dabs: Dab[]) => {
            const wet = dabs.some(d => d.wet != null)
            const stride = wet ? 8 : 5
            const buf = new Float32Array(dabs.length * stride)
            dabs.forEach((d, i) => {
                buf.set([d.x, d.y, d.size, d.dabOpacity, d.rotation], i * stride)
                if (wet) buf.set([d.wet ? d.wet.pull : -1, d.wet ? d.wet.deposit : 1, d.wet ? d.wet.blurRadius : -1], i * stride + 5)
            })
            return { buf, stride: stride as 5 | 8 }
        }
        for (const u of under) {
            const p = pack(u.dabs)
            handle.renderDabs(layerId, p.buf, brushSettingsToCanvasStrokeOpts(u.settings), p.stride)
        }
        const p = pack(collectDabsForPath(points, settings, "blender-glow-pin"))
        handle.renderDabs(layerId, p.buf, brushSettingsToCanvasStrokeOpts(settings), p.stride)
        const rb = gpu.readbackTexture(handle.compositeTextureId()!)!
        return (x, y) => {
            const i = (y * rb.width + x) * 4
            return { r: rb.data[i] / 255, g: rb.data[i + 1] / 255, b: rb.data[i + 2] / 255, a: rb.data[i + 3] / 255 }
        }
    } finally {
        handle.release()
    }
}

const line = (y: number, x0: number, x1: number, p = 1) => Array.from({ length: 41 }, (_v, i) => ({ x: x0 + ((x1 - x0) * i) / 40, y, pressure: p }))

/** Hard round red dabs filling the left half: paint for the Blender to move. */
function redLeftHalf(): Array<{ settings: BrushSettings; dabs: Dab[] }> {
    const settings: BrushSettings = { ...settingsOf("blender", 20, { r: 1, g: 0, b: 0 }), shapeTexturePath: undefined, dilution: 0, pull: 0, wetMixBlur: 0, opacity: 1, flow: 1 }
    const dabs: Dab[] = []
    for (let x = 0; x <= W / 2 - 10; x += 4) for (let y = 0; y <= H; y += 4) dabs.push({ x, y, pressure: 1, size: 10, dabOpacity: 1, rotation: 0 })
    return [{ settings, dabs }]
}

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 }

describeIf(isGPUAvailable(), "Blender and Glow on pixels (#962)", () => {
    test("the Blender on blank paper changes nothing: it lays no colour", () => {
        const at = paint(WHITE, [], settingsOf("blender", 16), line(60, 20, 180))
        let worst = 0
        for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
            const c = at(x, y)
            worst = Math.max(worst, 1 - c.r, 1 - c.g, 1 - c.b)
        }
        expect(worst).toBeLessThan(2 / 255)
    })

    test("the Blender drags red into the white it crosses, and only along its path", () => {
        const at = paint(WHITE, redLeftHalf(), settingsOf("blender", 16), line(60, 40, 180))
        // Liveness: the left half is red, the paper white.
        expect(at(40, 20).g).toBeLessThan(0.05)
        expect(at(130, 20).g).toBeGreaterThan(0.98)
        // Just past the red edge, on the path: tinted red (green and blue drop).
        expect(at(112, 60).g).toBeLessThan(0.9)
        expect(at(112, 60).r).toBeGreaterThan(0.95)
        // The same column off the path stays paper.
        expect(at(112, 20).g).toBeGreaterThan(0.98)
    })

    test("Glow adds light: over mid grey it lifts twice what Screen does at the same coverage", () => {
        const glow = { ...settingsOf("glow", 30, { r: 0.4, g: 0.4, b: 0.4 }), flow: 1, opacity: 1 }
        const mid: Rgba = { r: 0.5, g: 0.5, b: 0.5, a: 1 }
        const add = paint(mid, [], glow, line(60, 20, 180))(100, 60).r - 0.5
        const screen = paint(mid, [], { ...glow, blendMode: "screen" }, line(60, 20, 180))(100, 60).r - 0.5
        // Coverage a: Add lifts 0.4a, Screen (1 - 0.5)(0.4a) = 0.2a.
        expect(screen).toBeGreaterThan(0.03)
        expect(add / screen).toBeWithin(2, 0.25)
        // Off the stroke the ground is untouched.
        expect(paint(mid, [], glow, line(60, 20, 180))(100, 5).r).toBeWithin(0.5, 0.01)
    })

    test("Glow on white paints nothing, and black Glow adds nothing", () => {
        const onWhite = paint(WHITE, [], { ...settingsOf("glow", 30, { r: 1, g: 0.8, b: 0.4 }), flow: 1 }, line(60, 20, 180))
        expect(onWhite(100, 60).b).toBeGreaterThan(0.99)
        const dark: Rgba = { r: 0.2, g: 0.2, b: 0.2, a: 1 }
        const black = paint(dark, [], { ...settingsOf("glow", 30), flow: 1 }, line(60, 20, 180))
        expect(black(100, 60).r).toBeWithin(0.2, 0.01)
    })

    test("both previews show their stroke: Glow lights its dusk, the Blender moves its bands", () => {
        const gpu = magerie.gpu! as unknown as BrushGPU & typeof magerie.gpu
        const read = (tex: string) => { const rb = magerie.gpu!.readbackTexture(tex)!; magerie.gpu!.releaseTexture(tex); return rb }
        const glow = read(generateAutoPreview(gpu, 160, 110, settingsOf("glow", 10))!)
        // The dusk is about 28; the stroke lifts it past 68.
        const base = glow.data[0]
        let lit = 0
        for (let i = 0; i < glow.data.length; i += 4) if (glow.data[i] > base + 40) lit++
        expect(base).toBeLessThan(40)
        expect(lit).toBeGreaterThan(150)
        // The same bands with the Blender's drag and melt off: a moved band
        // differs from a still one.
        const s = settingsOf("blender", 10)
        const moved = read(generateAutoPreview(gpu, 160, 110, s)!)
        const still = read(generateAutoPreview(gpu, 160, 110, { ...s, pull: 0.0001, wetMixBlur: 0 })!)
        let changed = 0
        for (let i = 0; i < moved.data.length; i += 4) if (Math.abs(moved.data[i] - still.data[i]) + Math.abs(moved.data[i + 1] - still.data[i + 1]) > 24) changed++
        expect(changed).toBeGreaterThan(200)
    })
})

// The shipped Library

describe("Blender and Glow in the shipped Library (#962)", () => {
    test("both ship, right after Chalk in the picker, as their recipes", () => {
        const mal = getMalSingleton()
        expect(mal ? "the bundled library" : "no library").toBe("the bundled library")
        const presets = getMalBrushPresets(mal!)
        const names = presets.map(p => p.name)
        const chalk = names.indexOf("Chalk")
        expect(chalk).toBeGreaterThan(-1)
        expect(names.slice(chalk + 1, chalk + 3)).toEqual(["Blender", "Glow"])
        for (const id of ["blender", "glow"]) {
            const preset = presets.find(p => p.id === `mal:mal-${id}-brush`)!
            const d = preset.definition as unknown as Record<string, unknown>
            const r = recipe(id) as Record<string, unknown>
            for (const key of Object.keys(r)) {
                if (key === "shapeAssetPath" || key === "simpleCategory" || key === "simpleMacros" || key === "uiMode") continue
                expect(`${id} ${key}: ${JSON.stringify(d[key])}`).toBe(`${id} ${key}: ${JSON.stringify(r[key])}`)
            }
        }
    })
})

function emptyBoard(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: "img", x: 80, y: 80 })], connections: [] }
}

describe("Smudge starts on the Blender (#962)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("the Smudge tool's launch brush is the Blender; the Brush tool's stays Pencil", () => {
        mountTestHarness(<MalProvider><GraphContentAreaBoard graph={emptyBoard()} activeTool="smudge" /></MalProvider>)
        advanceFrames(2)
        flushAll()
        expect(getText("debug-active-preset")).toBe("mal:mal-blender-brush")
        releaseBoard()
        mountTestHarness(<MalProvider><GraphContentAreaBoard graph={emptyBoard()} activeTool="brush" /></MalProvider>)
        advanceFrames(2)
        flushAll()
        expect(getText("debug-active-preset")).toBe("mal:mal-pencil-brush")
    })
})
