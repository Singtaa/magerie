// Bevel: the out-normal is as tall as the bevel is wide (#1214).
//
// v1 took the slope as f'(t) / distance: the height rose 1 px however wide
// the bevel, so a 16 px Rounded bevel lit 16x flatter than its own profile
// and every board pushed Normal Intensity to the top of its slider. v2's
// slope is f'(t): at Intensity 1 a Rounded bevel is a quarter-round and a
// Linear one a 45-degree chamfer, at any distance.
//
// Saved boards keep their pixels: paramsVersion 2 divides a v1 node's
// Intensity by its Distance. The pin below holds out-normal pixels read from
// the v1 kernels before the change and
// checks that the same board, saved at v1 and opened now, draws them.

import { describe, describeIf, test, expect, beforeEach, afterEach, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ExecutionContext } from "../src/pipeline"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { bevelNode } from "../src/nodes/filters/bevel"
import { getNodeRegistry } from "../src/nodes"
import { createDocument, openDocument } from "../src/document"
import type { AnyDocumentNode } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { BevelParams } from "../src/node-types"

const DIM = 128
const C = DIM / 2
// A circle's Size is 4 r / DIM: radius 44.8 px, top edge at y = 19.2.
const DISC_SIZE = 1.4
const RADIUS = DISC_SIZE * DIM / 4

type Path = "mask" | "distance"

function createGPUMockContext(gpu: GPUContext, overrides?: Partial<ExecutionContext>): ExecutionContext {
    return createMockContext({ nodeId: "bevel-1214", outputSize: { width: DIM, height: DIM }, gpu, ...overrides })
}

/** The bevel's out-normal down the disc's centre column, rows `rows`, as "r,g,b". */
async function normalColumn(gpu: GPUContext, params: BevelParams, path: Path, rows: number[]): Promise<string[]> {
    const sdf = await sdfShapeNode.execute(
        { ...sdfShapeNode.getDefaultParams(), shape: "circle", size: DISC_SIZE, width: DIM, height: DIM,
          fillColor: "#ffffff", backgroundColor: "#000000", transparentBackground: false },
        createGPUMockContext(gpu),
    )
    const port = path === "mask" ? "out-image" : "out-distance"
    const src = sdf.find(o => o.portId === port)?.output
    if (src?.type !== "image") throw new Error(`no ${port}`)
    const bevel = await bevelNode.execute(params,
        createGPUMockContext(gpu, { getInput: (id: string) => id === (path === "mask" ? "in-image" : "in-distance") ? src : null }))
    const normal = bevel.find(o => o.portId === "out-normal")?.output
    if (normal?.type !== "image" || !normal.handle.isGPU) throw new Error("no out-normal")
    const px = readTexture(normal.handle.textureId)
    const out = rows.map(y => {
        const { r, g, b } = px.at(C, y)
        return `${r},${g},${b}`
    })
    for (const list of [sdf, bevel]) {
        for (const o of list) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
    }
    return out
}

/** Packed G down the centre column at `t` of the way in from the top edge. */
async function gAt(gpu: GPUContext, params: BevelParams, t: number): Promise<{ g: number; want: number }> {
    const y = Math.round(C - RADIUS + t * params.distance - 0.5)
    const d = RADIUS - Math.abs(y + 0.5 - C)
    const s = Math.min(1, d / params.distance)
    const fp = params.profile === "rounded" ? (1 - s) / Math.sqrt(Math.max(2 * s - s * s, 1e-4)) : 1
    // Height rises downward (into the disc); image rows run down, so G packs -slope.
    const k = fp * (params.normalIntensity ?? 1)
    const ny = -k / Math.hypot(k, 1)
    const [, g] = (await normalColumn(gpu, params, "distance", [y]))[0].split(",").map(Number)
    return { g, want: Math.round((ny * 0.5 + 0.5) * 255) }
}

// A v1 board: Rounded at 16 px, Intensity 6; Linear at 12 px, Intensity 4.
const OLD_BOARD: Array<{ id: string; params: Partial<BevelParams> }> = [
    { id: "rounded16", params: { distance: 16, normalIntensity: 6, profile: "rounded", threshold: 0.5, smoothing: 0 } },
    { id: "linear12", params: { distance: 12, normalIntensity: 4, profile: "linear", threshold: 0.5, smoothing: 0 } },
    // Intensity omitted: v1's default 1, at Distance 20.
    { id: "default20", params: { distance: 20, threshold: 0.5, smoothing: 0 } },
]
const PIN_ROWS = [20, 22, 25, 28, 31, 34, 37]

// Read from the v1 kernels on Metal (16F packed, read back as 8-bit).
const V1_PIXELS: Record<string, string[]> = {
    "rounded16/mask": ["127,85,240", "127,75,239", "127,86,246", "127,102,252", "127,114,254", "127,122,255", "127,127,255"],
    "rounded16/distance": ["128,32,211", "128,66,239", "128,90,249", "128,104,253", "128,114,254", "128,124,255", "128,128,255"],
    "linear12/mask": ["127,104,251", "127,93,249", "127,87,248", "127,90,249", "127,104,251", "127,122,254", "128,128,255"],
    "linear12/distance": ["128,87,248", "128,87,248", "128,87,248", "128,87,248", "128,87,248", "128,128,255", "128,128,255"],
    "default20/mask": ["127,124,255", "127,122,255", "127,121,255", "127,121,255", "127,121,255", "127,121,255", "127,122,255"],
    "default20/distance": ["128,121,255", "128,121,255", "128,121,255", "128,121,255", "128,121,255", "128,121,255", "128,121,255"],
}

describeIf(isGPUAvailable() && hasNativeFS(), "Bevel: a board saved before #1214 opens with the same look", () => {
    let dir = ""
    let path = ""

    beforeEach(() => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-1214-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        path = fs.join(dir, "old-bevels.mage")
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    function saveAndOpenOldBoard(): Map<string, BevelParams> {
        const created = createDocument(path, "Old bevels")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("createDocument failed")
        const nodes = OLD_BOARD.map((n, i) => {
            const node = createGraphNode({ type: "bevel", x: i * 300, y: 0, id: n.id })
            return { ...graphToDocumentGraph({ nodes: [node], connections: [] }).nodes[0], params: { ...n.params }, paramsVersion: 1 }
        }) as AnyDocumentNode[]
        created.value.updateGraph({ nodes, connections: [] })
        created.value.save()
        created.value.close()

        const opened = openDocument(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("openDocument failed")
        const out = new Map<string, BevelParams>()
        for (const n of opened.value.document.graph.nodes as unknown as Array<{ id: string; params: BevelParams }>) {
            out.set(n.id, { ...bevelNode.getDefaultParams(), ...n.params })
        }
        return out
    }

    test("every bevel's out-normal is the v1 one, on the mask and the distance path", async () => {
        const opened = saveAndOpenOldBoard()
        const gpu = createGPUContext()!
        const rows: string[] = []
        const now: Record<string, string[]> = {}
        for (const n of OLD_BOARD) {
            for (const p of ["mask", "distance"] as Path[]) {
                const key = `${n.id}/${p}`
                now[key] = await normalColumn(gpu, opened.get(n.id)!, p, PIN_ROWS)
                const was = V1_PIXELS[key]
                if (!was) { rows.push(`${key}: no pin`); continue }
                let off = 0
                now[key].forEach((px, i) => {
                    const a = px.split(",").map(Number), b = was[i].split(",").map(Number)
                    if (a.some((v, k) => Math.abs(v - b[k]) > 1)) off++
                })
                rows.push(`${key}: ${off} off`)
            }
        }
        // Liveness: the pinned rows cross the ramp, so the normal tilts there.
        expect(V1_PIXELS["rounded16/distance"]?.[2]).not.toBe("128,128,255")
        expect(rows.join("; ")).toBe(OLD_BOARD.flatMap(n => [`${n.id}/mask: 0 off`, `${n.id}/distance: 0 off`]).join("; "))
    })

    test("the migration divides Intensity by Distance", () => {
        const opened = saveAndOpenOldBoard()
        const got = OLD_BOARD.map(n => `${n.id} ${(opened.get(n.id)!.normalIntensity ?? -1).toFixed(4)}`).join(", ")
        expect(got).toBe("rounded16 0.3750, linear12 0.3333, default20 0.0500")
    })
})

describe("Bevel migrateParams (#1214)", () => {
    test("v1 -> v2 on params alone, defaults filled in for omitted keys", () => {
        const m = (p: Record<string, unknown>) => bevelNode.migrateParams!(1, { ...p })
        expect(m({ distance: 8, normalIntensity: 4 })).toEqual({ distance: 8, normalIntensity: 0.5 })
        expect(m({ normalIntensity: 10 })).toEqual({ normalIntensity: 0.5 })      // Distance omitted: 20
        expect(m({ distance: 40 })).toEqual({ distance: 40, normalIntensity: 0.025 })
        expect(m({ distance: 0.5, normalIntensity: 3 })).toEqual({ distance: 0.5, normalIntensity: 3 })   // clamped to 1 px, as execute does
        expect(bevelNode.migrateParams!(2, { distance: 8, normalIntensity: 4 })).toEqual({ distance: 8, normalIntensity: 4 })
        expect(bevelNode.paramsVersion).toBe(2)
    })
})

describeIf(isGPUAvailable(), "Bevel: Intensity 1 is as tall as it is wide (#1214)", () => {
    test("a Rounded bevel's normal follows its quarter-round profile", async () => {
        const gpu = createGPUContext()!
        const params = { ...bevelNode.getDefaultParams(), distance: 16, normalIntensity: 1, profile: "rounded" as const }
        const got: string[] = []
        for (const t of [0.25, 0.5, 0.75]) {
            const { g, want } = await gAt(gpu, params, t)
            got.push(`t ${t}: ${Math.abs(g - want) <= 4 ? "on profile" : `G ${g}, profile ${want}`}`)
        }
        expect(got.join("; ")).toBe("t 0.25: on profile; t 0.5: on profile; t 0.75: on profile")
    })

    test("a Linear bevel is a 45-degree chamfer at 8 px and at 32 px", async () => {
        const gpu = createGPUContext()!
        const tilts: number[] = []
        for (const distance of [8, 32]) {
            const { g, want } = await gAt(gpu, { ...bevelNode.getDefaultParams(), distance, normalIntensity: 1, profile: "linear" }, 0.5)
            // 45 degrees: ny = -0.707, packed 37.
            expect(want).toBe(37)
            tilts.push(g)
        }
        expect(tilts.map(g => Math.abs(g - 37) <= 3)).toEqual([true, true])
    })
})
