// Color Palette's Image output: the palette drawn as one picture, in one of
// four styles picked by the Style dropdown (Gradient, Strokes, Shapes,
// Bands). Each style is one GPU kernel seeded only from the palette, so:
//   - the same palette and style give the same image, byte for byte;
//   - every palette colour shows up somewhere in the image;
//   - the dropdown switches the picture, and a new palette changes it;
//   - it flows through the real pipeline engine like any image output.
// Runs on the real GPU (the kernels are the thing under test).

import { describe, describeIf, test, expect, settle } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, GPUContext, PortOutput } from "../src/pipeline"
import { getNodeRegistry, PALETTE_IMAGE_STYLES, type PaletteImageStyle } from "../src/nodes"
import { colorPaletteNode } from "../src/nodes/filters/colorPalette"
import { createMockContext, createGPUImageInput } from "./test-helpers"
import type { Connection } from "../src/node-graph/types"

const STYLES = PALETTE_IMAGE_STYLES
const OUT = 256

/** Four vertical stripes of unequal width: 50%, 25%, 16%, 9% of the columns. */
function stripesTexture(gpu: GPUContext, colors: [number, number, number][]): string {
    const n = 64
    const edges = [32, 48, 58, 64]
    const px = new Uint8Array(n * n * 4)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const c = colors[edges.findIndex(e => x < e)]
            const i = (y * n + x) * 4
            px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, n, n)
}

const WARM: [number, number, number][] = [[36, 52, 71], [214, 120, 64], [242, 222, 170], [130, 40, 60]]
const COOL: [number, number, number][] = [[20, 60, 50], [90, 170, 160], [220, 240, 235], [60, 70, 140]]

interface Rendered { pixels: Uint8Array; width: number; height: number; palette: [number, number, number][] }

async function render(gpu: GPUContext, inputTex: string, style: PaletteImageStyle): Promise<Rendered> {
    const context = createMockContext({
        gpu,
        getInput: (portId: string) => (portId === "in-image" ? createGPUImageInput(inputTex, 64, 64) : null),
        outputSize: { width: OUT, height: OUT },
    })
    const params = { ...colorPaletteNode.getDefaultParams(), outputCount: 4, imageStyle: style }
    const result: PortOutput[] = await colorPaletteNode.execute(params, context)
    const palette: [number, number, number][] = []
    for (const r of result) {
        if (r.portId.startsWith("out-color-") && r.output.type === "color") {
            palette.push([r.output.r * 255, r.output.g * 255, r.output.b * 255])
        }
    }
    const image = result.find(r => r.portId === "out-image")
    if (!image || image.output.type !== "image" || !image.output.handle.isGPU) {
        throw new Error(`no GPU image on out-image (got ${image?.output.type ?? "nothing"})`)
    }
    const rb = gpu.readbackTexture(image.output.handle.textureId)
    gpu.releaseTexture(image.output.handle.textureId)
    if (!rb) throw new Error("readback failed")
    return { pixels: rb.data, width: rb.width, height: rb.height, palette }
}

/** For each palette colour, the largest channel difference to its closest pixel. */
function closestPixelDistances(img: Rendered): number[] {
    return img.palette.map(c => {
        let best = 255
        for (let i = 0; i < img.pixels.length; i += 4) {
            const d = Math.max(Math.abs(img.pixels[i] - c[0]), Math.abs(img.pixels[i + 1] - c[1]), Math.abs(img.pixels[i + 2] - c[2]))
            if (d < best) best = d
            if (best === 0) break
        }
        return best
    })
}

function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
    let sum = 0
    for (let i = 0; i < a.length; i++) if ((i & 3) !== 3) sum += Math.abs(a[i] - b[i])
    return sum / (a.length * 0.75)
}

describe("Color Palette node: Image output definition", () => {
    test("has an always-visible image output named Image", () => {
        const port = colorPaletteNode.ports.outputs.find(p => p.id === "out-image")
        expect(port?.name).toBe("Image")
        expect(port?.type).toBe("image")
        expect(port?.visibleWhen).toBe(undefined)
    })

    test("Style dropdown: Gradient, Strokes, Shapes, Bands, default Bands", () => {
        const spec = colorPaletteNode.parameters.imageStyle
        expect(spec?.type).toBe("select")
        expect(spec?.label).toBe("Style")
        if (spec?.type !== "select") return
        expect(spec.options.map(o => o.label).join(",")).toBe("Gradient,Strokes,Shapes,Bands")
        expect(spec.options.map(o => o.value).join(",")).toBe(STYLES.join(","))
        expect(spec.default).toBe("bands")
        expect(colorPaletteNode.getDefaultParams().imageStyle).toBe("bands")
    })

    test("no input: the Image output is empty too", async () => {
        const result = await colorPaletteNode.execute(colorPaletteNode.getDefaultParams(), createMockContext())
        expect(result.find(r => r.portId === "out-image")?.output.type).toBe("empty")
    })
})

describeIf(isGPUAvailable(), "Color Palette node: Image output on the GPU", () => {
    for (const style of STYLES) {
        test(`${style}: output-sized, same palette gives the same bytes, every colour appears`, async () => {
            const gpu = createGPUContext()!
            const tex = stripesTexture(gpu, WARM)
            try {
                const a = await render(gpu, tex, style)
                const b = await render(gpu, tex, style)
                expect(a.width).toBe(OUT)
                expect(a.height).toBe(OUT)
                expect(a.palette.length).toBe(4)
                expect(a.pixels).toEqual(b.pixels)
                // Opaque everywhere.
                let minAlpha = 255
                for (let i = 3; i < a.pixels.length; i += 4) minAlpha = Math.min(minAlpha, a.pixels[i])
                expect(minAlpha).toBe(255)
                // Each palette colour has a pixel within 6/255 per channel. A
                // missing colour sits 30+ away: the four are far apart.
                const far = closestPixelDistances(a)
                expect(Math.max(...far)).toBeLessThanOrEqual(6)
            } finally {
                gpu.releaseTexture(tex)
            }
        })
    }

    test("the dropdown switches the picture: all four styles differ", async () => {
        const gpu = createGPUContext()!
        const tex = stripesTexture(gpu, WARM)
        try {
            const imgs = []
            for (const style of STYLES) imgs.push((await render(gpu, tex, style)).pixels)
            for (let i = 0; i < imgs.length; i++) {
                for (let j = i + 1; j < imgs.length; j++) {
                    expect(meanAbsDiff(imgs[i], imgs[j])).toBeGreaterThan(8)
                }
            }
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("a new palette gives a new picture", async () => {
        const gpu = createGPUContext()!
        const warm = stripesTexture(gpu, WARM)
        const cool = stripesTexture(gpu, COOL)
        try {
            for (const style of STYLES) {
                const a = await render(gpu, warm, style)
                const b = await render(gpu, cool, style)
                expect(meanAbsDiff(a.pixels, b.pixels)).toBeGreaterThan(8)
                expect(Math.max(...closestPixelDistances(b))).toBeLessThanOrEqual(6)
            }
        } finally {
            gpu.releaseTexture(warm)
            gpu.releaseTexture(cool)
        }
    })
})

// Production wiring: the real engine, a generator upstream

function execNode(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function connect(fromId: string, fromPort: string, toId: string, toPort: string): Connection {
    return { id: `${fromId}:${fromPort}->${toId}:${toPort}`, fromNodeId: fromId, fromPortId: fromPort, toNodeId: toId, toPortId: toPort }
}

/** The board's pass parks Color Palette until its downsample lands on a later
 *  frame (#1307): run, then wait for the node to land. */
async function executeLanded(engine: NativePipelineEngine, what: string): Promise<void> {
    await engine.execute()
    await settle(what, () => engine.getState().executingNodes.size === 0, { pump: "frames", budgetMs: 10000 })
}

function engineImage(engine: NativePipelineEngine, nodeId: string): { data: Uint8Array; width: number; height: number } {
    const out = engine.getNodeOutput(nodeId, "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU || !out.handle.textureId) {
        throw new Error(`no GPU image output on ${nodeId} (got ${out?.type})`)
    }
    const rb = magerie.gpu?.readbackTexture(out.handle.textureId)
    if (!rb) throw new Error(`readback failed for ${nodeId}`)
    return rb
}

describeIf(isGPUAvailable(), "Color Palette node: Image output through the pipeline engine", () => {
    test("Pattern -> Color Palette: the Image output is the upstream size, holds both colours, and follows Style", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const pattern = execNode("p1", "pattern", { type: "checkerboard", width: 320, height: 200, scale: 4, colorA: "#1e3a5f", colorB: "#f2c14e" })
            const conns = [connect("p1", "p1-out-image", "c1", "c1-in-image")]
            engine.setGraph([pattern, execNode("c1", "colorPalette", { outputCount: 2, imageStyle: "bands" })], conns)
            await executeLanded(engine, "the bands palette lands")
            const bands = engineImage(engine, "c1")
            expect(bands.width).toBe(320)
            expect(bands.height).toBe(200)
            const has = (img: { data: Uint8Array }, c: [number, number, number]) => {
                for (let i = 0; i < img.data.length; i += 4) {
                    if (Math.abs(img.data[i] - c[0]) <= 6 && Math.abs(img.data[i + 1] - c[1]) <= 6 && Math.abs(img.data[i + 2] - c[2]) <= 6) return true
                }
                return false
            }
            expect(has(bands, [0x1e, 0x3a, 0x5f])).toBe(true)
            expect(has(bands, [0xf2, 0xc1, 0x4e])).toBe(true)

            engine.setGraph([pattern, execNode("c1", "colorPalette", { outputCount: 2, imageStyle: "shapes" })], conns)
            await executeLanded(engine, "the shapes palette lands")
            const shapes = engineImage(engine, "c1")
            expect(meanAbsDiff(bands.data, shapes.data)).toBeGreaterThan(8)
            // The colour outputs still flow beside the image.
            expect(engine.getNodeOutput("c1", "out-color-1")?.type).toBe("color")
        } finally {
            engine.dispose()
        }
    })
})
