// Stage queued library bytes for the document, for the Omni add and the Board
// drop of a library asset (useGraphFileDrop) and a User Library brush filling
// an Action Bar slot (useActionBarSession). Each transfer reads from
// `registry` unless it names a `sourceLibId` (a clone whose interior points
// into another User Library file), so the document never keeps a `userLib:`
// ref: saved `.mage` docs depend only on themselves and MAL. The bytes wait in
// the handle's staging like a render's or a drop's (#1081): the handle reads
// them at once, and the next save moves in the ones its graph or Action Bar
// still references.

import type { AssetTransfer } from "../cloning"
import type { AssetType } from "../document"
import type { LibraryRegistry } from "../library"
import { getUserLibrarySingletonByLibId } from "../user-library"

/** The one DocumentHandle method this needs. */
export interface AssetStager {
    stageAsset(id: string, type: AssetType, data: ArrayBuffer): boolean
}

/** Stage every transfer whose source bytes resolve. Returns how many were staged. */
export function copyAssetTransfers(
    handle: AssetStager,
    transfers: readonly AssetTransfer[],
    registry: LibraryRegistry,
): number {
    let written = 0
    for (const t of transfers) {
        const sourceReg = t.sourceLibId
            ? getUserLibrarySingletonByLibId(t.sourceLibId)
            : registry
        if (!sourceReg) continue
        const data = sourceReg.readBlob(t.sourceAssetId)
        if (!data) continue
        if (handle.stageAsset(t.destAssetId, t.type, data)) written++
    }
    return written
}
