// JavaScript node — pixel baseline.
// Locks the current end-to-end rendering (JS node → Renderer2D) at the pixel
// level so the Renderable-shape migration (Phase 0) can be verified to
// preserve output. Drives a small deterministic scene through the executor
// chain and asserts known pixels on the Renderer2D image-output texture.

import { describeIf, test, expect, beforeEach, assertGPUPixel } from "./framework"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type ExecutionContext,
    type GPUContext,
    type NodeOutput,
} from "../src/pipeline"
import { clearJavaScriptArm } from "../src/nodes"
import { renderer2dNode } from "../src/nodes/generators/renderer2d"
import type { JavaScriptNodeParams } from "../src/node-types"

function createCtx(
    gpu: GPUContext,
    overrides?: Partial<ExecutionContext>,
): ExecutionContext {
    return createMockContext({ nodeId: "n", gpu, ...overrides })
}

let sceneCounter = 0

async function renderJSScene(gpu: GPUContext, sceneCode: string): Promise<NodeOutput> {
    // Wrap the raw drawing scene in the general node's output model: a single
    // renderer2d output whose paint closure is the scene body. The scene's
    // resolution moves to the inline output suffix (//@output renderer2d out
    // WxH); width/height arrive as paint opts. Each scene runs as a distinct
    // armed node (unique id + nonce) so it never reuses a prior closure.
    const resMatch = sceneCode.match(/\/\/\s*@resolution\s+(\d+)x(\d+)/)
    const resSuffix = resMatch ? ` ${resMatch[1]}x${resMatch[2]}` : ""
    const code = `// @output renderer2d out${resSuffix}\nout.draw((ctx, time, { width, height }) => {\n${sceneCode}\n})`
    const nodeId = `js-scene-${++sceneCounter}`
    const jsOut = await runJavaScriptNode(
        { code, _runNonce: 1 } as JavaScriptNodeParams,
        createCtx(gpu, { nodeId }),
    )
    clearJavaScriptArm(nodeId)
    const jsOutput = jsOut.find(o => o.portId === "out-out")?.output
    if (!jsOutput || jsOutput.type !== "renderer2d") {
        throw new Error(`JS node returned ${jsOutput?.type}, expected renderer2d`)
    }
    const r2dOut = await renderer2dNode.execute(
        renderer2dNode.getDefaultParams(),
        createCtx(gpu, {
            getInput: (id) => id === "in-renderer2d" ? jsOutput : null,
        }),
    )
    if (r2dOut[0].output.type !== "image" || !("handle" in r2dOut[0].output)) {
        throw new Error(`Renderer2D returned ${r2dOut[0].output.type}, expected image`)
    }
    return r2dOut[0].output
}

describeIf(isGPUAvailable(), "JS node pixel baseline — solid quadrants", () => {
    let gpu: GPUContext

    beforeEach(() => {
        gpu = createGPUContext()!
    })

    test("four-quadrant scene draws expected colours at backing coords", async () => {
        // 100x80 display = 200x160 backing (PIXEL_RATIO=2 in executor).
        // Quadrants: top-left red, top-right green, bottom-left blue, bottom-right yellow.
        const code = `//@resolution 100x80
ctx.fillStyle = "rgb(255, 0, 0)"
ctx.fillRect(0, 0, 50, 40)
ctx.fillStyle = "rgb(0, 255, 0)"
ctx.fillRect(50, 0, 50, 40)
ctx.fillStyle = "rgb(0, 0, 255)"
ctx.fillRect(0, 40, 50, 40)
ctx.fillStyle = "rgb(255, 255, 0)"
ctx.fillRect(50, 40, 50, 40)`
        const out = await renderJSScene(gpu, code)
        if (out.type !== "image") throw new Error("type guard")
        const tex = out.handle.textureId!
        // backing 200x160 — sample mid-quadrant.
        assertGPUPixel(tex, 50, 40, { r: 255, g: 0, b: 0, a: 255 }, 4)     // top-left
        assertGPUPixel(tex, 150, 40, { r: 0, g: 255, b: 0, a: 255 }, 4)    // top-right
        assertGPUPixel(tex, 50, 120, { r: 0, g: 0, b: 255, a: 255 }, 4)    // bottom-left
        assertGPUPixel(tex, 150, 120, { r: 255, g: 255, b: 0, a: 255 }, 4) // bottom-right
    })

    test("drawImage stretches to the device-space dest rect (pixelRatio backing)", async () => {
        // Regression: drawImage pre-scaled from USER-space dw/dh, so the
        // pixelRatio-2 ctx blitted the source into only the top-left quadrant
        // of the backing texture. A 16x16 solid red stretched to the full
        // 100x80 display must cover all four backing quadrants.
        const code = `//@resolution 100x80
const tex = magerie.generators.solidColor("#ff0000", { width: 16, height: 16 })
ctx.drawImage(tex, 0, 0, width, height)`
        const out = await renderJSScene(gpu, code)
        if (out.type !== "image") throw new Error("type guard")
        const tex = out.handle.textureId!
        assertGPUPixel(tex, 50, 40, { r: 255, g: 0, b: 0, a: 255 }, 4)     // top-left
        assertGPUPixel(tex, 150, 40, { r: 255, g: 0, b: 0, a: 255 }, 4)    // top-right
        assertGPUPixel(tex, 50, 120, { r: 255, g: 0, b: 0, a: 255 }, 4)    // bottom-left
        assertGPUPixel(tex, 150, 120, { r: 255, g: 0, b: 0, a: 255 }, 4)   // bottom-right
    })

    test("//@resolution drives the rendered texture size", async () => {
        // 100x100 display × pixelRatio 2 → 200x200 backing. Cyan square at
        // display (10..30, 0..20) → backing (20..60, 0..40); pixel (40, 20)
        // sits inside it. Pixel (100, 100) is in the magenta background.
        const code = `//@resolution 100x100
ctx.fillStyle = "rgb(200, 0, 200)"
ctx.fillRect(0, 0, width, height)
ctx.fillStyle = "rgb(0, 200, 200)"
ctx.fillRect(10, 0, 20, 20)`
        const out = await renderJSScene(gpu, code)
        if (out.type !== "image") throw new Error("type guard")
        const tex = out.handle.textureId!
        // Backing should be 200x200; if the directive were ignored we'd
        // fall back to DEFAULT_RESOLUTION (much larger) and the pixel
        // coords here would be in the magenta background, not the square.
        expect(out.handle.width).toBe(200)
        expect(out.handle.height).toBe(200)
        assertGPUPixel(tex, 40, 20, { r: 0, g: 200, b: 200, a: 255 }, 4)   // inside cyan square
        assertGPUPixel(tex, 100, 100, { r: 200, g: 0, b: 200, a: 255 }, 4) // magenta background
    })

    test("transform stack survives save/restore", async () => {
        const code = `//@resolution 80x80
ctx.fillStyle = "rgb(20, 20, 20)"
ctx.fillRect(0, 0, 80, 80)
ctx.save()
ctx.translate(40, 40)
ctx.fillStyle = "rgb(255, 128, 64)"
ctx.fillRect(-10, -10, 20, 20)
ctx.restore()
// After restore, translate is gone. Draw at literal (0,0) — should land
// at top-left.
ctx.fillStyle = "rgb(64, 128, 255)"
ctx.fillRect(0, 0, 8, 8)`
        const out = await renderJSScene(gpu, code, { width: 80, height: 80 })
        if (out.type !== "image") throw new Error("type guard")
        const tex = out.handle.textureId!
        // Backing 160x160. Translated centre square covers (60..100, 60..100).
        assertGPUPixel(tex, 80, 80, { r: 255, g: 128, b: 64, a: 255 }, 4)
        // After restore, (0,0)-(16,16) backing is blue.
        assertGPUPixel(tex, 4, 4, { r: 64, g: 128, b: 255, a: 255 }, 4)
        // Far corner stays dark grey.
        assertGPUPixel(tex, 150, 150, { r: 20, g: 20, b: 20, a: 255 }, 4)
    })
})
