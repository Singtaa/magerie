// Previews are TEXTURES: each call stamps the resolved dabs into a one-layer
// `magerie.canvas` with one batched `handle.renderDabs` call, then returns
// its composite. Replaying through StrokeCoordinator applies every brush
// feature (dynamics, rotation, scatter).
//
// To re-record DEFAULT_STROKE_PATH: `./run.sh --dev`, draw on a Brush node,
// exit paint mode, click "Set Default" (dev builds only), then copy
// `_default_stroke.json` into it.

import { createStrokeCoordinator, applyTiltToStrokeSettings, getShapeFootprint } from "../brush"
import { brushSettingsToCanvasStrokeOpts, createTextureLRU, brushTextureRecoveries, resolveShapeTextureForNative } from "../canvas"
import { brushDefinitionToSettings, brushNodeParamsToBrushSettings } from "../brush-library"
import { markPictureThumbnail } from "../brush"
import type { BrushGPU, BrushPreviewBackdrop, BrushSettings, Dab } from "../brush"
import type { BrushPreset } from "../brush-library"
import type { CanvasHandle } from "../magerie"
import type { BrushNodeParams } from "../document"
import type { LibraryRegistry } from "../library"
import type { Graph } from "../graph-model"
import type { NodeGraphAction } from "./types"

/** Coordinates normalized to 0-1. */
export interface StrokePoint {
    x: number
    y: number
    pressure: number
    /** ms. Lets the replay reproduce the live per-dab velocity (and 1-Euro
     *  smoothing). Recordings without it replay on wall-clock timing. */
    t?: number
    /** [-1, 1] per axis, as PointerEvent.tiltX, so the preview shows the
     *  stroke's tilt without a pen. Tilt-less recordings replay upright. */
    tiltX?: number
    tiltY?: number
}

/** Width / height of the drawing area it was recorded on. */
const DEFAULT_STROKE_ASPECT = 1.46

/** Brush size / canvas width at recording time. Every default stroke draws
 *  at it: the node preview, the baked Library tiles and the live picker
 *  tiles, so a custom brush sits beside a Library one at the same weight. */
const DEFAULT_STROKE_SIZE_RATIO = 0.041

/** Past this a stroke stops reading as one line in a tile. */
const MAX_STROKE_SCALE = 2.5
/** Under this the change doesn't show: the tile stays as it was. */
const MIN_STROKE_SCALE = 1.1

/**
 * How much bigger the default stroke draws so a brush whose look lives
 * outside its core (a glow's halo, a soft or speckled spread) gets room:
 * the core grows to the width its reach covers, sqrt(reach / core). A hard
 * tip's reach is its core: 1. From the tip alone, never the stroke's own
 * size or colour, so a slider drag reads the cached measure. A procedural
 * tip is a crisp circle: 1.
 */
export function strokeScaleFor(s: BrushSettings): number {
    const tex = s.shapeTextureId ?? resolveShapeTextureForNative(s.shapeTexturePath)
    if (!tex) return 1
    const fp = getShapeFootprint(tex)
    if (!fp) return 1
    const scale = Math.sqrt(fp.reach / fp.core)
    return scale < MIN_STROKE_SCALE ? 1 : Math.min(MAX_STROKE_SCALE, scale)
}

/** The default stroke's size on a canvas this wide, room made for the tip.
 *  Jitter is relative to size and already has its room at 1x, so it shrinks
 *  by the same scale: the tip grows, the spread stays (a Spray would clump). */
export function defaultStrokeSize(s: BrushSettings, canvasWidth: number): { size: number; jitterLateral: number; jitterLinear: number } {
    const scale = strokeScaleFor(s)
    return {
        size: canvasWidth * DEFAULT_STROKE_SIZE_RATIO * scale,
        jitterLateral: (s.jitterLateral ?? 0) / scale,
        jitterLinear: (s.jitterLinear ?? 0) / scale,
    }
}

// prettier-ignore
const DEFAULT_STROKE_PATH: StrokePoint[] = [
    {x:0.1865,y:0.1677,p:0},{x:0.1856,y:0.1670,p:0.080},{x:0.1847,y:0.1796,p:0.230},
    {x:0.1847,y:0.2106,p:0.257},{x:0.1839,y:0.2461,p:0.283},{x:0.1805,y:0.2794,p:0.308},
    {x:0.1735,y:0.3248,p:0.332},{x:0.1659,y:0.3713,p:0.378},{x:0.1622,y:0.4046,p:0.378},
    {x:0.1599,y:0.4307,p:0.400},{x:0.1579,y:0.4504,p:0.421},{x:0.1577,y:0.4641,p:0.461},
    {x:0.1577,y:0.4796,p:0.461},{x:0.1576,y:0.4934,p:0.480},{x:0.1576,y:0.5034,p:0.498},
    {x:0.1592,y:0.5058,p:0.532},{x:0.1682,y:0.5058,p:0.532},{x:0.1942,y:0.4973,p:0.549},
    {x:0.2328,y:0.4724,p:0.564},{x:0.3097,y:0.4009,p:0.580},{x:0.3341,y:0.3770,p:0.609},
    {x:0.3608,y:0.3499,p:0.622},{x:0.3909,y:0.3196,p:0.636},{x:0.4048,y:0.3065,p:0.661},
    {x:0.4205,y:0.2954,p:0.672},{x:0.4255,y:0.3205,p:0.706},{x:0.4104,y:0.3582,p:0.716},
    {x:0.3889,y:0.4057,p:0.726},{x:0.3658,y:0.4551,p:0.736},{x:0.3528,y:0.4844,p:0.745},
    {x:0.3423,y:0.5100,p:0.754},{x:0.3204,y:0.5829,p:0.762},{x:0.3193,y:0.5972,p:0.779},
    {x:0.3340,y:0.6000,p:0.786},{x:0.3700,y:0.5894,p:0.794},{x:0.4709,y:0.5151,p:0.801},
    {x:0.5146,y:0.4746,p:0.815},{x:0.5527,y:0.4407,p:0.821},{x:0.5871,y:0.4117,p:0.827},
    {x:0.6099,y:0.3944,p:0.839},{x:0.6240,y:0.3855,p:0.845},{x:0.6266,y:0.3865,p:0.850},
    {x:0.6212,y:0.4019,p:0.861},{x:0.6015,y:0.4398,p:0.861},{x:0.5697,y:0.4978,p:0.866},
    {x:0.5389,y:0.5542,p:0.870},{x:0.5175,y:0.5941,p:0.879},{x:0.5024,y:0.6227,p:0.879},
    {x:0.4890,y:0.6496,p:0.883},{x:0.4708,y:0.6933,p:0.887},{x:0.4583,y:0.7265,p:0.891},
    {x:0.4869,y:0.7300,p:0.899},{x:0.5304,y:0.7024,p:0.902},{x:0.5929,y:0.6538,p:0.906},
    {x:0.6834,y:0.5845,p:0.912},{x:0.7068,y:0.5674,p:0.915},{x:0.7292,y:0.5512,p:0.918},
    {x:0.7593,y:0.5299,p:0.924},{x:0.7803,y:0.5184,p:0.924},{x:0.7853,y:0.5190,p:0.927},
    {x:0.7768,y:0.5382,p:0.929},{x:0.7514,y:0.5835,p:0.932},{x:0.7234,y:0.6296,p:0.934},
    {x:0.7031,y:0.6638,p:0.936},{x:0.6905,y:0.6845,p:0.939},{x:0.6617,y:0.7324,p:0.941},
    {x:0.6469,y:0.7602,p:0.945},{x:0.6367,y:0.7823,p:0.947},{x:0.6428,y:0.7968,p:0.949},
    {x:0.6633,y:0.7950,p:0.952},{x:0.7018,y:0.7738,p:0.954},{x:0.8029,y:0.6965,p:0.955},
    {x:0.8473,y:0.6558,p:0.957},{x:0.8858,y:0.6209,p:0.924},{x:0.9405,y:0.5797,p:0.891},
].map(p => ({ x: p.x, y: p.y, pressure: p.p }))

function getDefaultStrokePath(canvasW: number, canvasH: number): StrokePoint[] {
    const canvasAspect = canvasW / canvasH
    let fitW: number, fitH: number, offsetX: number, offsetY: number
    if (DEFAULT_STROKE_ASPECT >= canvasAspect) {
        fitW = canvasW
        fitH = canvasW / DEFAULT_STROKE_ASPECT
        offsetX = 0
        offsetY = (canvasH - fitH) / 2
    } else {
        fitH = canvasH
        fitW = canvasH * DEFAULT_STROKE_ASPECT
        offsetX = (canvasW - fitW) / 2
        offsetY = 0
    }
    return DEFAULT_STROKE_PATH.map(p => ({
        x: offsetX + p.x * fitW,
        y: offsetY + p.y * fitH,
        pressure: p.pressure,
    }))
}

/** FNV-1a of the points: the seed when no live stroke id was recorded.
 *  Stable across regens, so a replay looks the same every time. */
function fallbackStrokeIdFromPath(points: StrokePoint[]): string {
    let h = 0x811c9dc5
    for (const p of points) {
        const xi = Math.round(p.x * 1e6)
        const yi = Math.round(p.y * 1e6)
        const pi = Math.round(p.pressure * 1e6)
        h ^= xi; h = Math.imul(h, 0x01000193)
        h ^= yi; h = Math.imul(h, 0x01000193)
        h ^= pi; h = Math.imul(h, 0x01000193)
    }
    return `path-${(h >>> 0).toString(16)}`
}

/** `strokeId` seeds the coordinator's PRNG: pass the live stroke's id so
 *  replays match the live composite pixel for pixel. */
export function collectDabsForPath(
    points: StrokePoint[],
    settings: BrushSettings,
    strokeId?: string,
): Dab[] {
    if (points.length < 2) return []
    const dabs: Dab[] = []
    const coordinator = createStrokeCoordinator(
        (dab) => { dabs.push(dab) },
        // End taper: dabs are collected, not stamped, so the restamp reset
        // clears the array and endStroke's re-stamp leaves the tapered list.
        () => { dabs.length = 0 },
    )
    // Off by default for replay. The freeze runs off the recorded
    // timestamps, so a Taper param change re-renders with the new taper.
    coordinator.setCatchupEnabled(true)
    // Recorded timestamps (seconds, relative to the first sample) reproduce
    // the live velocity; recordings without `t` get a steady 1/120 s cadence.
    const t0 = points[0].t
    const replayTime = (i: number): number | undefined => {
        if (t0 == null) return i / 120          // legacy: synthetic ~120Hz cadence
        const p = points[i]
        return p.t != null ? (p.t - t0) / 1000 : undefined
    }
    const seed = strokeId ?? fallbackStrokeIdFromPath(points)
    // "pen" is the no-policy device class: the synthetic mouse taper is a
    // live-input courtesy, not part of the brush.
    coordinator.beginStroke(points[0].x, points[0].y, points[0].pressure, settings, seed, replayTime(0), points[0].tiltX ?? 0, points[0].tiltY ?? 0, "pen")
    for (let i = 1; i < points.length; i++) {
        coordinator.strokeTo(points[i].x, points[i].y, points[i].pressure, replayTime(i), points[i].tiltX ?? 0, points[i].tiltY ?? 0)
    }
    coordinator.endStroke()
    return dabs
}

/** Caller-owned: reuse across regens via `acquirePreviewCanvas`, release
 *  with `cache.handle.release()` on unmount. Size is fixed at create. */
export interface PreviewCanvasCache {
    handle: CanvasHandle
    layerId: string
    width: number
    height: number
}

/** Null when `magerie.canvas` is unavailable.
 *
 *  The old canvas is released a tick later: its texture IS the preview on
 *  the board, and an Image element does not retain, so a synchronous release
 *  would blank the preview until React commits the new texture. */
export function acquirePreviewCanvas(
    width: number,
    height: number,
    existing: PreviewCanvasCache | null,
): PreviewCanvasCache | null {
    if (typeof magerie === "undefined" || !magerie.canvas) return null
    if (existing && existing.width === width && existing.height === height) {
        return existing
    }
    if (existing) {
        const old = existing.handle
        setTimeout(() => old.release(), 0)
    }
    const handle = magerie.canvas.create(width, height)
    if (!handle) return null
    const layerId = handle.addLayer()
    return { handle, layerId, width, height }
}

/** Layout `Canvas::RenderDabs` expects: 5 floats per dab, 8 when any dab
 *  carries wet-path terms (pull / deposit / blur radius), 9 when any is an
 *  oval (roundness). */
function packDabs(dabs: Dab[]): { buf: Float32Array; stride: 5 | 8 | 9 } {
    const stride: 5 | 8 | 9 = dabs.some(d => d.roundness !== undefined && d.roundness !== 1) ? 9
        : dabs.some(d => d.wet != null) ? 8 : 5
    const buf = new Float32Array(dabs.length * stride)
    for (let i = 0; i < dabs.length; i++) {
        const d = dabs[i]
        const o = i * stride
        buf[o + 0] = d.x
        buf[o + 1] = d.y
        buf[o + 2] = d.size
        buf[o + 3] = d.dabOpacity
        buf[o + 4] = d.rotation
        if (stride >= 8) {
            buf[o + 5] = d.wet ? d.wet.pull : -1
            buf[o + 6] = d.wet ? d.wet.deposit : 1
            buf[o + 7] = d.wet ? d.wet.blurRadius : -1
        }
        if (stride === 9) buf[o + 8] = d.roundness ?? 1
    }
    return { buf, stride }
}

type Rgba = { r: number; g: number; b: number; a: number }
type Rgb = { r: number; g: number; b: number }


const LIGHT_BLEND_MODES = new Set(["add", "screen", "colorDodge"])
const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 }
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }
/** Dusk: dark enough for light to read, not black, so a halo shows. */
export const LIGHT_SCENE_BASE: Rgba = { r: 0.11, g: 0.12, b: 0.15, a: 1 }
/** A light brush previewed in a dark colour adds nothing: warm light instead. */
export const LIGHT_SCENE_COLOR: Rgb = { r: 1, g: 0.78, b: 0.42 }
/** Three bands across the stroke's zigzag, for a Blender to drag together. */
export const BLEND_SCENE_BANDS: Rgb[] = [
    { r: 0.82, g: 0.66, b: 0.22 },
    { r: 0.04, g: 0.44, b: 0.8 },
    { r: 0.78, g: 0.38, b: 0.54 },
]
/** The Paint backdrop's ground. With the bands, the look chosen on a
 *  Windows build, where the picker drew the old bands-on-white scene
 *  RGB-inverted: these are those inverted colours on black, so the same
 *  look comes out of the renderer on every platform. */
const PAINT_SCENE_BASE: Rgba = { r: 0, g: 0, b: 0, a: 1 }

/** What a brush's preview strokes onto: its `previewBackdrop`, or, absent,
 *  the default for its effect. Most brushes: plain white. A brush that only
 *  adds light shows nothing there (dusk), and one that lays no paint of its
 *  own has nothing to move on a blank canvas (paint: colour bands). */
export function previewBackdropFor(
    s: { previewBackdrop?: BrushPreviewBackdrop; dilution?: number; pull?: number; wetMixBlur?: number; blendMode?: string },
): BrushPreviewBackdrop {
    if (s.previewBackdrop) return s.previewBackdrop
    if (s.blendMode && LIGHT_BLEND_MODES.has(s.blendMode)) return "dusk"
    const laysNoPaint = (s.dilution ?? 0) >= 0.999
    const moves = (s.pull ?? 0) > 0 || (s.wetMixBlur ?? 0) > 0
    return laysNoPaint && moves && (s.blendMode ?? "normal") === "normal" ? "paint" : "plain"
}

/** The scene's ground and, for a light brush, its colour. */
function sceneLook(backdrop: BrushPreviewBackdrop, s: BrushSettings): { base: Rgba; settings: BrushSettings } {
    const light = LIGHT_BLEND_MODES.has(s.blendMode)
    // Plain is white on black: light on white paper would show nothing.
    const base = backdrop === "dusk" ? LIGHT_SCENE_BASE
        : backdrop === "paint" ? PAINT_SCENE_BASE
        : light ? BLACK : WHITE
    // A dark colour vanishes on a dark ground (Dusk, Paint), and added light
    // in one adds nothing on any backdrop: warm light instead.
    if (backdrop === "plain" && !light) return { base, settings: s }
    const c = s.color
    const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
    return { base, settings: luma < 0.5 ? { ...s, color: LIGHT_SCENE_COLOR } : s }
}

/** The Blender scene's bands: hard round dabs in columns, laid as plain
 *  paint before the stroke. */
function sceneBands(s: BrushSettings, width: number, height: number): Array<{ settings: BrushSettings; dabs: Dab[] }> {
    const radius = width * 0.08
    return BLEND_SCENE_BANDS.map((color, i) => {
        const x = width * (0.28 + 0.22 * i)
        const dabs: Dab[] = []
        for (let y = 0; y <= height; y += radius * 0.25) dabs.push({ x, y, pressure: 1, size: radius, dabOpacity: 1, rotation: 0 })
        const settings: BrushSettings = {
            ...s, color, opacity: 1, flow: 1, blendMode: "normal", renderingMode: "lightGlaze",
            shapeTexturePath: undefined, grainTexturePath: undefined, grainDepth: 0,
            dilution: 0, pull: 0, wetMixBlur: 0, buildup: 0, wetEdges: 0, burntEdges: 0, wetBlur: 0,
        }
        return { settings, dabs }
    })
}

/** With `copy`, returns a JS-owned copy (caller releases); without, the
 *  canvas's own texture, borrowed: the next render into the canvas
 *  overwrites it. The one-layer, full-opacity canvas's composite is its
 *  layer texture, so that id is stable for the canvas's life. */
function renderDabsIntoTexture(
    gpu: BrushGPU,
    target: PreviewCanvasCache,
    settings: BrushSettings,
    dabs: Dab[],
    baseColor: Rgba,
    copy: boolean,
    underlay: Array<{ settings: BrushSettings; dabs: Dab[] }> = [],
): string | undefined {
    const { handle, layerId } = target
    const layerTex = handle.layerTextureId(layerId)
    if (!layerTex) return undefined

    // Also clears the previous regen's pixels.
    gpu.clearTexture(layerTex, baseColor.r, baseColor.g, baseColor.b, baseColor.a)

    // Each render composites onto the pixels already there.
    for (const u of underlay) {
        const packed = packDabs(u.dabs)
        handle.renderDabs(layerId, packed.buf, brushSettingsToCanvasStrokeOpts(u.settings), packed.stride)
    }

    if (dabs.length > 0) {
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        const packed = packDabs(dabs)
        handle.renderDabs(layerId, packed.buf, opts, packed.stride)
    }

    const composite = handle.compositeTextureId()
    if (!composite) return undefined
    if (!copy) return composite
    return gpu.copyTexture(composite) || undefined
}

/** For one-shot callers (library / Omni thumbs): a transient canvas. */
function renderDabsToTexture(
    gpu: BrushGPU,
    width: number,
    height: number,
    settings: BrushSettings,
    dabs: Dab[],
    baseColor: Rgba,
    underlay: Array<{ settings: BrushSettings; dabs: Dab[] }> = [],
): string | undefined {
    const cache = acquirePreviewCanvas(width, height, null)
    if (!cache) return undefined
    const tex = renderDabsIntoTexture(gpu, cache, settings, dabs, baseColor, true, underlay)
    cache.handle.release()
    return tex
}

/**
 * Returns a texture of the stroke on its backdrop (`previewBackdropFor`: white for
 * most brushes), or undefined outside the magerie runtime.
 *
 * @param customPath - Normalized (0-1) recorded stroke; default path otherwise.
 * @param targetCache - Render in place and return the CANVAS'S OWN texture,
 *                      borrowed: don't release it, and the next call
 *                      overwrites it. Without it, an owned copy (caller
 *                      releases via `gpu.releaseTexture`).
 */
export function generateAutoPreview(
    gpu: BrushGPU,
    canvasWidth: number,
    canvasHeight: number,
    settings: BrushSettings,
    customPath?: StrokePoint[],
    targetCache?: PreviewCanvasCache,
    strokeId?: string,
): string | undefined {
    let points: StrokePoint[]
    if (customPath && customPath.length >= 2) {
        // Keep pressure, `t` and tilt: the replay needs them for velocity
        // and tilt -> size / rotation.
        points = customPath.map(p => ({
            x: p.x * canvasWidth,
            y: p.y * canvasHeight,
            pressure: p.pressure,
            t: p.t,
            tiltX: p.tiltX,
            tiltY: p.tiltY,
        }))
    } else {
        points = getDefaultStrokePath(canvasWidth, canvasHeight)
    }

    // Recorded paths: the caller sets size from the recorded sizeRatio.
    let previewSettings: BrushSettings = {
        ...settings,
        ...(customPath ? {} : defaultStrokeSize(settings, canvasWidth)),
    }
    // Tilt Gradation: scale grain depth by the stroke's AVERAGE tilt (native
    // grain is per stroke; same helper as live paint).
    if ((settings.tiltGradation ?? 0) > 0 && customPath && customPath.length > 0) {
        let sx = 0, sy = 0, n = 0
        for (const p of customPath) {
            if (p.tiltX !== undefined || p.tiltY !== undefined) { sx += p.tiltX ?? 0; sy += p.tiltY ?? 0; n++ }
        }
        if (n > 0) previewSettings = applyTiltToStrokeSettings(previewSettings, sx / n, sy / n)
    }

    const scene = previewBackdropFor(previewSettings)
    const look = sceneLook(scene, previewSettings)
    previewSettings = look.settings
    const underlay = scene === "paint" ? sceneBands(previewSettings, canvasWidth, canvasHeight) : []
    const dabs = collectDabsForPath(points, previewSettings, strokeId)
    if (targetCache) {
        return renderDabsIntoTexture(gpu, targetCache, previewSettings, dabs, look.base, false, underlay)
    }
    return renderDabsToTexture(gpu, canvasWidth, canvasHeight, previewSettings, dabs, look.base, underlay)
}

/**
 * Shape and grain textures resolve through the registry's shared LRU
 * resolvers (no untracked loads). Returns an owned texture (caller releases)
 * or null.
 *
 * Shared by the Omni Library live-preview fallback and `bake-mal-thumbnails`,
 * so baked MAL thumbnails match the live fallback exactly.
 */
export function renderRegistryBrushPreview(
    brushId: string,
    registry: LibraryRegistry,
    size: number,
): string | null {
    const node = registry.getNode(brushId)
    if (!node || node.type !== "brush") return null
    const params = node.params as BrushNodeParams | undefined
    if (!params) return null
    const settings: BrushSettings = brushNodeParamsToBrushSettings(params)
    settings.shapeTexturePath = registry.getBrushShapePath(brushId) ?? undefined
    settings.grainTexturePath = registry.getBrushGrainPath(brushId) ?? undefined
    let textureId: string | undefined
    try {
        textureId = generateAutoPreview(magerie.gpu as unknown as BrushGPU, size, size, settings)
    } catch {
        return null
    }
    return textureId ?? null
}

const THUMBNAIL_SIZE = 128

/** 128 px = 64 KB, so at most 8 MB. One live entry per preset slot. */
const THUMBNAIL_CACHE_LIMIT = 128

/** Content address -> texture. Evicted textures are freed a tick later:
 *  chips may still be bound to them this frame (ImageElement does not
 *  retain). */
const thumbnailCache = createTextureLRU({ limit: THUMBNAIL_CACHE_LIMIT, deferRelease: true })

/** `strokeId` is the live coordinator's seed, so thumbnails replay the
 *  same stochastic dabs as the live composite. */
const recordedPaths = new Map<string, { points: StrokePoint[]; aspect: number; sizeRatio: number; opacity: number; strokeId?: string }>()
/** Bumped on a path change to invalidate the cache. */
const recordedPathVersions = new Map<string, number>()
let thumbnailGlobalVersion = 0

export function setRecordedBrushPath(nodeId: string, path: StrokePoint[], aspect: number = 1, sizeRatio: number = 0.06, opacity: number = 1, strokeId?: string): void {
    // Re-recording the SAME stroke is a no-op: GraphContentArea re-hydrates
    // every brush's path on any graph change, and each re-record frees that node's
    // thumbnails, so one slider edit would re-render every thumbnail in the
    // document.
    //
    // Same means the same points array, or equal non-empty strokeIds.
    const prev = recordedPaths.get(nodeId)
    if (prev
        && prev.aspect === aspect && prev.sizeRatio === sizeRatio && prev.opacity === opacity
        && (prev.points === path || (!!strokeId && prev.strokeId === strokeId))) {
        return
    }
    recordedPaths.set(nodeId, { points: path, aspect, sizeRatio, opacity, strokeId })
    const v = (recordedPathVersions.get(nodeId) ?? 0) + 1
    recordedPathVersions.set(nodeId, v)
    thumbnailGlobalVersion++
    // Entries leave the cache now; their textures are freed a tick later
    // (chips are still bound to them this frame, and ImageElement does not
    // retain).
    const prefix = `node:${nodeId}:`
    thumbnailCache.deleteWhere(key => key.startsWith(prefix))
}

// Mirrored from AppSettings.defaultBrushPreviewStroke (synced by NodeGraph)
// because nodeFactory runs outside React. Undefined = the factory stroke.
let userDefaultPreviewStroke: {
    points: StrokePoint[]
    sizeRatio: number
    aspect: number
    opacity: number
    strokeId?: string
} | undefined

export function setUserDefaultPreviewStroke(stroke: typeof userDefaultPreviewStroke): void {
    userDefaultPreviewStroke = stroke && stroke.points.length >= 2 ? stroke : undefined
}

export function getUserDefaultPreviewStroke(): typeof userDefaultPreviewStroke {
    return userDefaultPreviewStroke
}

/** Back to DEFAULT_STROKE_PATH (the preview menu's Reset). Thumbnails are
 *  freed deferred, as in setRecordedBrushPath. */
export function clearRecordedBrushPath(nodeId: string): void {
    recordedPaths.delete(nodeId)
    const v = (recordedPathVersions.get(nodeId) ?? 0) + 1
    recordedPathVersions.set(nodeId, v)
    thumbnailGlobalVersion++
    const prefix = `node:${nodeId}:`
    thumbnailCache.deleteWhere(key => key.startsWith(prefix))
}

export function getThumbnailVersion(): number {
    return thumbnailGlobalVersion
}

/** Sorted keys, so the key ignores property-insertion order. */
function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
    if (value !== null && typeof value === "object") {
        const o = value as Record<string, unknown>
        const keys = Object.keys(o).sort()
        return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`
    }
    return JSON.stringify(value) ?? "undefined"
}

/** Keyed on the FULL serialized definition, not a field list: a list goes
 *  stale as fields are added. Over-invalidating (a rename) is fine. */
function presetCacheKey(preset: BrushPreset, shapeTextureId?: string, size: number = THUMBNAIL_SIZE): string {
    const pathVersion = preset.id.startsWith("node:")
        ? recordedPathVersions.get(preset.id.slice(5)) ?? 0
        : 0
    // Size is in the key: a 1024 cover must not serve a 128 tile. So are
    // texture recoveries: one drawn while its shape or grain was unread (#901).
    return `${preset.id}:${stableJson(preset.definition)}:${shapeTextureId ?? ""}:v${pathVersion}:s${size}:t${brushTextureRecoveries()}`
}

function presetToSettings(preset: BrushPreset, shapeTextureId?: string): BrushSettings {
    const settings = brushDefinitionToSettings(
        preset.definition,
        THUMBNAIL_SIZE * DEFAULT_STROKE_SIZE_RATIO,
        { r: 0, g: 0, b: 0 },
        1,
    )
    if (shapeTextureId) settings.shapeTextureId = shapeTextureId
    return settings
}

/** The key `getBrushThumbnail` caches under, for queue dedupe. */
export function brushThumbnailCacheKey(preset: BrushPreset, shapeTextureId?: string, size?: number): string {
    return presetCacheKey(preset, shapeTextureId, size)
}

/** Never generates. The deferred picker peeks first so warm entries
 *  resolve without a placeholder flash. */
export function peekBrushThumbnail(
    gpu: BrushGPU,
    preset: BrushPreset,
    shapeTextureId?: string,
): string | undefined {
    // A texture freed under the cache reads as a miss.
    return thumbnailCache.get(presetCacheKey(preset, shapeTextureId))
}

export function getBrushThumbnail(
    gpu: BrushGPU,
    preset: BrushPreset,
    shapeTextureId?: string,
    size: number = THUMBNAIL_SIZE,
): string | undefined {
    const key = presetCacheKey(preset, shapeTextureId, size)
    const cached = thumbnailCache.get(key)
    if (cached) return cached

    // During container navigation the id may name the previous graph's
    // released pipeline output.
    const validShapeId = shapeTextureId && gpu.hasTexture(shapeTextureId) ? shapeTextureId : undefined
    let settings = presetToSettings(preset, validShapeId)
    const backdrop = previewBackdropFor(settings)
    const picture = backdrop !== "plain"
    if (!picture) {
        // A mask has no paint for a mover set to Plain to move: its tip lays
        // white instead, so the chip still shows its footprint.
        if (previewBackdropFor({ ...settings, previewBackdrop: undefined }) === "paint") {
            settings = { ...settings, dilution: 0, pull: 0, wetMixBlur: 0 }
        }
        // White on black, for luminanceAsAlpha.
        settings.color = { r: 1, g: 1, b: 1 }
    }
    const nodeId = preset.id.startsWith("node:") ? preset.id.slice(5) : undefined
    const recorded = nodeId ? recordedPaths.get(nodeId) : undefined
    if (recorded) {
        settings.size = recorded.sizeRatio * size
        settings.opacity = recorded.opacity
    }
    let points: StrokePoint[]
    if (recorded && recorded.points.length >= 2) {
        const aspect = recorded.aspect // width / height of original preview
        let fitW: number, fitH: number, offsetX: number, offsetY: number
        if (aspect >= 1) {
            fitW = size
            fitH = size / aspect
            offsetX = 0
            offsetY = (size - fitH) / 2
        } else {
            fitH = size
            fitW = size * aspect
            offsetX = (size - fitW) / 2
            offsetY = 0
        }
        points = recorded.points.map(p => ({
            x: offsetX + p.x * fitW,
            y: offsetY + p.y * fitH,
            pressure: p.pressure,
        }))
    } else {
        points = getDefaultStrokePath(size, size)
        // In proportion to the tile, room made for a look outside the core.
        settings = { ...settings, ...defaultStrokeSize(settings, size) }
    }
    if (points.length < 2) return undefined

    // A picture is the backdrop's own scene, as the node preview draws it.
    let base = BLACK
    let underlay: Array<{ settings: BrushSettings; dabs: Dab[] }> = []
    if (picture) {
        const look = sceneLook(backdrop, settings)
        settings = look.settings
        base = look.base
        if (backdrop === "paint") underlay = sceneBands(settings, size, size)
    }
    // The recorded strokeId matches the node's auto-preview.
    const dabs = collectDabsForPath(points, settings, recorded?.strokeId)
    const textureId = renderDabsToTexture(gpu, size, size, settings, dabs, base, underlay)
    if (!textureId) return undefined
    if (picture) markPictureThumbnail(textureId)
    // One live thumbnail per preset slot (id + shape + size): a slider drag
    // doesn't keep a texture per value it passes.
    thumbnailCache.set(key, textureId, `${preset.id}:${shapeTextureId ?? ""}:s${size}`)
    return textureId
}

/** E.g. on GPU context loss. */
export function clearBrushThumbnailCache(): void {
    thumbnailCache.clear()
}

/** On node removal. A node restored by undo re-records its persisted
 *  stroke when its BrushNode mounts. */
export function forgetBrushPreviewNodes(nodeIds: Iterable<string>): void {
    const prefixes: string[] = []
    for (const id of nodeIds) {
        recordedPaths.delete(id)
        recordedPathVersions.delete(id)
        prefixes.push(`node:${id}:`)
    }
    if (prefixes.length === 0) return
    thumbnailGlobalVersion++
    thumbnailCache.deleteWhere(key => prefixes.some(p => key.startsWith(p)))
}

/**
 * On document switch, BEFORE the board remounts: a Save As copy or the same
 * file reopened shares node ids. Library / MAL thumbnails stay cached.
 */
export function forgetAllBrushPreviewNodes(): void {
    forgetBrushPreviewNodes([...new Set([...recordedPaths.keys(), ...recordedPathVersions.keys()])])
    thumbnailCache.deleteWhere(key => key.startsWith("node:"))
}

/** Includes brushes inside subgraph sidecars. */
function brushNodeIdsIn(nodes: ReadonlyArray<{ id: string; type: string; subgraph?: unknown }>, out: string[] = []): string[] {
    for (const n of nodes) {
        if (n.type === "brush") out.push(n.id)
        const inner = (n.subgraph as { nodes?: unknown } | undefined)?.nodes
        if (Array.isArray(inner)) brushNodeIdsIn(inner as ReadonlyArray<{ id: string; type: string; subgraph?: unknown }>, out)
    }
    return out
}

/** GraphContentArea's postApply for node removal. `priorGraph` is the graph
 *  before the action. */
export function forgetRemovedBrushNodes(action: NodeGraphAction, priorGraph: Graph): void {
    if (action.type !== "removeNodes") return
    const removed = new Set(action.nodeIds)
    forgetBrushPreviewNodes(brushNodeIdsIn(priorGraph.nodes.filter(n => removed.has(n.id))))
}

/** Test inspection. */
export function _brushPreviewStateSizesForTests(): { recordedPaths: number; thumbnails: number } {
    return { recordedPaths: recordedPaths.size, thumbnails: thumbnailCache.size }
}

/**
 * A publishing cover through the SAME path the Brush node's preview uses:
 * the brush's real colour on white. getBrushThumbnail is the picker's
 * renderer, a white-on-black luminanceAsAlpha mask, not a picture. Sharing
 * generateAutoPreview keeps cover and node preview from drifting apart.
 *
 * Square for the gallery tile; the path is normalized, so it reframes
 * rather than distorting.
 */
export function renderBrushCover(
    gpu: BrushGPU,
    settings: BrushSettings,
    size: number,
    recorded?: { points: StrokePoint[]; sizeRatio: number; opacity: number; strokeId?: string },
): string | undefined {
    const previewSettings: BrushSettings = { ...settings }
    if (recorded) {
        // As BrushNode: the recorded stroke owns size and opacity.
        previewSettings.size = recorded.sizeRatio * size
        previewSettings.opacity = recorded.opacity
    }
    // One-shot: an owned copy; the transient canvas is released.
    return generateAutoPreview(
        gpu, size, size, previewSettings, recorded?.points, undefined, recorded?.strokeId,
    )
}
