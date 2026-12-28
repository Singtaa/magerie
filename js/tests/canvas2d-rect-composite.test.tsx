// Canvas 2D fills composite over their own rect, byte-identical (#452).
//
// fill(), stroke() and fillText used to composite every call over the whole
// canvas: a canvas-sized mask, a canvas-sized fill and a blendTexturesMasked
// into a new canvas-sized texture. At 1920x1080 (a 3840x2160 backing) 14
// fillText calls cost ~35 ms of a 44 ms frame. A solid fill with no clip now
// rasterises a rect-sized mask (the native rasteriser's window), fills that
// rect and blends in place (gpu.blendTexturesMaskedRegion, the same pixel
// function as blendTexturesMasked).
//
// The claim is exact: for every blend mode the context supports, a scene
// drawn on the rect path is the bytes of the same scene drawn on the
// whole-canvas path (the region op forced off). The scenes cover the ways a
// rect could come out too tight: anti-aliased edges at fractional
// coordinates, wide mitered strokes, italic text whose glyphs overhang their
// advance, rotated text, shapes cut by the canvas edge. A gradient fill
// takes the rect path too (#794): its texture is generated for the rect with
// the rect's canvas origin, so each pixel is the one the canvas-sized
// gradient holds there. So does a draw under a clip (#794): the clip's
// pixels over the rect are copied out and applied with a same-size applyMask,
// which reads each pixel's own clip value since #1076. A clipped fillRect is
// one call since #1078 (canvas2d-clipped-fillrect); its fallback, staged over
// its rect and blended in place with blitTexture, is pinned here.

import { describeIf, test, expect, beforeEach } from "./framework"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { _resetCanvasWarningsForTests, _setRectCompositeForTests, _setClippedFillRectOneCallForTests } from "../src/canvas2d/testing"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"

const W = 160, H = 120

/** Every mode globalCompositeOperation maps to a blend (context.ts
 *  COMPOSITE_TO_BLEND_MODE). */
const MODES = [
    "source-over", "multiply", "screen", "overlay", "lighter",
    "color-dodge", "color-burn", "darken", "lighten", "difference", "exclusion",
    "hue", "saturation", "color", "luminosity", "soft-light", "hard-light",
]

/** A backdrop with colour, partial alpha and a hard edge, so every mode
 *  has something to blend against. fillRect takes its own path, untouched. */
function backdrop(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = "rgba(30, 90, 200, 0.85)"
    ctx.fillRect(0, 0, W / 2, H)
    ctx.fillStyle = "rgba(240, 180, 40, 0.5)"
    ctx.fillRect(W / 2, 0, W / 2, H)
    ctx.fillStyle = "rgb(250, 250, 250)"
    ctx.fillRect(20, 70, 120, 18)
}

type Scene = { name: string; draw: (ctx: CanvasRenderingContext2D) => void }

const SCENES: Scene[] = [
    {
        name: "fill: AA star at fractional coordinates, a circle cut by the edge, evenodd rings",
        draw: ctx => {
            ctx.fillStyle = "rgba(220, 40, 120, 0.8)"
            ctx.beginPath()
            for (let i = 0; i < 10; i++) {
                const a = -Math.PI / 2 + i * Math.PI / 5
                const r = i % 2 ? 14.3 : 33.7
                const x = 52.37 + Math.cos(a) * r, y = 47.61 + Math.sin(a) * r
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
            }
            ctx.closePath()
            ctx.fill()
            ctx.fillStyle = "#3fd07a"
            ctx.beginPath()
            ctx.arc(W - 6.5, 22.25, 21.4, 0, Math.PI * 2)
            ctx.fill()
            ctx.fillStyle = "rgba(255, 255, 0, 0.6)"
            ctx.beginPath()
            ctx.arc(110.5, 90.5, 24, 0, Math.PI * 2)
            ctx.arc(110.5, 90.5, 12, 0, Math.PI * 2)
            ctx.fill("evenodd")
        },
    },
    {
        name: "stroke: wide mitered polyline and a closed ring, partly off the canvas",
        draw: ctx => {
            ctx.strokeStyle = "rgba(10, 220, 230, 0.9)"
            ctx.lineWidth = 13.5
            ctx.miterLimit = 10
            ctx.beginPath()
            ctx.moveTo(8.3, 100.2)
            ctx.lineTo(40.7, 18.9)
            ctx.lineTo(58.1, 104.4)
            ctx.lineTo(96.6, 12.3)
            ctx.stroke()
            ctx.strokeStyle = "#ff6a00"
            ctx.lineWidth = 7.25
            ctx.beginPath()
            ctx.moveTo(120.5, -6)
            ctx.lineTo(W + 9, 40.5)
            ctx.lineTo(118.25, 64.75)
            ctx.closePath()
            ctx.stroke()
        },
    },
    {
        name: "fillText: italic overhang, descenders, rotated, and cut by the canvas edge",
        draw: ctx => {
            ctx.fillStyle = "rgba(255, 255, 255, 0.9)"
            ctx.font = "italic bold 34px sans-serif"
            ctx.fillText("fjyQ", 6.4, 42.7)
            ctx.fillStyle = "#c01818"
            ctx.font = "26px serif"
            ctx.save()
            ctx.translate(96.5, 70.25)
            ctx.rotate(-0.42)
            ctx.fillText("Wavy", 0, 0)
            ctx.restore()
            ctx.fillStyle = "rgba(0, 0, 0, 0.7)"
            ctx.font = "bold 40px sans-serif"
            ctx.textAlign = "right"
            ctx.fillText("Edge", W + 14, H + 6)
        },
    },
]

/** Gradient fills, strokes and text under transforms, partly off the
 *  canvas: each one's rect gradient must hold the canvas gradient's pixels
 *  (#794). */
const GRADIENT_SCENES: Scene[] = [
    {
        name: "gradient fill: rotated linear, two-circle radial, scaled conic",
        draw: ctx => {
            ctx.save()
            ctx.translate(40.5, 30.25)
            ctx.rotate(0.37)
            const lin = ctx.createLinearGradient(-30, 0, 34.5, 8)
            lin.addColorStop(0, "rgba(255, 30, 60, 0.9)")
            lin.addColorStop(0.45, "#30e070")
            lin.addColorStop(1, "rgba(20, 60, 255, 0.6)")
            ctx.fillStyle = lin
            ctx.beginPath()
            ctx.ellipse(0, 0, 44.3, 21.7, 0, 0, Math.PI * 2)
            ctx.fill()
            ctx.restore()
            const rad = ctx.createRadialGradient(118.5, 70.5, 4, 104.25, 64, 39.5)
            rad.addColorStop(0, "#ffffff")
            rad.addColorStop(0.6, "rgba(255, 140, 0, 0.7)")
            rad.addColorStop(1, "rgba(80, 0, 120, 0.2)")
            ctx.fillStyle = rad
            ctx.beginPath()
            ctx.arc(110.5, 66.5, 41.3, 0, Math.PI * 2)
            ctx.fill()
            ctx.save()
            ctx.scale(1.6, 1.15)
            const con = ctx.createConicGradient(0.8, 22, 82)
            con.addColorStop(0, "#ff0000")
            con.addColorStop(0.33, "#00ff00")
            con.addColorStop(0.66, "#0000ff")
            con.addColorStop(1, "#ff0000")
            ctx.fillStyle = con
            ctx.fillRect(-4, 64, 40, 30)
            ctx.beginPath()
            ctx.moveTo(-6, 70.3)
            ctx.lineTo(44.6, 66.1)
            ctx.lineTo(30.2, 110.9)
            ctx.closePath()
            ctx.fill()
            ctx.restore()
        },
    },
    {
        name: "gradient stroke and gradient text: wide strokes and rotated glyphs",
        draw: ctx => {
            const g = ctx.createLinearGradient(0, 0, W, H)
            g.addColorStop(0, "#ffd000")
            g.addColorStop(1, "rgba(0, 200, 255, 0.8)")
            ctx.strokeStyle = g
            ctx.lineWidth = 11.5
            ctx.beginPath()
            ctx.moveTo(-5, 20.5)
            ctx.lineTo(70.3, 95.7)
            ctx.lineTo(W + 6, 12.2)
            ctx.stroke()
            const r = ctx.createRadialGradient(80, 60, 0, 80, 60, 70)
            r.addColorStop(0, "#ffffff")
            r.addColorStop(1, "#c01818")
            ctx.fillStyle = r
            ctx.font = "italic bold 30px sans-serif"
            ctx.save()
            ctx.translate(30.5, 58.25)
            ctx.rotate(0.21)
            ctx.fillText("Gfy", 0, 0)
            ctx.restore()
        },
    },
]

/** fillRect has its own lowering; it reads the clip like the others. */
const FILL_RECT_SCENE: Scene = {
    name: "fillRect: fractional, rotated, cut by the canvas edge",
    draw: ctx => {
        ctx.fillStyle = "rgba(200, 30, 160, 0.8)"
        ctx.fillRect(12.3, 8.6, 70.2, 50.9)
        ctx.save()
        ctx.translate(100.5, 70.25)
        ctx.rotate(0.4)
        ctx.fillStyle = "#30e0a0"
        ctx.fillRect(-40, -20, 90, 45)
        ctx.restore()
        ctx.fillStyle = "rgba(255, 255, 255, 0.5)"
        ctx.fillRect(W - 20.5, -10, 40, 60)
    },
}

/** Two stacked clips: an anti-aliased circle the canvas edge cuts, and a
 *  rotated rect, so the clip has soft edges and an intersection. */
function clipTwice(ctx: CanvasRenderingContext2D): void {
    ctx.beginPath()
    ctx.arc(95.25, 50.75, 70.4, 0, Math.PI * 2)
    ctx.clip()
    ctx.translate(78.5, 61.25)
    ctx.rotate(0.3)
    ctx.beginPath()
    ctx.rect(-66.4, -41.7, 128.9, 79.3)
    ctx.clip()
    ctx.resetTransform()
}

describeIf(isGPUAvailable(), "Canvas 2D: a fill composites over its own rect, byte-identical (#452)", () => {
    let gpu: GPUContext

    beforeEach(() => {
        _resetCanvasWarningsForTests()
        gpu = createGPUContext()!
    })

    type Count = { region: number; whole: number; blend?: number }

    /** The real GPU with the rect op counted, or forced off (the
     *  whole-canvas path, as before #452). `blend` counts blendTextures, the
     *  whole-canvas form of a clipped fillRect. */
    function gpuWith(regionOn: boolean, count: Count): GPUContext {
        return {
            ...gpu,
            blendTextures: (...a: Parameters<GPUContext["blendTextures"]>) => {
                count.blend = (count.blend ?? 0) + 1
                return gpu.blendTextures(...a)
            },
            blendTexturesMaskedRegion: (...a: Parameters<GPUContext["blendTexturesMaskedRegion"]>) => {
                const done = regionOn && gpu.blendTexturesMaskedRegion(...a)
                if (done) count.region++
                return done
            },
            blendTexturesMasked: (...a: Parameters<GPUContext["blendTexturesMasked"]>) => {
                count.whole++
                return gpu.blendTexturesMasked(...a)
            },
        }
    }

    function render(g: GPUContext, mode: string, scene: Scene, pre?: (ctx: CanvasRenderingContext2D) => void): Uint8Array {
        const out = g.createBlankTexture(W, H, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(g, { outputTextureId: out, width: W, height: H })
        backdrop(ctx)
        pre?.(ctx)
        ctx.globalCompositeOperation = mode
        ctx.globalAlpha = 0.75
        scene.draw(ctx)
        const id = ctx.getTextureId()
        const rb = g.readbackTexture(id)!
        g.releaseTexture(id)
        return rb.data
    }

    /** "same" or the first differing byte and how many differ. */
    function diff(a: Uint8Array, b: Uint8Array): string {
        if (a.length !== b.length) return `length ${a.length} vs ${b.length}`
        let first = -1, n = 0
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) { if (first < 0) first = i; n++ }
        }
        if (first < 0) return "same"
        const px = first >> 2
        return `${n} bytes differ, first at (${px % W}, ${Math.floor(px / W)}) channel ${first & 3}: ${a[first]} vs ${b[first]}`
    }

    for (const scene of [...SCENES, ...GRADIENT_SCENES]) {
        test(`${scene.name}: every blend mode, rect path = whole-canvas path`, () => {
            const rect = { region: 0, whole: 0 }
            const whole = { region: 0, whole: 0 }
            const off: string[] = []
            for (const mode of MODES) {
                const a = render(gpuWith(true, rect), mode, scene)
                const b = render(gpuWith(false, whole), mode, scene)
                const d = diff(a, b)
                if (d !== "same") off.push(`${mode}: ${d}`)
            }
            // Liveness: the rect path really ran, for every draw, and the
            // forced run really took the whole-canvas path.
            expect(`rect path: ${rect.region > 0 && rect.whole === 0} (${rect.region} rect, ${rect.whole} whole)`)
                .toBe(`rect path: true (${rect.region} rect, ${rect.whole} whole)`)
            expect(`whole path: ${whole.whole > 0 && whole.region === 0}`).toBe("whole path: true")
            expect(`modes that differ: ${off.length ? off.join("; ") : "none"}`).toBe("modes that differ: none")
        })
    }

    for (const scene of [...SCENES, ...GRADIENT_SCENES, FILL_RECT_SCENE]) {
        test(`under a clip, ${scene.name}: every blend mode, rect path = whole-canvas path`, () => {
            const rect: Count = { region: 0, whole: 0, blend: 0 }
            const whole: Count = { region: 0, whole: 0, blend: 0 }
            const off: string[] = []
            _setClippedFillRectOneCallForTests(false)
            try {
                for (const mode of MODES) {
                    _setRectCompositeForTests(true)
                    const a = render(gpuWith(true, rect), mode, scene, clipTwice)
                    _setRectCompositeForTests(false)
                    const b = render(gpuWith(true, whole), mode, scene, clipTwice)
                    const d = diff(a, b)
                    if (d !== "same") off.push(`${mode}: ${d}`)
                }
            } finally {
                _setRectCompositeForTests(true)
                _setClippedFillRectOneCallForTests(true)
            }
            // Liveness: no draw took a whole-canvas composite on the rect
            // run (path draws took the region op), and the forced run did.
            const pathDraws = scene !== FILL_RECT_SCENE
            expect(`rect run: ${rect.whole} whole, ${rect.blend} blendTextures, region ran ${rect.region > 0}`)
                .toBe(`rect run: 0 whole, 0 blendTextures, region ran ${pathDraws}`)
            expect(`whole run: ${whole.region} region, whole-canvas ran ${(pathDraws ? whole.whole : whole.blend!) > 0}`)
                .toBe("whole run: 0 region, whole-canvas ran true")
            expect(`modes that differ: ${off.length ? off.join("; ") : "none"}`).toBe("modes that differ: none")
        })
    }
})
