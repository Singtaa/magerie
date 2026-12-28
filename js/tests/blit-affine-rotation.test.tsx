// BlitTextureAffine — rotation correctness (end-to-end via Canvas2D).
//
// Net-new coverage for the rotated affine blit, which had
// no rotation test on either platform. A 45-degree-rotated square
// becomes a diamond in screen space: points on the axes (within the corner
// reach) are inside, but the original axis-aligned corners rotate OUT. Asserting
// both proves the blit actually rotates (not an axis-aligned approximation).
//
// Platform-agnostic: validates the new Windows HLSL `csBlitTextureAffine`
// kernel AND the macOS Metal `blitTextureAffine` kernel against the same
// expected geometry. The non-rotated path stays pinned by
// javascript-node-pixel-baseline.test.tsx (four-quadrant fillRect).

import { describeIf, test, beforeEach, afterEach, assertGPUPixel } from "./framework"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type ExecutionContext,
    type GPUContext,
    type NodeOutput,
} from "../src/pipeline"
import { clearJavaScriptArm } from "../src/nodes"
import { renderer2dNode, setCanvas2DRecorderEnabled } from "../src/nodes/generators/renderer2d"
import type { JavaScriptNodeParams } from "../src/node-types"
import { isWindowsPlatform } from "../src/utils"

// Production default for the recorder flag — restore to this (never bare false)
// so flag state doesn't leak between test files and silently flip the path
// other suites exercise.
const RECORDER_DEFAULT = isWindowsPlatform()

let sceneCounter = 0

function createCtx(gpu: GPUContext, overrides?: Partial<ExecutionContext>): ExecutionContext {
    return createMockContext({ nodeId: "n", outputSize: { width: 100, height: 100 }, gpu, ...overrides })
}

async function renderScene(gpu: GPUContext, sceneCode: string): Promise<NodeOutput> {
    const code = `// @output renderer2d out 100x100\nout.draw((ctx, time, { width, height }) => {\n${sceneCode}\n})`
    const nodeId = `affine-rot-${++sceneCounter}`
    const jsOut = await runJavaScriptNode(
        { code, _runNonce: 1 } as JavaScriptNodeParams,
        createCtx(gpu, { nodeId }),
    )
    clearJavaScriptArm(nodeId)
    const jsOutput = jsOut.find(o => o.portId === "out-out")?.output
    if (!jsOutput || jsOutput.type !== "renderer2d") throw new Error(`expected renderer2d, got ${jsOutput?.type}`)
    const r2dOut = await renderer2dNode.execute(
        renderer2dNode.getDefaultParams(),
        createCtx(gpu, { getInput: id => (id === "in-renderer2d" ? jsOutput : null) }),
    )
    const out = r2dOut[0].output
    if (out.type !== "image") throw new Error(`Renderer2D returned ${out.type}, expected image`)
    return out
}

describeIf(isGPUAvailable(), "BlitTextureAffine — 45deg rotation geometry", () => {
    let gpu: GPUContext
    beforeEach(() => {
        gpu = createGPUContext()!
        // This pins the BlitTextureAffine KERNEL (its rotation coverage), so
        // force the lowering path even though the recorder is the Windows
        // default (which would instead rotate via D2D FillRectangle).
        setCanvas2DRecorderEnabled(false)
    })
    afterEach(() => { setCanvas2DRecorderEnabled(RECORDER_DEFAULT) })

    test("rotated square renders as a diamond (corners rotate out, axes stay in)", async () => {
        // 100x100 display -> 200x200 backing. Grey background, then a 40x40
        // (display) red square centred at display (50,50), rotated 45deg.
        // Backing: centre (100,100), half-side 40 px, rotated.
        const code = `ctx.fillStyle = "rgb(10, 10, 10)"
ctx.fillRect(0, 0, width, height)
ctx.fillStyle = "rgb(200, 0, 0)"
ctx.save()
ctx.translate(50, 50)
ctx.rotate(Math.PI / 4)
ctx.fillRect(-20, -20, 40, 40)
ctx.restore()`
        const out = await renderScene(gpu, code)
        if (out.type !== "image") throw new Error("type guard")
        const tex = out.handle.textureId!
        const RED = { r: 200, g: 0, b: 0, a: 255 }
        const GREY = { r: 10, g: 10, b: 10, a: 255 }
        // Centre + a point on the vertical axis 30px out (inside the diamond,
        // which reaches ~56px along the axes).
        assertGPUPixel(tex, 100, 100, RED, 6)
        assertGPUPixel(tex, 100, 70, RED, 6)
        // The axis-aligned corners (40,40 from centre) rotate OUT of the
        // diamond — would be solid red if the blit were axis-aligned.
        assertGPUPixel(tex, 60, 60, GREY, 6)
        assertGPUPixel(tex, 140, 60, GREY, 6)
    })
})
