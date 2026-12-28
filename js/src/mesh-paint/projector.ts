// The projector of a stroke on the model (canvas's StrokeProjector): made at
// pen-down for the view's camera, it lays every texel's place on the screen
// canvas once (PAINT_MAP_KERNEL, and again mirrored with Symmetry on), then
// carries each frame's screen stroke onto the picture (PAINT_PROJECT_KERNEL).
// No readback on the stroke path: the tile boxes are read once, at pen-down,
// a few kilobytes.

import { ShaderOutputFormat } from "../nodes"
import type { StrokeProjector } from "../canvas"
import { PAINT_MAP_KERNEL, PAINT_PROJECT_KERNEL, PAINT_SURFACE_KERNEL, PAINT_TILE, PAINT_TILES_KERNEL } from "./kernels"
import type { ModelProjectorSpec } from "./types"

/** Texels past an island's edge that still take its paint: the seam's
 *  margin, so a bilinear or Pixels view never shows a crack. */
const BLEED_TEXELS = 3

interface Surface {
    key: string
    data: string
    place: string
    normal: string
    rayNodes: number
    rayTriangles: number
    span: number
}

/** One mesh's surface at one picture size, kept between strokes. */
let cached: Surface | null = null

function releaseSurface(s: Surface): void {
    const gpu = magerie.gpu
    if (!gpu) return
    gpu.releaseTexture(s.data)
    gpu.releaseTexture(s.place)
    gpu.releaseTexture(s.normal)
}

/** Lets go of the kept surface (a test's tidy-up; a document close). */
export function releaseMeshPaintCache(): void {
    if (cached) releaseSurface(cached)
    cached = null
}

function run(source: string, input: string, w: number, h: number, extra: string[], uniforms: number[], format: number): string {
    const r = magerie.gpu!.compileAndRunShader(source, input, w, h, 0, 0, 0, 0, extra, uniforms, format)
    if (!r || !r.textureId) throw new Error(r?.error || "the paint kernel failed")
    return r.textureId
}

function surfaceOf(meshId: string, w: number, h: number, body: ModelProjectorSpec["body"], parts: readonly number[] | null): Surface {
    const info = magerie.mesh?.info(meshId)
    if (!info) throw new Error(magerie.mesh?.lastError() || "no mesh")
    // A posed body is its own surface: same UVs, other places.
    const pose = body?.pose ?? 0
    // One slot's picture is its own surface too: every slot's UVs fill its
    // own 0..1, so another slot's faces overlap it in the layout.
    const key = `${meshId}:${info.contentRevision}:${pose}:${w}x${h}:${parts ? parts.join(",") : "all"}`
    if (cached?.key === key) return cached
    releaseMeshPaintCache()
    const snap = pose !== 0 ? body!.snapshot() : magerie.mesh!.snapshot(meshId)
    if (!snap) throw new Error(magerie.mesh!.lastError() || "no mesh")
    const data = parts ? magerie.mesh!.bakeData(snap, parts) : magerie.mesh!.bakeData(snap)
    magerie.mesh!.releaseSnapshot(snap)
    if (!data) throw new Error(magerie.mesh!.lastError() || "the mesh has no UVs")
    try {
        const span = Math.hypot(data.hi[0] - data.lo[0], data.hi[1] - data.lo[1], data.hi[2] - data.lo[2]) || 1
        const bleed = BLEED_TEXELS / Math.max(w, h)
        const uniforms = (which: number) => [data.uvNodes, data.rayNodes, data.rayTriangles, which, bleed * bleed, 0, 0, data.islands]
        const place = run(PAINT_SURFACE_KERNEL.forPlatform(), data.textureId, w, h, [], uniforms(0), ShaderOutputFormat.RGBA32F)
        const normal = run(PAINT_SURFACE_KERNEL.forPlatform(), data.textureId, w, h, [], uniforms(1), ShaderOutputFormat.RGBA16F)
        cached = { key, data: data.textureId, place, normal, rayNodes: data.rayNodes, rayTriangles: data.rayTriangles, span }
        return cached
    } catch (e) {
        magerie.gpu?.releaseTexture(data.textureId)
        throw e
    }
}

/** The parts' bits, 24 to a float, 8 floats. */
function partBits(parts: readonly number[]): number[] {
    const bits = new Array<number>(8).fill(0)
    for (const p of parts) {
        if (p < 0 || p >= 192) continue
        const slot = Math.floor(p / 24)
        const bit = 2 ** (p - slot * 24)
        if (Math.floor(bits[slot] / bit) % 2 === 0) bits[slot] += bit
    }
    return bits
}

const AXES = { none: -1, x: 0, y: 1, z: 2 } as const

/** The projector for a stroke on `spec.meshId` seen by `spec.camera`, or
 *  why not. */
export function createModelProjector(spec: ModelProjectorSpec): StrokeProjector | { error: string } {
    if (!magerie.gpu) return { error: "Painting on the model needs the GPU." }
    const { camera, pictureWidth: pw, pictureHeight: ph } = spec
    const k = spec.pixelsPerPoint
    const screenWidth = Math.max(1, Math.round(camera.width * k))
    const screenHeight = Math.max(1, Math.round(camera.height * k))
    const maps: string[] = []
    let surface: Surface
    try {
        surface = surfaceOf(spec.meshId, pw, ph, spec.body, spec.parts)
    } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) }
    }
    const tiles: Array<Float32Array> = []
    const tilesW = Math.ceil(pw / PAINT_TILE), tilesH = Math.ceil(ph / PAINT_TILE)
    const mapFor = (axis: number): string => {
        const c = camera
        const uniforms = [
            c.eye[0], c.eye[1], c.eye[2], c.ortho ? 1 : 0,
            c.forward[0], c.forward[1], c.forward[2], c.tanHalfY,
            c.right[0], c.right[1], c.right[2], c.width / Math.max(1e-6, c.height),
            c.up[0], c.up[1], c.up[2], c.distance,
            c.width, c.height, k, axis,
            surface.rayNodes, surface.rayTriangles, surface.span * 1e-4, spec.grazingFade ? 1 : 0,
            spec.parts ? 0 : 1, surface.span * 4, 0, 0,
            ...partBits(spec.parts ?? []),
        ]
        const map = run(PAINT_MAP_KERNEL.forPlatform(), surface.data, pw, ph, [surface.place, surface.normal], uniforms, ShaderOutputFormat.RGBA32F)
        maps.push(map)
        const boxes = run(PAINT_TILES_KERNEL.forPlatform(), map, tilesW, tilesH, [], [], ShaderOutputFormat.RGBA32F)
        const read = magerie.gpu!.readbackTextureFloat(boxes)
        magerie.gpu!.releaseTexture(boxes)
        if (!read) throw new Error("the paint tiles could not be read")
        tiles.push(read.data)
        return map
    }
    let main: string, mirror: string | null = null
    try {
        main = mapFor(-1)
        if (spec.mirror !== "none") mirror = mapFor(AXES[spec.mirror])
    } catch (e) {
        for (const m of maps) magerie.gpu.releaseTexture(m)
        return { error: e instanceof Error ? e.message : String(e) }
    }
    let released = false
    return {
        screenWidth,
        screenHeight,
        project(screenStroke, box) {
            if (released) return null
            const rects: number[] = []
            // A tile is refreshed when any of its texels lands in the box
            // (a pixel's margin for the bilinear read).
            for (let t = 0; t < tilesW * tilesH; t++) {
                let hit = false
                for (const boxes of tiles) {
                    const x0 = boxes[t * 4], y0 = boxes[t * 4 + 1], x1 = boxes[t * 4 + 2], y1 = boxes[t * 4 + 3]
                    if (x1 + 1 >= box[0] && x0 - 1 <= box[2] && y1 + 1 >= box[1] && y0 - 1 <= box[3]) { hit = true; break }
                }
                if (!hit) continue
                const tx = (t % tilesW) * PAINT_TILE, ty = Math.floor(t / tilesW) * PAINT_TILE
                rects.push(tx, ty, Math.min(pw, tx + PAINT_TILE), Math.min(ph, ty + PAINT_TILE))
            }
            const r = magerie.gpu!.compileAndRunShader(PAINT_PROJECT_KERNEL.forPlatform(), screenStroke, pw, ph, 0, 0, 0, 0,
                [main, mirror ?? main], [screenWidth, screenHeight, spec.pixel ? 1 : 0, mirror ? 1 : 0], ShaderOutputFormat.RGBA16F)
            if (!r || !r.textureId) return null
            return { textureId: r.textureId, rects }
        },
        release() {
            if (released) return
            released = true
            for (const m of maps) magerie.gpu?.releaseTexture(m)
        },
    }
}
