// Paints scripted strokes with the SHIPPED MAL brushes onto a native canvas
// and returns one PNG per layer, for embedding as
// `canvas-<nodeId>-<layerId>.png` canvasData assets (the bytes the app's save
// path writes, app/paintPersistence.ts).
//
// Same seam as node-graph/brushAutoPreview.ts (stroke coordinator -> dabs ->
// `CanvasHandle.renderDabs` -> PNG), except this ACCUMULATES: the layer is
// seeded once and every stroke composites onto it.
//
// Needs the renderer and native canvas: make-fixture's headless boot has both,
// the unit-test harness does not, so paint in `embedAssets`, never `build()`.

import { createStrokeCoordinator, type BrushSettings, type Dab } from "../brush"
import { brushSettingsToCanvasStrokeOpts } from "../canvas"
import { brushDefinitionToSettings } from "../brush-library"
import { loadMal } from "../mal"
import type { LibraryRegistry } from "../library"
import { encodeTexturePng } from "../pipeline"
import type { BrushNodeParams } from "../node-types"
import type { CanvasHandle } from "../magerie"
import { hexToRgb } from "../utils"

/** One sample of a scripted stroke, canvas pixels. */
export interface PaintPoint {
    x: number
    y: number
    /** 0..1; absent = 0.8. */
    pressure?: number
}

/** A scripted stroke: which shipped MAL brush, what colour, how big. */
export interface StrokeSpec {
    /** MAL brush node id, e.g. "mal-paint-brush" (see assets/mal/library.mage). */
    brush: string
    /** "#rrggbb" */
    color: string
    /** Radius, canvas pixels. */
    size: number
    /** 0..1, default 1. */
    opacity?: number
    points: PaintPoint[]
}

/** A layer to paint: seeded with `base` (opaque) or transparent, then strokes. */
export interface PaintLayerSpec {
    /** Must start with `layer-` (the canvasData asset-id parser keys on it). */
    id: string
    name: string
    /** "#rrggbb" opaque seed; absent = transparent. */
    base?: string
    strokes: StrokeSpec[]
}

export interface PaintedLayer {
    id: string
    png: ArrayBuffer
}

/** True when the native bindings the painter needs are up. */
export function headlessPainterAvailable(): boolean {
    return typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas
}

export class HeadlessPainter {
    private readonly registry: LibraryRegistry
    private readonly settingsCache = new Map<string, { params: BrushNodeParams; shape?: string; grain?: string }>()
    private strokeCounter = 0

    constructor() {
        const mal = loadMal()
        if (!mal.ok) throw new Error(`HeadlessPainter: ${mal.error}`)
        this.registry = mal.registry
    }

    /** Paint every layer of a W x H canvas; returns one PNG per layer in order. */
    paintLayers(width: number, height: number, layers: PaintLayerSpec[]): PaintedLayer[] {
        if (!headlessPainterAvailable()) {
            throw new Error("HeadlessPainter: magerie.gpu / magerie.canvas not available (headless boot without renderer?)")
        }
        const gpu = magerie.gpu!
        const handle = magerie.canvas!.create(width, height)
        if (!handle) throw new Error("HeadlessPainter: canvas.create failed")
        const out: PaintedLayer[] = []
        try {
            for (const layer of layers) {
                const layerId = handle.addLayer()
                const tex = handle.layerTextureId(layerId)
                if (!tex) throw new Error(`HeadlessPainter: no texture for layer ${layer.name}`)
                if (layer.base) {
                    const c = hexToRgb(layer.base)
                    gpu.clearTexture(tex, c.r, c.g, c.b, 1)
                } else {
                    gpu.clearTexture(tex, 0, 0, 0, 0)
                }
                for (const stroke of layer.strokes) this.renderStroke(handle, layerId, stroke)
                const png = encodeTexturePng(gpu, magerie.fs!, tex, `fixture-${layer.id}`)
                if (!png) throw new Error(`HeadlessPainter: PNG encode failed for layer ${layer.name}`)
                out.push({ id: layer.id, png })
            }
        } finally {
            handle.release()
        }
        return out
    }

    private settingsFor(stroke: StrokeSpec): BrushSettings {
        let entry = this.settingsCache.get(stroke.brush)
        if (!entry) {
            const node = this.registry.getNode(stroke.brush)
            if (!node || node.type !== "brush") {
                const known = this.registry.list().filter(m => m.type === "brush").map(m => m.id).join(", ")
                throw new Error(`HeadlessPainter: unknown MAL brush "${stroke.brush}". Known: ${known}`)
            }
            entry = {
                params: node.params as unknown as BrushNodeParams,
                shape: this.registry.getBrushShapePath(stroke.brush) ?? undefined,
                grain: this.registry.getBrushGrainPath(stroke.brush) ?? undefined,
            }
            this.settingsCache.set(stroke.brush, entry)
        }
        const settings = brushDefinitionToSettings(entry.params, stroke.size, hexToRgb(stroke.color), stroke.opacity ?? 1)
        settings.shapeTexturePath = entry.shape
        settings.grainTexturePath = entry.grain
        return settings
    }

    private renderStroke(handle: CanvasHandle, layerId: string, stroke: StrokeSpec): void {
        if (stroke.points.length < 2) return
        const settings = this.settingsFor(stroke)
        const dabs = collectDabs(stroke.points, settings, `fixture-stroke-${++this.strokeCounter}`)
        if (dabs.length === 0) return
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        const packed = packDabs(dabs)
        handle.renderDabs(layerId, packed.buf, opts, packed.stride)
    }
}

/** Mirrors brushAutoPreview's collectDabsForPath. Synthetic 120 Hz timestamps
 *  give the velocity terms something monotonic. */
function collectDabs(points: PaintPoint[], settings: BrushSettings, strokeId: string): Dab[] {
    const dabs: Dab[] = []
    const coordinator = createStrokeCoordinator(
        (dab) => { dabs.push(dab) },
        () => { dabs.length = 0 },
    )
    coordinator.setCatchupEnabled(true)
    const p0 = points[0]
    coordinator.beginStroke(p0.x, p0.y, p0.pressure ?? 0.8, settings, strokeId, 0, 0, 0, "pen")
    for (let i = 1; i < points.length; i++) {
        const p = points[i]
        coordinator.strokeTo(p.x, p.y, p.pressure ?? 0.8, i / 120, 0, 0)
    }
    coordinator.endStroke()
    return dabs
}

/** Flat layout `Canvas::RenderDabs` expects: 5 floats per dab, 8 with wet terms, 9 with roundness. */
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
