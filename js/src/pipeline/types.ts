// Processing Pipeline Types
// Core interfaces for node graph execution, caching, and state management

import type { NodeType, NodeParamsMap } from "../node-types"
import type { Connection, GraphNode, PortType } from "../graph-model"
import type { VideoCompositionDesc } from "../video"
import type { ImageArrayDesc } from "../image-array"
import type { SignalChannel } from "../signal"
import type { ClipFitMode, ClipTransform } from "../video"
import type { ChangePhase, RetryTimers } from "../utils"

// Output Types

/**
 * Handle to a CPU-side image buffer.
 * Narrow this from `ImageHandle` via `if (!handle.isGPU)` or `if (handle.isGPU === false)`.
 */
export interface CPUImageHandle {
    /** Unique identifier for the handle */
    id: string
    /** Image width in pixels */
    width: number
    /** Image height in pixels */
    height: number
    /** Reference count for memory management */
    refCount: number
    /** Discriminant — always false for CPU handles */
    isGPU: false
    /** The picture repeats seamlessly (a Noise with Tile on): a filter after
     *  it reads round the edge when its Edges is Auto (nodes/_edges.ts).
     *  Absent = it does not. Rides the native sidecar as `"tiles": true`. */
    tiles?: boolean
    /** Pixel data (RGBA, 4 bytes per pixel) */
    data: Uint8Array
}

/**
 * Handle to a GPU texture.
 * Narrow this from `ImageHandle` via `if (handle.isGPU)`.
 */
export interface GPUImageHandle {
    /** Unique identifier for the handle */
    id: string
    /** Image width in pixels */
    width: number
    /** Image height in pixels */
    height: number
    /** Reference count for memory management */
    refCount: number
    /** Discriminant — always true for GPU handles */
    isGPU: true
    /** The picture repeats seamlessly (a Noise with Tile on): a filter after
     *  it reads round the edge when its Edges is Auto (nodes/_edges.ts).
     *  Absent = it does not. Rides the native sidecar as `"tiles": true`. */
    tiles?: boolean
    /** GPU texture ID from TextureRegistry */
    textureId: string
}

/**
 * Handle to a GPU texture or CPU pixel buffer. Discriminated by `isGPU`.
 * Always narrow on `isGPU` before reading `data` or `textureId`.
 */
export type ImageHandle = CPUImageHandle | GPUImageHandle

// Renderer2D — Renderable contract
//
// Generators that output renderer2d (Plot, JavaScript) emit a Renderable
// instead of allocating their own texture. Renderer2D's executor owns the
// target texture lifecycle and dispatches each upstream Renderable into it:
// paint receives a CanvasRenderingContext2D wrapping the target.
// Optional capability slots (estimateCost / getBounds / toIR) are
// future-proofing; generators implement them when there's a consumer.

/** Subset of theme tokens generators may use when drawing chrome (axes,
 *  grid, text). Kept tiny — extend on demand. */
export interface ThemeSnapshot {
    text: string
    textSecondary: string
    border: string
    background: string
    gridColor: string
    gridColorMajor: string
}

/** World-coordinate bounds (returned from Renderable.getBounds). */
export interface RenderableBounds {
    xmin: number
    xmax: number
    ymin: number
    ymax: number
}

/** Per-frame drawing options provided by Renderer2D to each upstream
 *  Renderable. Read by paint() to decide what to draw at this
 *  resolution / viewport / time. */
export interface DrawOpts {
    /** Logical pixel width (backing texture = width × pixelRatio). */
    width: number
    /** Logical pixel height. */
    height: number
    /** Backing-pixel scale (2 on retina). */
    pixelRatio: number
    /** Seconds since playback start. */
    time: number
    /** World-coordinate viewport. */
    viewport: RenderableBounds
    /** Theme snapshot for chrome rendering. */
    theme: ThemeSnapshot
    /** GPU context for renderables that need direct GPU ops (native
     *  texture compositing). Most paint through the pre-wrapped
     *  CanvasRenderingContext2D and ignore this. */
    gpu: GPUContext
}

/** Optional metadata a Renderable attaches to its renderer2d output.
 *  Renderer2D consumes these as defaults when the user hasn't set its
 *  own params (e.g. suggestedResolution from a `//@resolution` directive). */
export interface Renderer2DMetadata {
    suggestedResolution?: { width: number; height: number }
    suggestedViewport?: RenderableBounds
}

/** Methods common to all Renderables. Future capability slots live here. */
export interface RenderableBase {
    /** Content fingerprint — a string that changes when the Renderable's
     *  rendering behavior changes (e.g. a hash of the user's source code +
     *  resolved binding values). The pipeline cache uses this to detect
     *  output-content changes: without it, the cache only sees the paint
     *  closure's source text (which is stable across re-executions because
     *  closure-captured variables aren't in `Function.toString()`), so
     *  downstream nodes would never re-execute on a code edit. */
    id?: string
    estimateCost?(opts: DrawOpts): number
    getBounds?(opts: DrawOpts): RenderableBounds
    toIR?(opts: DrawOpts): unknown
}

/** Paint via a Canvas2D-compatible context. `TCtx` is parameterised
 *  because the concrete `CanvasRenderingContext2D` lives in `../canvas2d/`
 *  and importing it here would cycle (canvas2d → pipeline). Concrete
 *  callers (Renderer2D dispatcher, generator executors) parameterise with
 *  the real type; pipeline-level code reads `Canvas2DRenderable<unknown>`. */
export interface Canvas2DRenderable<TCtx = unknown> extends RenderableBase {
    kind: "canvas2d"
    paint(ctx: TCtx, opts: DrawOpts): void
}

export type Renderable<TCtx = unknown> = Canvas2DRenderable<TCtx>

/**
 * Discriminated union for all possible node output values.
 * Matches the PortType system in node-graph/types.ts
 *
 * `renderer2d` outputs carry a Renderable (a paint function + metadata)
 * rather than a pre-rasterized texture. The downstream Renderer2D node
 * allocates the target texture and invokes the Renderable's paint().
 */
/** One Mesh node wired into a Skeleton, as its Character carries it: the
 *  mesh's snapshot (a reference of the Character's own), each slot's
 *  picture (index 0 the material's albedo) and the light each slot gives
 *  off (its material's emissive), when any does. */
export interface CharacterMesh {
    handle: string
    albedos: Array<ImageHandle | undefined>
    glows?: Array<ImageHandle | undefined>
}

/** The channels of a material a mesh carries: a material output's, without
 *  its lit preview. */
export interface MeshMaterial {
    albedo: ImageHandle
    normal?: ImageHandle
    roughness?: ImageHandle
    metallic?: ImageHandle
    height?: ImageHandle
    ao?: ImageHandle
    emissive?: ImageHandle
    opacity?: ImageHandle
}

/**
 * One point of a path (a road, a river) over a picture. Places and lengths
 * are shares, so a path holds at any picture size: x of the width, y of the
 * height (0..1, top-left 0), width of the longer side. height is absolute on
 * the height's own 0..1 scale. A point without a width or height takes the
 * reader's own (the Path node's Width dial; the ground under it).
 */
export interface PathPoint {
    x: number
    y: number
    width?: number
    height?: number
}

/** One cell of a table: its real value, null when empty. A number the sheet
 *  shows in a format of its own (12%, $4.50) carries that text beside it. */
export type TableCell = null | number | string | boolean | { value: number; text: string }

/** One sheet of a table wire, its cells from A1. A row ends at its last cell
 *  with a value, so rows differ in length. */
export interface TableSheet {
    name: string
    rows: TableCell[][]
}

export type NodeOutput =
    /** `preview` is what the board shows in the node's body when the picture
     *  itself reads badly there (a data field whose alpha is near clear). The
     *  output owns it, as it owns `handle`; nothing downstream reads it. */
    | { type: "image"; handle: ImageHandle; preview?: ImageHandle }
    | { type: "imageArray"; descriptor: ImageArrayDesc }
    | { type: "number"; value: number }
    | { type: "vector2"; x: number; y: number }
    | { type: "vector3"; x: number; y: number; z: number }
    | { type: "vector4"; x: number; y: number; z: number; w: number }
    | { type: "color"; r: number; g: number; b: number; a: number }
    | { type: "text"; value: string; language?: string; bindings?: Record<string, NodeOutput> }
    | { type: "video"; descriptor: VideoCompositionDesc }
    // Baked, uniformly sampled function of time (`SignalChannel` from
    // js/src/signal/): pure JSON, hashed via valueJson like the video and
    // imageArray descriptors. A VALUE, not a stream - see docs/signal-design.md.
    | { type: "signal"; channel: SignalChannel }
    // An immutable native mesh snapshot (`mesh_<n>`, magerie.mesh), one
    // reference held by the entry and released when the pipeline evicts it.
    // `bytes` is the size the cache counts.
    // `material`: what the Mesh node's Material input held when it ran
    // (docs/design/3d-pipeline.md 7.1). The mesh carries it, so the preview,
    // a file out and every later reader take one thing.
    // `slotAlbedos[i]`: material slot i's picture, from the node's Material
    // input for it (slot 0's is `material.albedo`; index 0 stays empty).
    // `slotGlows[i]`: the light slot i gives off, that Material's emissive
    // (slot 0's is `material.emissive`). `meshPictures` reads both by slot.
    | { type: "mesh"; handle: string; bytes?: number; material?: MeshMaterial; slotAlbedos?: Array<ImageHandle | undefined>; slotGlows?: Array<ImageHandle | undefined> }
    // A Skeleton node's Character (docs/design/3d-skeleton-wiring.md): a
    // snapshot of its rig-only engine mesh (`mesh_<n>`, released as a mesh's
    // is) and the Mesh nodes wired into it, in input order, each mesh with
    // a reference of its own and its slots' pictures (slot 0 first).
    | { type: "skeleton"; handle: string; bytes?: number; meshes?: CharacterMesh[] }
    // An Effect node's effect (docs/design/effect-node.md 2): its native id
    // (`effect_<n>`, the node's own, never released by the pipeline) and its
    // revision, which grows with each edit, so a Scene takes the new one;
    // `textures[k]`: Texture input k + 1's picture, each with a reference of
    // its own (its parts draw with them).
    | { type: "effect"; handle: string; revision: number; textures?: Array<ImageHandle | undefined> }
    | { type: "renderer2d"; renderable: Renderable; metadata?: Renderer2DMetadata }
    // A line over a picture, its points in order (PathPoint): pure JSON,
    // hashed through valueJson as a signal is.
    | { type: "path"; points: PathPoint[] }
    // A Spreadsheet's cells, every sheet of it: pure JSON, hashed through
    // valueJson as a path is.
    | { type: "table"; sheets: TableSheet[] }
    // PBR channel bundle. albedo + emissive are COLOUR (sRGB-encoded, decoded
    // in the lit shader per #580); normal is a tangent-space vector; roughness,
    // metallic, ao and opacity are grayscale DATA read from R. `height` is
    // carried for export and downstream consumers and does NOT affect the flat
    // 2D lit preview (#586).
    | { type: "material"; albedo: ImageHandle; normal?: ImageHandle; roughness?: ImageHandle; metallic?: ImageHandle; height?: ImageHandle; ao?: ImageHandle; emissive?: ImageHandle; opacity?: ImageHandle; preview?: ImageHandle }
    // `waitingFor`: the input ports a node waits for, the ones it lacks,
    // from nodes/_waiting.ts (#1402).
    | { type: "empty"; waitingFor?: readonly string[] }
    | { type: "error"; message: string }

/**
 * Type-level mapping from PortType to its NodeOutput variant.
 * Ensures compile-time sync between port types and output types.
 */
export type PortTypeToOutput = {
    image: Extract<NodeOutput, { type: "image" }>
    imageArray: Extract<NodeOutput, { type: "imageArray" }>
    number: Extract<NodeOutput, { type: "number" }>
    vector2: Extract<NodeOutput, { type: "vector2" }>
    vector3: Extract<NodeOutput, { type: "vector3" }>
    vector4: Extract<NodeOutput, { type: "vector4" }>
    color: Extract<NodeOutput, { type: "color" }>
    text: Extract<NodeOutput, { type: "text" }>
    video: Extract<NodeOutput, { type: "video" }>
    signal: Extract<NodeOutput, { type: "signal" }>
    mesh: Extract<NodeOutput, { type: "mesh" }>
    skeleton: Extract<NodeOutput, { type: "skeleton" }>
    effect: Extract<NodeOutput, { type: "effect" }>
    path: Extract<NodeOutput, { type: "path" }>
    table: Extract<NodeOutput, { type: "table" }>
    renderer2d: Extract<NodeOutput, { type: "renderer2d" }>
    material: Extract<NodeOutput, { type: "material" }>
    any: NodeOutput
}

/**
 * Output from a single port on a node
 */
export interface PortOutput {
    portId: string
    output: NodeOutput
    /** Not an answer (#936): a read that failed for now (a drive not mounted,
     *  a share hiccup, a decode the GPU refused), so `output` stands in for
     *  what could not be read. The cache never reuses it, and the engine
     *  re-runs the node on the shared read-retry waits. Never for "there is
     *  no such thing" (no file set, an asset the document does not list):
     *  that is an answer, and caching it is what keeps it from re-running
     *  every pass. */
    transient?: true
}

/**
 * Result of executing a single node
 */
export interface NodeExecutionResult {
    nodeId: string
    outputs: PortOutput[]
    /** Execution time in milliseconds */
    duration: number
    /** Whether the result came from the cache. Only dirty nodes settle, so a
     *  cache hit (an undo, a revert) is still a change for what the node
     *  shows: never skip a settle for it. */
    fromCache: boolean
}

// GPU Context

/**
 * fBm shaping for `createNoiseTexture` (#588). A trailing options object rather
 * than three more positional arguments - the call already carries eleven.
 *
 * Every field is optional and every default reproduces the pre-#588 kernel, so
 * an existing call site keeps its exact output.
 */
export interface NoiseShaping {
    /** Frequency multiplier per octave. Default 2. Values <= 1 fall back to 2
     *  natively (the sum stops converging below that). */
    lacunarity?: number
    /** Domain-warp strength in noise-space units. 0 (default) skips the warp. */
    warp?: number
    /** Per-octave shaping: 0=standard (default), 1=ridged, 2=billow. */
    fractal?: number
    /** Seamless output: every octave's lattice wraps at the texture edge
     *  (frequencies snap to whole cells, Simplex rides the Perlin lattice).
     *  Default false = byte-identical to before. */
    tile?: boolean
    /** An RGBA32F output (Bit Depth 32, docs/design/height-precision.md).
     *  Default false: RGBA8. */
    float32?: boolean
}

/** A gradient ramp for a raster path (#639 phase A2). The same parameters
 *  `GenerateGradientTexture` takes, so the ramp the raster draws into a path
 *  and the one the BOARD generates for its `<Image gradient>` are one ramp. */
export interface VectorRasterGradientSpec {
    /** 0 = linear, 1 = radial, 2 = angular. */
    type: 0 | 1 | 2
    /** Radians. Linear: the axis (0 = left to right). Angular: the offset. */
    angle?: number
    /** Centre in 0..1 of the paint box. Radial and angular only. */
    centerX?: number
    centerY?: number
    /** Flat [pos, r, g, b, a] x N, straight colours in 0..1, sorted by pos.
     *  Up to 16 stops; a partial trailing stop is dropped. */
    stops: number[]
}

/** One entry for GPUContext.renderVectorPathsToTexture (#619). */
export interface VectorRasterPathSpec {
    /** SVG path data (M/L/Q/C/A/Z, absolute or relative). */
    d: string
    fill?: { r: number; g: number; b: number; a: number }
    fillRule?: "nonzero" | "evenodd"
    stroke?: { r: number; g: number; b: number; a: number }
    strokeWidth?: number
    strokeCap?: "butt" | "round" | "square"
    strokeJoin?: "miter" | "round" | "bevel"
    strokeDash?: number[]
    opacity?: number
    /** 2x3 affine [a, b, c, d, e, f] applied to the geometry before `scale`. */
    transform?: [number, number, number, number, number, number]
    /** Gradient paints (#639 A2). A ramp REPLACES the matching solid colour,
     *  which stays as the flattened fallback for a caller that cannot draw one. */
    fillGradient?: VectorRasterGradientSpec
    strokeGradient?: VectorRasterGradientSpec
    /** [x, y, w, h] the gradients span, in the path's own units BEFORE
     *  `transform` - so a gradient rides the shape through a move, a scale and
     *  a rotation. Omitted: the raster asks the path for its bounds. */
    paintBounds?: [number, number, number, number]
}

type MagerieGPU = NonNullable<typeof magerie.gpu>

/**
 * Passthroughs: the binding unchanged, documented on its magerie-gpu.d.ts
 * declaration, one `bind` line each in gpu/GPUContext.ts. A wrapper that adds
 * behaviour is an adapter, declared on GPUContext.
 */
type GPUPassthroughMethod =
    // Creation
    | "createGradientTexture" | "createCheckerboardTexture" | "createSDFShapeTexture"
    | "createBlankTexture" | "createMaskTexture" | "createTextureFromRGBA" | "renderTextToTexture"
    // Blending and compositing
    | "blendTextures" | "blendTexturesMasked" | "blendTexturesMaskedRegion" | "blendTexturesRegion"
    | "compositeLayers" | "blitTexture" | "blitTextureAffine" | "blitTextureAffineClipped" | "applyComposite"
    // Lifecycle, copies and readback
    | "getTextureSize" | "readbackTexture" | "releaseTexture" | "retainTexture" | "hasTexture"
    | "copyTexture" | "clearTexture" | "resizeTexture" | "exportTexture"
    | "loadImageFromFile" | "loadImageFromBytes"
    // Filters
    | "applyBlur" | "applySharpen" | "applyColorAdjust" | "applyLevels" | "applyInvert"
    | "applyThreshold" | "applyCrop" | "cropExtendTexture" | "splitChannels" | "mergeChannels"
    | "applyGradientMap" | "applyFloodFillRandomGrayscale" | "applyScatter" | "applyHSLAdjust"
    | "applyWarp"
    // Analysis
    | "computeKeyStats" | "computeHistogram"

/** Optional passthroughs: a test mock may omit them, so check before calling. */
type GPUOptionalMethod =
    | "readbackTextureFloat" | "encodeTextureToPng" | "renderVectorPathsToTexture" | "buildMipChain"
    | "getTextureFormat" | "computeHistogramRange" | "computeHistogramMatch" | "labelComponents" | "applyKeyRegions"
    | "computeDrainage" | "computeRoute"

/**
 * GPU ops for node executors. Passthroughs come by name; the members below are
 * adapters (a default, an options object, a boolean flag, a typed array or a
 * Promise).
 */
/** The `GPUContext` members `createGPUContext` writes out; the rest is the binding. */
export type GPUContextAdapters = Omit<GPUContext, GPUPassthroughMethod | GPUOptionalMethod>

export interface GPUContext
    extends Pick<MagerieGPU, GPUPassthroughMethod>, Partial<Pick<MagerieGPU, GPUOptionalMethod>> {
    /**
     * The fBm controls as one `shaping` object, not four more positionals.
     * @param noiseType - 0=perlin, 1=simplex, 2=voronoi, 3=white
     * @param offsetX - Horizontal offset for scrolling animation (default 0)
     * @param offsetY - Vertical offset for scrolling animation (default 0)
     * @param scaleY - Y-axis frequency; defaults to `scale` (isotropic)
     * @param voronoiMode - Voronoi sub-mode (noiseType=2 only): 0=F1 (default),
     *                 1=F2, 2=F2-F1 (cracks), 3=Cell (flat facets)
     * @param shaping - Optional fBm shaping (#588). Omitting it reproduces the
     *                 pre-#588 output exactly.
     * @returns Texture ID string, or empty string on failure
     */
    createNoiseTexture(
        width: number,
        height: number,
        noiseType: number,
        scale: number,
        seed: number,
        octaves: number,
        persistence: number,
        offsetX?: number,
        offsetY?: number,
        scaleY?: number,
        voronoiMode?: number,
        shaping?: NoiseShaping
    ): string

    /**
     * Takes a `Canvas2DCommandBuffer`'s Float64Array `[opcode, ...args]` stream
     * (canvas2d/commandList.ts). `textureIds[i]`: the DRAW_IMAGE source for ref
     * index `i`.
     */
    drawCanvas2D(
        destId: string,
        width: number,
        height: number,
        pixelRatio: number,
        ops: Float64Array,
        textureIds: string[]
    ): void

    /**
     * Null on failure. `cacheKey` `""` skips the decode cache.
     */
    loadImageFromBytesAsync(
        bytes: ArrayBuffer,
        cacheKey: string,
    ): Promise<{ textureId: string; width: number; height: number } | null>

    /**
     * The worker reads the file too; the bytes count only when they hash to
     * `location.hash`. Null on any failure (read, hash, decode): fall back to
     * a main-thread read. Absent on a mock.
     */
    loadImageFromDocumentAsync?(
        location: DocumentAssetLocation,
    ): Promise<{ textureId: string; width: number; height: number } | null>

    // Boolean flags: the binding takes them as 0 / 1.

    /**
     * @param translateX - Horizontal offset in pixels
     * @param translateY - Vertical offset in pixels
     * @param scale - Scale factor (1.0 = no change)
     * @param rotation - Rotation angle in degrees
     * @returns New texture ID string, or empty string on failure
     */
    applyTransform(
        textureId: string,
        translateX: number,
        translateY: number,
        scale: number,
        rotation: number,
        flipX: boolean,
        flipY: boolean
    ): string

    /**
     * Modulate alpha by a grayscale mask (luminance used as alpha).
     * @param invert - If true, inverts the mask (white becomes transparent)
     * @returns New texture ID string, or empty string on failure
     */
    applyMask(textureId: string, maskId: string, invert: boolean): string

    applyTile(textureId: string, repeatX: number, repeatY: number, offsetX: number, offsetY: number, mirror: boolean): string

    /** Dimensions swap. "" on failure. */
    rotateTexture90(textureId: string, clockwise: boolean): string

    /**
     * Dominant colors by native k-means in OKLCH space, after one GPU
     * resize + readback.
     * @param downsampleSize - Resize to this square dimension before analysis (e.g. 64)
     * @param k - Number of colors to extract
     * @param sortMode - 0=frequency, 1=hue, 2=lightness, 3=chroma
     * @param ignoreTransparent - Skip pixels with alpha < 10%
     * @returns Array of palette colors, or undefined on failure
     */
    extractColorPalette(
        textureId: string,
        downsampleSize: number,
        k: number,
        sortMode: number,
        ignoreTransparent: boolean,
    ): Array<{
        r: number; g: number; b: number; a: number;
        weight: number; lightness: number; chroma: number; hue: number;
    }> | undefined
    /** applyKeyRegions without the wait (#1306): the regions' verdict lands
     *  on a later frame. The same answer: the texture (the caller's), an
     *  overflow, or null on failure. */
    applyKeyRegionsAsync?(
        textureId: string,
        mode: number,
        gradientSeed: number,
    ): Promise<{ textureId: string } | { overflow: true } | null>
    /** computeDrainage without the wait (Fill Hollows, Flow): the read, the
     *  flood on a worker and the upload land on a later frame. The packed
     *  result (the caller's texture), or null on failure. */
    computeDrainageAsync?(textureId: string, seaLevel: number, edgesDrain: boolean): Promise<string | null>
    /** computeRoute without the wait (Route): the read and the search on a
     *  worker land on a later frame. The route's x, y pairs in pixels, or
     *  null on failure. */
    computeRouteAsync?(textureId: string, start: [number, number], end: [number, number],
        base: number, block: number, smooth: number): Promise<ArrayBuffer | null>
    /** extractColorPalette without the wait (#1307): the downsample's copy
     *  lands on a later frame and k-means runs on a worker. The same palette,
     *  or undefined on failure. */
    extractColorPaletteAsync?(
        textureId: string,
        downsampleSize: number,
        k: number,
        sortMode: number,
        ignoreTransparent: boolean,
    ): Promise<Array<{
        r: number; g: number; b: number; a: number;
        weight: number; lightness: number; chroma: number; hue: number;
    }> | undefined>

    /** Colours as 0..1 objects, not seven positional channels. */
    applyParticles(
        outW: number, outH: number, particles: Float32Array | number[], shapeType: number,
        color: { r: number; g: number; b: number },
        bg: { r: number; g: number; b: number; a: number },
        blendMode?: number,
    ): { imageId: string; idId: string } | undefined

    /**
     * One default differs from the binding's: an omitted `outputFormat` is
     * MatchInput (2), not RGBA8 (0), so a JS shader hop never re-quantizes a
     * 16F chain. `additionalTextureIds` / `userUniforms` default to [].
     */
    compileAndRunShader(
        source: string,
        inputTextureId: string,
        width: number,
        height: number,
        paramsX: number,
        paramsY: number,
        paramsZ: number,
        paramsW: number,
        additionalTextureIds?: string[],
        userUniforms?: number[],
        /** 0=RGBA8, 1=RGBA16F, 2=MatchInput (the default here), 3=RGBA32F
         *  (see nodes/shaderOutputFormat.ts). */
        outputFormat?: number,
    ): { textureId: string; error: string } | undefined
}

// Execution Context

/**
 * Context provided to node executors during execution.
 * Allows nodes to access inputs, report progress, and read assets.
 */
/** Where an embedded asset's bytes are: the open document's
 *  file, the asset's id in it, and its SHA-256 as the document lists it. A
 *  worker reads it from there, so the main thread reads nothing; the hash
 *  says the bytes it read are the ones the document means. */
export interface DocumentAssetLocation {
    path: string
    id: string
    hash: string
}

export interface ExecutionContext {
    /** The ID of the node being executed */
    nodeId: string

    /** Get input value connected to a port */
    getInput(portId: string): NodeOutput | null

    /** The name a person gave the node wired into `portId`: its label,
     *  where it is not the type's own name ("Body", not "Mesh"); null when
     *  unnamed, unwired, or for a definition without `readsInputLabels`.
     *  Not in the cache key: the engine re-runs a label reader on a rename. */
    getInputName?(portId: string): string | null

    /** Report execution progress (0-1) */
    reportProgress(progress: number): void

    /**
     * Check if execution was cancelled. Live since AGR P1.3 (#303):
     * reflects the native pipeline's cancel flag. Long multi-dispatch
     * executors (GPU iteration loops) should poll between dispatches
     * and return early WITHOUT caching a partial result — on today's
     * single thread the flag cannot flip mid-pass, but the P2 eval
     * thread will deliver mid-pass cancellation through exactly this
     * contract.
     */
    isCancelled(): boolean

    /** Read asset data from document. On the main thread: prefer
     *  `locateAsset` and a worker read where the bytes go to the GPU. */
    readAsset(assetRef: string): ArrayBuffer | null

    /** Where an embedded asset is, from what the open document lists (no
     *  read); null for a ref it does not hold, or without a document. */
    locateAsset?(assetRef: string): DocumentAssetLocation | null

    /**
     * Resolve an asset ref string to a filesystem path that
     * `gpu.loadImageFromFile` can accept. Handles `mal:<id>` (extract
     * from the bundled MAL .mage), `assets/<id>` (extract from the
     * current document), and raw paths (passed through). Returns null
     * when the ref points at a source the host hasn't wired (e.g. MAL
     * unavailable in a test environment without a registry).
     */
    resolveAssetPath?(assetRef: string): string | null

    /** The size to make a picture at: the node's own Width and Height, else
     *  its input's, else the document's, times the graph's Working Size.
     *  A generator draws at this, never at params.width / params.height. */
    outputSize: { width: number; height: number }

    /** The graph's Working Size, 1 at Full, 0.5 at Half, down to 0.125
     *  (`pipeline/workingSize.ts`). outputSize already carries it; a node
     *  sized by something other than its picture (a mesh grid, a sample
     *  count) multiplies by it. Exports render at Full. */
    workingScale?: number

    /** Current animation time in seconds (provided by animation loop) */
    time?: number

    /** Whether the pipeline is currently playing (for time-driven nodes like Time) */
    isPlaying?: boolean

    /** Deterministic frame step in seconds, set while a bake drives the engine
     *  at a fixed rate (#422 P1). Executors deriving a per-frame dt must prefer
     *  this over wall-clock time deltas (which are heuristically clamped).
     *  Absent during live playback. */
    fixedStepDt?: number

    /** True when this node is an interior of a FILTER-style child graph
     *  (image-layer filters, the Frame Baker chain, live clip filters, and
     *  transitions) rather than the main graph or ordinary subgraph re-entry.
     *
     *  Such interiors are evaluated as per-frame pure functions with no UI
     *  attached. The JavaScript node's arming model is manual - it runs only
     *  after an explicit Run or during playback - so a script node in a filter
     *  interior could never arm and emitted empty outputs forever, which
     *  rendered WHITE downstream (#462). Executors with a manual/armed model
     *  should treat this as an implicit trigger. */
    isFilterInterior?: boolean
    /** True in a pass a tool call runs to its end to answer from (MCP's
     *  bringUpToDate): an embedded picture is decoded here, on this thread,
     *  so the node answers in this pass and a script's next line can read it.
     *  The board's own passes leave it unset and decode on a worker. */
    blockingAssetLoads?: boolean
    /** True while a person holds a dial (the gesture flag, #1314) and the
     *  pass is the board's own (#1381): a heavy executor may run a cheap
     *  draft. Reading it marks the node as drafted, so the release (and any
     *  tool call's pass) runs it again in full; never true in a tool call's
     *  pass, so a script, MCP or an export never reads a draft. */
    readonly draft?: boolean

    /**
     * Get/set node instance state (persists across executions).
     * Useful for stateful nodes like Smooth that need to remember previous values.
     * Keys are scoped to `nodeId` — reads/writes touch the state slot of the
     * node being executed.
     */
    getState<T>(key: string): T | undefined
    setState<T>(key: string, value: T): void

    /**
     * Read/write state on a DIFFERENT node's slot. Used by the subgraph
     * executor to build per-inner-node state access (so an inner node's
     * paint canvas and temp-path entries land in the same slot the paint
     * UI and restore path write to, keyed by the inner node's own UUID).
     *
     * Prefer `getState`/`setState` for the currently-executing node — only
     * reach for these when you legitimately need to touch another node's
     * slot, since it sidesteps the per-node scoping that `getState` gives
     * you for free.
     */
    getNodeState<T>(nodeId: string, key: string): T | undefined
    setNodeState<T>(nodeId: string, key: string, value: T): void

    /**
     * The output this node last settled with on `portId`, hit or run: what
     * the board shows for it now (#885). A cache hit runs no executor, so
     * state an executor keeps from its own runs can be older than this. Null
     * when it has settled nothing there yet. Absent on mock contexts.
     */
    getShownOutput?(portId: string): NodeOutput | null

    /**
     * Run a filter child graph through the native scheduler: one image
     * in, one image out (AGR P5.1.x, #322). `childGraphId` is the
     * mirrored child GraphCore for the filter's subgraph node (obtained
     * via `getChildGraphId(filterNodeId)` and pushed to instance state
     * as `filterGraphId:<layerId>`). `inputTextureId` is injected into
     * the filter graph's exported image input.
     *
     * Returns the output texture id — RETAINED once by native for the
     * caller, which OWNS that ref and must release it once (via
     * `gpu.releaseTexture`) when done. Returns undefined when the native
     * binding is unavailable (test/pipeline-only contexts) or the run
     * produced no output; the caller treats that as a pass-through (use
     * the raw input). Replaces the deleted JS `executeFilterSubgraph`
     * mini-scheduler.
     */
    runChildImageGraph?(childGraphId: string, inputTextureId: string, width: number, height: number): string | undefined

    /**
     * Run a SIGNAL child graph (docs/signal-design.md): inject `inValueJson`
     * on the `inNodeId` interior's first input, run the interior, and return
     * the `outNodeId` interior's output valueJson. Undefined when the binding
     * is unavailable or the run produced nothing, which the caller reads as
     * "no channel" rather than as an error.
     *
     * The clip-subgraph seam. Referenced rather than wired, for the same
     * reason a live filter is: wiring it would make the timeline feed itself.
     * SYNCHRONOUS, so an interior that parks produces nothing - which is why
     * Audio Level caches its decode instead of awaiting it.
     */
    runSignalChildGraph?(childGraphId: string, inNodeId: string, inValueJson: string, outNodeId: string): string | undefined

    /**
     * GPU texture operations (optional).
     * Available when running on a platform with GPU support.
     * Nodes should check for gpu existence and fall back to CPU if unavailable.
     */
    gpu?: GPUContext
}

/**
 * Execution context with guaranteed GPU availability.
 * Use this type in node definitions that require GPU (generators, filters that
 * only have GPU implementations). The pipeline engine ensures gpu is non-null
 * before calling execute on GPU-requiring nodes.
 */
export interface GPUExecutionContext extends ExecutionContext {
    gpu: GPUContext
}

// Pipeline State

/**
 * Possible states for a node in the pipeline
 */
export type NodeDirtyState = "clean" | "dirty" | "executing" | "error"

/** What bringUpToDate needs of a pipeline: a pass run to its end on the
 *  call (the native execute is synchronous), and who is still working after
 *  it. NativePipelineEngine has it; so do MCP's pipeline refs. */
/** The graph's Working Size: Full, Half, Quarter, Eighth (workingSize.ts). */
export type WorkingScale = 1 | 0.5 | 0.25 | 0.125

export interface UpToDateSource {
    execute(): unknown
    /** Calls pair and nest (NativePipelineEngine.setBlockingAssetLoads). */
    setBlockingAssetLoads?(on: boolean): void
    /** The graph's Working Size (pipeline/workingSize.ts). */
    getWorkingScale?(): number
    setWorkingScale?(scale: number): void
    getState?(): { executingNodes: ReadonlySet<string> }
    getRetryingNodes?(): string[]
}

/**
 * Overall pipeline state exposed to React components
 */
export interface PipelineState {
    /** Dirty state per node */
    nodeStates: Map<string, NodeDirtyState>

    /** Set of currently executing nodes */
    executingNodes: Set<string>

    /** Error messages per node */
    errors: Map<string, string>

    /** Overall pipeline status */
    status: "idle" | "executing" | "error"
}

// Execution Options

/**
 * Options for pipeline execution
 */
export interface ExecutionOptions {
    /** Force re-execution even if cached */
    force?: boolean

    /** Target node (execute only its subgraph) */
    targetNodeId?: string

    /** Cancellation signal */
    signal?: AbortSignal
}

// Event Types

/**
 * Events emitted by the pipeline engine
 */
/** "inputHistogram" carries the node id whose instance state "histogram"
 *  changed (#1308): its bins land after the node's nodeComplete. */
export type PipelineEventType = "stateChange" | "nodeComplete" | "error" | "passDelivery" | "inputHistogram"

export interface PipelineError {
    type: "cycle" | "execution" | "unknown"
    message: string
    nodeId?: string
    cycleNodes?: string[]
}

// Helper Types

/** How setGraph treats the nodes the new graph lacks. */
export interface SetGraphOptions {
    /** A subgraph level swap (#820 P4): the nodes it lacks are on another
     *  level, not deleted. Their instance state stays where it is for the
     *  way back, and takes no place in the deleted nodes' tombstone LRU,
     *  where navigating a big level would push the oldest out. */
    levelSwap?: boolean
}

/**
 * Extended GraphNode with typed parameters for pipeline execution.
 * Uses Omit to override the base `params` type from GraphNode
 * with the strongly-typed NodeParamsMap union.
 */
export interface ExecutableNode extends Omit<GraphNode, "params" | "type"> {
    type: NodeType
    params: NodeParamsMap[NodeType]
}

/**
 * Minimal interface describing what the pipeline scheduler needs from a node
 * definition. Defined here (rather than importing NodeDefinition from ../nodes)
 * to avoid a circular type dependency: nodes/types.ts imports ExecutionContext
 * from pipeline.
 */
export interface PipelineNodeDefinition {
    ports: {
        inputs: Array<{ id: string; type: PortType; alignWithParam?: string; alignWithParams?: string[] }>
        outputs: Array<{ id: string; type: PortType }>
    }
    /** See {@link NodeDefinition.outputSizeMode}. Mirrored here so the
     *  pipeline can resolve output dimensions without importing from
     *  ../nodes (which would create a circular type dependency). */
    outputSizeMode?: "inherit" | "canvas"
    /** See {@link NodeDefinition.sizeInputs}. */
    sizeInputs?: readonly string[]
    /** See {@link NodeDefinition.keepsTiles}. */
    keepsTiles?: boolean
    /** The type's own name: a node still labelled with it is unnamed. */
    displayName?: string
    /** See {@link NodeDefinition.readsInputLabels}. */
    readsInputLabels?: boolean
    /** See {@link NodeDefinition.recall}. */
    recall?(nodeId: string, outputs: readonly PortOutput[]): void
    /** See {@link NodeDefinition.outputSize}: the size this node's image
     *  output actually has, when it differs from params.width/height (a
     *  Frame's output resolution vs its world size). */
    outputSize?(params: Record<string, unknown>): { width: number; height: number } | null
    execute(params: NodeParamsMap[NodeType], context: ExecutionContext): Promise<PortOutput[]>
}

/**
 * Interface for resolving node definitions by type.
 * Injected into the pipeline shim to decouple it from the node registry singleton.
 */
export interface NodeResolver {
    /**
     * Look up a node's pipeline definition. Accepts a raw string so callers
     * reading from `ExecutableNode.type` (which mirrors `GraphNode.type:
     * string` for forward-compat) don't need an `as NodeType` cast at the
     * boundary. Returns `undefined` for unknown types.
     */
    getDefinition(type: string): PipelineNodeDefinition | undefined
}

/**
 * Callback type for pipeline events
 */
export type PipelineEventCallback<T = unknown> = (data: T) => void

/** 0-1. */
export interface PortColor { r: number; g: number; b: number; a: number }

export interface PlaybackSnapshot {
    currentTime: number
    drivenParamValues: Map<string, Record<string, number>>
    nodeOutputTextures: Map<string, string>
    /** For port swatches. */
    nodePortColors: Map<string, Map<string, PortColor>>
    /** Serialized JSON, compared as strings so consumers react only to real
     *  composition changes. */
    nodeVideoOutputs: Map<string, string>
    /** Serialized `{ albedo, normal, ... }` with only the channels the bundle
     *  carries, string-compared like nodeVideoOutputs. A material's payload is
     *  a SET of textures; nodeOutputTextures carries only the preview. */
    nodeMaterialChannels: Map<string, string>
    /** A count per Mesh node, up by one each time it settles. Its picture
     *  is drawn from its material's albedo, and a paint stroke changes those
     *  pixels in place under the same texture id, so the id alone never says
     *  the mesh needs drawing again. */
    nodeOutputRevisions: Map<string, number>
    /** A Mesh node's further material slots' pictures (docs/design/3d-material-slots.md):
     *  a JSON array of texture ids by slot, null for a slot with none (slot
     *  0's is nodeOutputTextures). String-compared; each id retained while shown. */
    nodeMeshSlotTextures: Map<string, string>
    /** The light each of a Mesh node's material slots gives off (its
     *  Material's emissive), in the same shape, slot 0's included. */
    nodeMeshGlowTextures: Map<string, string>
}

/** What a Video Monitor publishes for its session so an upstream Timeline can
 *  drive and follow it. getStatus is null until the session is ready;
 *  soundFailure is why its sound stopped for good, when it has (#1094);
 *  frameFailure why its picture did (#1476, until it is asked again). */
export interface VideoTransportHandle {
    seek(timeSec: number): void
    play(): void
    pause(): void
    getStatus(): { time: number; duration: number; playing: boolean; soundFailure?: string; frameFailure?: string } | null
}

/** A play, pause or seek a node's session was told, and the time it went to, s. */
export interface VideoSessionAction {
    node: string
    kind: "play" | "pause" | "seek"
    time: number
}

/** What a Video Timeline publishes of its playhead, for a filter that plays
 *  into it to show the same moment (video/fedPosition.ts). */
export interface VideoPlayheadHandle {
    /** A Monitor below it plays it now. */
    playing(): boolean
    /** The time in the source `guid` names (a base guid) at the playhead:
     *  undefined when no clip of it is under the playhead. */
    sourceTime(guid: string): number | undefined
}

/** What a Video Timeline publishes to each downstream Monitor for transform
 *  gizmos over the frame. Present only while a clip is selected; the monitor
 *  also requires the playhead inside `clipRange`. */
export interface VideoGizmoContext {
    timelineNodeId: string
    selectedClipId: string
    /** Seconds. */
    clipRange: { start: number; end: number }
    fit: ClipFitMode
    transform: ClipTransform
    /** For clipRectInRaster. */
    sourceSize: { width: number; height: number }
    raster: { width: number; height: number }
    /** "live" during a drag, "commit" on release (one undo step). */
    onTransformChange: (partial: Partial<ClipTransform>, phase: ChangePhase) => void
    /** Gizmo context menu: the same commits as the Inspector's controls. */
    onFitChange?: (fit: ClipFitMode) => void
    onResetTransform?: () => void
    /** Topmost enabled clip at a raster-fraction point, or null. The gizmo
     *  checks it so a SELECTED clip underneath does not hijack a press on a
     *  clip drawn on top: the press bubbles to the body pick. */
    topmostClipIdAt?: (fx: number, fy: number, timeSec: number) => string | null
}

/** Monitor -> timeline pick. `fx`/`fy` are raster fractions (outside [0,1] on
 *  a letterbox miss), `timeSec` the monitor's displayed time. The timeline
 *  selects the topmost enabled clip there, or deselects. True on a hit; on a
 *  miss the monitor selects its own node. */
export type VideoPickCallback = (fx: number, fy: number, timeSec: number) => boolean

/** For a cross-document `instanceOf` such as `mal:<id>`. Tests usually omit
 *  it (local-only graphs). */
export type CrossDocSourceResolver = (instanceOf: string) => GraphNode | null

export interface SyncInstanceStateOptions {
    resolveCrossDocSource?: CrossDocSourceResolver
}

/**
 * Pipeline engine configuration.
 */
export interface PipelineConfig {
    /** Enable automatic execution on changes (default: true) */
    autoExecute: boolean
    /** Debounce delay in ms (default: 100) */
    debounceMs: number
    /** Default output size for generators (default: 1024x1024) */
    defaultOutputSize: { width: number; height: number }
    /** Maximum cache size in bytes (default: 512 MB) */
    maxCacheSize: number
    /** Maximum number of cache entries (default: 100) */
    maxCacheEntries: number
    /** Per-frame epoch slice budget in ms (AGR P2.5; 0 = one node per
     *  slice, used by tests for determinism). */
    sliceBudgetMs: number
    /** The transient-retry waits' clock; tests pass a manual one. */
    retryTimers?: RetryTimers
}
