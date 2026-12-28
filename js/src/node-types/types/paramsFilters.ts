// Filter node parameter shapes
//
// Type-only, no runtime imports, so the document <-> nodes cycle stays broken
// (#434). Re-exported through index.ts.

/** A neighbour filter at the image edge: "auto" wraps when the input tiles
 *  (ImageHandle.tiles), "clamp" repeats the edge pixels, "wrap" reads round. */
export type EdgesMode = "auto" | "clamp" | "wrap"

export interface BlurParams {
    /** Pixels */
    radius: number
    quality?: "low" | "medium" | "high"
    /** Absent = "auto". */
    edges?: EdgesMode
}

export interface ColorAdjustParams {
    /** -1 to 1, default 0 */
    brightness?: number
    /** Multiplier, 0 to 2, default 1 */
    contrast?: number
    /** Multiplier, 0 to 2, default 1 */
    saturation?: number
    /** Degrees, -180 to 180, default 0 */
    hue?: number
    /** Hex, or null for none */
    colorOverlay?: string | null
}

export interface SharpenParams {
    /** 0 to 2 */
    amount: number
    radius?: number
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

export interface TransformParams {
    /** Pixels */
    translateX?: number
    /** Pixels */
    translateY?: number
    /** 1.0 = 100% */
    scale?: number
    /** Degrees */
    rotation?: number
    flipX?: boolean
    flipY?: boolean
}

export interface LevelsParams {
    /** 0-1 */
    inputBlack?: number
    /** 0-1 */
    inputWhite?: number
    /** 0.1-10, 1.0 = no change */
    gamma?: number
    /** 0-1 */
    outputBlack?: number
    /** 0-1 */
    outputWhite?: number
}

export interface InvertParams {
    channels?: "rgb" | "r" | "g" | "b"
}

export interface ThresholdParams {
    /** 0-1, default 0.5: below goes black, above white. */
    threshold: number
    /** Anti-aliased transition instead of a hard cut */
    smooth?: boolean
    /** Transition width, 0-0.2, default 0.02 */
    smoothness?: number
}

export interface CropParams {
    /** Edges, 0-1 */
    left: number
    top: number
    right: number
    bottom: number
}

export interface ChannelSplitParams {
    // No params needed
}

export interface ChannelMergeParams {
    // No params needed
}

export interface ChannelShuffleParams {
    /** Source channel for each output channel */
    outR: string
    outG: string
    outB: string
    outA: string
}

export interface ColorSpaceDecomposeParams {
    colorSpace: string
}

export interface ColorSpaceComposeParams {
    colorSpace: string
}

export interface PremultiplyAlphaParams {
    /** "premultiply" or "unpremultiply" */
    mode: string
}

export interface ChannelMixParams {
    /** "custom" uses the weights below */
    preset: string
    /** <output><input> weights: rg = red output from green input */
    rr: number
    rg: number
    rb: number
    gr: number
    gg: number
    gb: number
    br: number
    bg: number
    bb: number
}

export interface LuminanceParams {
    method: string
}

export interface ChannelClampParams {
    /** Per-channel bounds, 0-1 */
    rMin: number
    rMax: number
    gMin: number
    gMax: number
    bMin: number
    bMax: number
    aMin: number
    aMax: number
}

export interface ChannelMathParams {
    operation: string
    channels: string
}

/** Biome Map: a colour from height (across) and wetness (up) through a
 *  2D chart, the three rows below or a picture wired to Chart. */
export interface BiomeMapParams {
    /** Colours by height where the ground is driest (wetness black). */
    dry: Array<{ position: number; color: string }>
    /** Colours by height at middling wetness. */
    damp: Array<{ position: number; color: string }>
    /** Colours by height where the ground is wettest (wetness white). */
    wet: Array<{ position: number; color: string }>
    /** Blend: colours shade into each other. Sharp: each band is one flat colour. */
    borders?: "blend" | "sharp"
}

export interface GradientMapParams {
    /** Stops the luminance maps onto */
    colors: Array<{ position: number; color: string }>
    /** Output alpha from the input (off = opaque), so the ramp's foot outside
     *  a shape goes transparent (#436). */
    alphaFromInput?: "off" | "luma" | "alpha"
    /** Where the output's luma comes from: the stops as painted, each stop
     *  at its colour's own luma, or the input's luma kept exactly. */
    luma?: "gradient" | "stops" | "keep"
}

export interface WarpParams {
    /** Pixels */
    strength: number
    /** Absent = "auto"; the source decides. */
    edges?: EdgesMode
}

/**
 * Isolates a brightness band as a mask: luma near `position` maps to 1, far
 * from it to 0, `contrast` setting the edge. Grayscale in and out.
 */
export interface HistogramScanParams {
    /** Band centre, 0..1. */
    position: number
    /** 0..1: 1 = hard threshold, 0 = a soft S-curve over the whole range. */
    contrast: number
}

/** Linearly stretches an input window to the full 0..1 range. Grayscale in
 *  and out. */
export interface HistogramRangeParams {
    /** Window width, 0..1. With `position` 0.5, 1.0 is the identity. */
    range: number
    /** Window centre, 0..1: the span is position +/- range/2. */
    position: number
}

/**
 * Labels the connected components of a luma-thresholded mask, giving each a
 * deterministic random colour that the "Flood Fill to X" nodes read as its
 * key. The contract they rely on: same colour = same component. Background
 * is transparent black, so the mask geometry round-trips.
 */
export interface FloodFillParams {
    /** 0..1: Rec.601 luma >= threshold is foreground. */
    threshold: number
    /** Same seed and component count give the same colours. */
    seed: number
    /** 4 = horizontal + vertical; 8 adds diagonals (SD's default). */
    connectivity: "4" | "8"
}

/** Gives each FloodFill component a deterministic random brightness in
 *  bias +/- range/2. Keys on "same RGB = same component", so no exact ID
 *  encoding is needed. */
export interface FloodFillToRandomGrayscaleParams {
    bias: number
    /** 0..1; the result is clamped to 0..1. */
    range: number
    seed: number
}

/** Each FloodFill component's pixels carry its centroid: R = x, G = y
 *  (0..1), B = 0, A = 1. */
export interface FloodFillToPositionParams {
    [k: string]: never
}

/** Each FloodFill component's pixels carry its bounding-box size over the
 *  image's: R = width, G = height. B and A are fixed. */
export interface FloodFillToBBoxSizeParams {
    [k: string]: never
}

/** Gives each FloodFill component a deterministic random HSL, each channel
 *  within bias +/- range/2 (clamped to 0..1). */
export interface FloodFillToRandomColorParams {
    /** Hue centre (0..1; 0 = red, 0.33 = green, 0.66 = blue). */
    hueBias: number
    /** 0..1: 0 = locked to hueBias, 1 = any hue. */
    hueRange: number
    saturationBias: number
    saturationRange: number
    lightnessBias: number
    lightnessRange: number
    seed: number
}

/** Each FloodFill component gets a linear gradient across its bounding box,
 *  0 at the trailing edge to 1 at the leading one, its direction random per
 *  component (deterministic from seed + key). */
export interface FloodFillToGradientParams {
    seed: number
}

/**
 * Each pixel's distance to the nearest pixel of the other side of a luma
 * threshold, as grayscale: 0 at the boundary, 1 at `maxDistance` px and
 * beyond. "inside" (default) measures foreground pixels, background is 0;
 * "outside" the reverse.
 */
export interface DistanceParams {
    /** Rec.601 luma >= threshold is foreground. */
    threshold: number
    /** Pixels; beyond it clamps to 1. */
    maxDistance: number
    mode: "inside" | "outside"
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

/** A pillowed height map from a mask: each region ramps from 0 at its edge to
 *  a plateau of 1 at `distance` px in, i.e. clamp(insideDistance / distance,
 *  0, 1). */
export interface BevelParams {
    /** Pixels: the edge ramp's full width. */
    distance: number
    threshold: number
    smoothing?: number       // Gaussian blur radius (px) on the height; 0 = off (#430)
    normalIntensity?: number // out-normal tilt scale; 1 = as tall as the bevel is wide (#1214); #430
    /** Cross-section, applied analytically to height AND normal (#436). */
    profile?: "linear" | "rounded" | "chisel"
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

/** A shadow band inside the shape's alpha edge (#436). */
export interface InnerShadowParams {
    offsetX?: number; offsetY?: number; blur?: number; color?: string
    opacity?: number; choke?: number; shadowOnly?: boolean
}

/** An additive glow band inside the shape's alpha edge (#436). */
export interface InnerGlowParams {
    offsetX?: number; offsetY?: number; blur?: number; color?: string
    opacity?: number; choke?: number; glowOnly?: boolean
}

/**
 * Blur whose radius per pixel is `map.r * maxRadius * intensity`. A box blur
 * per pixel (close to a Gaussian at typical use). GPU only: a CPU version is
 * O(W*H*R^2), prohibitive at 1024 px and radius 20.
 */
export interface NonUniformBlurParams {
    /** Pixels, at map value 1 and intensity 1. */
    maxRadius: number
    /** Multiplier on the map values. */
    intensity: number
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

/** Whiteout blend of a detail normal map onto a base (Barré-Brisebois & Hill,
 *  "Blending in Detail"): keeps the base's orientation, adds the detail's
 *  perturbation, normalised in tangent space. */
export interface NormalCombineParams {
    /** Detail weight, 0..1: 0 = base only, 1 = full whiteout. */
    weight: number
}

/** RGB from one input, alpha from another (#427). */
export interface AlphaMergeParams { alphaChannel?: "luma" | "red" | "alpha" }

/**
 * Turns one colour into transparency: a white background on scanned art, or
 * a green or blue screen.
 *
 * Alpha comes from the distance between each pixel and `keyColor` under
 * the selected `metric`: at or below `tolerance` the pixel is fully
 * transparent, and it ramps to fully opaque across the next `softness`
 * of distance. `despill` then unmixes the residual key color out of the
 * partially transparent fringe.
 */
export interface ColorKeyParams {
    /** Hex ("#ffffff"). */
    keyColor: string
    /**
     * How pixel-to-key distance is measured. `max` = largest single-channel
     * difference (strictest; the default, and for a white key exactly
     * `1 - min(r, g, b)`); `rgb` = Euclidean RGB distance over sqrt(3).
     * Those two are normalized so black-to-white is exactly 1.0.
     *
     * `chroma` = distance in the Cr/Cb plane. It keys on hue and saturation,
     * so it absorbs the shading variation across a lit green screen better
     * than the RGB metrics, but it is on a DIFFERENT scale (range 0..1.79,
     * max at blue-to-yellow) and is degenerate for an achromatic key: every
     * neutral has chroma (0, 0), so a white/black/gray key matches every
     * gray in the image at any tolerance. Use it only with a saturated key.
     */
    metric: "max" | "rgb" | "chroma"
    /** Distance at or below which a pixel is fully transparent, 0..1. */
    tolerance: number
    /** Ramp width from fully transparent to fully opaque, 0..1. 0 = hard cut. */
    softness: number
    /** Unmix the key color out of the semi-transparent fringe, 0..1. */
    despill: number
    /** Flip the matte: keep the keyed color, drop everything else. */
    invert: boolean
    /** `image` = the keyed RGBA; `matte` = the alpha as opaque grayscale. */
    output: "image" | "matte"
}

/** Remaps the input's actual min..max linearly to 0..1. "luminance"
 *  (default) measures Rec.601 luma and scales R/G/B alike, keeping hue;
 *  "perChannel" stretches each channel alone, which can shift hue. */
export interface FrequencySplitParams {
    /** Pixels: the blur that is the broad light */
    radius: number
    /** 0-2: the broad light's swing about the mean kept */
    base: number
    /** 0-3: the detail's strength */
    detail: number
    /** Luma keeps each pixel's colour; rgb splits R, G and B apart */
    channels: "luma" | "rgb"
    /** Absent = "auto". */
    edges?: EdgesMode
}

export interface MatchHistogramParams {
    /** Luma keeps the picture's colours; rgb matches R, G and B apart */
    mode: "luma" | "rgb"
    /** 0-1 toward the match */
    amount: number
    /** With no reference: the values at the 5%, 50% and 95% points, 0-1 */
    low: number
    mid: number
    high: number
}

export interface AutoLevelsParams {
    mode: "luminance" | "perChannel"
}

/** Directional Warp passes at evenly spaced angles, each warping the previous
 *  result by the intensity map. */
export interface MultiDirectionalWarpParams {
    /** Passes, evenly spaced over [0, 360). */
    count: number
    /** Per pass, source pixels. */
    intensity: number
    /** Degrees */
    angleOffset: number
}

/** Displaces pixels along one angle, by an amount the intensity map's red
 *  channel scales: Warp narrowed to "direction + amount". */
export interface DirectionalWarpParams {
    /** Degrees: 0 = +X (right), 90 = +Y (down). */
    angle: number
    /** Source pixels at map value 1.0 (`intensity * map.r * texel`);
     *  negative reverses. */
    intensity: number
    /** Map mid-grey is still, black pushes against the angle, white along it
     *  (`(map.r - 0.5) * 2`, a one-level still centre). Absent on boards
     *  saved before it: off. */
    bothWays?: boolean
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

/** Streaks the source along the slope map's Sobel gradient: each pixel walks
 *  `samples` steps down it, combining what it passes. */
export interface SlopeBlurParams {
    /** Walk length in source pixels; 0 disables. */
    intensity: number
    /** Clamped to [1, 64] in the shader. */
    samples: number
    /** "blur" = mean (the default), "max" brightens, "min" darkens. */
    mode: "blur" | "max" | "min"
    /** Absent = "auto"; the source decides, the slope reads the same way. */
    edges?: EdgesMode
}

export interface TileParams {
    repeatX: number
    repeatY: number
    /** Tile widths, -1..1; + moves the content right (#718) */
    offsetX: number
    /** Tile heights, -1..1; + moves the content down (#718) */
    offsetY: number
    /** Mirror alternate tiles, for a seamless pattern */
    mirror: boolean
}

export interface DropShadowParams {
    /** Pixels */
    offsetX: number
    offsetY: number
    /** Radius */
    blur: number
    /** Hex */
    color: string
    /** 0-1 */
    opacity: number
    /** Without the original image */
    shadowOnly: boolean
}

export interface ColorPaletteParams {
    /** 1..12. paramsVersion 1 stored a string "1".."12" (#508). */
    outputCount: number
    sortBy: string
    /** "fast" | "balanced" | "accurate" */
    quality: string
    ignoreTransparent: boolean
    /** How the Image output paints the palette */
    imageStyle: "gradient" | "strokes" | "shapes" | "bands"
}

export interface NormalMapParams {
    strength: number         // relief multiplier (higher = more pronounced)
    flipY: boolean           // flip Y for DirectX convention (default = OpenGL)
    smoothRadius?: number    // Gaussian pre-smooth (px) before the Sobel; 0 = raw (#430)
    edges?: EdgesMode        // absent = "auto"; the pre-smooth reads the same way
}

export interface EdgeDetectParams {
    method: "sobel" | "prewitt" | "laplacian"
    /** 0-1; below it is black */
    threshold: number
    /** Edges over the original, not black */
    overlay: boolean
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

export interface CurvatureParams {
    /** Multiplier */
    intensity: number
    mode: "both" | "convex" | "concave"
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

/** The curve that compresses HDR to display range. */
export type TonemapOperator =
    | "none"
    | "reinhard"
    | "reinhardExtended"
    | "acesNarkowicz"
    | "acesHill"
    | "hable"
    | "agx"

export interface TonemapParams {
    operator: TonemapOperator
    /** Stops before the curve (x 2^exposure) */
    exposure: number
    /** Luminance that maps to white (Reinhard Extended only) */
    whitePoint: number
    /** Decode sRGB to linear first, re-encode after */
    linearize: boolean
}

/** Run-off (#1400, docs/design/run-off.md). Lengths are shares of the
 *  picture's height. */
export interface RunOffParams {
    length: number
    spread: number
    strength: number
    seed: number
    threshold: number
    gather: number
    poolSize: number
    /** Degrees from straight down the picture. */
    angle: number
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

/** Fill Hollows (nodes/filters/fillHollows). */
export interface FillHollowsParams {
    /** At or below this height (0..1) is sea. */
    seaLevel: number
    edgesDrain: boolean
    /** The depth (a share of the height's range) that reads white. */
    depthRange: number
}

/** Flow (nodes/filters/flow). */
export interface RouteParams {
    /** Shares of the picture's width and height. */
    startX: number
    startY: number
    endX: number
    endY: number
    /** A step's cost on free ground, beside the cost picture's 0..1. */
    distanceCost: number
    /** The cost at or above which ground is a wall; 1 is no walls. */
    wallAt: number
    /** The search grid's longer side, in pixels. */
    detail: number
    /** A share of the picture's longer side. */
    lineWidth: number
    /** 0..1: 0 the search's own corners; more, straighter and rounder. */
    smooth: number
}

export interface FlowParams {
    /** A share of the picture's area. */
    riverStart: number
    /** A share of the picture's longer side. */
    riverWidth: number
    seaLevel: number
    edgesDrain: boolean
}

export interface AmbientOcclusionParams {
    /** Pixels */
    radius: number
    /** Multiplier */
    intensity: number
    /** Directions: more is smoother and slower */
    samples: number
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

export interface CurvesParams {
    channel: string
    /** Preset curve name ("custom" reads `points`) */
    preset: string
    /** [[x,y],...] in the 0..1 tone square. paramsVersion 1 stored a JSON
     *  string (#508). */
    points: number[][]
}

export interface ResizeParams {
    mode: "pixels" | "percentage"
    /** Pixels */
    width: number
    height: number
    percentage: number
    lockAspect: boolean
    filter: "bilinear" | "nearest"
}

export interface ColorBalanceParams {
    /** -1 to 1 each: R = cyan to red, G = magenta to green, B = yellow to blue */
    shadowR: number
    shadowG: number
    shadowB: number
    midtoneR: number
    midtoneG: number
    midtoneB: number
    highlightR: number
    highlightG: number
    highlightB: number
    /** Keep the original luminosity */
    preserveLuminosity: boolean
}

export interface PaintPlanesParams {
    /** 2-16 flat planes, darkest to lightest */
    levels: number
    /** px the value is blurred by before the cut */
    smooth: number
    /** px wide, each border between planes */
    soften: number
    edges?: EdgesMode
}

export interface PaintMottleParams {
    /** 0-1: how strongly the dabs show (Overlay) */
    amount: number
    /** Big dabs across the picture */
    scale: number
    /** Small dabs across the picture */
    fineScale: number
    /** 2-16 flat tones per layer of dabs */
    levels: number
    /** px the picture is dragged along the flow */
    smear: number
    seed: number
    edges?: EdgesMode
}

export interface HuePatchesParams {
    /** Hex: the hue where the noise is low */
    tintA: string
    /** Hex: the hue where the noise is high */
    tintB: string
    /** 0-1: how strongly the tints show (Color blend) */
    amount: number
    /** Patches across the picture */
    scale: number
    seed: number
}

export interface LightFromHeightParams {
    /** 0-360 degrees, where the light comes from: 0 the right, 90 below, 270 the top */
    angle: number
    /** 1-90 degrees above the surface */
    elevation: number
    /** How tall the height reads, per pixel */
    strength: number
    /** 0-1: the darkest grey the shade falls to */
    ambient: number
    /** Absent = "auto"; the input decides. */
    edges?: EdgesMode
}

export interface MakeItTileParams {
    /** 0.1-0.9: how far in from each edge the shifted copy reaches, as a share of the way to the middle */
    width: number
    /** 0-1: the left and right blend, 1 fades across the whole width, 0 switches at a line */
    softnessX: number
    /** 0-1: the top and bottom blend, the same */
    softnessY: number
    /** 0-1: how far the blend lines wander */
    raggedness: number
    seed: number
}

export interface PosterizeParams {
    /** Per channel, 2-32 */
    levels: number
}

export interface PixelateParams {
    /** 2-64 */
    blockSize: number
}

export interface FrameGridParams {
    /** Grid columns; 0 = auto (near-square layout). */
    columns: number
    /** Cell width in pixels; cell height follows the array's frame aspect. */
    cellSize: number
}

/** Bakes an ordered chain of subgraph filters over each frame of an image
 *  array into document assets; the executor serves an imageArray descriptor
 *  over them. */
export interface FrameBakerParams {
    /** Subgraph filter node ids, index 0 first. As for layer filters: 1 image
     *  out, <= 1 image in. */
    filters: string[]
    /** assets/<id>, in input order; [] until the first Bake. In params, so
     *  save-time GC pins them (reachability rule 1); a re-bake orphans the
     *  old ones. */
    resultRefs: string[]
    /** The input's per-frame holds at bake time (1 = none), aligned with
     *  resultRefs, so animation timing round-trips. */
    resultHolds: number[]
    /** Baked frame dims. 0 until baked. */
    width: number
    height: number
    /** The input descriptor's revision AT bake time (content-stale cue). */
    bakeSourceRevision: number
    /** The upstream node feeding in-frames AT bake time. "" until baked. */
    bakeUpstreamId: string
    /** computeFilterBakeHash (upstream feed + filter-chain interiors) at bake
     *  time; divergence from the live hash shows the stale dot. */
    bakeGraphHash: string
    /** Wall-clock ms of the last successful bake; doubles as the out-frames
     *  descriptor revision so every re-bake re-keys downstream caches. */
    lastBakeAt: number
}

export interface HslAdjustParams {
    /** Degrees, -180 to 180 */
    hue: number
    /** -1 to 1 */
    saturation: number
    /** -1 to 1 */
    lightness: number
    /** Targeted hue's centre, 0-360 degrees */
    targetHue: number
    /** 0-180; 180 = all hues */
    targetRange: number
    /** Edge falloff, 0-1 */
    targetFalloff: number
}
