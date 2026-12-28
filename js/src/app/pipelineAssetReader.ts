// The pipeline's asset reader: only the open document's embedded assets, by
// their `assets/<id>` ref. Any other string (a path, a MAL ref, a bare id)
// reads nothing here, so an executor asks by the ref (#1327: the Flipbook
// frame fallback asked by bare id and read nothing in the app, while every
// test that passed the handle's own reader read it). App and the tests that
// stand for it use this one function.

import { isEmbeddedAssetRef } from "../graph-model"
import type { DocumentHandle } from "../document"

export function readPipelineAsset(handle: Pick<DocumentHandle, "readAsset"> | null | undefined, ref: string): ArrayBuffer | null {
    if (!isEmbeddedAssetRef(ref)) return null
    return handle?.readAsset(ref) ?? null
}
