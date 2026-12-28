export { NodeGraph } from "./NodeGraph"
export {
    ShapeOptionsContext, pointsBoxRect, transformPoints, pointsInLoop, VectorStyleToolbar, VectorStylePopover,
    VectorStampPanel, VECTOR_TOOLBAR_BAR_HEIGHT, VECTOR_PANEL_HEIGHTS, VECTOR_PANEL_MAX_HEIGHT,
    PANEL_WIDTH as VECTOR_PANEL_WIDTH, resolveSelectionStyle, dragKeysAtPress, snapOffKey, pathWithArc, duplicateIdMap,
    isMovedCopy, clipMembers, copiedIds, applyPasteMembers, buildFrameRenderLists, groupBox, groupBoxWrite,
    frameMemberLabels, pointInNodeRect, findFrameAtPoint, findCapturingFrameForPath, computeFrameMembers,
    injectFrameMembers, frameMembersByNode, installFrameMembersShadowProvider, DEFAULT_STATE_HOLD_SEC, activeStateIndex,
    addFrameState, selectFrameState, deleteFrameState, reorderFrameState,
    setFrameStateHold, translateStateOverride, compensateBaseMove, setStateOverrideVisible, setStateOverrideOpacity,
    isElementVisibleInState, stateOverrideOpacity, pruneStateOverrides, displayAnchorsForPath,
    computeFrameStatesContentHash, computeFrameUpstreamHash, outputPixelsPerUnit, buildFrameTree, flattenFrameTreePaths,
    frameMembersInOrder, frameMemberPathsInOrder, flattenVisibleRows, computeDropTarget, frameElementSelectionKey,
    applyReparentVectorItem, applyCreateVectorGroup, groupSelection, applyUngroupVectorGroup, applySetVectorGroupProps,
    reexpressStructure, reexpressAcrossFrames, applyReexpression, planGroupMove, planFrameScale, clampFrameScale,
    pathBoxSeed, pathBoxAffine, memberHasKeys, keyWriteTarget, setKeyframePlayhead, writeKeyAt, sampleChannelAt,
    translateKeyAt, setKeyframeTransformAt, keyframeTransformAt, setKeyOpacityAt, setKeyVisibleAt, deleteKeyAt,
    pruneKeyTracks, memberEditTarget, suppressesAnchorEdit, translateMemberOverride, setMemberOverrideTransform,
    memberOverrideTransform, overridePivotsFollow, setMemberLinear, setMemberVisible, setMemberOpacity, isMemberVisible,
    memberOpacity, memberAuthoringLabel, animationParamWrite, writeMemberStylePatch, toggleKeyAt,
} from "./frame"
export type {
    VectorToolbarPanel, MemberClip, FrameRenderLists, FrameRenderItem, CommittedVectorPath, GroupMoveSnapshot,
} from "./frame"
export type { NodeGraphProps } from "./NodeGraph"
export { getNodeGraphRenderCount } from "./NodeGraphDebugState"
export { timeBoardCommit } from "./boardTiming"

export { Node, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./Node"
export { RunButton } from "./NodeBadges"

export { computeScatterOffsets } from "./scatterOffsets"
export { computeFitRatioSize } from "./imageContainTransform"
export { embedAndProbeImage, createImportedImageNode } from "./imageImport"
export { importVideoFile, importVideoAddress, linkVideoFile } from "./videoImport"
export { importAudioFile, importAudioAddress } from "./audioImport"
export { GLB_FILE_EXTENSIONS, MESH_IMPORT_MAX_BYTES, SCENE_IMPORT_MAX_BYTES, readGlbFile, seedMeshFromGlb, glbPictureNodes } from "./glbImport"
export { nearestFreeSpot, nodesOverlap, withNameTag, NAME_TAG_BAND } from "./spawnPlacement"

export { ImageNode } from "./ImageNode"

export { BrushNode } from "./brush"

export { TextNode } from "./TextNode"

export { CodeNode } from "./CodeNode"

export { BrushCursor } from "./BrushCursor"
export { createRingPointerStore } from "./ringPointer"


// From the FILE, not the hooks barrel, which would drag every hook module in.
export { parsePackageFile } from "./hooks/useGraphFileDrop"
export { clipboardHeldMediaKeys, getClipboardPackage, onClipboardPackageChange } from "./hooks/useClipboard"
export { bootstrapCacheKeys } from "./hooks/usePackageImport"

export { useNodeShell } from "./hooks/useNodeShell"
export { useMeshViewLook } from "./hooks/useMeshViewLook"
export { timelapseSourceIds } from "./hooks/imageCanvasDims"


export { buildSlotFacts } from "./hooks/useSlotFacts"
export type { SlotFacts } from "./graphNodeSlotCtx"

export { useRotate } from "./hooks/useRotate"


export { Port } from "./Port"

export { Connection } from "./Connection"

export { OmniMenu } from "./OmniMenu"

export { DropdownOverlay } from "./DropdownOverlay"

export { useDrag } from "./hooks/useDrag"
// The autosave gate reads it so payload bakes never land mid-stroke.
export { activePaintingNodeIds } from "./hooks/usePainting"
export { refreshAllWebpages } from "./WebpageNode"

export { useConnectionDrag } from "./hooks/useConnectionDrag"

export { useColorDropDrag } from "./hooks/useColorDropDrag"

export { useNodeSelection } from "./hooks/useNodeSelection"

export { useResize } from "./hooks/useResize"

export { useViewport, MIN_SCALE, MAX_SCALE } from "./hooks/useViewport"
export { viewportToBoardView, boardViewToViewport } from "./boardView"
export { planViewTransition, easeOutCubic, easeInOutCubic, transitionDurationMs, rectPathLength, VIEW_TRANSITION_MAX_MS, setViewTransitionClock } from "./viewTransition"
export { glideStops, glideTarget, boardBounds, pathReach } from "./boardGlide"

export { useGraphHistory } from "./hooks/useGraphHistory"

export { useGraphActions } from "./hooks/useGraphActions"
export { useUndoState } from "./hooks/useActionLogTick"

export { useClipboard } from "./hooks/useClipboard"

export { createSelectionCommand } from "./commands/SelectionCommand"

// The gate + wiring live in hooks/useLassoSelectionOps.
export { selectionMenuItems, selectionFillTargetNodeIds, transformMenuItems } from "./selectionContextMenu"

export { beginInpaint, endInpaint, isInpaintInFlight } from "./inpaintStatus"

export { resolveNodeSizing, getCachedFontMetrics } from "./nodeSizing"
export { registerNodeBody, registerCapabilityNodeBody } from "./nodeBodyRegistry"
export { getNodeBody, hasNodeBody } from "./nodeBodies"
export { useVideoPlaybackSession } from "./video"
export { onWindowFocusChange } from "./windowFocus"
export { askToStartOnMount, askToStartIfAdded, takeStartAsk } from "./startAsks"
export { createGraphNode, calculateNodeMinSize, getCommittedHeightCount, getControlRowHeight, isParamRowRendered, syncCodeNodeManifest, syncCodeSourceNode } from "./nodeFactory"

// The MCP stored-graph editor applies actions to subgraph interiors with it.
export { applyGraphAction, setGraphLevel } from "./applyGraphAction"
export { graphStepTouches, revertGraphStepOn } from "./graphStepPatch"
export { fileName, fileStem } from "./fileStem"
export { deletableNodeIds, removableConnections, isWirablePort, compositeWireCheck } from "./editRules"
export { tryCreateFlipbookFromAnimatedImage, createFlipbookFromSheetTexture } from "./flipbook"

export { graphToDocumentGraph, documentNodeToGraphNode, documentNodesToGraphNodes, BRIDGED_OPTIONAL_FIELDS } from "./documentBridge"

export { computeContainTransform } from "./imageContainTransform"
export type { ContainTransform } from "./imageContainTransform"

export { computeRealSizeToggle } from "./imageRealSizeToggle"

export { isImageUpstreamDriven, imagePaintScope, dropNodeScopeFamily, bumpImageHistoryEpoch, isInImagePortId, shouldUsePipelineOutput } from "./imageNodeMode"

export {
    commitSubgraph,
    commitFramesWithActionBars,
    loadSubgraphInternalGraph,
    subgraphToRuntimeGraph,
    runtimeGraphToSubgraph,
    getSubgraphActionBar,
    resolveStoredInterior,
    commitStoredInterior,
    withNodeParamsAt,
    planDocumentParamEdits,
} from "./graph-container"
export type { SubgraphInternalGraph } from "./graph-container"

export { wrapDocumentAsSubgraph, buildSubgraphNodeFromGraph } from "./wrapDocumentAsSubgraph"

// `installChildGraphSyncProvider` is a runtime call, not a module-load side
// effect.
export {
    installChildGraphSyncProvider,
    getChildGraphId,
    getChildGraphPortSlots,
} from "./childGraphShadow"

export { convertSelectionToSubgraph } from "./convertToSubgraph"
export { createInterfacesForOpenPorts } from "./openPortInterfaces"


export {
    type Graph,
    type GraphNode,
    type Connection as ConnectionData,
    type PortType,
    type PortFamily,
    type PortShape,
    type PortVisual,
    type SelectModifiers,
    type VectorMemberAction,
    type NodeGraphConfig,
    type GraphCommandBridge,
    type SubgraphEditResult,
    type ContextMenuItem,
    type Point,
    type TextToolDefaults,
    DEFAULT_TEXT_TOOL_DEFAULTS,
    type NodeGraphAction,
    type ButtonPressOutcome,
    type ToolMode,
    type ImageAction,
    NODE_WIDTH,
    NODE_HEIGHT,
    PORT_SIZE,
    PORT_SPACING,
    HEADER_HEIGHT,
    EDITOR_HEADER_HEIGHT,
    BRUSH_PREVIEW_HEIGHT,
    PORT_COLORS,
    PORT_TYPE_VISUALS,
    PORT_FAMILY_COLORS,
} from "./types"
export { isUndoableAction, getActionLabel } from "./actionPolicy"

export { getBrushThumbnail, brushThumbnailCacheKey, renderBrushCover, setRecordedBrushPath, clearRecordedBrushPath, getThumbnailVersion, generateAutoPreview, previewBackdropFor, strokeScaleFor, defaultStrokeSize, acquirePreviewCanvas, collectDabsForPath, renderRegistryBrushPreview, forgetAllBrushPreviewNodes, forgetRemovedBrushNodes } from "./brushAutoPreview"
export { usePickerBrushThumbnail, peekPickerBrushThumbnail, resolvePickerBrushThumbnail } from "./brushPickerThumbs"
export { bareBlobId, peekLibraryBlobTexture, getOrCreateLibraryBlobTexture, clearLibraryBlobTextureCache } from "./libraryBlobTextures"
export { brushPreviewMenuItems } from "./brush"
export type { PreviewStrokeValue } from "./brush"
export { nodeHasPreview, PREVIEW_CHECKER_SCREEN_PX, containCheckerCellSize } from "./nodePreviewLayout"
export { frameBakerHeight } from "./frameBakerChrome"

export {
    strokeToPolylinePath,
} from "./penStrokes"

export { NodeInteractionStore } from "./interactionStore"

export {
    SelectControl,
    ToggleControl,
    NumberControl,
    ColorControl,
    parseColorString,
    TextControl,
    ImageControl,
    GradientStopsEditor,
    CurvePointsEditor,
    BrushCurveEditor,
    NodeParameters,
    NodePreview,
} from "./controls"
export type {
    SelectOption,
} from "./controls"

// Node keys: definitions declare them, the app registers them as commands.
export { registerNodeKeys } from "./nodeKeys"
export { flushStrokeEndUpdates } from "./strokeEndUpdates"
export { meshStep } from "./mesh"
export { effectOpStep, effectDragStep } from "./effect"
export { LaserPointerOverlay } from "./LaserPointerOverlay"
export type {
    ColorDropApi, SurfaceStrokeSpec, UseDragOptions, UseDragResult, DragState, UseConnectionDragOptions, UseConnectionDragResult, UseNodeSelectionOptions, UseNodeSelectionResult, UseResizeOptions, UseResizeResult, ViewportState,
} from "./hooks/types"
export type { UseSlotFactsOptions, UseGraphActionsResult } from "./hooks/types/editing"
export type { OmniMenuAction, NodeBodyComponent, NodeBodyRegistration, NodeBodySizer, NodeCreationOptions, RingPointerStore, MediaImportIO } from "./types"
