// node-graph's frame domain (#926 A10 step 4): the Frame node (vectorFrame) and
// everything that edits its members on the board: the member model, the
// selection, joint and points boxes, snapping, rulers and guides, the vector
// and text tools (a wild path or text is a member with no frameId). The rest of
// node-graph reaches it through this file only; the layers gate counts those
// imports (CORE_TO_DOMAIN in scripts/check-module-dag.mjs).

import { registerNodeBody } from "../nodeBodyRegistry"
import { VectorFrameBody } from "./VectorFrameNode"

export function registerFrameNodeBody(): void {
    registerNodeBody("vectorFrame", VectorFrameBody)
}

export { applyFrameAction, resizeFrameParams } from "./applyFrameAction"
export { frameActionPolicy } from "./frameActionPolicy"
export { BoardVectorContent } from "./BoardVectorContent"
export {
    animationParamWrite,
    isMemberVisible,
    memberAuthoringLabel,
    memberEditTarget,
    memberOpacity,
    memberOverrideTransform,
    overridePivotsFollow,
    setMemberLinear,
    setMemberOpacity,
    setMemberOverrideTransform,
    setMemberVisible,
    suppressesAnchorEdit,
    translateMemberOverride,
    writeMemberStylePatch,
} from "./frameAnimation"
export { FrameBoardProvider } from "./FrameBoardProvider"
export { createFrameBoardPort } from "./frameBoardPort"
export { FrameChromeLayer } from "./FrameChromeLayer"
export { frameElementSelectionKey } from "./frameElementSelection"
export { groupBox, groupBoxWrite } from "./frameGroupTransform"
export {
    deleteKeyAt,
    keyWriteTarget,
    keyframeTransformAt,
    memberHasKeys,
    pruneKeyTracks,
    sampleChannelAt,
    setKeyOpacityAt,
    setKeyVisibleAt,
    setKeyframePlayhead,
    setKeyframeTransformAt,
    toggleKeyAt,
    translateKeyAt,
    writeKeyAt,
} from "./frameKeyframes"
export { frameMemberLabels } from "./frameMemberLabels"
export { FrameMemberLayers, FrameRulerLayer, FrameToolLayers } from "./FrameOverlayLayers"
export { buildFrameRenderLists } from "./frameRenderItems"
export { getLastUsedFrameSnap } from "./frameSnapPrefs"
export {
    DEFAULT_STATE_HOLD_SEC,
    activeStateIndex,
    addFrameState,
    compensateBaseMove,
    computeFrameStatesContentHash,
    computeFrameUpstreamHash,
    deleteFrameState,
    displayAnchorsForPath,
    isElementVisibleInState,
    outputPixelsPerUnit,
    pruneStateOverrides,
    reorderFrameState,
    selectFrameState,
    setFrameStateHold,
    setStateOverrideOpacity,
    setStateOverrideVisible,
    stateOverrideOpacity,
    translateStateOverride,
} from "./frameStates"
export { createFrameMemberStore } from "./frameMemberStore"
export { pathWithArc } from "./pathArc"
export { pointsBoxRect, transformPoints } from "./pointsBoxGeometry"
export { pointsInLoop } from "./pointsLassoGeometry"
export { ShapeOptionsContext } from "./shapeOptionsContext"
export { useFrameMeasure } from "./useFrameMeasure"
export { dragKeysAtPress, snapOffKey, useFrameSnap } from "./useFrameSnap"
export { applyPasteMembers, clipMembers, copiedIds } from "./vectorClipboard"
export { duplicateIdMap, isMovedCopy } from "./vectorDuplicate"
export {
    computeFrameMembers,
    findCapturingFrameForPath,
    findFrameAtPoint,
    frameMembersByNode,
    injectFrameMembers,
    installFrameMembersShadowProvider,
    pointInNodeRect,
} from "./vectorFrameCapture"
export {
    applyCreateVectorGroup,
    applyReexpression,
    applyReparentVectorItem,
    applySetVectorGroupProps,
    applyUngroupVectorGroup,
    groupSelection,
    reexpressAcrossFrames,
    reexpressStructure,
} from "./vectorFrameOps"
export { clampFrameScale, planFrameScale } from "./vectorFrameScale"
export {
    buildFrameTree,
    computeDropTarget,
    flattenFrameTreePaths,
    flattenVisibleRows,
    frameMemberPathsInOrder,
    frameMembersInOrder,
} from "./vectorFrameTree"
export { planGroupMove } from "./vectorGroupMove"
export { pathBoxAffine, pathBoxSeed } from "./vectorPathBox"
export {
    PANEL_WIDTH,
    VECTOR_PANEL_HEIGHTS,
    VECTOR_PANEL_MAX_HEIGHT,
    VECTOR_TOOLBAR_BAR_HEIGHT,
    VectorStampPanel,
    VectorStylePopover,
    VectorStyleToolbar,
    resolveSelectionStyle,
} from "./VectorStyleToolbar"
export type { CommittedVectorPath, FrameRenderItem, FrameRenderLists, FrameMemberKind, FrameMemberSelection, FrameMemberStore, UseFrameMemberCommandsResult, BoardAids, SelectMembersInBox, LiveMemberTransform, PointBoxStart, MemberClip, Reexpression, GroupMoveSnapshot, VectorToolbarPanel } from "./types"
