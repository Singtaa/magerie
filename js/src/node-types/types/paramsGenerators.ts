// Generator node parameter shapes
//
// Type-only, no runtime imports, so the document <-> nodes cycle stays broken
// (#434). Re-exported through index.ts.

import type { EdgesMode } from "./paramsFilters"

/** A generator's output precision (docs/design/height-precision.md). "32"
 *  writes RGBA32F, the same values without the 8-bit rounding. ABSENT = "8",
 *  so saved documents render byte-identically. */
export type BitDepth = "8" | "32"

export interface NoiseParams {
    /** "turbulence" and "ridged" are simplex with a forced per-octave fold
     *  (billow = |s|, ridged = (1-|s|)^2), matching OneJS fx noise kinds 2 and
     *  3 (Noise2D.cginc onejsTurbulence / onejsRidged); see resolveNoisePreset. */
    type: "perlin" | "simplex" | "voronoi" | "white" | "turbulence" | "ridged"
    /** X frequency; also Y when `scaleY` is omitted. */
    scale: number
    /** Y frequency. Unequal to `scale` stretches the noise along one axis
     *  (anisotropic: wood grain, sand ripples). */
    scaleY?: number
    /** The lock on the Scale Y row. true = isotropic: `scaleY` is ignored
     *  and Aspect applies; false = `scaleY` as dialed. ABSENT = locked iff
     *  scaleY equals scale, so older anisotropic settings stay anisotropic. */
    scaleLock?: boolean
    /** Feature aspect on NON-SQUARE outputs. "square" derives Y frequency as
     *  scale * H/W so features stay square at any size (16:9 video);
     *  "stretch" samples normalized uv, so features follow the output aspect.
     *  ABSENT = "stretch", so saved documents render byte-identically; new
     *  nodes get "square". An explicit `scaleY` overrides it. */
    aspect?: "square" | "stretch"
    /** Voronoi only. "f1" (default) = distance to the nearest cell point,
     *  "f2" = to the second nearest, "f2-f1" = their gap (dark at cell edges:
     *  cracks). "cell" (#588) = the nearest cell's own random value, flat
     *  facets; no filter can derive it from the distance modes. */
    voronoiMode?: "f1" | "f2" | "f2-f1" | "cell"
    seed?: number
    octaves?: number
    /** Amplitude reduction per octave */
    persistence?: number
    /** Frequency multiplier per octave (#588). ABSENT = 2, so older documents
     *  render unchanged. Values <= 1 are rejected natively: the sum stops
     *  converging. */
    lacunarity?: number
    /** Domain warp (#588), noise-space units: a second noise field displaces
     *  the sample position. ABSENT or 0 skips it. */
    warp?: number
    /** Per-octave shaping (#588), ABSENT = "standard". "ridged" folds each
     *  octave at its midpoint and squares it; "billow" takes the absolute
     *  fold. Per octave, so no downstream Levels or Curves can reproduce it. */
    fractal?: "standard" | "ridged" | "billow"
    /** Seamless: wraps every octave's lattice at the edge and snaps each
     *  octave's frequency to whole cells, so a non-integer scale or lacunarity
     *  still closes. Simplex has no rectangular period and tiles on the
     *  Perlin lattice instead. */
    tile?: boolean
    /** RGBA32F at "32" (BitDepth). */
    bitDepth?: BitDepth
    /** A Time node drives these to animate. */
    offsetX?: number
    offsetY?: number
    /** Pixels; null = the document default */
    width?: number | null
    height?: number | null
}

/** A procedural spray of analytic discs, rings or streaks. The coverage
 *  contract is in nodes/generators/particles/README.md. */
export interface ParticlesParams {
    shape: "disc" | "ring" | "streak"
    count: number
    /** Still (fixed), Flow (drifts and wraps), Burst (born, fly, fall,
     *  fade). Only Flow and Burst read the clock. */
    motion: "still" | "flow" | "burst"
    distribution: "fill" | "radial"
    /** Radial: reach as a fraction of the half-extent. */
    spread: number
    /** Radial: 0 = uniform over the cloud, 1 = dense core. */
    falloff: number
    /** Radial: the cloud's centre (Burst: the emitter) as a share of W / H. */
    originX: number
    originY: number
    seed: number
    /** Degrees, 0 = right, 90 = down. */
    direction: number
    /** Share of the shorter side per second. */
    speedMin: number
    speedMax: number
    /** Degrees of per-particle deviation from `direction`. */
    angleVariation: number
    /** Burst: share of the shorter side per second squared (negative rises). */
    gravity: number
    /** Burst: seconds. */
    life: number
    /** Side-to-side drift, share of the shorter side. */
    sway: number
    /** Streaks point along their velocity while moving. */
    alignToMotion: boolean
    /** Seamless loop length in seconds; 0 = off. */
    loop: number
    /** Radius range as a fraction of min(width, height). */
    sizeMin: number
    sizeMax: number
    softnessMin: number
    softnessMax: number
    opacityMin: number
    opacityMax: number
    /** Degrees (streak). */
    rotationRange: number
    /** Streak length as a multiple of the radius. */
    streakLength: number
    /** Ring thickness as a fraction of the radius. */
    ringThickness: number
    blendMode: "over" | "max" | "add"
    color: string
    bgColor: string
    width: number | null
    height: number | null
}

export interface GradientParams {
    type: "linear" | "radial" | "angular"
    colors: Array<{ position: number; color: string }>
    /** Degrees, linear only */
    angle?: number
    /** 0-1, radial and angular only */
    centerX?: number
    centerY?: number
    /** RGBA32F at "32" (BitDepth). */
    bitDepth?: BitDepth
    /** Pixels */
    width?: number
    height?: number
}

export interface SolidColorParams {
    /** Hex */
    color: string
    /** Pixels */
    width?: number
    height?: number
}

export interface TimeParams {
    /** Set by hand, or by the clock during playback */
    value: number
    /** Playback time multiplier */
    speed: number
}

/** One Curve node keyframe (#466): seconds and output units. Linear only, by
 *  design. */
export interface CurvePoint {
    t: number
    v: number
}

export interface CurveNodeParams {
    /** t-sorted (the editor sanitizes on commit). Linear between points,
     *  HOLD outside. */
    points: CurvePoint[]
    /** Editor X window, seconds. Display-only: sampling ignores it. */
    duration: number
    /** Editor Y window, set to the driven param's range. Display-only. */
    vMin: number
    vMax: number
}

export interface MathParams {
    operation: "add" | "subtract" | "multiply" | "divide" | "sin" | "cos" | "abs" | "min" | "max" | "mod" | "pow"
    /** Used while in-a is unwired */
    a: number
    /** Used while in-b is unwired */
    b: number
}

export interface RemapParams {
    /** Used while the Value port is unwired */
    value?: number
    inputMin: number
    inputMax: number
    outputMin: number
    outputMax: number
    /** Clamp to the output range */
    clamp: boolean
}

/** Turns the incoming composition's audio into a sampled channel
 *  (docs/signal-design.md). */
export interface AudioLevelParams {
    /** Samples per second the emitted channel carries. */
    hz: number
    /** Reduces each 1/hz slice of PCM to one sample. */
    mode: "peak" | "rms"
    /** Multiplier on the level. */
    gain: number
    /** Seconds later, for a timeline whose audio doesn't start at zero. */
    offset: number
}

/** Threshold with hysteresis, ramped rather than switched; every field is a
 *  pure argument to `gateChannel`. */
export interface GateParams {
    /** Derive the threshold from the channel's own level distribution. On by
     *  default: an absolute threshold only works where the noise floor happens
     *  to sit below it (docs/signal-design.md). */
    auto: boolean
    /** Opens above it. Ignored while `auto`. */
    threshold: number
    /** Closes this far below the threshold. Ignored while `auto`. */
    hysteresis: number
    attackMs: number
    releaseMs: number
    /** Held open this long after the signal drops. */
    holdMs: number
}

/** A channel back to a number, at the driving clock. */
export interface SampleSignalParams {
    /** Emitted while nothing is connected, or before an async source lands. */
    fallback: number
}

export interface SmoothParams {
    /** Used while the Value port is unwired */
    value?: number
    /** 0.01 = fast, 1 = very slow */
    factor: number
}

export interface SDFShapeParams {
    shape: string
    /** 0.1 - 2.0 */
    size: number
    /** Edge band width, 0 - 0.1; 0 = none */
    edgeBand: number
    /** Degrees */
    rotation: number
    /** -1 to 1 */
    offsetX: number
    offsetY: number
    /** Rectangular shapes, 0.1-1.0 */
    shapeWidth: number
    shapeHeight: number
    /** 0.1-1.5 */
    capsuleLength: number
    /** Diameter, 0.05-1.0 */
    capsuleThickness: number
    /** 0-0.5 */
    cornerRadius: number
    /** Pie, arc or ring sweep in degrees, centred on +y (#719) */
    angle: number
    /** Arc and ring, 0.01-0.5 */
    thickness: number
    /** 0.1-2.0 */
    eggHeight: number
    /** 0.05-1.0 */
    eggBottomRadius: number
    /** 0.01-0.5 */
    eggTopRadius: number
    /** 0.1-2.0 */
    eggBulge: number
    /** Between the circles, 0-2 */
    moonDistance: number
    /** 0.1-1.5 */
    moonOuterRadius: number
    moonInnerRadius: number
    /** 0.1-2 */
    vesicaWidth: number
    vesicaHeight: number
    /** Hex */
    fillColor: string
    edgeColor: string
    backgroundColor: string
    /** Alpha 0 background (#427) */
    transparentBackground?: boolean
    /** #1213: set only by the v3 migration on an older node; keeps the per-axis shape space. */
    stretch?: boolean
    /** The Image output at RGBA32F at "32" (BitDepth); Distance is 16F always. */
    bitDepth?: BitDepth
    /** Pixels; null = the document default */
    width: number | null
    height: number | null
}

export interface PatternParams {
    type: string
    /** Repeat count */
    scale: number
    /** Degrees, stripes */
    angle: number
    /** Line or dot, 0-1 */
    thickness: number
    /** Hex */
    colorA: string
    colorB: string
    /** RGBA32F at "32" (BitDepth). */
    bitDepth?: BitDepth
    /** Pixels; null = Auto */
    width: number | null
    height: number | null
}

export interface ScatterParams {
    /** "random" = N stamps at random positions; "grid" = gridX*gridY on a centred grid (SD Tile Sampler). */
    layout: "random" | "grid"
    /** "random" layout only. */
    count: number
    /** "random" layout, Mask Use Thin: the least distance between two
     *  copies' centres, a share of the longer side. 0 (or absent) is none. */
    spacing?: number
    /** "grid" layout: columns, rows */
    gridX: number
    gridY: number
    /** "grid": share of a cell, 0 = aligned, 1 = +/- half a cell. */
    positionJitter: number
    seed: number
    scaleMin: number
    scaleMax: number
    /** Degrees. With an Angle map, spread either side of the map's angle. */
    rotationRange: number
    /** Each copy's angle (#1396): "random" (absent), or from the Angle input,
     *  by its value ("map") or along its lines ("along"). No Angle wired:
     *  random. */
    rotationMode?: "random" | "map" | "along"
    /** Degrees a copy turns where the Angle map is white ("map"). */
    mapTurn?: number
    opacityMin: number
    opacityMax: number
    /** Per-instance 0..1, sampled from the stamp's mip chain at that LOD:
     *  0 = the exact read, 1 = a soft blob. Both 0 (or absent) keeps the
     *  byte-identical no-softness kernel path. */
    softnessMin?: number
    softnessMax?: number
    /** The Stamp as a sheet of equal cells, Columns x Rows (1..16 each);
     *  each copy draws one at random. Absent or 1 x 1: the whole stamp. */
    atlasCols?: number
    atlasRows?: number
    /** What the Mask does: "thin" (absent) removes copies on dark ground;
     *  "place" lands every copy where it is light (Random layout). */
    maskMode?: "thin" | "place"
    /** Copies near the edge: "wrap" carries them round to the other side (a
     *  tiling result), "clamp" cuts them, "auto" wraps when the Mask input
     *  tiles. Absent = auto. */
    edges?: EdgesMode
    /** Hex with alpha */
    bgColor: string
    /** Pixels; null = Auto */
    width: number | null
    height: number | null
}

/** Stamps an input N times around a circle (#432). */
export interface SplatterCircularParams {
    count?: number; radius?: number; isoOffset?: number; radialJitter?: number; tangentialJitter?: number; startAngle?: number
    angleSpread?: number; phaseOffset?: number; distribution?: "even" | "golden-angle" | "random"
    rotationMode?: "follow-tangent" | "fixed" | "random"; rotationJitter?: number; stampScale?: number
    scaleJitter?: number; aspectJitter?: number; tintJitter?: number; stampSelection?: "cycle" | "random"; offsetX?: number; offsetY?: number; luminanceJitter?: number; dropProbability?: number; seed?: number
    blendMode?: "over" | "max" | "add"; stampAlpha?: "auto" | "luma" | "alpha"; bgColor?: string; width?: number | null; height?: number | null
}

export interface SwitchParams {
    /** Inputs shown, 3 or 4, from the wires (growingInputs); absent: 2. A
     *  string "2".."4" before port review B6. */
    inputCount?: number
    /** 1..4. paramsVersion 1 stored a string "1".."4" (#506). */
    selection: number
}

/** One `//@input` directive in a Text node's source: a dynamic input port,
 *  passed downstream (Renderer2D) as `bindings` on the text output. */
export interface ShaderInputEntry {
    /** The port id suffix and the variable name in the source. */
    name: string
    type: "image" | "float" | "vec2" | "vec3" | "vec4" | "color"
    /** 1..4 floats (RGBA for color); undefined for image. */
    default?: number[]
    min?: number
    max?: number
}

export interface ShaderOutputEntry {
    /** The port id suffix and the key user code writes on `outputs`. */
    name: string
    type: "renderer2d" | "image" | "float" | "vec2" | "vec3" | "vec4" | "color" | "text"
}

/**
 * The boundary between code-driven renderers (JavaScript, Plot) and the image
 * graph. No knobs: resolution and viewport come from the upstream
 * Renderable's metadata, set by its in-source directives, so the directives
 * stay authoritative end to end.
 */
export interface Renderer2DParams {
    [key: string]: never
}

export interface JavaScriptNodeParams {
    code: string
    /** From `//@input` directives: the dynamic input ports, read by name on
     *  the injected `inputs`. */
    portManifest?: ShaderInputEntry[]
    /** From `//@output` directives: the dynamic output ports, written by name
     *  on the injected `outputs`. Absent for a side-effect-only node. */
    outputManifest?: ShaderOutputEntry[]
    /** Written by Run to the engine only, so the engine runs the node again.
     *  It arms nothing: the executor arms on the Run button's runtime request
     *  (requestJavaScriptRun) or on Play, so a saved, pasted or dropped value
     *  is inert (#1383). */
    _runNonce?: number
    /** Drives the pill's status indicator. */
    _runState?: "idle" | "ran" | "error" | "animating"
    /** Last directive-parse or compile error from the sync handler; empty or
     *  absent = none. */
    _error?: string
}

/**
 * Shader node (type `sl`): a program in SL, the OneJS shader language
 * (docs/archive/design/sl-node-design.md). The code is the `.sl` file, character for
 * character; its uniform and texture2D declarations become the ports.
 */
export interface SLNodeParams {
    /** The `.sl` source, exactly as a OneJS game loads it. */
    code: string
    /** Pixels; null = the document default. */
    width: number | null
    height: number | null
    /** Ports from the program's declarations, set by the code sync. */
    portManifest?: ShaderInputEntry[]
    /** A value set on an unwired uniform's control, by uniform name. A
     *  rename or a type change drops it (the code sync prunes it). */
    inputValues?: Record<string, number[]>
    /** The output is Data (#1394): the program's result stored as written,
     *  RGBA16F, linear, straight alpha, unclamped. Absent or false: a colour
     *  picture, sRGB premultiplied. */
    dataOut?: boolean
    /** Last compile error. See JavaScriptNodeParams._error. */
    _error?: string
}

/**
 * Math-style equations (`y = sin(x)`) drawn as a canvas2d Renderable: axes,
 * grid, a curve per expression. The `//@resolution`, `//@xrange` and
 * `//@yrange` directives become the Renderable's suggested resolution and
 * viewport, which Renderer2D rasterises against.
 */
export interface PlotNodeParams {
    /** One equation or definition per line, plus directives. */
    code: string
    /** Reserved for directive-declared sliders. */
    portManifest?: ShaderInputEntry[]
    /** Last parse or classification error, from the sync handler. */
    _error?: string
}

export interface TileGridParams {
    /** Cells across and down; whole numbers, 1..64. */
    columns: number
    rows: number
    /** Each row's shift right from the row below's start, a share of a cell:
     *  row r starts at fract(r * rowOffset). 0.5 = running bond, 0 = stack. */
    rowOffset: number
    /** 0..1: each row shifts by a random extra, up to half a cell either way. */
    offsetJitter: number
    /** 0..1: cell boundaries along a row move by up to 0.45 of a cell. */
    lengthJitter: number
    /** 0..1: each cell's face shrinks by up to half. */
    sizeJitter: number
    /** The joint between faces, a share of the cell's short side (0..0.5). */
    jointWidth: number
    /** The slope from the joint up to the face, a share of the short side (0..0.5). */
    bevel: number
    /** 0..1: corner radius, a share of the face's half short side. */
    round: number
    /** 0..1: each face's height is lowered by up to this much. */
    heightJitter: number
    seed: number
    /** "32" writes RGBA32F, 0..1 unrounded (the generators' Bit Depth convention). */
    bitDepth: "8" | "32"
    /** Pixels; null = Auto */
    width: number | null
    height: number | null
}
