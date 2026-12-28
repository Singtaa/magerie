// Image Array — shape file.
//
// An `imageArray` port value is a PURE-JSON descriptor of an ordered image
// sequence — the `video` port model applied to discrete stills. It never
// carries pixels, textures, or native handles: entries point at where the
// pixels live (a live paint-canvas frame, a document asset) and consumers
// materialize one frame at a time via `materialize.ts`. This keeps the
// descriptor cheap on the native wire (one JSON string), hashable by the
// pipeline cache, and serializable through undo/`.mage` for free — and it
// keeps N full-resolution frames from ever sitting on a connection at once.

/** A frame backed by a live paint canvas (a Flipbook frame's native
 *  session). Resolved through the canvas session store at materialization
 *  time; the same ids also name the frame's persisted document asset
 *  (`flipbook-<nodeId>-<frameId>.png`), which is the fallback when no live
 *  session exists (e.g. executing before doc-load hydration). */
export interface ImageArrayCanvasSource {
    nodeId: string
    frameId: string
}

/** One entry of an image array. Exactly one source should be set; when both
 *  are present the live canvas wins (it is always at least as fresh as the
 *  asset, which only updates on save). */
export interface ImageArrayFrame {
    /** Live paint-canvas source (Flipbook frames). */
    canvas?: ImageArrayCanvasSource
    /** Document-asset source (`assets/<id>` or a bare asset id). */
    assetRef?: string
    /** Optional playback hold carried from the producer (>= 2 when set).
     *  Timing metadata for consumers that reassemble animation; pure image
     *  consumers ignore it. */
    hold?: number
}

/** Pure-JSON image sequence descriptor. */
export interface ImageArrayDesc {
    /** Bump on breaking shape changes; absent = 1. */
    schemaVersion?: number
    /** Frame pixel dimensions, uniform across the array. */
    width: number
    height: number
    /** Producer content revision: changes whenever any frame's pixels or the
     *  frame list change. Makes the descriptor JSON differ across content
     *  changes so downstream caches re-key even when the frame list is
     *  structurally identical. */
    revision: number
    /** Ordered entries (index 0 first). */
    frames: ImageArrayFrame[]
}

/** Live Flipbook frames, as the execution tier reads them. canvas/ owns the
 *  paint sessions and installs this at module load (#926 A3). */
export interface FlipbookFrameSource {
    /** The node's in-memory content revision while it has live sessions. */
    contentRevision(nodeId: string): number | undefined
    /** The texture of the frame's live paint layer, if the frame has one. */
    frameTextureId(nodeId: string, frameId: string): string | undefined
    /** Called with a node id each time one of its frames gets its pixels
     *  (a reopened document's frames land after the board mounts). Returns
     *  the unsubscribe. Optional: a stand-in source has no loads. */
    subscribeFrameReady?(listener: (nodeId: string) => void): () => void
}

/** Parsed parts of a flipbook frame asset id. */
export interface FlipbookAssetIdParts {
    nodeId: string
    frameId: string
}

/** A resolved frame texture. `owned` tells the caller whether it must
 *  release the texture (asset decode) or must NOT (borrowed live canvas). */
export interface MaterializedFrame {
    textureId: string
    width: number
    height: number
    owned: boolean
}

/** The slice of GPUContext materialization needs — kept narrow so unit
 *  tests can mock it without a full GPU surface. */
export interface MaterializeGPU {
    hasTexture(textureId: string): boolean
    getTextureSize(textureId: string): { width: number; height: number } | null | undefined
    loadImageFromBytes(bytes: ArrayBuffer): { textureId: string; width: number; height: number } | null | undefined
    releaseTexture(textureId: string): void
}

export interface MaterializeContext {
    readAsset(assetRef: string): ArrayBuffer | null
    gpu: MaterializeGPU
}

/** The GPU slice a sheet needs on top of materialization. */
export interface SheetGPU extends MaterializeGPU {
    createBlankTexture(width: number, height: number, r: number, g: number, b: number, a: number): string
    blitTextureAffine(destId: string, srcId: string, dstX: number, dstY: number, dstW: number, dstH: number, scaleX: number, scaleY: number, rotation: number, blendMode: number, opacity: number): void
}

export interface ImageArraySheet {
    /** OWNED by the caller: release it when done. */
    textureId: string
    width: number
    height: number
    columns: number
    rows: number
    /** Frames drawn (at most SHEET_MAX_FRAMES). */
    shown: number
}
