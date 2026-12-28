// A Mesh node's mesh written as a .glb file: what both the node's Export glb
// menu row and the MCP export_mesh tool do. Metres, +Y up, a material a slot
// (MeshGltf.h), each slot's picture as its PNG when the mesh has UVs.

import { meshForNode } from "./meshDirectory"
import type { MeshGlbOptions, MeshGlbResult } from "./types"

export function writeMeshGlb(nodeId: string, filePath: string, options: MeshGlbOptions = {}): MeshGlbResult {
    const mesh = magerie.mesh
    const id = mesh ? meshForNode(nodeId) : null
    if (!mesh || id === null) return { ok: false, error: mesh?.lastError() || "The mesh engine is unavailable." }
    const png = options.albedoTextureId ? magerie.gpu?.encodeTextureToBytes(options.albedoTextureId, "png") : undefined
    const name = options.name && options.name.length > 0 ? options.name : "Mesh"
    // Each further material slot's picture as its PNG.
    const slotPngs = (options.slotTextureIds ?? []).map((t, slot) => {
        if (slot === 0 || !t) return null
        const bytes = magerie.gpu?.encodeTextureToBytes(t, "png")
        return bytes && bytes.length > 0 ? bytes : null
    })
    const glb = mesh.toGlb(id, name, png && png.length > 0 ? png : undefined, options.thin, options.attributes, slotPngs)
    if (!glb) return { ok: false, error: `Nothing to export: ${mesh.lastError() || "the mesh could not be written"}.` }
    const written = magerie.fs.writeFileBuffer(filePath, glb.bytes)
    if (!written.ok) return { ok: false, error: `Could not write ${filePath}: ${written.error.message}` }
    return {
        ok: true, filePath, bytes: glb.bytes.byteLength, vertices: glb.vertices, triangles: glb.triangles, textured: glb.textured,
        joints: glb.joints, clips: glb.clips, keys: glb.keys, unweighted: glb.unweighted,
    }
}
