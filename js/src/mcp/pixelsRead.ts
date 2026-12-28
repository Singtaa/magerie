// pixels(node): a node's picture as straight RGBA8 for a script (design v2
// section 2), read natively by magerie.gpu.readStraightRGBA8,
// which borrows the texture it is given: an image output as the node holds it,
// a renderer2d recipe rendered at its clock, or a Mesh node drawn as picture()
// draws it. It is for reading and measuring (statistics, a check by numbers, a
// LUT lattice); image work belongs in nodes, which run on the GPU.

import type { MCPAppRefs, PixelsRead, PixelsRequest } from "./types"
import type { Renderable, Renderer2DMetadata } from "../pipeline"
import { drawMesh } from "./pictureMesh"
import type { MeshPictureTextures } from "./pictureMesh"
import { getNodeRegistry } from "../nodes"

/** The widest read, either side. */
export const PIXELS_MAX_SIDE = 4096
/** A Mesh node's square, when no size is given: picture()'s default. */
const MESH_DEFAULT_SIZE = 1024
const MESH_ONLY = ["view", "wire", "checker", "oversample", "clip"] as const

const refused = (error: string): PixelsRead => ({ ok: false, error })

/** A node pictured as a mesh: a Mesh node, or one that builds its mesh from
 *  params (a Creature part such as the Torso). */
export function picturedAsMesh(type: string | undefined): boolean {
    return type === "mesh" || (type !== undefined && getNodeRegistry().get(type)?.ports.outputs[0]?.type === "mesh")
}

/** `name` is how the answer names the node ("Sunset", or its id and type);
 *  `mesh` is set for a Mesh node, with the pictures its material slots carry. */
export function readNodePixels(
    pipeline: MCPAppRefs["pipeline"],
    nodeId: string,
    name: string,
    request: PixelsRequest,
    mesh: MeshPictureTextures | null,
): PixelsRead {
    const size = request.size
    if (size !== undefined && (!Number.isInteger(size) || size < 1 || size > PIXELS_MAX_SIDE)) {
        return refused(`size is a whole number of pixels, 1 to ${PIXELS_MAX_SIDE}.`)
    }
    if (mesh) {
        const side = size ?? MESH_DEFAULT_SIZE
        const full = roomFor(side, side, request, name)
        if (full) return full
        const drawn = drawMesh(nodeId, side, request.view, mesh, {
            wire: request.wire === true, checker: request.checker === true,
            ...(request.oversample !== undefined ? { oversample: request.oversample } : {}),
            ...(request.clip !== undefined ? { clip: request.clip, time: request.time ?? 0 } : {}),
        })
        if (!drawn.ok) return drawn
        try {
            return read(drawn.textureId)
        } finally {
            magerie.gpu?.releaseTexture(drawn.textureId)
        }
    }
    for (const key of MESH_ONLY) {
        if (request[key] !== undefined) return refused(`${key} is for a Mesh node; ${name} is not one.`)
    }
    const raw = pipeline.getNodeOutput(nodeId, request.portId) as Record<string, unknown> | null
    if (!raw) return refused(`${name} has no output to read: the board ran it and it made none.`)
    if (raw.type === "error") return refused(`${name} failed: ${String(raw.message ?? "it gave no reason")}`)
    if (raw.type === "image") {
        const handle = raw.handle as { textureId?: string; width?: number; height?: number } | undefined
        if (!handle?.textureId || !handle.width || !handle.height) return refused(`${name}'s picture is not on the GPU, so it has no pixels to read.`)
        return sized(handle.textureId, handle.width, handle.height, request, name)
    }
    if (raw.type === "renderer2d" && pipeline.renderRecipe) {
        const rendered = pipeline.renderRecipe(raw.renderable as Renderable, raw.metadata as Renderer2DMetadata | undefined, request.time ?? 0)
        if (!rendered) return refused(`${name}'s drawing could not be rendered.`)
        try {
            return sized(rendered.textureId, rendered.width, rendered.height, request, name)
        } finally {
            pipeline.releaseTexture?.(rendered.textureId)
        }
    }
    return refused(`${name}'s output is ${String(raw.type)}, which has no pixels: pixels reads an image, a drawing or a Mesh node.`)
}

/** The texture read at `size` on its longest side, never scaled up. */
function sized(textureId: string, width: number, height: number, request: PixelsRequest, name: string): PixelsRead {
    const scale = request.size === undefined ? 1 : Math.min(1, request.size / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    if (Math.max(w, h) > PIXELS_MAX_SIDE) {
        return refused(`${name} is ${width}x${height}; pixels reads up to ${PIXELS_MAX_SIDE} a side: give size: ${PIXELS_MAX_SIDE}.`)
    }
    const full = roomFor(w, h, request, name)
    if (full) return full
    return read(textureId, w === width && h === height ? undefined : { width: w, height: h })
}

/** A refusal when w x h pixels pass the run's room, naming the size that fits. */
function roomFor(w: number, h: number, request: PixelsRequest, name: string): PixelsRead | null {
    const room = request.maxBytes
    if (room === undefined || w * h * 4 <= room) return null
    // The longest side that fits once the other side is rounded as sized() rounds it.
    const long = Math.max(w, h), short = Math.min(w, h)
    let fits = Math.max(1, Math.floor(long * Math.sqrt(room / (w * h * 4))))
    while (fits > 1 && fits * Math.max(1, Math.round(short * fits / long)) * 4 > room) fits--
    const amount = (n: number) => n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.ceil(n / 1024)} KB`
    return refused(`${name} read at ${w}x${h} is ${amount(w * h * 4)} of pixels, past the ${amount(room)} this run may take at once: give size: ${fits}.`)
}

function read(textureId: string, size?: { width: number; height: number }): PixelsRead {
    const gpu = magerie.gpu
    if (!gpu) return refused("Reading pixels needs the GPU.")
    const r = gpu.readStraightRGBA8(textureId, size)
    if ("error" in r) return refused(r.error)
    return { ok: true, width: r.width, height: r.height, format: "rgba8", colorSpace: r.colorSpace, data: r.data }
}
