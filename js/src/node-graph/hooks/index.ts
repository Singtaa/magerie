// Node Graph Hooks
// Reusable interaction patterns for node graph UIs

export { createStrokeActiveChannel, useStrokeActive } from "./strokeActive"
export { usePropMirror } from "./usePropMirror"
export { createPropMirror, useMirroredProp } from "./propMirror"
export { createNodePaintSignal, useNodePaintSignal, useAnyPaintSignal } from "./nodePaintSignal"
export { useTimelineWiring } from "./useTimelineWiring"
export { useTimelineWheel } from "./useTimelineWheel"
export { useTimelineMiddlePan } from "./useTimelineMiddlePan"
export { useConnectionDrag } from "./useConnectionDrag"

export { useColorDropDrag } from "./useColorDropDrag"
export { useInstanceSourceMissing } from "./useInstanceSourceMissing"

export { useNodeSelection } from "./useNodeSelection"

export { useDrag } from "./useDrag"

export { useResize } from "./useResize"

export { useViewport, useWorldScale, MIN_SCALE, MAX_SCALE } from "./useViewport"

export { useGraphHistory } from "./useGraphHistory"

export { useClipboard, getClipboardPackage, clearClipboardPackage } from "./useClipboard"

export { useBoxSelect } from "./useBoxSelect"

export { usePainting, activePaintingNodeIds, DEFAULT_BRUSH_SETTINGS } from "./usePainting"
export { livePointerCatchup } from "./paintLivePointer"
export { setNativeDabRouter, nativeDabRouterEnabled } from "./nativeDabRouter"
export { ActiveStrokes } from "./activeStrokes"

export { usePaintingLassoMask } from "./usePaintingLassoMask"

export { usePaintingLayerOps } from "./usePaintingLayerOps"

export { usePaintingImageActions } from "./usePaintingImageActions"

export { usePaintingQuickShape } from "./usePaintingQuickShape"

export { useOmniInstantiate } from "./useOmniInstantiate"

export { useDefaultNodeSpawn, defaultSpawnForDrag } from "./useDefaultNodeSpawn"
export { useParamCurveSugar } from "./useParamCurveSugar"
export { useMakeTimelapse } from "./useMakeTimelapse"

export { useBakedPoster } from "./useBakedPoster"

export { usePackageImport, bootstrapCacheKeys } from "./usePackageImport"

export { usePasteNodes } from "./usePasteNodes"
export { useCopyVideoIntoBoard } from "./proxyToVideo"

export { useActionBarSession } from "./useActionBarSession"

export { useGraphCommandBridge } from "./useGraphCommandBridge"
export { useNodeArrange } from "./useNodeArrange"

export { useGraphDeletion } from "./useGraphDeletion"

export { usePortPositions } from "./usePortPositions"

export { useNodeResizeRotate } from "./useNodeResizeRotate"
export { useNodeFitTransition } from "./useNodeFitTransition"

export { useNodeShell } from "./useNodeShell"
export { useActionLogTick, useUndoState } from "./useActionLogTick"

export { useRotate } from "./useRotate"

export { useNodeGraphContextMenu } from "./useNodeGraphContextMenu"

export { useFloatingPixelDrag } from "./useFloatingPixelDrag"
export { useLayerContentDrag, pickLayerAt, LAYER_PICK_MIN_ALPHA } from "./useLayerContentDrag"

export { useLassoTransform } from "./useLassoTransform"

export { useLassoSelectionOps } from "./useLassoSelectionOps"

export { useLassoTransformLifecycle } from "./useLassoTransformLifecycle"

export { useLassoPixelClipboard } from "./useLassoPixelClipboard"

export { useActionBar } from "./useActionBar"

export { useNodeMoveHandler } from "./useNodeMoveHandler"

export { useNodeGraphPointerHandlers } from "./useNodeGraphPointerHandlers"

export { useNodeGraphOmniMenu } from "./useNodeGraphOmniMenu"

export { useVDragUndo } from "./useVDragUndo"

export { useImageLayerSession } from "./useImageLayerSession"
export { useLayerFilterSync, syncLayerFilterTextures } from "./layerFilterSync"

export { useGraphFileDrop, probeImageDimensions, importToastLabel, importUndoLabel, parsePackageFile } from "./useGraphFileDrop"

export { useGraphFraming } from "./useGraphFraming"

export { useInstanceLifecycle } from "./useInstanceLifecycle"

export { useNodeGraphKeyHandlers, SPACE_TAP_MS } from "./useNodeGraphKeyHandlers"
export { useFrameGlide } from "./useFrameGlide"

export { useHoistedNodeLookups } from "./useHoistedNodeLookups"
export { useNodeMenuHandlers } from "./useNodeMenuHandlers"

export { useSubgraphPortReorder } from "./useSubgraphPortReorder"

export { usePaintSessionAdoption } from "./usePaintSessionAdoption"
export { useLogBound } from "./useLogBound"
export type * from "./types"
export type { UseNodeGraphPointerHandlersOptions, UseNodeGraphPointerHandlersResult, OmniSpawnPosition, FrameGlide, UseFrameGlideOptions } from "./types/gestures"
