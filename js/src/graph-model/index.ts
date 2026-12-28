// Graph Model: the data model node-graph (UI), document (persistence) and
// pipeline (execution) share.

// Types
export type { PortType, PortFamily, PortShape, PortVisual, PortSide, Port, PortIdentifier, GraphNode, Connection, Graph, Board, EmbeddedRef, ExternalRef, MalRef, UserLibRef, ProxyRef, AssetRef, AssetRefKind, Selection, SelectionOp, SelectionOpType, Vec2, PenPoint, PenStroke, VectorFillRule, VectorStrokeCap, VectorStrokeJoin, VectorMarker, VectorPathStyle, VectorAnchor, VectorPath, EllipseArc, TrimValue, VectorGroup, VectorGroupTransform, VectorMask, VectorMaskMode, VectorBlendMode, GradientStop, VectorPaint, VectorGradientPaint, VectorPaintKind, TextObject, FrameImageElement, FrameImageSource, Annotations, SelectableItemType, SelectedItem, SelectionState, ConnectionValidation, NodeTypeSchemaDef, ChildGraphSyncProvider, DeepNode, ContainTransform, PortTaker, WireRules, GrowingInputs } from "./types"

export { VECTOR_BLEND_COMPOSITE, PORT_TYPES } from "./types"
export { isGradientPaint, paintToSolid, paintsEqual, paintKind, paintOfKind } from "./paint"
export { createEmptySelection, isSelectionEmpty, getSelectionCount } from "./selection"

// Validation
export { completeAnnotations, normalizeAnnotations } from "./annotations"
export {
    arePortTypesCompatible,
    needsCoercion,
    canConnect,
    wouldCreateCycle,
} from "./validation"

export { growingInputsChange, growingInputsWanted, growingInputIds, growingInputSpecs } from "./growingInputs"

// Instancing
export {
    validateInstanceOfReferences,
    isCrossDocRef,
    crossDocLibraryKind,
    renameNodeAndInstances,
    getInstancePhantomConnection,
    getInstancePhantomConnections,
    getFrameImagePhantomConnection,
    getFrameImagePhantomConnections,
    pipelineConnections,
    addFilterUsageCounts,
} from "./instancing"

// Constants
export {
    NODE_WIDTH,
    NODE_HEIGHT,
    MIN_NODE_WIDTH,
    MIN_NODE_HEIGHT,
    MAX_NODE_WIDTH,
    MAX_NODE_HEIGHT,
    PORT_SIZE,
    PARAM_PORT_SIZE,
    PORT_SPACING,
    HEADER_HEIGHT,
    EDITOR_HEADER_HEIGHT,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    RESIZE_HANDLE_SIZE,
    PORT_COLORS,
    PORT_TYPE_VISUALS,
    PORT_FAMILY_COLORS,
    CONTROL_HEIGHTS,
    PARAM_CONTAINER_PADDING,
    GRID_SIZE,
    snapToGrid,
    FILE_DROP_SPACING,
    FILE_DROP_JITTER_RATIO,
} from "./constants"

// Port ids
export { toLocalPortId, boardPortId, inBoardForm, isSamePortId, retargetPortId, currentPortId, firstPortId, isPortVisibleForParams } from "./ports"
export { portTakesType, portTakerOf, videoFedNodeIds, resolvedPortType, wireTypeError, wireTypeCheck } from "./resolvedPortTypes"

// Native shadow (#142 G5): useGraphHistory's commit and restore push every
// state update synchronously, so the native handle stays in lockstep with
// React.
export {
    getRootGraphHandle,
    syncGraphToNativeShadow,
    setShadowPhantomConnections,
    setChildGraphSyncProvider,
    setShadowTransientParamsProvider,
    nodeToNative,
    connectionToNative,
    registerAllNodeTypeSchemas,
    registerNodeTypeSchemaSource,
} from "./nativeShadow"

// Graph Operations: test utilities only. Don't import them from `src/`:
// app mutations are inline spreads in `useGraphActions.applyAction`, and the
// canonical store is the native GraphCore (nativeShadow.ts).
export {
    // Node operations
    addNode,
    addNodes,
    removeNode,
    removeNodes,
    moveNode,
    moveNodes,
    resizeNode,
    updateNodeParams,
    setNodeParams,
    setNodeLabel,
    updateNode,
    // Connection operations
    addConnection,
    removeConnection,
    removeConnections,
    // Bulk operations
    createEmptyGraph,
    duplicateNodes,
    // Query helpers
    findNode,
} from "./operations"

export { forEachNodeDeep, forEachInteriorLevel, forEachLevel } from "./walk"
export { computeContainTransform } from "./containTransform"
export {
    nodePaintableSize,
    FLIPBOOK_TRANSPORT_HEIGHT,
    FLIPBOOK_STRIP_HEIGHT,
    FLIPBOOK_CHROME_HEIGHT,
} from "./paintableArea"
export { generateGuid, generateNodeId, generateConnectionId, setIdSources } from "./ids"
export { refToString, parseRef, isAssetRefString, parseAssetRefString, assetIdFromRef, assetRefFor, isEmbeddedAssetRef } from "./assetRef"
export { portTypeColor, getPortColor } from "./portColors"
