// Shape: Angle is the sweep for Pie, Arc and Ring (#719).
//
// Pie always drew `angle` degrees of disc, centred on +y (down the image).
// Arc and Ring drew the complement: their Metal and HLSL kernels kept the
// ring OUTSIDE the wedge, so Angle 50 drew a ~310 degree arc, and the JS
// reference's Arc was a third shape again (the pie's outline). Now all three
// sweep `angle` degrees centred on +y, on the GPU and in the JS reference.
//
// Saved boards keep their look: sdfShape paramsVersion 2 rewrites an old Arc
// or Ring as angle 360 - a, rotation + 180 (the part the old kernels drew was
// centred on -y). An old Ring at 360 was special-cased to the full annulus
// and stays 360.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { getNodeRegistry } from "../src/nodes"
import { createDocument, openDocument } from "../src/document"
import type { AnyDocumentNode } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { SDFShapeParams } from "../src/node-types"

const W = 128
const H = 128

type Shape = "pie" | "arc" | "ring"

function shapeParams(shape: Shape, angle: number, rotation: number): SDFShapeParams {
    return {
        ...sdfShapeNode.getDefaultParams(),
        shape, angle, rotation,
        size: 1.4, thickness: 0.1,
        fillColor: "#ffffff", backgroundColor: "#000000", transparentBackground: false,
        edgeBand: 0, width: W, height: H,
    }
}

/** The red channel of the Shape's image (white on opaque black = coverage). */
async function render(params: SDFShapeParams, gpu: GPUContext | undefined): Promise<Uint8Array> {
    const out = await sdfShapeNode.execute(params, createMockContext({ gpu, outputSize: { width: W, height: H } }))
    const img = out.find(o => o.portId === "out-image")!.output
    if (img.type !== "image") throw new Error(`no image: ${img.type}`)
    let rgba: Uint8Array
    if (img.handle.isGPU) {
        rgba = gpu!.readbackTexture(img.handle.textureId)!.data.slice()
        for (const o of out) {
            if (o.output.type === "image" && o.output.handle.isGPU) gpu!.releaseTexture(o.output.handle.textureId)
        }
    } else {
        rgba = img.handle.data
    }
    const red = new Uint8Array(W * H)
    for (let i = 0; i < W * H; i++) red[i] = rgba[i * 4]
    return red
}

/** The pixel on the shape's radius `frac` of the way out, `deg` degrees from
 *  +y (down the image, where the sweep is centred), clockwise on screen. */
function probe(red: Uint8Array, deg: number, frac: number): number {
    const r = 0.7 * frac   // size 1.4: radius 0.7 in the [-1, 1] uv square
    const a = deg * Math.PI / 180
    const ux = -Math.sin(a) * r, uy = Math.cos(a) * r
    const x = Math.round((ux / 2 + 0.5) * W), y = Math.round((uy / 2 + 0.5) * H)
    return red[y * W + x]
}

// The kernels as they were before #719 (Metal and HLSL were identical). Pie is
// unchanged, so only Arc and Ring need a legacy copy.

function legacyArc(px: number, py: number, angle: number, r: number, w: number): number {
    const ha = angle * 0.5
    const sx = Math.sin(ha), sy = Math.cos(ha)
    const qx = Math.abs(px), qy = py
    if (sy * qx > sx * qy) return Math.abs(Math.hypot(qx, qy) - r) - w * 0.5
    return Math.hypot(qx - sx * r, qy - sy * r) - w * 0.5
}

function legacyRing(px: number, py: number, angle: number, r: number, w: number): number {
    if (angle >= Math.PI * 2) return Math.abs(Math.hypot(px, py) - r) - w * 0.5
    const ha = angle * 0.5
    const sx = Math.sin(ha), sy = Math.cos(ha)
    const qx = Math.abs(px), qy = py
    const rd = Math.abs(Math.hypot(qx, qy) - r) - w * 0.5
    return Math.max(rd, -(sy * qx - sx * qy))
}

/** The pre-#719 image of an Arc or Ring, evaluated the way the kernel does. */
function legacyRender(shape: "arc" | "ring", angleDeg: number, rotationDeg: number): Uint8Array {
    const p = shapeParams(shape, angleDeg, rotationDeg)
    const r = p.size * 0.5, t = p.thickness * p.size, ang = angleDeg * Math.PI / 180
    const rot = rotationDeg * Math.PI / 180, c = Math.cos(rot), s = Math.sin(rot)
    const aa = 3 / Math.min(W, H)
    const out = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const ux = (x / W - 0.5) * 2, uy = (y / H - 0.5) * 2
            const rx = ux * c + uy * s, ry = -ux * s + uy * c
            const d = shape === "arc" ? legacyArc(rx, ry, ang, r, t) : legacyRing(rx, ry, ang, r, t)
            const k = Math.min(1, Math.max(0, (d + aa) / (2 * aa)))
            out[y * W + x] = Math.round((1 - k * k * (3 - 2 * k)) * 255)
        }
    }
    return out
}

function compare(a: Uint8Array, b: Uint8Array, skip?: (i: number) => boolean): { off: number; flipped: number; worst: number } {
    let off = 0, flipped = 0, worst = 0
    for (let i = 0; i < a.length; i++) {
        if (skip?.(i)) continue
        const e = Math.abs(a[i] - b[i])
        if (e > 2) off++
        if ((a[i] > 200 && b[i] < 55) || (a[i] < 55 && b[i] > 200)) flipped++
        worst = Math.max(worst, e)
    }
    return { off, flipped, worst }
}

describeIf(isGPUAvailable(), "Shape: Angle is the sweep (#719)", () => {
    for (const shape of ["pie", "arc", "ring"] as const) {
        test(`${shape}: Angle 90 draws 90 degrees centred on +y`, async () => {
            const red = await render(shapeParams(shape, 90, 0), createGPUContext())
            // A pie is filled: probe inside the disc. Arc and Ring are a band
            // on the radius.
            const frac = shape === "pie" ? 0.5 : 1
            const inside = [0, 30, -30].map(d => probe(red, d, frac))
            const outside = [70, -70, 120, -120, 180].map(d => probe(red, d, frac))
            expect(`inside ${inside.map(v => v > 200 ? "lit" : v)}; outside ${outside.map(v => v < 55 ? "dark" : v)}`)
                .toBe("inside lit,lit,lit; outside dark,dark,dark,dark,dark")
        })
    }

    test("Pie, Arc and Ring with the same Angle cover the same directions", async () => {
        const gpu = createGPUContext()
        const pie = await render(shapeParams("pie", 200, 30), gpu)
        const arc = await render(shapeParams("arc", 200, 30), gpu)
        const ring = await render(shapeParams("ring", 200, 30), gpu)
        // Every 10 degrees around: the pie's interior is lit exactly where the
        // arc and ring bands are (away from the two sweep edges).
        const rows: string[] = []
        for (let d = -180; d < 180; d += 10) {
            const from = ((d - 30) % 360 + 540) % 360 - 180   // relative to the rotated +y
            if (Math.abs(Math.abs(from) - 100) < 12) continue  // the sweep edges and arc caps
            const want = Math.abs(from) < 100
            const got = [probe(pie, d, 0.5) > 128, probe(arc, d, 1) > 128, probe(ring, d, 1) > 128]
            if (got.some(g => g !== want)) rows.push(`${d}: want ${want} pie ${got[0]} arc ${got[1]} ring ${got[2]}`)
        }
        expect(rows.join("; ")).toBe("")
    })

    for (const shape of ["pie", "arc", "ring"] as const) {
        test(`${shape}: the JS reference draws what the GPU draws`, async () => {
            for (const [angle, rotation] of [[90, 0], [250, 40], [20, 300]]) {
                const p = shapeParams(shape, angle, rotation)
                const gpu = await render(p, createGPUContext())
                const cpu = await render(p, undefined)
                // Liveness: the shape is there.
                expect(gpu.filter(v => v > 200).length).toBeGreaterThan(100)
                const c = compare(gpu, cpu)
                expect(`angle ${angle} rotation ${rotation}: ${c.flipped} pixels lit on one side only`)
                    .toBe(`angle ${angle} rotation ${rotation}: 0 pixels lit on one side only`)
            }
        })
    }
})

// Boards saved before #719, as the pre-fix build wrote them (paramsVersion 1).
const OLD_BOARD: { id: string; shape: Shape; angle?: number; rotation?: number }[] = [
    { id: "arc50", shape: "arc", angle: 50, rotation: 0 },
    { id: "arc300", shape: "arc", angle: 300, rotation: 40 },
    { id: "arcDefault", shape: "arc" },                    // angle, rotation omitted: 270, 0
    { id: "ring120", shape: "ring", angle: 120, rotation: 200 },
    { id: "ring360", shape: "ring", angle: 360, rotation: 0 },
    { id: "ring0", shape: "ring", angle: 0, rotation: 0 },
    { id: "pie120", shape: "pie", angle: 120, rotation: 10 },
]

describeIf(isGPUAvailable() && hasNativeFS(), "Shape: a board saved before #719 opens with the same look", () => {
    let dir = ""
    let path = ""

    beforeEach(() => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-719-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        path = fs.join(dir, "old-shapes.mage")
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    function saveOldBoard(): Map<string, SDFShapeParams> {
        const created = createDocument(path, "Old shapes")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("createDocument failed")
        const nodes = OLD_BOARD.map((n, i) => {
            const params: Record<string, unknown> = { ...shapeParams(n.shape, 0, 0) }
            delete params.angle
            delete params.rotation
            if (n.angle !== undefined) params.angle = n.angle
            if (n.rotation !== undefined) params.rotation = n.rotation
            const node = createGraphNode({ type: "sdfShape", x: i * 300, y: 0, id: n.id })
            return { ...graphToDocumentGraph({ nodes: [node], connections: [] }).nodes[0], params, paramsVersion: 1 }
        }) as AnyDocumentNode[]
        created.value.updateGraph({ nodes, connections: [] })
        created.value.save()
        created.value.close()

        const opened = openDocument(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("openDocument failed")
        const out = new Map<string, SDFShapeParams>()
        for (const n of opened.value.document.graph.nodes as unknown as Array<{ id: string; params: SDFShapeParams }>) {
            out.set(n.id, n.params)
        }
        return out
    }

    test("every Arc and Ring renders as it did", async () => {
        const opened = saveOldBoard()
        const gpu = createGPUContext()
        const rows: string[] = []
        for (const n of OLD_BOARD) {
            if (n.shape === "pie") continue
            const was = legacyRender(n.shape, n.angle ?? 270, n.rotation ?? 0)
            const now = await render({ ...opened.get(n.id)!, width: W, height: H }, gpu)
            // The v1 Ring at Angle 0 drew the full annulus with a half-coverage
            // seam down the centre column (its wedge test was exactly 0 there);
            // v2's full ring has none. Every other pixel must match.
            const c = compare(was, now, n.id === "ring0" ? i => Math.abs((i % W) - W / 2) <= 2 : undefined)
            const detail = c.off ? ` (worst ${c.worst}, ${c.flipped} lit on one side only)` : ""
            rows.push(`${n.id}: ${c.off} px off by more than 2${detail}`)
        }
        // Liveness: the legacy image of the arc at 50 has its ~310 degree band,
        // and the legacy Ring at 0 has the seam the comparison steps over.
        expect(legacyRender("arc", 50, 0).filter(v => v > 200).length).toBeGreaterThan(500)
        const ring0 = legacyRender("ring", 0, 0)
        expect(ring0[Math.round(H / 2 + 0.7 * H / 2) * W + W / 2]).toBe(128)
        expect(rows.join("; ")).toBe(OLD_BOARD.filter(n => n.shape !== "pie").map(n => `${n.id}: 0 px off by more than 2`).join("; "))
    })

    test("the migration rewrites Arc and Ring, and leaves Pie alone", () => {
        const opened = saveOldBoard()
        const got = OLD_BOARD.map(n => `${n.id} ${opened.get(n.id)!.angle}/${opened.get(n.id)!.rotation}`).join(", ")
        expect(got).toBe("arc50 310/180, arc300 60/220, arcDefault 90/180, ring120 240/20, ring360 360/0, ring0 360/180, pie120 120/10")
    })
})

describe("Shape migrateParams (#719)", () => {
    test("v1 -> v2 on params alone, including a shape that has no angle", () => {
        // From v1 the migration also sets v3's stretch flag (#1213); this pins the Angle rewrite.
        const m = (p: Record<string, unknown>) => { const { stretch: _s, ...rest } = sdfShapeNode.migrateParams!(1, { ...p }); return rest }
        expect(m({ shape: "arc", angle: 0, rotation: 350 })).toEqual({ shape: "arc", angle: 360, rotation: 170 })
        // A Ring at 360 was the full annulus (a special case), as it is now.
        expect(m({ shape: "ring", angle: 360, rotation: 90 })).toEqual({ shape: "ring", angle: 360, rotation: 90 })
        expect(m({ shape: "ring", angle: 0, rotation: 0 })).toEqual({ shape: "ring", angle: 360, rotation: 180 })
        expect(m({ shape: "circle", angle: 50 })).toEqual({ shape: "circle", angle: 50 })
        expect(m({ angle: 50 })).toEqual({ angle: 50 })   // shape omitted: the default circle
        expect(sdfShapeNode.paramsVersion).toBe(3)
    })
})
