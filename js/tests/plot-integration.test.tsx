// Plot end-to-end integration tests.
// Spawns the Plot node executor (which owns viewport + resolution via
// in-source `//@resolution`, `//@xrange`, `//@yrange` directives),
// dispatches through Renderer2D, and asserts pixel-level output on the
// resulting GPU texture.

import { describeIf, test, beforeEach, assertGPUPixel } from "./framework"
import { createMockContext } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type ExecutionContext,
    type GPUContext,
    type NodeOutput,
} from "../src/pipeline"
import { plotNode } from "../src/nodes/generators/plot"
import { renderer2dNode } from "../src/nodes/generators/renderer2d"

function createCtx(
    gpu: GPUContext,
    overrides?: Partial<ExecutionContext>,
): ExecutionContext {
    return createMockContext({ nodeId: "n", gpu, ...overrides })
}

async function renderPlotScene(gpu: GPUContext, code: string): Promise<{ tex: string }> {
    const plotOut = await plotNode.execute({ code }, createCtx(gpu))
    if (plotOut[0].output.type !== "renderer2d") {
        throw new Error(`plot returned ${plotOut[0].output.type}`)
    }
    const r2dOut = await renderer2dNode.execute({}, createCtx(gpu, {
        getInput: (id) => id === "in-renderer2d" ? plotOut[0].output : null,
    }))
    const out: NodeOutput = r2dOut[0].output
    if (out.type !== "image") {
        throw new Error(`renderer2d returned ${out.type}`)
    }
    if (!out.handle.textureId) throw new Error("no texture id")
    return { tex: out.handle.textureId }
}

/** Common directive header used across these tests — locks resolution
 *  + viewport so pixel coords are deterministic. */
const HEADER = `//@resolution 100x80
//@xrange -10..10
//@yrange -10..10
`

describeIf(isGPUAvailable(), "plot end-to-end via Renderer2D", () => {
    let gpu: GPUContext

    beforeEach(() => {
        gpu = createGPUContext()!
    })

    test("renders without crashing, output texture exists", async () => {
        const { tex } = await renderPlotScene(gpu, `${HEADER}\ny = 0`)
        assertGPUPixel(tex, 10, 10, { r: 22, g: 22, b: 22, a: 255 }, 250)
    })

    test("background fill far from any drawn element matches theme background", async () => {
        // y = 100 puts the curve far above the viewport (ymax = 10), so
        // only background + axes + grid show. Pixel (10, 10) is far from
        // both axes (axes at backing (100, 80)).
        const { tex } = await renderPlotScene(gpu, `${HEADER}\ny = 100`)
        assertGPUPixel(tex, 10, 10, { r: 22, g: 22, b: 22, a: 255 }, 30)
    })

    test("y = 5 draws a bright pixel where the curve crosses", async () => {
        // y=5 in world maps to backing y = (1 - (5-(-10))/20)*160 = 40.
        // Curve color is the palette's first entry (#e94560 = 233,69,96).
        const { tex } = await renderPlotScene(gpu, `${HEADER}\ny = 5`)
        assertGPUPixel(tex, 50, 40, { r: 233, g: 69, b: 96, a: 255 }, 60)
        assertGPUPixel(tex, 10, 10, { r: 22, g: 22, b: 22, a: 255 }, 30)
    })

    test("a definition (a = 5) drives a curve (y = a)", async () => {
        const { tex } = await renderPlotScene(gpu, `${HEADER}\na = 5\ny = a`)
        assertGPUPixel(tex, 50, 40, { r: 233, g: 69, b: 96, a: 255 }, 60)
    })

    test("changing //@yrange moves the curve off-canvas", async () => {
        // y = 0 with the default header: backing y = (1 - 10/20)*160 = 80,
        // sample (50, 80) is on the curve.
        const { tex: onCurve } = await renderPlotScene(gpu, `${HEADER}\ny = 0`)
        assertGPUPixel(onCurve, 50, 80, { r: 233, g: 69, b: 96, a: 255 }, 90)

        // Shift the y-range up — y = 0 is now below the visible region,
        // the x-axis is not drawn (world y=0 ∉ [5, 25]), and sample
        // (50, 80) falls in the background.
        const shifted = `//@resolution 100x80
//@xrange -10..10
//@yrange 5..25

y = 0`
        const { tex: shiftedTex } = await renderPlotScene(gpu, shifted)
        assertGPUPixel(shiftedTex, 50, 80, { r: 22, g: 22, b: 22, a: 255 }, 60)
    })
})
