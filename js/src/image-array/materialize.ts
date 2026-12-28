// Image Array — frame materialization.
//
// Consumers resolve descriptor entries to GPU textures ONE FRAME AT A TIME
// inside their executor, composite/process, and release before moving on —
// never hold every frame of an array live at once (that is the memory cliff
// the descriptor design exists to avoid).
//
// Resolution order per entry:
//   1. Live paint canvas (canvas session store) — always freshest; the
//      returned texture is BORROWED (owned by the canvas, never release it).
//   2. `assetRef` document asset — decode via readAsset + loadImageFromBytes;
//      the returned texture is OWNED by the caller (release when done).
//   3. The canvas source's persisted frame asset (derived id) — same
//      ownership as 2. Covers executing before doc-load hydration created
//      the live sessions. Asked for as an embedded ref (`assets/<id>`): the
//      pipeline's reader reads only those (app/App.tsx), and a bare id read
//      nothing there, so a pass during a reopen's frame reads left cells
//      empty (#1327). A cached consumer that read it runs again when the
//      frame lands (app/flipbookFramesLanded.ts).
//
// Always release through `releaseMaterializedFrame` so borrowed textures
// are never double-released.

import { getFlipbookFrameSource } from "./frameSource"
import { flipbookAssetId } from "./flipbookAssets"
import { assetRefFor } from "../graph-model"
import type { ImageArrayFrame, MaterializeContext, MaterializeGPU, MaterializedFrame } from "./types"

/** Resolve one image-array entry to a texture, or null when no source
 *  resolves (missing session AND missing/undecodable asset). */
export function materializeImageArrayFrame(
    frame: ImageArrayFrame,
    ctx: MaterializeContext,
): MaterializedFrame | null {
    // 1. Live canvas session (borrowed).
    if (frame.canvas) {
        const textureId = getFlipbookFrameSource()?.frameTextureId(frame.canvas.nodeId, frame.canvas.frameId)
        if (textureId && ctx.gpu.hasTexture(textureId)) {
            const size = ctx.gpu.getTextureSize(textureId)
            if (size) return { textureId, width: size.width, height: size.height, owned: false }
        }
    }

    // 2./3. Asset decode (owned). Explicit ref first, then the canvas
    // source's persisted frame asset.
    const refs: string[] = []
    if (frame.assetRef) refs.push(frame.assetRef)
    if (frame.canvas) refs.push(assetRefFor(flipbookAssetId(frame.canvas.nodeId, frame.canvas.frameId)))
    for (const ref of refs) {
        const bytes = ctx.readAsset(ref)
        if (!bytes) continue
        const loaded = ctx.gpu.loadImageFromBytes(bytes)
        if (loaded) return { textureId: loaded.textureId, width: loaded.width, height: loaded.height, owned: true }
    }
    return null
}

/** Release a materialized frame. No-op for borrowed live-canvas textures. */
export function releaseMaterializedFrame(frame: MaterializedFrame, gpu: Pick<MaterializeGPU, "releaseTexture">): void {
    if (frame.owned) gpu.releaseTexture(frame.textureId)
}
