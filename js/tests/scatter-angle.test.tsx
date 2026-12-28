// Scatter's angle from a map (#1396, docs/design/scatter-angle.md).
//
// What we pin:
//   - From Map turns a copy by the Angle map's luma at its centre x Map Turn;
//     Along Map turns it along the map's lines there (the stamp's up axis on
//     the contour). Each measured as the copy's own long axis, in pixels.
//   - With no Angle wired, both modes are Random, byte for byte; a wired map
//     under Random changes nothing either.
//   - With a map, Rotation Range spreads either side of the map's angle, from
//     the same draw: no centre moves.
//   - The map's reads wrap with Edges.
//   - The script's `angle` option draws what the node draws, and the CPU path
//     (mocked gpu) follows the same rules.

import { describe, test, expect, describeIf } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ImageHandle, NodeOutput, PortOutput } from "../src/pipeline"
import { computeScatterPlacements } from "../src/nodes"
import { createCPUImageHandle, uploadCPUHandleToGPU } from "../src/nodes/imageHandles"
import { scatterNode } from "../src/nodes/generators/scatter"
import { buildScriptAPI, ScriptResourceArena, type ScriptImage, type ScriptImageRecord } from "../src/nodes/scriptapi"
import { readTexture } from "./framework"
import { createMockContext, createGPUImageInput } from "./test-helpers"

const S = 64
const BAR_W = 16
const BAR_H = 4

/** A white bar, wide along its own x: its long axis shows the copy's turn. */
function barStamp(w = BAR_W, h0 = BAR_H): ImageHandle {
    const h = createCPUImageHandle("bar", w, h0)
    h.data!.fill(255)
    return h
}

/** A map whose grey at (x, y) is f(x, y) in 0..1. */
function mapOf(f: (x: number, y: number) => number, w = S, h = S): ImageHandle {
    const hd = createCPUImageHandle("map", w, h)
    const d = hd.data!
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = Math.round(Math.max(0, Math.min(1, f(x, y))) * 255)
            const i = (y * w + x) * 4
            d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255
        }
    }
    return hd
}

function portBytes(outs: PortOutput[], port: string): Uint8Array {
    const o = outs.find(x => x.portId === port)?.output
    if (!o || o.type !== "image") throw new Error(`no image on ${port}`)
    return o.handle.isGPU ? readTexture(o.handle.textureId).data : o.handle.data!
}

function portHandle(outs: PortOutput[], port: string): ImageHandle {
    const o = outs.find(x => x.portId === port)?.output
    if (!o || o.type !== "image") throw new Error(`no image on ${port}`)
    return o.handle
}

/** Runs the node with the bar stamp and an optional Angle map, on `gpu`
 *  (undefined = the CPU path). */
async function runNode(
    gpu: GPUContext | undefined,
    params: Record<string, unknown>,
    angle?: ImageHandle,
    stamp: ImageHandle = barStamp(),
): Promise<{ outs: PortOutput[]; release: () => void }> {
    const owned: string[] = []
    const place = (h: ImageHandle): ImageHandle => {
        if (!gpu) return h
        const up = uploadCPUHandleToGPU("in", h as never, gpu)
        if (up.isGPU) owned.push(up.textureId)
        return up
    }
    const inputs: Record<string, NodeOutput> = { "in-image": { type: "image", handle: place(stamp) } }
    if (angle) inputs["in-angle"] = { type: "image", handle: place(angle) }
    const ctx = createMockContext({
        getInput: (port: string) => inputs[port] ?? null,
        outputSize: { width: S, height: S },
        gpu,
    })
    const p = { ...scatterNode.getDefaultParams(), width: S, height: S, ...params }
    const outs = await scatterNode.execute(p as never, ctx)
    return {
        outs,
        release: () => {
            if (!gpu) return
            for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
            for (const t of owned) gpu.releaseTexture(t)
        },
    }
}

/** The long axis of the opaque pixels inside a box, in degrees, y down
 *  (0 = along +x, 90 = along +y), from their second moments; folded into
 *  [-90, 90). Also how many there are. */
function longAxis(img: Uint8Array, x0: number, y0: number, x1: number, y1: number): { deg: number; n: number } {
    let n = 0, sx = 0, sy = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        if (img[(y * S + x) * 4 + 3] >= 128) { n++; sx += x; sy += y }
    }
    if (n === 0) return { deg: NaN, n }
    const mx = sx / n, my = sy / n
    let cxx = 0, cyy = 0, cxy = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        if (img[(y * S + x) * 4 + 3] >= 128) {
            cxx += (x - mx) ** 2; cyy += (y - my) ** 2; cxy += (x - mx) * (y - my)
        }
    }
    let deg = 0.5 * Math.atan2(2 * cxy, cxx - cyy) * 180 / Math.PI
    if (deg >= 90) deg -= 180
    if (deg < -90) deg += 180
    return { deg, n }
}

/** The difference of two axis angles, folded: an axis has no head or tail. */
function axisDiff(a: number, b: number): number {
    let d = Math.abs(a - b) % 180
    if (d > 90) d = 180 - d
    return d
}

/** Rows holding an opaque pixel in column x. */
function rowsAt(img: Uint8Array, x: number): number {
    let n = 0
    for (let y = 0; y < S; y++) if (img[(y * S + x) * 4 + 3] >= 128) n++
    return n
}

function same(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
}

/** Two copies on one row, centres (16, 32) and (48, 32), upright. */
const PAIR = { layout: "grid", gridX: 2, gridY: 1, positionJitter: 0, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1, seed: 3, edges: "clamp" }
/** One copy at the centre. */
const ONE = { ...PAIR, gridX: 1 }

describe("scatter angle - the placements", () => {
    test("with a map, Range spreads either side of zero from the same draw; centres never move", () => {
        const base = { seed: 9, count: 200, rotationRange: 40 }
        const plain = computeScatterPlacements(base, 256, 256)
        const centred = computeScatterPlacements({ ...base, rotationCentred: true }, 256, 256)
        let lo = Infinity, hi = -Infinity
        for (let i = 0; i < plain.length; i++) {
            expect(centred[i].cx).toBe(plain[i].cx)
            expect(centred[i].cy).toBe(plain[i].cy)
            expect(centred[i].scale).toBe(plain[i].scale)
            expect(Math.abs(centred[i].rotation - (plain[i].rotation - 20 * Math.PI / 180))).toBeLessThan(1e-9)
            const d = centred[i].rotation * 180 / Math.PI
            lo = Math.min(lo, d); hi = Math.max(hi, d)
        }
        // 200 uniform draws over [-20, 20) reach both ends.
        expect(lo).toBeGreaterThanOrEqual(-20)
        expect(lo).toBeLessThan(-17)
        expect(hi).toBeLessThan(20)
        expect(hi).toBeGreaterThan(17)
    })

    test("the node has the Angle input, Rotation (Random by default) and Map Turn", () => {
        expect(scatterNode.ports.inputs.map(p => p.id)).toContain("in-angle")
        const d = scatterNode.getDefaultParams()
        expect(d.rotationMode).toBe("random")
        expect(d.mapTurn).toBe(90)
        const mode = scatterNode.parameters.rotationMode as { options: { value: string }[] }
        expect(mode.options.map(o => o.value)).toEqual(["random", "map", "along"])
    })
})

/** `tol`: degrees. The CPU fallback samples by a floor of float maths, so a
 *  turned bar can lose a corner pixel (63 of 64), which moves a 4 px bar's
 *  measured axis about 5 degrees: visually equivalent, as its header says. */
function pathSuite(name: string, makeGpu: () => GPUContext | undefined, tol: number): void {
    describe(`scatter angle - ${name}`, () => {
        test("From Map: black keeps a copy upright, white turns it by Map Turn", async () => {
            const gpu = makeGpu()
            const map = mapOf(x => (x < S / 2 ? 0 : 1))
            const run = await runNode(gpu, { ...PAIR, rotationMode: "map", mapTurn: 90 }, map)
            const img = portBytes(run.outs, "out-image")
            const left = longAxis(img, 0, 0, S / 2, S)
            const right = longAxis(img, S / 2, 0, S, S)
            run.release()
            expect(left.n).toBeGreaterThan(40)
            expect(right.n).toBeGreaterThan(40)
            expect(axisDiff(left.deg, 0)).toBeLessThan(tol)
            expect(axisDiff(right.deg, 90)).toBeLessThan(tol)
        })

        test("From Map: grey turns part way, and a negative Map Turn the other way", async () => {
            const gpu = makeGpu()
            const grey = mapOf(() => 0.5)
            const run = await runNode(gpu, { ...ONE, rotationMode: "map", mapTurn: 90 }, grey)
            const img = portBytes(run.outs, "out-image")
            const pos = longAxis(img, 0, 0, S, S)
            run.release()
            const neg = await runNode(gpu, { ...ONE, rotationMode: "map", mapTurn: -90 }, grey)
            const imgNeg = portBytes(neg.outs, "out-image")
            const negAxis = longAxis(imgNeg, 0, 0, S, S)
            neg.release()
            // 128/255 of 90 degrees, clockwise (y down: the axis runs down-right).
            expect(axisDiff(pos.deg, 45.2)).toBeLessThan(tol)
            expect(axisDiff(negAxis.deg, -45.2)).toBeLessThan(tol)
        })

        test("Along Map: a copy lies along the map's lines (vertical, horizontal, diagonal)", async () => {
            const gpu = makeGpu()
            // A left-to-right ramp has vertical lines: the bar's up axis on
            // them leaves the bar horizontal. Top-to-bottom: vertical. A
            // diagonal ramp: 45 degrees.
            const cases: { map: ImageHandle; want: number }[] = [
                { map: mapOf(x => x / S), want: 0 },
                { map: mapOf((_x, y) => y / S), want: 90 },
                { map: mapOf((x, y) => (x + y) / (2 * S)), want: 45 },
            ]
            for (const c of cases) {
                const run = await runNode(gpu, { ...ONE, rotationMode: "along" }, c.map)
                const axis = longAxis(portBytes(run.outs, "out-image"), 0, 0, S, S)
                run.release()
                expect(axis.n).toBeGreaterThan(40)
                expect(axisDiff(axis.deg, c.want)).toBeLessThan(tol)
            }
        })

        test("Along Map: a flat map adds nothing", async () => {
            const gpu = makeGpu()
            const run = await runNode(gpu, { ...ONE, rotationMode: "along" }, mapOf(() => 0.7))
            const axis = longAxis(portBytes(run.outs, "out-image"), 0, 0, S, S)
            run.release()
            expect(axisDiff(axis.deg, 0)).toBeLessThan(tol)
        })

        test("no Angle wired: From Map and Along Map are Random, byte for byte; a map under Random changes nothing", async () => {
            const gpu = makeGpu()
            // Range 300, not 360: a wrongly centred spread then shows on any stamp.
            const params = { layout: "random", count: 24, seed: 21, rotationRange: 300, scaleMin: 0.6, scaleMax: 1.2 }
            const ref = await runNode(gpu, { ...params, rotationMode: "random" })
            const refBytes = ["out-image", "out-id", "out-random"].map(p => portBytes(ref.outs, p))
            const variants = [
                await runNode(gpu, { ...params, rotationMode: "map" }),
                await runNode(gpu, { ...params, rotationMode: "along" }),
                await runNode(gpu, { ...params, rotationMode: "random" }, mapOf(x => x / S)),
            ]
            // Liveness: the reference drew copies.
            expect(refBytes[0].some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
            for (const v of variants) {
                const b = ["out-image", "out-id", "out-random"].map(p => portBytes(v.outs, p))
                for (let k = 0; k < 3; k++) expect(same(b[k], refBytes[k])).toBe(true)
                v.release()
            }
            ref.release()
        })

        test("the map's reads wrap with Edges", async () => {
            const gpu = makeGpu()
            // A bar as wide as the canvas reaches half its width either side
            // of the centre (32): the Along reads land on rows 0 and 64. On a
            // top-to-bottom ramp, wrapped, row 64 is row 0: flat, the bar stays
            // across. Clamped, row 64 is row 63: the slope stands it upright.
            const ramp = mapOf((_x, y) => y / S)
            const wide = barStamp(S, BAR_H)
            const wrapped = await runNode(gpu, { ...ONE, rotationMode: "along", edges: "wrap" }, ramp, wide)
            const wImg = portBytes(wrapped.outs, "out-image")
            const tiles = portHandle(wrapped.outs, "out-image").tiles
            wrapped.release()
            const cut = await runNode(gpu, { ...ONE, rotationMode: "along", edges: "clamp" }, ramp, wide)
            const cImg = portBytes(cut.outs, "out-image")
            cut.release()
            expect(tiles).toBe(true)
            // Across: the bar reaches this column, a few rows tall.
            expect(rowsAt(wImg, S / 2 + 10)).toBeGreaterThan(0)
            expect(rowsAt(wImg, S / 2 + 10)).toBeLessThan(6)
            expect(rowsAt(cImg, S / 2)).toBeGreaterThan(S - 4)
        })
    })
}

pathSuite("CPU path", () => undefined, 7)

describeIf(isGPUAvailable(), "scatter angle - GPU", () => {
    pathSuite("GPU path", () => createGPUContext()!, 3)

    test("the script's angle option draws what the node draws", async () => {
        const gpu = createGPUContext()!
        const arena = new ScriptResourceArena(gpu)
        const api = buildScriptAPI({ gpu, defaultSize: { width: S, height: S }, arena }) as never as {
            generators: {
                noise: (kind: string, scale: number, o: Record<string, unknown>) => ScriptImage
                scatter: (stamp: ScriptImage, layout: string, o: Record<string, unknown>) => ScriptImageRecord
            }
        }
        const stamp = api.generators.noise("white", 5, { width: 12, height: 6 })
        const field = api.generators.noise("perlin", 4, { width: S, height: S })
        const opts = { count: 40, seed: 7, rotationRange: 30, rotationMode: "along", width: S, height: S }
        const rec = api.generators.scatter(stamp, "random", { ...opts, angle: field })
        const ctx = createMockContext({
            getInput: (port: string) => port === "in-image" ? createGPUImageInput(stamp.textureId, stamp.width, stamp.height)
                : port === "in-angle" ? createGPUImageInput(field.textureId, field.width, field.height) : null,
            outputSize: { width: S, height: S },
            gpu,
        })
        const outs = await scatterNode.execute({ ...scatterNode.getDefaultParams(), layout: "random", ...opts } as never, ctx)
        for (const [key, port] of [["image", "out-image"], ["id", "out-id"]] as const) {
            expect(same(readTexture(rec[key].textureId).data, portBytes(outs, port))).toBe(true)
        }
        // Liveness: the map turned something (Along differs from Random).
        const plain = api.generators.scatter(stamp, "random", { ...opts, rotationMode: "random" })
        expect(same(readTexture(plain.image.textureId).data, readTexture(rec.image.textureId).data)).toBe(false)
        for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
        arena.releaseAll()
    })

    test("the CPU path follows the GPU's angles (Along, Range spread)", async () => {
        const gpu = createGPUContext()!
        const map = mapOf((x, y) => 0.5 + 0.25 * Math.sin(x / 9) + 0.25 * Math.cos(y / 7))
        const params = { layout: "grid", gridX: 3, gridY: 3, positionJitter: 0, scaleMin: 1, scaleMax: 1, rotationRange: 20, opacityMin: 1, opacityMax: 1, seed: 5, rotationMode: "along", edges: "clamp" }
        const g = await runNode(gpu, params, map)
        const c = await runNode(undefined, params, map)
        const gi = portBytes(g.outs, "out-image"), ci = portBytes(c.outs, "out-image")
        g.release()
        const cell = S / 3
        for (let gy = 0; gy < 3; gy++) for (let gx = 0; gx < 3; gx++) {
            const box = [Math.floor(gx * cell), Math.floor(gy * cell), Math.floor((gx + 1) * cell), Math.floor((gy + 1) * cell)] as const
            const a = longAxis(gi, ...box), b = longAxis(ci, ...box)
            expect(axisDiff(a.deg, b.deg)).toBeLessThan(4)
        }
    })
})
