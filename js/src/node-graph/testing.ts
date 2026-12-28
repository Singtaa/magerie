// Test-only entry point: js/tests imports it, js/src never (js/src/README.md).

export { createBudgetedTaskQueue } from "./budgetedTaskQueue"

export {
    _setBrushRegenSchedulerForTests,
    _resetBrushRegenQueueForTests,
    _brushRegenQueueSizeForTests,
    enqueueBrushRegen,
} from "./brush/brushRegenQueue"
export { deferStrokeEndUpdate } from "./strokeEndUpdates"
export { _brushPreviewStateSizesForTests } from "./brushAutoPreview"
export { _lastPasteDecisionForTests } from "./hooks/usePasteNodes"
export { webVideoHostTestId } from "./WebpageVideoArea"
export { VIDEO_DEFAULT_WIDTH, VIDEO_MIN_WIDTH, videoNodeHeight } from "./webpageVideoLayout"
export { _setWebpageTestHtmlForTests } from "./WebpageNode"
export { _getBrushSliderRenderCountForTests } from "./controls/BrushSlider"
export { _resetChildGraphsForTests } from "./childGraphShadow"
export { _resetPanelHeightCacheForTests } from "./frame/VectorStyleToolbar"
export { FRAME_INSPECTOR_WIDTH, FRAME_INSPECTOR_MAX_HEIGHT } from "./frame/VectorFramePopover"
export { placeEastPanel, placeSidePanel } from "./NodePanelLayer"
export { _seedFilmstripCacheForTests, _filmstripCacheKeysForTests, _resetFilmstripCacheForTests } from "./video/videoFilmstrip"
export { _unregisterNodeBodyForTests } from "./nodeBodyRegistry"
export { _getSlotRenderCountsForTests } from "./GraphNodeSlot"
export { _hydrateBoardsForTests, SKELETON_MIN_NODES } from "./hooks/useSkeletonMount"
export { _getDesignToolOverlaysRenderCountForTests } from "./DesignToolOverlays"
export { _getFrameBodyRenderCountsForTests } from "./frame/VectorFrameNode"
export { _getFrameHostRenderCountForTests } from "./frame/FrameBoardProvider"
