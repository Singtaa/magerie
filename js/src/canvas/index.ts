// Canvas module — JS-side handle layer for the native canvas model.
// See README.md. Native runtime shipped (#137 + #147): state lives in
// `src/core/canvas/`; painting flows through NativeStrokeSession.

export type { PendingTimelapseSource, DocumentFrame, LandedFrame, FlipbookFrameLoadState } from "./types"
export {
    NativeStrokeSession,
    createNativeStrokeSession,
    getDabBatchDebugCount,
} from "./nativePainting"
export {
    brushSettingsToCanvasStrokeOpts,
    resolveShapeTextureForNative,
    resolveGrainTextureForNative,
    brushTextureRecoveries,
    subscribeBrushTextureRecoveries,
} from "./brushSettingsToCanvasOpts"
export { createTextureLRU } from "./textureLRU"
export type { TextureLRU, TextureLRUOptions, StrokeProjector } from "./types"
export { ProjectedStrokeSession } from "./projectedStroke"
export {
    registerPaintSession,
    unregisterPaintSession,
    getPaintSession,
    armTimelapseRecording,
    offerTimelapseSources,
    hasPendingTimelapse,
    isTimelapseResuming,
    anyTimelapseResumeRunning,
    settleTimelapseResume,
    getPendingTimelapse,
    setPendingTimelapseSource,
    getPendingTimelapseSource,
    pendingTimelapseSources,
    pendingTimelapseByteSize,
    getPendingTimelapseInfo,
    isPendingTimelapseInfoLoading,
    subscribePendingTimelapseInfo,
    timelapseDocumentEpoch,
    discardPendingTimelapse,
    hasDiscardedTimelapse,
    clearPendingTimelapses,
} from "./paintSessionRegistry"
export {
    getPaintEntry,
    liveCanvasOf,
    acquirePaintEntry,
    parkPaintEntry,
    retirePaintEntries,
    markPaintEntryReturned,
    releasePaintEntry,
    releaseUnmountedPaintEntries,
    setPaintEvictionPolicy,
    getFlipbookEntry,
    releaseFlipbookEntry,
} from "./paintSessionDirectory"
export type {
    PaintSessionEntry, PaintEntry, PaintState, PaintEvictionPolicy,
    FlipbookFrameSession, FlipbookNodeSessions, FlipbookEntry, FlipbookState,
} from "./types"
export {
    ensureFlipbookSessions,
    getFlipbookSessions,
    releaseAllFlipbookSessions,
    ensureFlipbookFrame,
    getFlipbookFrame,
    parkFlipbookFrame,
    copyFlipbookFramePixels,
    copyFlipbookFrames,
    activateFlipbookFrame,
    getActiveFlipbookFrame,
    bumpFlipbookRevision,
    notifyFlipbookFrameReady,
    isFlipbookContentPristine,
    setFlipbookFrameActivator,
    requestFlipbookFrameActivation,
} from "./flipbookSessions"
export {
    setPendingFlipbookFrameBytes,
    peekPendingFlipbookFrameBytes,
    hasPendingFlipbookFrameBytes,
    takePendingFlipbookFrameBytes,
    dropPendingFlipbookFrameBytes,
    clearPendingFlipbookFrames,
    setFlipbookFrameReader,
    frameBytesWrittenToDocument,
    parkFlipbookFrameInDocument,
    frameBytesInMemory,
    writeFramePixels,
} from "./flipbookFrameBytes"
export {
    flipbookFrameLoadState,
    startFlipbookFrameLoad,
    takeLandedFlipbookFrame,
    cancelFlipbookFrameLoad,
    pendingFlipbookFrameLoads,
    setFlipbookFrameLoadSettler,
    settleFlipbookFrameLoads,
} from "./flipbookFrameLoads"
export { parseFlipbookAssetId, flipbookAssetId } from "../image-array"
export type { FlipbookAssetIdParts } from "../image-array"
