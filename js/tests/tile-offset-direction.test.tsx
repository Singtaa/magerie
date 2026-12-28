// Tile: a positive offset moves the content right and down (#718).
//
// The kernel added the offset to the coordinate it SAMPLES, so a positive
// offsetY moved the content up and a positive offsetX moved it left, against
// Transform's translate, the Shape's own X/Y and the paint API (+y is down).
// Now it subtracts: +X is right, +Y is down, on Metal and HLSL alike.
//
// Saved boards keep their look: tile paramsVersion 2 negates both offsets
// (exact: the kernel then computes the same float as before), and the
// sliders run -1..1 so the negated values stay in range.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { tileNode } from "../src/nodes/filters/tile"
import { getNodeRegistry } from "../src/nodes"
import { createDocument, openDocument } from "../src/document"
import type { AnyDocumentNode } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { TileParams } from "../src/node-types"

const S = 64

/** Black, with a 4x4 white square at (8..11, 8..11) and a 2x2 red one at
 *  (40..41, 20..21), so the pattern has no symmetry a mirror could hide. */
function source(): Uint8Array {
    const px = new Uint8Array(S * S * 4)
    for (let i = 0; i < S * S; i++) px[i * 4 + 3] = 255
    const fill = (x0: number, y0: number, n: number, rgb: [number, number, number]) => {
        for (let y = y0; y < y0 + n; y++) {
            for (let x = x0; x < x0 + n; x++) {
                const i = (y * S + x) * 4
                px[i] = rgb[0]; px[i + 1] = rgb[1]; px[i + 2] = rgb[2]
            }
        }
    }
    fill(8, 8, 4, [255, 255, 255])
    fill(40, 20, 2, [255, 0, 0])
    return px
}

async function tile(gpu: GPUContext, params: TileParams): Promise<Uint8Array> {
    const src = source()
    const tex = gpu.createTextureFromRGBA(src, S, S)
    try {
        const input = { type: "image" as const, handle: { id: "h-src", width: S, height: S, refCount: 1, textureId: tex, isGPU: true as const } }
        const out = await tileNode.execute(params, createMockContext({
            gpu, outputSize: { width: S, height: S },
            getInput: (id: string) => id === "in-image" ? input : null,
        }))
        const img = out[0].output
        if (img.type !== "image" || !img.handle.isGPU) throw new Error(`no GPU image: ${img.type}`)
        const data = gpu.readbackTexture(img.handle.textureId)!.data.slice()
        gpu.releaseTexture(img.handle.textureId)
        return data
    } finally {
        gpu.releaseTexture(tex)
    }
}

/** Top-left corner of the white square in the output, or "none". */
function whiteSquareAt(px: Uint8Array): string {
    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const i = (y * S + x) * 4
            if (px[i] === 255 && px[i + 1] === 255 && px[i + 2] === 255) return `${x},${y}`
        }
    }
    return "none"
}

/** The kernel as it was before #718, nearest-neighbour like the GPU. The test
 *  offsets are exact binary fractions of 64 px, so float and double agree. */
function legacyTile(p: { repeatX: number; repeatY: number; offsetX: number; offsetY: number; mirror: boolean }): Uint8Array {
    const src = source()
    const out = new Uint8Array(S * S * 4)
    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const tx = (x / S) * p.repeatX + p.offsetX
            const ty = (y / S) * p.repeatY + p.offsetY
            const ix = Math.floor(tx), iy = Math.floor(ty)
            let fx = tx - ix, fy = ty - iy
            if (p.mirror) {
                if (((ix % 2) + 2) % 2 === 1) fx = Math.max(0, 1 - fx - p.repeatX / S)
                if (((iy % 2) + 2) % 2 === 1) fy = Math.max(0, 1 - fy - p.repeatY / S)
            }
            const sx = Math.min(Math.trunc(fx * S), S - 1), sy = Math.min(Math.trunc(fy * S), S - 1)
            const o = (y * S + x) * 4, s = (sy * S + sx) * 4
            for (let c = 0; c < 4; c++) out[o + c] = src[s + c]
        }
    }
    return out
}

function differing(a: Uint8Array, b: Uint8Array): number {
    let n = 0
    for (let i = 0; i < a.length; i += 4) {
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++
    }
    return n
}

const base: TileParams = { repeatX: 1, repeatY: 1, offsetX: 0, offsetY: 0, mirror: false }

describeIf(isGPUAvailable(), "Tile: +X moves right, +Y moves down (#718)", () => {
    test("liveness: no offset leaves the square where it is", async () => {
        expect(whiteSquareAt(await tile(createGPUContext()!, base))).toBe("8,8")
    })

    test("offsetY 0.25 moves the content a quarter tile DOWN", async () => {
        expect(whiteSquareAt(await tile(createGPUContext()!, { ...base, offsetY: 0.25 }))).toBe("8,24")
    })

    test("offsetX 0.25 moves the content a quarter tile RIGHT", async () => {
        expect(whiteSquareAt(await tile(createGPUContext()!, { ...base, offsetX: 0.25 }))).toBe("24,8")
    })

    test("with 2x2 repeats the shift is a fraction of one tile (32 px)", async () => {
        // A 32 px tile holds the square at 4..5 (nearest-neighbour halving).
        // A quarter tile is 8 px.
        const px = await tile(createGPUContext()!, { ...base, repeatX: 2, repeatY: 2, offsetX: 0.25, offsetY: 0.25 })
        expect(whiteSquareAt(px)).toBe("12,12")
    })
})

const OLD_BOARD: { id: string; offsetX?: number; offsetY?: number; repeat: number; mirror: boolean }[] = [
    { id: "down", offsetX: 0, offsetY: 0.375, repeat: 1, mirror: false },
    { id: "both", offsetX: 0.25, offsetY: 0.625, repeat: 2, mirror: false },
    { id: "mirror", offsetX: 0.75, offsetY: 0.125, repeat: 2, mirror: true },
    { id: "omitted", repeat: 2, mirror: false },   // offsets omitted: 0
]

describeIf(isGPUAvailable() && hasNativeFS(), "Tile: a board saved before #718 opens with the same look", () => {
    let dir = ""
    let path = ""

    beforeEach(() => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-718-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        path = fs.join(dir, "old-tiles.mage")
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    function saveOldBoard(): Map<string, TileParams> {
        const created = createDocument(path, "Old tiles")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("createDocument failed")
        const nodes = OLD_BOARD.map((n, i) => {
            const params: Record<string, unknown> = { repeatX: n.repeat, repeatY: n.repeat, mirror: n.mirror }
            if (n.offsetX !== undefined) params.offsetX = n.offsetX
            if (n.offsetY !== undefined) params.offsetY = n.offsetY
            const node = createGraphNode({ type: "tile", x: i * 300, y: 0, id: n.id })
            return { ...graphToDocumentGraph({ nodes: [node], connections: [] }).nodes[0], params, paramsVersion: 1 }
        }) as AnyDocumentNode[]
        created.value.updateGraph({ nodes, connections: [] })
        created.value.save()
        created.value.close()

        const opened = openDocument(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("openDocument failed")
        const out = new Map<string, TileParams>()
        for (const n of opened.value.document.graph.nodes as unknown as Array<{ id: string; params: TileParams }>) {
            out.set(n.id, n.params)
        }
        return out
    }

    test("every Tile renders byte for byte as it did", async () => {
        const opened = saveOldBoard()
        const gpu = createGPUContext()!
        const rows: string[] = []
        for (const n of OLD_BOARD) {
            const was = legacyTile({ repeatX: n.repeat, repeatY: n.repeat, offsetX: n.offsetX ?? 0, offsetY: n.offsetY ?? 0, mirror: n.mirror })
            const now = await tile(gpu, opened.get(n.id)!)
            rows.push(`${n.id}: ${differing(was, now)} px differ`)
        }
        // Liveness: the old look of "down" really is shifted (up, by 24 px).
        expect(whiteSquareAt(legacyTile({ ...base, offsetY: 0.375 }))).toBe("8,48")
        expect(rows.join("; ")).toBe(OLD_BOARD.map(n => `${n.id}: 0 px differ`).join("; "))
    })

    test("the migration negates both offsets", () => {
        const opened = saveOldBoard()
        const got = OLD_BOARD.map(n => `${n.id} ${opened.get(n.id)!.offsetX}/${opened.get(n.id)!.offsetY}`).join(", ")
        expect(got).toBe("down 0/-0.375, both -0.25/-0.625, mirror -0.75/-0.125, omitted 0/0")
    })
})

describe("Tile migrateParams (#718)", () => {
    test("v1 -> v2 negates the offsets, and the sliders reach the negated range", () => {
        expect(tileNode.migrateParams!(1, { offsetX: 0.5, offsetY: 0.3, mirror: true }))
            .toEqual({ offsetX: -0.5, offsetY: -0.3, mirror: true })
        // A zero stays a plain 0, not -0.
        expect(Object.is(tileNode.migrateParams!(1, { offsetX: 0, offsetY: 0 }).offsetX, 0)).toBe(true)
        expect(tileNode.migrateParams!(1, {})).toEqual({})
        expect(tileNode.paramsVersion).toBe(2)
        const range = tileNode.parameters.offsetY as { min?: number; max?: number }
        expect(`${range.min}..${range.max}`).toBe("-1..1")
    })
})
