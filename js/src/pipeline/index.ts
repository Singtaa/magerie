// Processing Pipeline
// Public API for node graph execution

// Main engine — backed by the native scheduler (magerie.pipeline.*).
// The JS PipelineEngine was removed in #141 P5c.
export { NativePipelineEngine } from "./NativePipelineEngine"
export { DELETED_NODE_UNDO_DEPTH, deletedNodeUndoDepth } from "./nativePipelineHelpers"
export type { PipelineConfig } from "./NativePipelineEngine"

// Coercion
export { coerceOutput } from "../pipeline-core"

// React hooks
export { usePipeline, usePlaybackDisplay, swapRetainedTextureSet, useFedFilterFrame, readFedPosition } from "./hooks"
export type { UsePipelineOptions, UsePipelineResult } from "./hooks"
export { setGraphNodesListener } from "./hooks"
export type { GraphNodesListener, GraphNodesTarget } from "./hooks"

// Playback store + per-node subscription hooks
export { PlaybackStore, useNodeDrivenParams, useNodeOutputTexture, useNodeOutputRevision, useNodeMeshSlotTextures, useNodeMeshGlowTextures, meshSlotTextureList, useNodePortColors, useNodeVideoOutput, useNodeVideoOutputsKey, usePlaybackTime } from "./PlaybackStore"
export { useNodeFedLiveVideo } from "./PlaybackStore"
export { createEmptyPlaybackSnapshot } from "./PlaybackStore"
export { useFedInput, useInputHistogramVersion } from "./PlaybackStore"

// Types
export type { ImageHandle, MeshMaterial, CharacterMesh, CPUImageHandle, GPUImageHandle, NodeOutput, PathPoint, TableCell, TableSheet, PortOutput, NodeExecutionResult, Renderable, Canvas2DRenderable, RenderableBase, DrawOpts, RenderableBounds, Renderer2DMetadata, ThemeSnapshot, ExecutionContext, DocumentAssetLocation, GPUExecutionContext, ExecutionOptions, GPUContext, VectorRasterPathSpec, VectorRasterGradientSpec, NoiseShaping, PipelineState, UpToDateSource, WorkingScale, NodeDirtyState, PipelineEventType, PipelineError, PipelineEventCallback, ExecutableNode, SetGraphOptions, NodeResolver, PipelineNodeDefinition, PlaybackSnapshot, PortColor, VideoTransportHandle, VideoSessionAction, VideoPlayheadHandle, VideoGizmoContext, VideoPickCallback, CrossDocSourceResolver, SyncInstanceStateOptions } from "./types"

// Executable-node lift (string → NodeType narrowing at one place).
export { toExecutableNode, toExecutableNodes } from "./executable"
export { bringUpToDate, retryReason } from "./bringUpToDate"
export { WORKING_SCALES, WORKING_SCALE_LABELS, parseWorkingScale, atFullSize } from "./workingSize"

// Instance shared-state sync — propagate `getInstanceSharedState`
// output from sources to instances. E2E test harnesses MUST call these
// to faithfully exercise production's pipeline wiring.
export { syncInstanceSharedState, syncSingleNodeSharedState } from "./instanceStateSync"

// Hash utility (used by JS generator nodes for renderable IDs).
// The pipeline cache itself is native post-P5; this re-export remains
// because the plot/javascript executors still synthesize their own
// renderable IDs in JS.
export { fnv1aHash } from "../pipeline-core"

// GPU utilities
export { createGPUContext, isGPUAvailable, getGPUTextureCount, encodeTexturePng } from "./gpu"

// Noise utilities
export {
    perlin2D, perlin2DFbm,
    simplex2D, simplex2DFbm,
    voronoi2D, voronoi2DFbm, voronoi2DEdges, voronoi2DCell,
    white2D, noiseToGray,
    shapedNoise2D, shapeOctave, warpPosition,
} from "../pipeline-core"
export type { NoiseType, FractalMode, VoronoiMode, NoiseShapingOpts } from "../pipeline-core"

// Note: Node definitions (including execute methods) are now in ../nodes
// Import from "../nodes" to get node registry and definitions

export { letterboxThumbnail } from "./gpu"
