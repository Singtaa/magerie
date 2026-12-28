// The pictures the UV Editor can show, one entry each with the material slots
// that draw with it (docs/design/3d-material-slots.md section 6). Slots share
// a picture when the board gives them the same texture: one Image wired to
// several Materials, as a glb import makes for materials that share a picture
// (node-graph/glbImport.ts). A mesh with one picture, or none, is one entry
// with every slot. With more, the slots with none are one entry, over the
// checker.

import type { MeshInfo } from "../magerie"

export interface UVPicture {
    /** The chip's and the list's words for it; "" when it is the only entry. */
    name: string
    /** The slots shown over it, the first one that draws with it; never empty. */
    slots: number[]
    /** Undefined: no picture, the checker. */
    texture: string | undefined
}

/** The slots a face draws with, lowest first. */
function usedSlots(info: MeshInfo | null): number[] {
    const used = new Set((info?.parts ?? []).filter(p => p.faces > 0).map(p => p.slot))
    return used.size > 0 ? [...used].sort((a, b) => a - b) : [0]
}

/** Every picture a face lies on, in the slots' order, then the slots with
 *  none. With fewer than two pictures there is nothing to choose: one entry,
 *  the whole layout. `nameOf`: a slot's picture's name on the board. */
export function uvPictures(info: MeshInfo | null, albedo: string | undefined, slotAlbedos: Array<string | undefined>, nameOf: (slot: number) => string | undefined): UVPicture[] {
    const byTexture = new Map<string | undefined, number[]>()
    for (const slot of usedSlots(info)) {
        const texture = (slot === 0 ? albedo : slotAlbedos[slot]) || undefined
        const slots = byTexture.get(texture)
        if (slots) slots.push(slot)
        else byTexture.set(texture, [slot])
    }
    const plain = byTexture.get(undefined)
    byTexture.delete(undefined)
    const entries = [...byTexture.entries(), ...(plain ? [[undefined, plain] as const] : [])]
    if (byTexture.size < 2) return [{ name: "", slots: entries.flatMap(([, slots]) => slots), texture: entries[0][0] }]
    return entries.map(([texture, slots], i) => ({
        name: slots.length === 1 ? info?.slots[slots[0]]?.name ?? "Material" : texture ? nameOf(slots[0]) || `Picture ${i + 1}` : "No Picture",
        slots, texture,
    }))
}

/** The entry a slot draws with; null for no slot, or one no face uses now. */
export function pictureOf(pictures: UVPicture[], slot: number | null): UVPicture | null {
    return pictures.find(p => slot !== null && p.slots.includes(slot)) ?? null
}

/** The slots the selected faces draw with, lowest first. */
export function selectedSlots(info: MeshInfo | null): number[] {
    return [...new Set((info?.parts ?? []).filter(p => p.selected > 0).map(p => p.slot))].sort((a, b) => a - b)
}
