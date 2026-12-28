// Material slots (docs/design/3d-material-slots.md): how many a mesh holds,
// and which Mesh node input feeds each one.

/** The most material slots a mesh holds (MeshData.h kMaxSlots; the
 *  many-slots test holds them equal). */
export const MESH_MAX_SLOTS = 32

/** Slot i's Material input (section 2): in-material for slot 0,
 *  in-material-2 to in-material-32 after it. */
export function meshMaterialPort(slot: number): string {
    return slot === 0 ? "in-material" : `in-material-${slot + 1}`
}

/** A Mesh node's materialSlots param for its mesh's slot count: the new
 *  value (undefined for the one slot) when they differ, null when they
 *  agree. The node shows Material 2 and on from it. */
export function materialSlotsChange(params: { materialSlots?: number } | undefined, meshId: string | undefined): { value: number | undefined } | null {
    const slots = meshId !== undefined ? magerie.mesh?.info(meshId)?.slots.length ?? 1 : 1
    const shown = params?.materialSlots ?? 1
    if (slots === shown) return null
    return { value: slots > 1 ? Math.min(slots, MESH_MAX_SLOTS) : undefined }
}
