// A Mesh node's bake maps as numbers, for a script that paints by rule
// (docs/design/3d-character-gap.md section 19): the Bake node's own kernels
// (nodes/3d/bake) run on the node's mesh as it is now, and each map asked
// for is read back as floats, 4 a texel, row 0 the top of the picture
// (v = 1). A read: nothing on the board changes, and every texture and the
// snapshot are freed before it answers.

import { createGPUContext } from "../pipeline"
import { runBakeGPU } from "../nodes"
import { meshForNode } from "../mesh"
import { base64Encode } from "../document"

const BAKE_MAPS = ["position", "normal", "occlusion", "island", "part"] as const
type BakeMapName = typeof BAKE_MAPS[number]

/** The widest a map is read back: 4 floats a texel cross to the script. */
const BAKE_READ_MAX = 1024
const BAKE_READ_DEFAULT = 256

export interface BakeMapsRequest {
    maps?: string[]
    size?: number
    bleed?: number
    samples?: number
    distance?: number
}

export type BakeMapsAnswer =
    | { size: number; triangles: number; islands: number; maps: Record<string, string> }
    | { error: string }

/** As a script reads them, not as the node stores them: Normal is the unit
 *  normal itself (the node's picture holds 0.5 + 0.5 n), and Part is the
 *  part's number in the first channel (the picture holds two bytes). */
function decode(name: BakeMapName, data: Float32Array): Float32Array {
    if (name === "normal") {
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] === 0) continue
            data[i] = data[i] * 2 - 1
            data[i + 1] = data[i + 1] * 2 - 1
            data[i + 2] = data[i + 2] * 2 - 1
        }
    } else if (name === "part") {
        for (let i = 0; i < data.length; i += 4) {
            data[i] = Math.round(data[i] * 255) + 256 * Math.round(data[i + 1] * 255)
            data[i + 1] = 0
        }
    }
    return data
}

/** The maps of the node's mesh, each a base64 of little-endian float32s. */
export function bakeMeshMaps(nodeId: string, request: BakeMapsRequest): BakeMapsAnswer {
    const asked = request.maps && request.maps.length > 0 ? request.maps : ["position", "normal"]
    const unknown = asked.find(name => !(BAKE_MAPS as readonly string[]).includes(name))
    if (unknown !== undefined) return { error: `bake: no map named "${unknown}". Maps: ${BAKE_MAPS.join(", ")}.` }
    const size = request.size ?? BAKE_READ_DEFAULT
    if (!Number.isInteger(size) || size < 16 || size > BAKE_READ_MAX) return { error: `bake: size is a whole number of pixels, 16 to ${BAKE_READ_MAX}.` }
    for (const key of ["bleed", "samples", "distance"] as const) {
        const v = request[key]
        if (v !== undefined && !(Number.isFinite(v) && v >= 0)) return { error: `bake: ${key} is a number, 0 or more.` }
    }
    const mesh = magerie.mesh
    const gpu = createGPUContext()
    const id = mesh ? meshForNode(nodeId) : null
    if (!mesh || !magerie.gpu || !gpu || id === null) return { error: mesh?.lastError() || "bake is unavailable here: it needs the mesh engine and the GPU." }
    const snapshot = mesh.snapshot(id)
    if (!snapshot) return { error: mesh.lastError() || "The mesh could not be read." }
    try {
        // A map nobody asked for costs a kernel run; occlusion is the dear
        // one, so with none asked it casts a single ray.
        const samples = asked.includes("occlusion") ? request.samples : 1
        const baked = runBakeGPU(gpu, snapshot, {
            size: String(size) as never,
            ...(request.bleed !== undefined ? { bleed: request.bleed } : {}),
            ...(samples !== undefined ? { samples } : {}),
            ...(request.distance !== undefined ? { distance: request.distance } : {}),
        })
        if ("error" in baked) return { error: `bake: ${baked.error}` }
        try {
            const maps: Record<string, string> = {}
            for (const name of asked as BakeMapName[]) {
                const read = magerie.gpu.readbackTextureFloat(baked[name])
                if (!read) return { error: `bake: the ${name} map could not be read back.` }
                const data = decode(name, read.data)
                maps[name] = base64Encode(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
            }
            return { size: baked.size, triangles: baked.triangles, islands: baked.islands, maps }
        } finally {
            for (const name of BAKE_MAPS) magerie.gpu.releaseTexture(baked[name])
            // The High maps the tool does not offer are made all the same.
            magerie.gpu.releaseTexture(baked.curvature)
            magerie.gpu.releaseTexture(baked.height)
        }
    } finally {
        mesh.releaseSnapshot(snapshot)
    }
}

/** The widest a picture made from pixels is. */
export const PICTURE_PIXELS_MAX = 4096

/** Straight RGBA bytes, 4 a pixel, row 0 the top, as a PNG file's bytes. */
export function pngFromRGBA(width: number, height: number, rgba: Uint8Array): { bytes: Uint8Array } | { error: string } {
    const whole = (n: number) => Number.isInteger(n) && n >= 1 && n <= PICTURE_PIXELS_MAX
    if (!whole(width) || !whole(height)) return { error: `A picture is 1 to ${PICTURE_PIXELS_MAX} pixels a side.` }
    if (rgba.length !== width * height * 4) return { error: `rgba holds ${rgba.length} bytes; a ${width} by ${height} picture is ${width * height * 4} (4 a pixel).` }
    // Encoded as given, never premultiplied: a colour under alpha 1 is kept.
    const imaging = magerie.imaging
    if (!imaging) return { error: "A picture from pixels is unavailable in this build." }
    const png = imaging.encodeStraightRGBA8(rgba, width, height, "png")
    return "error" in png ? png : { bytes: new Uint8Array(png.bytes) }
}
