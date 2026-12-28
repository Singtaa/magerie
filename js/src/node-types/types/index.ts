// The NodeType / NodeParamsMap pair and the shared cross-module data shapes.
// Per-domain param interfaces live in the params*.ts siblings (re-exported
// below): one file would pass the max-lines cap. Runtime values are
// ../constants.ts and ../brushDefaults.ts.
//
// Nothing here imports runtime code from `document/`, `nodes/registry` or
// `pipeline/`: that is what lets `pipeline/types.ts` type-check a graph
// without the document machinery. Runtime helpers on these types
// (getDefaultParams, getDisplayName) live in `document/nodeParams.ts`.
//
// Adding a node type may need: its `definition.ts` under `nodes/`, a row in
// `NodeParamsMap` below, the param interface in a `params*.ts` sibling, category map.

import type { NODE_CATEGORIES, NODE_FAMILIES } from "../constants"
import type { BrushNodeParams } from "./paramsBrush"
import type { VideoProxyParams, VideoParams, AudioSourceParams, VideoMonitorParams, VideoTimelineParams, VideoExporterParams, VideoRenderParams, VideoTimelapseParams, FlipbookParams, FramesToVideoParams } from "./paramsVideo"
import type { TextImageNodeParams } from "./textImageParams"
import type {
    BlurParams, ColorAdjustParams, SharpenParams, TransformParams, LevelsParams, InvertParams,
    ThresholdParams, CropParams, ChannelSplitParams, ChannelMergeParams, ChannelShuffleParams,
    ColorSpaceDecomposeParams, ColorSpaceComposeParams, PremultiplyAlphaParams, ChannelMixParams,
    LuminanceParams, ChannelClampParams, ChannelMathParams, GradientMapParams, BiomeMapParams, WarpParams,
    DirectionalWarpParams, SlopeBlurParams, HistogramScanParams, HistogramRangeParams, FloodFillParams,
    FloodFillToRandomGrayscaleParams, FloodFillToPositionParams, FloodFillToBBoxSizeParams,
    FloodFillToRandomColorParams, FloodFillToGradientParams, DistanceParams, BevelParams,
    NonUniformBlurParams, NormalCombineParams, AlphaMergeParams, ColorKeyParams, AutoLevelsParams, MatchHistogramParams, FrequencySplitParams,
    MultiDirectionalWarpParams, TileParams, HslAdjustParams, DropShadowParams, ColorPaletteParams,
    NormalMapParams, EdgeDetectParams, CurvatureParams, TonemapParams, AmbientOcclusionParams, RunOffParams, FillHollowsParams, FlowParams, RouteParams,
    CurvesParams, ResizeParams, ColorBalanceParams, PosterizeParams, MakeItTileParams, LightFromHeightParams, PaintPlanesParams, PaintMottleParams, HuePatchesParams, PixelateParams, InnerShadowParams, InnerGlowParams, FrameGridParams, FrameBakerParams,
} from "./paramsFilters"
import type {
    NoiseParams, GradientParams, SolidColorParams, SDFShapeParams, TimeParams, CurveNodeParams, MathParams, RemapParams, SmoothParams, AudioLevelParams, GateParams, SampleSignalParams, Renderer2DParams,
    JavaScriptNodeParams, SLNodeParams, PlotNodeParams, PatternParams, ScatterParams, ParticlesParams,
    SplatterCircularParams, SwitchParams, TileGridParams,
} from "./paramsGenerators"
import type {
    ImageParams, ExportParams, VectorFrameParams, TextNodeParams, MarkdownNodeParams, WebpageNodeParams,
    NumberNodeParams, ColorNodeParams, BooleanNodeParams, SeedNodeParams, TerminalNodeParams, SpreadsheetNodeParams, MeshNodeParams, SkeletonNodeParams, SceneNodeParams, EffectNodeParams, BakeNodeParams, BodyTorsoParams, BodyArmParams, BodyLegParams, BodyHandParams, BodyFootParams, BodyHeadParams, BodyWeaponParams, PublishParams, ClipMediaParams, SignalNodeParams,
} from "./paramsIO"
import type { SubgraphParams } from "./paramsGraph"
import type { MeshModifierParamsMap, MeshBuilderParamsMap } from "./paramsMesh"
import type { TerrainParamsMap } from "./paramsTerrain"
import type { ChartParams } from "./paramsChart"
import type {
    MaterialParams, MaterialBlendParams, MaterialPreviewParams,
    BlendParams, MaskParams, MultiBlendParams,
} from "./paramsMisc"

export type { BlendMode, Layer } from "./layer"

export type { NodeRegistryReader, WireConverterStep, FormerNodeType } from "./registryReader"

// Param interface re-exports

export type * from "./paramsFilters"
export type * from "./paramsGenerators"
export type * from "./paramsIO"
export type * from "./paramsGraph"
export type * from "./paramsMisc"
export type * from "./paramsVideo"
export type * from "./paramsMesh"
export type * from "./paramsTerrain"
export type * from "./textImageParams"
export type * from "./paramsChart"
export type * from "./paramsBrush"

// Node Type Registry

export interface NodeParamsMap extends MeshModifierParamsMap, MeshBuilderParamsMap, TerrainParamsMap {
    // Filters
    blur: BlurParams
    colorAdjust: ColorAdjustParams
    sharpen: SharpenParams
    transform: TransformParams
    levels: LevelsParams
    invert: InvertParams
    threshold: ThresholdParams
    crop: CropParams
    channelSplit: ChannelSplitParams
    channelMerge: ChannelMergeParams
    channelShuffle: ChannelShuffleParams
    colorSpaceDecompose: ColorSpaceDecomposeParams
    colorSpaceCompose: ColorSpaceComposeParams
    premultiplyAlpha: PremultiplyAlphaParams
    channelMix: ChannelMixParams
    luminance: LuminanceParams
    channelClamp: ChannelClampParams
    channelMath: ChannelMathParams
    gradientMap: GradientMapParams
    biomeMap: BiomeMapParams
    warp: WarpParams
    directionalWarp: DirectionalWarpParams
    slopeBlur: SlopeBlurParams
    histogramScan: HistogramScanParams
    histogramRange: HistogramRangeParams
    floodFill: FloodFillParams
    floodFillToRandomGrayscale: FloodFillToRandomGrayscaleParams
    floodFillToPosition: FloodFillToPositionParams
    floodFillToBBoxSize: FloodFillToBBoxSizeParams
    floodFillToRandomColor: FloodFillToRandomColorParams
    floodFillToGradient: FloodFillToGradientParams
    distance: DistanceParams
    bevel: BevelParams
    nonUniformBlur: NonUniformBlurParams
    normalCombine: NormalCombineParams
    alphaMerge: AlphaMergeParams
    colorKey: ColorKeyParams
    autoLevels: AutoLevelsParams
    matchHistogram: MatchHistogramParams
    frequencySplit: FrequencySplitParams
    multiDirectionalWarp: MultiDirectionalWarpParams
    tile: TileParams
    hslAdjust: HslAdjustParams
    dropShadow: DropShadowParams
    innerShadow: InnerShadowParams
    innerGlow: InnerGlowParams
    colorPalette: ColorPaletteParams
    normalMap: NormalMapParams
    edgeDetect: EdgeDetectParams
    curvature: CurvatureParams
    tonemap: TonemapParams
    ambientOcclusion: AmbientOcclusionParams; runOff: RunOffParams; fillHollows: FillHollowsParams; flow: FlowParams; route: RouteParams
    curves: CurvesParams
    resize: ResizeParams
    colorBalance: ColorBalanceParams
    posterize: PosterizeParams; makeItTile: MakeItTileParams; lightFromHeight: LightFromHeightParams
    paintPlanes: PaintPlanesParams; paintMottle: PaintMottleParams; huePatches: HuePatchesParams
    pixelate: PixelateParams
    frameGrid: FrameGridParams; frameBaker: FrameBakerParams

    // Generators
    noise: NoiseParams
    gradient: GradientParams
    solidColor: SolidColorParams
    sdfShape: SDFShapeParams
    time: TimeParams
    curve: CurveNodeParams
    math: MathParams
    remap: RemapParams
    smooth: SmoothParams
    audioLevel: AudioLevelParams; gate: GateParams; sampleSignal: SampleSignalParams
    renderer2d: Renderer2DParams
    javascript: JavaScriptNodeParams
    sl: SLNodeParams
    plot: PlotNodeParams
    chart: ChartParams
    pattern: PatternParams
    scatter: ScatterParams; tileGrid: TileGridParams
    particles: ParticlesParams
    splatterCircular: SplatterCircularParams
    switch: SwitchParams

    // Blending
    blend: BlendParams
    mask: MaskParams
    multiBlend: MultiBlendParams

    // Graph
    subgraph: SubgraphParams

    // Input/Output
    image: ImageParams
    vectorFrame: VectorFrameParams
    export: ExportParams
    brush: BrushNodeParams
    text: TextNodeParams
    textImage: TextImageNodeParams
    markdown: MarkdownNodeParams
    webpage: WebpageNodeParams
    terminal: TerminalNodeParams; spreadsheet: SpreadsheetNodeParams; mesh: MeshNodeParams; skeleton: SkeletonNodeParams; scene: SceneNodeParams; effect: EffectNodeParams; bake: BakeNodeParams; bodyTorso: BodyTorsoParams; bodyArm: BodyArmParams; bodyLeg: BodyLegParams; bodyHand: BodyHandParams; bodyFoot: BodyFootParams; bodyHead: BodyHeadParams; bodyWeapon: BodyWeaponParams
    number: NumberNodeParams
    color: ColorNodeParams
    boolean: BooleanNodeParams; seed: SeedNodeParams; publish: PublishParams; clipMedia: ClipMediaParams; signal: SignalNodeParams
    // Material
    material: MaterialParams
    materialBlend: MaterialBlendParams
    materialPreview: MaterialPreviewParams
    videoProxy: VideoProxyParams
    video: VideoParams
    audioSource: AudioSourceParams
    videoMonitor: VideoMonitorParams
    videoTimeline: VideoTimelineParams
    videoExporter: VideoExporterParams
    videoRender: VideoRenderParams
    videoTimelapse: VideoTimelapseParams
    flipbook: FlipbookParams; framesToVideo: FramesToVideoParams
}

export type NodeType = keyof NodeParamsMap

export type NodeCategory = typeof NODE_CATEGORIES[number]
export type NodeFamily = typeof NODE_FAMILIES[number]["id"]
