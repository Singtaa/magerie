import { startupMark } from "../startup-timing"

export * from "./types"
export { EDGES_PARAM, resolveEdges, mixTiles } from "./_edges"
export { getNodeRegistry, nodeRegistry, validateParameterGroups, isTimeDependentType, isTimeDependentNode, keepsRotation, subgraphHasTimeDependentNodes, getCodeSource, imageHasTimeDependentFilter, isTimeSeedNode, interiorTimeSeedIds, naturalDurationOfNode, lengthFromInputs, followsInput, wireRules, canBakeVideoType, nodePortId, signingPortId, growingInputsChangeOf, isGrowingCountParam, shownParamSchema } from "./registry"
export { findAgentButton } from "./agentSurface"
export { loadAssetImage } from "./assetImage"

export { PORT_TYPE_DEFAULTS, getPortTypeDefault, PORT_TYPE_SOURCE_DEFAULTS, getPortTypeSourceDefault, sourceParamsForValue } from "./portTypeDefaults"

export { makeAddonModelNode, makeAddonPlaceholderNode, ADDON_NODE_PREFIX } from "./addon"
export type { AddonModelNodeConfig, AddonModelOp, AddonBakeRGBA } from "./addon"
export { runBundledInpaint, isInpaintAvailable, bundledInpaintModelPath } from "./addon"
export { initAddonNodes, reconcileAddonNodes, KNOWN_ADDONS, resolveAddonModel, modelFileFor, getAddonsCacheDir, setAddonsCacheDir, setInstalledSnapshot } from "./addon"
export type { KnownAddon, ResolvedAddonModel } from "./addon"

export { computeLuminance, toByteColor } from "./colorUtils"

export { noiseNode } from "./generators"
// Shared by the executor, the script API and the tests, so they cannot drift.
export {
    NOISE_TYPE_MAP, VORONOI_MODE_MAP, FRACTAL_MAP, DEFAULT_LACUNARITY,
    runNoiseGPU, resolveNoisePreset, noiseScaleY,
} from "./generators"
export { parseDirectives } from "./generators"
export {
    computeScatterPlacements, flattenScatterInstances, instanceColor,
    SCATTER_INSTANCE_FLOATS, SCATTER_MAX_COUNT, scatterKeepRand,
} from "./generators"
export {
    particlesNode, computeParticles, flattenParticles, particleCoverage, particleExtent,
    PARTICLE_FLOATS, PARTICLE_SHAPE_INDEX, PARTICLE_BLEND_INDEX,
} from "./generators"
export type { Particle, ParticlePlacementParams, ParticleShape } from "./generators"
export type { ScatterPlacement, ScatterPlacementParams } from "./generators"
export { tileGridPixel } from "./generators"
export type { TileGridOutput } from "./generators"
export type { DirectiveInput, DirectiveInputType, DirectiveParseError } from "./generators"
export { renderRenderableToTexture } from "./generators"
export { generateScriptAPIDocs, generateAgentScriptGuide, emitOJPlay, SCRIPT_OP_SPECS, normalizeOpParams } from "./scriptapi"
export type { EmitOJPlayOptions, EmitOJPlayResult, OpSpec } from "./scriptapi"
export {
    DEFAULT_JS_CODE,
    probeJSCompile,
    clearJavaScriptArm,
    requestJavaScriptRun,
    isJavaScriptArmed,
    clearAllJavaScriptArms,
    pruneJavaScriptArms,
    setJavaScriptRuntimeErrorSink,
    getJavaScriptRuntimeError,
    hasActiveOnFrame,
    getActiveOnFrameNodeIds,
    bumpJavaScriptPlayEpoch,
    setJavaScriptDocumentTrusted,
    isJavaScriptDocumentTrusted,
    setJavaScriptTrustBlockedHandler,
    armJavaScriptNodesForPlay,
    resetJavaScriptArmingForStop,
} from "./generators"
export { parsePlotForSync } from "./generators"
export { chartColorsShown, chartRowsShown } from "./generators"
// The addon model nodes arm a run via GENERATE_STATE_KEY and report status to
// the genStatus button param.
export { GENERATE_STATE_KEY, CANCEL_GENERATE_STATE_KEY, setGenerationStatusSink, notifyGenerationStatus, getGenerationStatus } from "./generators"
export type { GenerationStatus } from "./generators"

export type { Layer, LayerBlendMode, LayerAction, CompositingGPU, MergeDownBlocker } from "./io"
export {
    LAYER_BLEND_MODE_MAP,
    composeLayers,
    composeLayerRange,
    mergeDownBlocker,
    MAX_LAYERS,
    generateLayerId,
    setLayerIdSource,
    createDefaultLayer,
    initializeLayers,
    isValidFilterSubgraph,
    seedFedImagePicture,
    adoptSavedLayer,
    savedLayersPhrase,
    unreadMessage,
} from "./io"

export type { ExportFormat, ExportFormatOption } from "./io"
export {
    EXPORT_FORMATS,
    LOSSY_EXPORT_FORMATS,
    exportFormatUnavailableReason,
    exportFormatOptionsFor,
    isLossyExportFormat,
    extensionForFormat,
    rewriteExtension,
    MATERIAL_CHANNELS,
    CHANNEL_NAMING_OPTIONS,
    channelSuffix,
    channelPath,
    stripKnownSuffix,
    splitPath,
    presentChannels,
    formatForChannel,
    resolveMaterialChannels,
    EXPORT_ALPHA_PORT,
    MATERIAL_ALPHA_REFUSAL,
    EXPORT_ALPHA_PACK_KERNEL,
    alphaExportNote,
    exportImageWithAlpha,
} from "./io"
export type { MaterialChannel, ChannelNaming, ChannelConnection, ExportTextureRef, AlphaExportGpu, AlphaExportResult } from "./io"

// Importing a category registers its nodes.
import "./generators"
import "./filters"
export { renderPaletteImage, PALETTE_IMAGE_STYLES, type PaletteImageStyle } from "./filters"
// Tone-curve math, shared by the Curves executor and ToneCurveEditor so the
// display and the applied LUT cannot drift.
export { TONE_CURVE_DEFAULT_POINTS, sanitizeTonePoints, parseTonePoints, createToneCurveSampler, buildToneLUT, frameGridNode, frameBakerNode, blurNode } from "./filters"
import "./blend"
import "./io"
import "./graph"
import "./material"
import "./materialPreview"
import "./video"
export { runBakeGPU } from "./3d"
// Single-source kernels for GPU work outside a node (mesh-paint).
export { defineFilterKernel } from "./_kernel"
export { ShaderOutputFormat } from "./shaderOutputFormat"
export { videoProxyNode, audioSourceNode, videoMonitorNode, videoTimelineNode, videoExporterNode, videoRenderNode, videoTimelapseNode, flipbookNode, framesToVideoNode, videoExporterContainerOptions, videoExporterCodecOptions, videoExporterPresetFills, videoExporterUnavailableReason, ensureAssetExtracted, ensureProxyExtracted, generateFrameId, createDefaultFrame, createDefaultFlipbookParams, FLIPBOOK_MAX_HOLD } from "./video"

// After the static categories, so built-ins register first.
import { initAddonNodes } from "./addon"
initAddonNodes()

startupMark("nodes-registered")

export { classifyExportedPrimitive, getPrimitivePortInfo, isExportablePrimitive, type PrimitivePortInfo } from "./exportedPrimitives"

// The ordered dither applied at the last write before 8-bit storage.
export { DITHER_PRELUDE_MSL, DITHER_PRELUDE_HLSL } from "./_dither"

// Registered from here so graph-model stays below nodes in the import DAG.
import { registerNodeTypeSchemaSource } from "../graph-model"
import { getNodeRegistry as _registryForShadow } from "./registry"
registerNodeTypeSchemaSource(() => _registryForShadow().getAll())
export type { TimeQueryNode, DefaultDestination, DefaultSource, ExportClassification } from "./types"
