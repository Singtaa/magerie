// A mesh output's pictures by material slot: what each slot's surface shows
// (its Material's albedo) and the light it gives off (its Material's
// emissive). Slot 0's come from the material the mesh carries, the further
// slots' from their own lists; every reader takes them together from here.

import type { ImageHandle, NodeOutput } from "../pipeline"
import type { MeshPictures } from "./types"

/** The mesh's pictures by slot, slot 0's first. */
export function meshPictures(mesh: Extract<NodeOutput, { type: "mesh" }>): MeshPictures {
    return {
        albedos: [mesh.material?.albedo, ...Array.from(mesh.slotAlbedos ?? []).slice(1)],
        glows: [mesh.material?.emissive, ...Array.from(mesh.slotGlows ?? []).slice(1)],
    }
}

/** The handle's texture on the GPU, undefined for none. */
export function gpuTextureId(h: ImageHandle | undefined): string | undefined {
    return h && h.isGPU && h.textureId ? h.textureId : undefined
}

/** Each slot's texture id; [] when no slot has one. */
export function slotTextureIds(handles: ReadonlyArray<ImageHandle | undefined> | undefined): Array<string | undefined> {
    const ids = Array.from(handles ?? [], gpuTextureId)
    return ids.some(id => id) ? ids : []
}
