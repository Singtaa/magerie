// Magerie Document Format
// Public exports for document handling

// Types
export type { SchemaVersion, DocumentMeta, DocumentNode, AnyDocumentNode, DocumentGraph, AssetType, AssetReference, AssetLocation, MagerieDocument, DocumentWorkspace, BoardView, SavedSubgraphLevel, SelectionGroup, ViewportState, ArchiveFailureStage, RuntimeDocument, ToolMode, ActiveTool, RecentDocument, NodeGroupSlot, ColorSlot, LassoSlot, BrushSlot, BrushSlotSnapshot, ActionBarSlot, ActionBarData, ActionBarView, CommandView, CommandNeeds, ReplayableCommand, CommandSlot, ToolSlot, BrushToolMode, DocumentLoadResult, DocumentError, DocumentResult, DocumentHandle, AssetCopyResult, DocumentUpload, CanvasAssetIdParts, AssetRefSite, AssetRefVisitor, AssetRefNode, AssetCarrySource, AssetCarryDestination, CarriedAssets, CarriedFile, SessionDocument, SessionState, CrashCheckResult, RecoveredArchive, SessionManagerOptions, BackupData, UseSessionOptions, TrackedDocument, UseSessionResult, BackupCallbackDeps, BakeBackupOptions, UseDocumentLifecycleOptions, UseDocumentLifecycleResult, SubgraphInternalGraph, MissingMediaEntry, MissingMediaReport, SceneAssetPart } from "./types"
export { BRUSH_TOOL_MODES, isBrushToolMode, picksColorOnAlt } from "./toolMode"
export { parseBoardView, parseSubgraphPath } from "./boardView"
export { nextBoardName, BOARD_NAME_PREFIX } from "./boardNames"

export {
    CURRENT_SCHEMA_VERSION,
    generateGuid,
    generateNodeId,
    generateConnectionId,
    generateAssetId,
} from "./types"

// Node Parameters
export type {
    NodeParamsMap,
    NodeType,
    NodeCategory,
    BlurParams,
    ColorAdjustParams,
    SharpenParams,
    TransformParams,
    NoiseParams,
    GradientParams,
    SolidColorParams,
    BlendParams,
    ImageParams,
    MaskParams,
    SDFShapeParams,
    MathParams,
    RemapParams,
    LevelsParams,
    SmoothParams,
    TimeParams,
    DropShadowParams,
    InvertParams,
    ThresholdParams,
    CropParams,
    ChannelSplitParams,
    ChannelMergeParams,
    ChannelShuffleParams,
    ColorSpaceDecomposeParams,
    ColorSpaceComposeParams,
    PremultiplyAlphaParams,
    ChannelMixParams,
    LuminanceParams,
    ChannelClampParams,
    ChannelMathParams,
    GradientMapParams,
    WarpParams,
    TileParams,
    HslAdjustParams,
    ColorPaletteParams,
    NormalMapParams,
    EdgeDetectParams,
    CurvatureParams,
    AmbientOcclusionParams,
    ExportParams,
    BrushNodeParams,
    BrushRenderingMode,
    TextNodeParams,
    ShaderInputEntry,
    Renderer2DParams,
    CurvesParams,
    ResizeParams,
    ColorBalanceParams,
    PosterizeParams,
    PixelateParams,
    MultiBlendParams,
    PatternParams,
    ScatterParams,
    SwitchParams,
    SubgraphParams,
    PortSlot,
    AssetSlot,
    NumberNodeParams,
    ColorNodeParams,
    BooleanNodeParams,
} from "./nodeParams"

// Preferred functions (read from registry - single source of truth)
export {
    getDefaultParams,
    getDisplayName,
    getCategory,
    PAINT_SCOPE_CAP,
} from "./nodeParams"

// Migrations
export {
    compareVersions,
    isVersionLessThan,
    migrateDocument,
    validateDocument,
} from "./migrations"

// I/O
export type { NodeRegistryReader } from "../nodes"

export {
    hasArchive,
    createNewDocument,
    createDocument,
    buildDocumentFile,
    openDocument,
    openDocumentForEdit,
    openDocumentReadOnly,
    copyAssetBlobs,
} from "./io"

// Documents on a share open through a local working copy
export {
    workingCopyWanted,
    isWorkingCopyHandle,
    shareName,
    openDocumentAt,
    prepareSaveTarget,
    copyBackToShare,
    closeWorkingCopy,
    closeDocumentHandle,
    whenWorkingCopySettled,
    uploadStatusWords,
    conflictPromptWords,
} from "./workingCopy"

export { scrubUserLibRefs } from "./scrubUserLibRefs"

// Image-node paint canvas persistence moved to app/paintPersistence.ts (#316).


// Canvas-asset id convention — single source of truth for the
// `canvas-<nodeId>(-layer-<layerId>)?.png` naming used by bake/restore/GC.
export { mapAssetRefStrings, mapNodeAssetRefs, collectEmbeddedAssetIds } from "./assetRefWalk"
export { carryNodeAssets, landCarriedAssets } from "./assetCarry"
export { parseCanvasAssetId, parseFlipbookAssetId, flipbookAssetId, parseTimelapseSegmentAssetId, sheetAssetId, parseSheetAssetId, meshAssetId, parseMeshAssetId, sceneAssetId, sceneSourceAssetId, scenePictureAssetId, parseSceneAssetId, effectAssetId, parseEffectAssetId } from "./assetReachability"
export type { FlipbookAssetIdParts } from "./assetReachability"

// Draft (untitled) document support — keeps DocumentHandle always-live
export {
    isDraftPath,
    documentRequiresTrustPrompt,
    createDraftDocument,
    openRecoveredArchive,
    backupInstanceFolder,
    deleteDraftIfDraftPath,
    purgeStaleDrafts,
} from "./draft"

// Session & Backup/Recovery


// Backup interactivity gate (#311/#488) — pure predicates + the production
// backup-callback factory (installed by useSession; also driven directly by
// the integration suite so the gate logic can't fork).
export {
    BACKUP_QUIET_MS,
    MAX_CONSECUTIVE_BACKUP_DEFERS,
    MAX_CONSECUTIVE_CHUNK_DEFERS,
    shouldDeferBackup,
    backupIsCurrent,
    createBackupCallback,
} from "./useSession"

export {
    generateSessionDocId,
    SessionManager,
} from "./session"

export { useSession } from "./useSession"
export { archiveFailures, openRecoveredSource } from "./archiveFallback"

export { useDocumentLifecycle } from "./useDocumentLifecycle"

// Document open/new/save orchestration + applyOpenedDocument moved to app/
// (#316): they value-import node-graph/pipeline, which layered document/
// above the UI. document/ stays the pure persistence layer.

// NodePackage — portable serialization for chat links, paste, subgraph save, cloud save
export type {
    NodePackage,
    PackagedNode,
    PackagedConnection,
    PackagedSubgraph,
    PackagedAssetRef,
    AssetMarker,
    PackageLayout,
    PackageNodeLayout,
    PackageFromNodesOptions,
    ImportPackageOptions,
    ImportResult,
    AssetResult,
} from "./nodePackage"

export {
    NODE_PACKAGE_VERSION,
    MAX_FRAGMENT_NODES,
    isAssetMarker,
    packageFromNodes,
    importPackage,
    fetchAsset,
    clearAssetCache,
    base64Encode,
    base64Decode,
    walkAssetMarkers,
    remapNodeIdValues,
    walkNodeMarkers,
} from "./nodePackage"

export { runtimeGraphToSubgraph } from "./subgraphSidecar"

export {
    scanMissingMedia,
    hasMissingMedia,
    describeMissingMedia,
    resolveRelinkCandidates,
    baseName,
} from "./missingMedia"

export { MAX_ASSET_BYTES, MAX_ASSET_LABEL, isAssetTooLarge, assetTooLargeMessage } from "./assetLimits"

export { embedFileToHandle, embedFileAsync, embedGeneratedFileToHandle, embedGeneratedFileAsync, embedBufferToHandle } from "./embedAsset"
export { setAssetStagingDir } from "./assetStaging"
