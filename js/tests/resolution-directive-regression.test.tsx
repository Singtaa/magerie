// `//@resolution` directive regression.
// Specifically locks in that the directive on the JavaScript node is
// authoritative end-to-end through Renderer2D — the regression that
// surfaced after task #7 (when Renderer2D briefly had its own
// resolution params that silently overrode `metadata.suggestedResolution`).
// Renderer2D now owns no resolution; it honors metadata exclusively.

import { describeIf, test, beforeEach } from "./framework"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type GPUContext,
    type ExecutionContext,
} from "../src/pipeline"
import { clearJavaScriptArm } from "../src/nodes"
import { renderer2dNode } from "../src/nodes/generators/renderer2d"
import type { JavaScriptNodeParams } from "../src/node-types"

function createCtx(gpu: GPUContext, overrides?: Partial<ExecutionContext>): ExecutionContext {
    return createMockContext({ nodeId: "n", gpu, ...overrides })
}

let jsResCounter = 0

async function jsTextureSize(gpu: GPUContext, sceneCode: string): Promise<{ w: number; h: number }> {
    // Wrap the scene into the general node's renderer2d-output model, moving the
    // scene's resolution onto the inline output suffix (//@output renderer2d
    // out WxH) - JS no longer reads the node-level //@resolution.
    const resMatch = sceneCode.match(/\/\/\s*@resolution\s+(\d+)x(\d+)/)
    const resSuffix = resMatch ? ` ${resMatch[1]}x${resMatch[2]}` : ""
    const code = `// @output renderer2d out${resSuffix}\nout.draw((ctx, time, { width, height }) => {\n${sceneCode}\n})`
    const nodeId = `js-res-${++jsResCounter}`
    const upstream = (await runJavaScriptNode(
        { code, _runNonce: 1 } as JavaScriptNodeParams,
        createCtx(gpu, { nodeId }),
    )).find(o => o.portId === "out-out")?.output
    clearJavaScriptArm(nodeId)
    if (!upstream) throw new Error("JS node produced no out-out output")
    const out = (await renderer2dNode.execute({}, createCtx(gpu, {
        getInput: (id) => id === "in-renderer2d" ? upstream : null,
    })))[0].output
    if (out.type !== "image") throw new Error(`expected image, got ${out.type}`)
    return { w: out.handle.width, h: out.handle.height }
}

describeIf(isGPUAvailable(), "//@resolution directive end-to-end", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("JS //@resolution 800x600 → 1600x1200 backing (pixelRatio 2)", async () => {
        const size = await jsTextureSize(gpu, `//@resolution 800x600
ctx.fillRect(0, 0, 10, 10)`)
        if (size.w !== 1600 || size.h !== 1200) {
            throw new Error(`expected 1600x1200 backing, got ${size.w}x${size.h}`)
        }
    })

    test("JS //@resolution 320x240 → 640x480 backing (different from default)", async () => {
        const size = await jsTextureSize(gpu, `//@resolution 320x240
ctx.fillRect(0, 0, 10, 10)`)
        if (size.w !== 640 || size.h !== 480) {
            throw new Error(`expected 640x480 backing, got ${size.w}x${size.h}`)
        }
    })
})
