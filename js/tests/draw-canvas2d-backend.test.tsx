// DrawCanvas2D native backend — Direct2D (Windows) / CoreGraphics (macOS) replay
// (#348 phase 2 + 6).
//
// Drives the new gpu.drawCanvas2D binding directly with command lists built via
// the phase-1 Canvas2DCommandBuffer, and asserts pixels on the target. Proves
// the boundary end-to-end (JS encoder -> ArrayBuffer + ref table marshaling ->
// TextureRegistry id resolution -> {D2D,Metal}Renderer::DrawCanvas2D) and the
// core opcodes the spinning-rects recipe needs: state stack, transforms, solid
// fill, fillRect, drawImage.
//
// Runs on both platforms now that the CoreGraphics backend has landed
// (#348 phase 6); the two backends share the parity contract (D2D AA != CG AA
// is expected, so pixel assertions use tolerances).

import { describeIf, test, beforeEach, afterEach, expect, assertGPUPixel } from "./framework"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type ExecutionContext,
    type GPUContext,
} from "../src/pipeline"
import { Canvas2DCommandBuffer, CanvasRenderingContext2DRecorder, Op } from "../src/canvas2d"
import { clearJavaScriptArm } from "../src/nodes"
import { renderer2dNode, setCanvas2DRecorderEnabled } from "../src/nodes/generators/renderer2d"
import type { JavaScriptNodeParams } from "../src/node-types"
import { isWindowsPlatform } from "../src/utils"

// Restore to the production default (not bare false) so flag state doesn't leak
// across test files and silently flip the path other suites exercise.
const RECORDER_DEFAULT = isWindowsPlatform()

function run(
    gpu: GPUContext,
    targetId: string,
    w: number,
    h: number,
    pixelRatio: number,
    buf: Canvas2DCommandBuffer,
): void {
    const list = buf.finish()
    const texIds = list.textures.map(t => t.textureId)
    gpu.drawCanvas2D(targetId, w, h, pixelRatio, list.ops, texIds)
}

describeIf(isGPUAvailable(), "DrawCanvas2D backend — core opcodes", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("fillRect + transforms + save/restore (rotated square -> diamond)", () => {
        const target = gpu.createBlankTexture(200, 200, 0, 0, 0, 0)
        expect(target.length).toBeGreaterThan(0)

        const buf = new Canvas2DCommandBuffer()
        // Grey background covering the whole 200x200.
        buf.push(Op.SET_FILL_COLOR, 10 / 255, 10 / 255, 10 / 255, 1)
        buf.push(Op.FILL_RECT, 0, 0, 200, 200)
        // Red square (half-side 40) centred at (100,100), rotated 45deg via
        // translate-then-rotate. Becomes a diamond: axis points inside, the
        // square's own corners rotate out.
        buf.push(Op.SAVE)
        buf.push(Op.TRANSFORM, 1, 0, 0, 1, 100, 100)            // translate(100,100)
        const c = Math.cos(Math.PI / 4), s = Math.sin(Math.PI / 4)
        buf.push(Op.TRANSFORM, c, s, -s, c, 0, 0)               // rotate(45deg)
        buf.push(Op.SET_FILL_COLOR, 200 / 255, 0, 0, 1)
        buf.push(Op.FILL_RECT, -40, -40, 80, 80)
        buf.push(Op.RESTORE)
        // After restore the transform is back to identity: an axis-aligned blue
        // square at the origin proves the state stack popped correctly.
        buf.push(Op.SET_FILL_COLOR, 0, 0, 200 / 255, 1)
        buf.push(Op.FILL_RECT, 0, 0, 10, 10)

        run(gpu, target, 200, 200, 1, buf)

        const RED = { r: 200, g: 0, b: 0, a: 255 }
        const GREY = { r: 10, g: 10, b: 10, a: 255 }
        const BLUE = { r: 0, g: 0, b: 200, a: 255 }
        assertGPUPixel(target, 100, 100, RED, 6)   // diamond centre
        assertGPUPixel(target, 100, 70, RED, 6)    // on the vertical axis, inside
        assertGPUPixel(target, 60, 60, GREY, 6)    // square corner rotated out
        assertGPUPixel(target, 140, 60, GREY, 6)
        assertGPUPixel(target, 5, 5, BLUE, 6)      // post-restore axis-aligned

        gpu.releaseTexture(target)
    })

    test("pixelRatio base transform scales user-space coords", () => {
        // 100x100 user -> 200x200 backing at pixelRatio 2. A user-space rect at
        // (10..30, 10..30) must land at backing (20..60, 20..60).
        const target = gpu.createBlankTexture(200, 200, 0, 0, 0, 0)
        const buf = new Canvas2DCommandBuffer()
        buf.push(Op.SET_FILL_COLOR, 10 / 255, 10 / 255, 10 / 255, 1)
        buf.push(Op.FILL_RECT, 0, 0, 100, 100)        // full bg in user space
        buf.push(Op.SET_FILL_COLOR, 0, 200 / 255, 0, 1)
        buf.push(Op.FILL_RECT, 10, 10, 20, 20)        // user (10,10,20,20)
        run(gpu, target, 100, 100, 2, buf)

        assertGPUPixel(target, 40, 40, { r: 0, g: 200, b: 0, a: 255 }, 6)   // inside scaled rect
        assertGPUPixel(target, 100, 100, { r: 10, g: 10, b: 10, a: 255 }, 6) // background
        gpu.releaseTexture(target)
    })

    test("drawImage samples a source texture under transform (no resize/readback)", () => {
        const redTex = gpu.createBlankTexture(16, 16, 200 / 255, 0, 0, 1)  // solid red source
        const target = gpu.createBlankTexture(100, 100, 0, 0, 0, 0)
        expect(redTex.length).toBeGreaterThan(0)

        const buf = new Canvas2DCommandBuffer()
        buf.push(Op.SET_FILL_COLOR, 10 / 255, 10 / 255, 10 / 255, 1)
        buf.push(Op.FILL_RECT, 0, 0, 100, 100)
        const idx = buf.addTexture({ textureId: redTex, width: 16, height: 16 })
        // Draw the 16x16 source stretched into (20,20)-(60,60).
        buf.push(Op.DRAW_IMAGE, idx, 0, 0, 16, 16, 20, 20, 40, 40)
        run(gpu, target, 100, 100, 1, buf)

        assertGPUPixel(target, 40, 40, { r: 200, g: 0, b: 0, a: 255 }, 6)    // inside the image
        assertGPUPixel(target, 10, 10, { r: 10, g: 10, b: 10, a: 255 }, 6)   // background
        gpu.releaseTexture(redTex)
        gpu.releaseTexture(target)
    })
})

// End-to-end: a JS-node recipe driven through the RECORDER path (#348 phase 3)
// — Renderer2D feeds the recipe a recorder and replays via DrawCanvas2D. Proves
// the recorder translates ctx calls to opcodes correctly and the whole wiring
// renders right (same diamond geometry as blit-affine-rotation.test.tsx, but
// via the native single-pass path instead of the per-primitive lowering).
describeIf(isGPUAvailable(), "Renderer2D recorder path (DrawCanvas2D) — end to end", () => {
    let gpu: GPUContext
    let nodeCounter = 0

    function createCtx(overrides?: Partial<ExecutionContext>): ExecutionContext {
        return createMockContext({ nodeId: "rec-e2e", outputSize: { width: 100, height: 100 }, gpu, ...overrides })
    }

    beforeEach(() => {
        gpu = createGPUContext()!
        setCanvas2DRecorderEnabled(true)
    })
    afterEach(() => { setCanvas2DRecorderEnabled(RECORDER_DEFAULT) })

    // Run a recipe BODY (the `out.draw((ctx) => { ... })` inner text) at
    // 100x100 -> 200x200 backing through JS node -> Renderer2D (recorder on),
    // returning the output texture id.
    async function renderRecipe(body: string): Promise<string> {
        const code = `// @output renderer2d out 100x100\nout.draw((ctx) => {\n${body}\n})`
        const nodeId = `rec-e2e-${++nodeCounter}`
        const jsOut = await runJavaScriptNode(
            { code, _runNonce: 1 } as JavaScriptNodeParams,
            createCtx({ nodeId }),
        )
        clearJavaScriptArm(nodeId)
        const jsOutput = jsOut.find(o => o.portId === "out-out")?.output
        if (!jsOutput || jsOutput.type !== "renderer2d") throw new Error(`expected renderer2d, got ${jsOutput?.type}`)
        const r2dOut = await renderer2dNode.execute(
            renderer2dNode.getDefaultParams(),
            createCtx({ getInput: id => (id === "in-renderer2d" ? jsOutput : null) }),
        )
        const out = r2dOut[0].output
        if (out.type !== "image") throw new Error(`Renderer2D returned ${out.type}`)
        return out.handle.textureId!
    }

    const GREY = { r: 10, g: 10, b: 10, a: 255 }

    test("rotated fillRect recipe renders a diamond via the recorder", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(10, 10, 10)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.save()
    ctx.translate(50, 50)
    ctx.rotate(Math.PI / 4)
    ctx.fillStyle = "rgb(200, 0, 0)"
    ctx.fillRect(-20, -20, 40, 40)
    ctx.restore()`)
        // Backing 200x200. Red diamond centred (100,100).
        assertGPUPixel(tex, 100, 100, { r: 200, g: 0, b: 0, a: 255 }, 6)
        assertGPUPixel(tex, 100, 70, { r: 200, g: 0, b: 0, a: 255 }, 6)
        assertGPUPixel(tex, 60, 60, GREY, 6)
        assertGPUPixel(tex, 140, 60, GREY, 6)
        gpu.releaseTexture(tex)
    })

    test("path fill — triangle via beginPath/moveTo/lineTo/closePath/fill", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(10, 10, 10)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.fillStyle = "rgb(0, 200, 0)"
    ctx.beginPath()
    ctx.moveTo(50, 10)
    ctx.lineTo(90, 90)
    ctx.lineTo(10, 90)
    ctx.closePath()
    ctx.fill()`)
        // Triangle backing verts (100,20),(180,180),(20,180).
        assertGPUPixel(tex, 100, 120, { r: 0, g: 200, b: 0, a: 255 }, 6)   // interior
        assertGPUPixel(tex, 30, 30, GREY, 6)                               // outside top-left
        assertGPUPixel(tex, 170, 30, GREY, 6)                              // outside top-right
        gpu.releaseTexture(tex)
    })

    test("clip — rect clip masks a full-canvas fill; restore lifts it", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(10, 10, 10)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.save()
    ctx.beginPath()
    ctx.rect(20, 20, 30, 30)
    ctx.clip()
    ctx.fillStyle = "rgb(200, 0, 0)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.restore()
    ctx.fillStyle = "rgb(0, 0, 200)"
    ctx.fillRect(80, 80, 10, 10)`)
        // Clip region backing (40..100, 40..100). Red fill clipped to it.
        assertGPUPixel(tex, 60, 60, { r: 200, g: 0, b: 0, a: 255 }, 6)     // inside clip -> red
        assertGPUPixel(tex, 20, 20, GREY, 6)                              // outside clip -> grey bg
        assertGPUPixel(tex, 110, 110, GREY, 6)                            // outside clip -> grey bg
        assertGPUPixel(tex, 165, 165, { r: 0, g: 0, b: 200, a: 255 }, 6)   // post-restore (unclipped) blue
        gpu.releaseTexture(tex)
    })

    test("stroke — a thick horizontal line covers its band only", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(10, 10, 10)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.strokeStyle = "rgb(0, 0, 200)"
    ctx.lineWidth = 10
    ctx.beginPath()
    ctx.moveTo(20, 50)
    ctx.lineTo(80, 50)
    ctx.stroke()`)
        // Line backing y=100, x 40..160, stroke width 20 -> y in [90,110].
        assertGPUPixel(tex, 100, 100, { r: 0, g: 0, b: 200, a: 255 }, 6)   // on the stroke
        assertGPUPixel(tex, 100, 70, GREY, 6)                             // above the band
        assertGPUPixel(tex, 100, 130, GREY, 6)                            // below the band
        gpu.releaseTexture(tex)
    })

    test("linear gradient fill — red->blue across the canvas", async () => {
        const tex = await renderRecipe(`
    const g = ctx.createLinearGradient(0, 0, 100, 0)
    g.addColorStop(0, "rgb(255, 0, 0)")
    g.addColorStop(1, "rgb(0, 0, 255)")
    ctx.fillStyle = g
    ctx.fillRect(0, 0, out.width, out.height)`)
        // Gradient user (0,0)->(100,0) -> backing (0,0)->(200,0). Left red,
        // right blue. (If gradients were degraded to a solid first stop, the
        // right edge would also be red — so this distinguishes real gradients.)
        assertGPUPixel(tex, 6, 100, { r: 255, g: 0, b: 0, a: 255 }, 45)     // left -> red
        assertGPUPixel(tex, 194, 100, { r: 0, g: 0, b: 255, a: 255 }, 45)   // right -> blue
        gpu.releaseTexture(tex)
    })

    test("rich blend mode (multiply) falls back to the lowering path", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(0, 255, 0)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.globalCompositeOperation = "multiply"
    ctx.fillStyle = "rgb(255, 0, 255)"
    ctx.fillRect(0, 0, out.width, out.height)`)
        // multiply(green, magenta) = (0,0,0). The recorder can't do multiply
        // (D2D primitive blend only does source-over/add), so it flags a
        // fallback and Renderer2D re-runs through the lowering, which does the
        // blend via the kernels. source-over would have left magenta, so black
        // proves the fallback fired and the rich blend rendered.
        assertGPUPixel(tex, 100, 100, { r: 0, g: 0, b: 0, a: 255 }, 10)
        gpu.releaseTexture(tex)
    })

    test("radial gradient fill — green centre fading to dark", async () => {
        const tex = await renderRecipe(`
    const g = ctx.createRadialGradient(50, 50, 0, 50, 50, 50)
    g.addColorStop(0, "rgb(0, 200, 0)")
    g.addColorStop(1, "rgb(10, 10, 10)")
    ctx.fillStyle = g
    ctx.fillRect(0, 0, out.width, out.height)`)
        // Centre user (50,50) -> backing (100,100), outer radius 50 -> 100.
        assertGPUPixel(tex, 100, 100, { r: 0, g: 200, b: 0, a: 255 }, 35)   // centre -> green
        assertGPUPixel(tex, 100, 195, GREY, 45)                            // near outer edge -> dark
        gpu.releaseTexture(tex)
    })

    test("text — fillText renders glyph pixels via DirectWrite", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(10, 10, 10)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.fillStyle = "rgb(255, 0, 0)"
    ctx.font = "60px sans-serif"
    ctx.fillText("█", 20, 70)`)
        // U+2588 FULL BLOCK is a solid filled rectangle: its centre is ink.
        assertGPUPixel(tex, 100, 95, { r: 255, g: 0, b: 0, a: 255 }, 50)   // inside the glyph -> red
        assertGPUPixel(tex, 190, 190, GREY, 8)                            // far corner -> bg
        gpu.releaseTexture(tex)
    })

    test("text — textAlign center anchors the glyph's horizontal centre (#425)", async () => {
        const tex = await renderRecipe(`
    ctx.fillStyle = "rgb(10, 10, 10)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.fillStyle = "rgb(255, 0, 0)"
    ctx.font = "60px sans-serif"
    ctx.textAlign = "center"
    ctx.fillText("█", 50, 70)`)
        // Centered at user x=50 (backing 100): the FULL BLOCK's ink must sit
        // on BOTH sides of the anchor. The pre-#425 recorder dropped textAlign
        // and left-anchored, putting all ink to the RIGHT of backing 100 - the
        // left probe caught only background then.
        assertGPUPixel(tex, 90, 95, { r: 255, g: 0, b: 0, a: 255 }, 50)    // left of anchor -> ink
        assertGPUPixel(tex, 110, 95, { r: 255, g: 0, b: 0, a: 255 }, 50)   // right of anchor -> ink
        assertGPUPixel(tex, 15, 95, GREY, 8)                               // far left -> bg
        gpu.releaseTexture(tex)
    })
})

describeIf(isGPUAvailable(), "DrawCanvas2D backend: text sits on its baseline", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    /** The rows below y = 100 that the left stem of `text`'s first letter
     *  reaches; an H on its baseline reaches none. Negative: it ends above. */
    function below(font: string, size: number, text: string, how: "fillText" | "strokeText"): number {
        const target = gpu.createBlankTexture(200, 200, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2DRecorder({ width: 200, height: 200 })
        ctx.fillStyle = "#ffffff"
        ctx.strokeStyle = "#ffffff"
        ctx.font = `${size}px ${font}`
        ctx[how](text, 20, 100)
        gpu.drawCanvas2D(target, 200, 200, 1, ctx.finish().ops, [])
        const { data, width, height } = gpu.readbackTexture(target)!
        gpu.releaseTexture(target)
        let last = -1
        for (let y = 0; y < height; y++) {
            for (let x = 20; x < 20 + size * 0.25; x++) if (data[(y * width + x) * 4 + 3] > 127) last = y
        }
        expect(last).toBeGreaterThan(0)
        return last - 99
    }

    // Faces with different ascents, at different sizes.
    for (const [font, size] of [["sans-serif", 20], ["sans-serif", 60], ["serif", 64], ["monospace", 48]] as const) {
        for (const how of ["fillText", "strokeText"] as const) {
            test(`${how}, ${size}px ${font}`, () => {
                const off = below(font, size, "H", how)
                expect(Math.abs(off) <= 1 ? "on it" : `${off} px off`).toBe("on it")
            })
        }
    }

    test("a letter from a fallback face beside it does not move it", () => {
        const off = below("sans-serif", 60, "H\u6f22", "fillText")
        expect(Math.abs(off) <= 1 ? "on it" : `${off} px off`).toBe("on it")
    })
})
