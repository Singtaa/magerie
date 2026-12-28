// Gradient Map: a stop's alpha reaches the output (#1212).
//
// The stops took #rrggbbaa like a Gradient's and dropped the alpha, so a map
// to transparent-to-dark stops came out opaque. Now the stops interpolate
// premultiplied, as the Gradient node does (#578), and the output is the
// ramp's colour and alpha, scaled by the input's alpha.
//
// Saved boards keep their pixels: paramsVersion 2 writes a v1 stop with an
// alpha opaque, which is what v1 drew. The pin below holds pixels read from
// the v1 kernel (origin/main 2288ee749, before the change) and checks that
// the same board, saved at v1 and opened now, draws them byte for byte on
// Metal (within 1 on D2D, the kernel-parity contract).

import { describe, describeIf, test, expect, beforeEach, afterEach, readTexture } from "./framework"
import { createMockContext, createGPUImageInput } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { gradientMapNode } from "../src/nodes/filters/gradientMap"
import { getNodeRegistry } from "../src/nodes"
import { createDocument, openDocument } from "../src/document"
import type { AnyDocumentNode } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { GradientMapParams } from "../src/node-types"

const W = 8
const H = 2

/** Row 0: an opaque grey ramp, 0..255. Row 1: the same ramp at alpha 128,
 *  premultiplied. */
function rampTexture(gpu: GPUContext): string {
    const bytes = new Uint8Array(W * H * 4)
    for (let x = 0; x < W; x++) {
        const v = Math.round(x * 255 / (W - 1))
        bytes.set([v, v, v, 255], x * 4)
        const p = Math.round(v * 128 / 255)
        bytes.set([p, p, p, 128], (W + x) * 4)
    }
    return gpu.createTextureFromRGBA(bytes, W, H)
}

/** Every pixel of the Gradient Map's output on the ramp, as "r,g,b,a". */
async function mapRamp(gpu: GPUContext, params: GradientMapParams): Promise<string[]> {
    const input = rampTexture(gpu)
    const src = createGPUImageInput(input, W, H)
    const out = await gradientMapNode.execute(params,
        createMockContext({ nodeId: "gm-1212", gpu, getInput: (id: string) => id === "in-image" ? src : null }))
    const o = out[0].output
    if (o.type !== "image" || !o.handle.isGPU) throw new Error(`no image: ${JSON.stringify(o)}`)
    const px = readTexture(o.handle.textureId)
    const got: string[] = []
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const c = px.at(x, y)
        got.push(`${c.r},${c.g},${c.b},${c.a}`)
    }
    gpu.releaseTexture(o.handle.textureId)
    gpu.releaseTexture(input)
    return got
}

function maxOff(a: string[], b: string[]): number {
    let off = 0
    a.forEach((px, i) => {
        const p = px.split(",").map(Number), q = (b[i] ?? "").split(",").map(Number)
        p.forEach((v, k) => { off = Math.max(off, Math.abs(v - (q[k] ?? -999))) })
    })
    return off
}

const FADE = [{ position: 0, color: "#ff000080" }, { position: 1, color: "#00ff0000" }]

describeIf(isGPUAvailable(), "Gradient Map: a stop's alpha reaches the output (#1212)", () => {
    test("red at half alpha to transparent green: black keeps half alpha, white goes clear", async () => {
        const gpu = createGPUContext()!
        const got = await mapRamp(gpu, { colors: FADE, alphaFromInput: "off" })
        // Black (lum 0) is the first stop, premultiplied: half-alpha red.
        expect(got[0]).toBe("128,0,0,128")
        // White (lum 1) is the transparent stop.
        expect(got[W - 1]).toBe("0,0,0,0")
        // Between, alpha falls with lum and the colour stays the stops' blend
        // premultiplied (no channel above alpha).
        for (let x = 1; x < W; x++) {
            const [r, g, b, a] = got[x].split(",").map(Number)
            const [, , , aPrev] = got[x - 1].split(",").map(Number)
            expect(a).toBeLessThan(aPrev)
            expect(Math.max(r, g, b)).toBeLessThanOrEqual(a)
        }
        // A half-alpha input halves it again: black at alpha 128 gives 64.
        expect(got[W]).toBe("64,0,0,64")
    })

    test("opaque stops draw as before: colour times the input's alpha, the input's alpha", async () => {
        const gpu = createGPUContext()!
        const got = await mapRamp(gpu, { colors: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }], alphaFromInput: "off" })
        expect(got[0]).toBe("255,0,0,255")
        expect(got[W - 1]).toBe("0,0,255,255")
        expect(got[W]).toBe("128,0,0,128")
        expect(got[2 * W - 1]).toBe("0,0,128,128")
    })
})

// Read from the v1 kernel (origin/main 2288ee749) on the Mac: OLD_BOARD's
// nodes on the ramp above.
const V1_PIXELS: Record<string, string[]> = {
    fade: [
        "255,0,0,255", "219,36,0,255", "182,73,0,255", "146,109,0,255", "109,146,0,255", "73,182,0,255", "36,219,0,255", "0,255,0,255",
        "128,0,0,128", "110,18,0,128", "91,37,0,128", "73,55,0,128", "55,73,0,128", "37,91,0,128", "18,110,0,128", "0,128,0,128",
    ],
    three: [
        "0,0,0,255", "90,48,0,255", "183,97,0,255", "255,141,12,255", "255,170,73,255", "255,198,133,255", "255,227,195,255", "255,255,255,255",
        "0,0,0,128", "45,24,0,128", "93,49,0,128", "128,71,6,128", "128,85,36,128", "128,99,66,128", "128,114,98,128", "128,128,128,128",
    ],
    keyed: [
        "255,0,0,255", "219,36,0,255", "182,73,0,255", "146,109,0,255", "109,146,0,255", "73,182,0,255", "36,219,0,255", "0,255,0,255",
        "64,0,0,128", "55,9,0,128", "46,19,0,128", "37,28,0,128", "28,37,0,128", "19,46,0,128", "9,55,0,128", "0,64,0,128",
    ],
}

const OLD_BOARD: Array<{ id: string; params: GradientMapParams }> = [
    { id: "fade", params: { colors: FADE, alphaFromInput: "off" } },
    { id: "three", params: { colors: [
        { position: 0, color: "#00000040" }, { position: 0.4, color: "#ff8800" }, { position: 1, color: "#ffffffcc" },
    ], alphaFromInput: "off" } },
    { id: "keyed", params: { colors: FADE, alphaFromInput: "alpha" } },
]

describeIf(isGPUAvailable() && hasNativeFS(), "Gradient Map: a board saved before #1212 opens with the same pixels", () => {
    let dir = ""
    let path = ""

    beforeEach(() => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-1212-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        path = fs.join(dir, "old-gradient-maps.mage")
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    function saveAndOpenOldBoard(): Map<string, GradientMapParams> {
        const created = createDocument(path, "Old gradient maps")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("createDocument failed")
        const nodes = OLD_BOARD.map((n, i) => {
            const node = createGraphNode({ type: "gradientMap", x: i * 300, y: 0, id: n.id })
            return { ...graphToDocumentGraph({ nodes: [node], connections: [] }).nodes[0], params: JSON.parse(JSON.stringify(n.params)), paramsVersion: 1 }
        }) as AnyDocumentNode[]
        created.value.updateGraph({ nodes, connections: [] })
        created.value.save()
        created.value.close()

        const opened = openDocument(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("openDocument failed")
        const out = new Map<string, GradientMapParams>()
        for (const n of opened.value.document.graph.nodes as unknown as Array<{ id: string; params: GradientMapParams }>) {
            out.set(n.id, { ...gradientMapNode.getDefaultParams(), ...n.params })
        }
        return out
    }

    test("every old Gradient Map draws its v1 pixels", async () => {
        const opened = saveAndOpenOldBoard()
        const gpu = createGPUContext()!
        const tolerance = magerie.platform === "macos" ? 0 : 1
        const rows: string[] = []
        const now: Record<string, string[]> = {}
        for (const n of OLD_BOARD) {
            now[n.id] = await mapRamp(gpu, opened.get(n.id)!)
            const was = V1_PIXELS[n.id]
            rows.push(was ? `${n.id}: ${maxOff(now[n.id], was) <= tolerance ? "same" : "off"}` : `${n.id}: no pin`)
        }
        // Liveness: the fade's pin is translucent where its new look would be,
        // so a migration that kept the alpha would fail here.
        expect(V1_PIXELS.fade?.[W - 1]).toBe("0,255,0,255")
        expect(rows.join("; "), JSON.stringify(now)).toBe(OLD_BOARD.map(n => `${n.id}: same`).join("; "))
    })

    test("the migration writes v1 stops with an alpha opaque and leaves the rest", () => {
        const opened = saveAndOpenOldBoard()
        expect(opened.get("three")!.colors.map(s => s.color).join(" ")).toBe("#000000 #ff8800 #ffffff")
        expect(opened.get("fade")!.colors.map(s => s.color).join(" ")).toBe("#ff0000 #00ff00")
        expect(opened.get("keyed")!.alphaFromInput).toBe("alpha")
    })
})

describe("Gradient Map migrateParams (#1212)", () => {
    test("v1 -> v2: stop alphas dropped, positions and other keys kept; v2 untouched", () => {
        expect(gradientMapNode.paramsVersion).toBe(2)
        const v1 = { colors: [{ position: 0.25, color: "#11223344" }, { position: 1, color: "#abc" }, { position: 0.5, color: "#ffffff80" }], alphaFromInput: "luma" }
        expect(gradientMapNode.migrateParams!(1, JSON.parse(JSON.stringify(v1)))).toEqual({
            colors: [{ position: 0.25, color: "#112233" }, { position: 1, color: "#abc" }, { position: 0.5, color: "#ffffff" }],
            alphaFromInput: "luma",
        })
        expect(gradientMapNode.migrateParams!(1, {})).toEqual({})
        expect(gradientMapNode.migrateParams!(2, JSON.parse(JSON.stringify(v1)))).toEqual(v1)
    })
})
