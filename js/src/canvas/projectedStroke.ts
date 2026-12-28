// A stroke painted somewhere else and projected onto a canvas: painting on a
// 3D model (docs/design/3d-paint-on-model.md). The board's brush paints on a
// SCREEN canvas the size of the view; after each batch of dabs a projector
// carries that stroke onto the target canvas's in-flight stroke buffer
// (canvas.setStrokeLayer). The target's own stroke is begun, committed and
// cancelled as a board stroke's is, so its undo entry, paint history, layer,
// alpha lock and clipping are the board's. The screen canvas is the
// stroke's alone, released at commit or cancel.

import type { CanvasHandle, CanvasStrokeOpts, CanvasStrokeResult, WetDabTerms } from "../magerie"
import { NativeStrokeSession } from "./nativePainting"
import type { StrokeProjector } from "./types"

/** A box on the screen canvas: x0, y0, x1, y1. */
type Box = [number, number, number, number]

const emptyBox = (): Box => [Infinity, Infinity, -Infinity, -Infinity]

function grow(box: Box, x0: number, y0: number, x1: number, y1: number): void {
    box[0] = Math.min(box[0], x0)
    box[1] = Math.min(box[1], y0)
    box[2] = Math.max(box[2], x1)
    box[3] = Math.max(box[3], y1)
}

export class ProjectedStrokeSession extends NativeStrokeSession {
    private screen: CanvasHandle | null = null
    private screenLayer = ""
    private inBatch = false
    /** Where the dabs since the last projection reached, and the stroke's whole reach. */
    private fresh = emptyBox()
    private reach = emptyBox()
    /** The newest dab's box: where the Pixel brush's held pixel lands. */
    private newest: number[] | null = null
    private stale = false
    /** Projections run, for the tests' and the bench's count. */
    projections = 0

    constructor(target: CanvasHandle, private readonly projector: StrokeProjector) {
        super(target)
    }

    override begin(layerId: string, opts: CanvasStrokeOpts): boolean {
        if (!this.canvas.beginStroke(layerId, opts)) return false
        const screen = magerie.canvas?.create(this.projector.screenWidth, this.projector.screenHeight) ?? null
        if (!screen) {
            this.canvas.cancelStroke()
            return false
        }
        this.screen = screen
        this.screenLayer = screen.addLayer()
        // The screen stroke is the brush's marks alone: the target's layer
        // holds the pixels alpha lock reads, at its commit.
        if (!screen.beginStroke(this.screenLayer, { ...opts, alphaLock: false })) {
            this.dropScreen()
            this.canvas.cancelStroke()
            return false
        }
        return true
    }

    override dab(x: number, y: number, radius: number, opacity: number, rotation: number = 0, final: boolean = true,
        wet?: WetDabTerms, roundness: number = 1): void {
        if (!this.screen) return
        this.screen.dab(x, y, radius, opacity, rotation, final, wet?.pull, wet?.deposit, wet?.blurRadius, roundness)
        const r = radius + 1
        grow(this.fresh, x - r, y - r, x + r, y + r)
        grow(this.reach, x - r, y - r, x + r, y + r)
        this.newest = [x - r, y - r, x + r, y + r]
        this.stale = true
        if (!this.inBatch) this.project()
    }

    override beginDabBatch(): void {
        this.inBatch = true
        this.screen?.beginDabBatch()
    }

    override endDabBatch(): void {
        this.screen?.endDabBatch()
        this.inBatch = false
        this.project()
    }

    override clearStrokeLayer(): void {
        this.screen?.clearStrokeLayer()
        // What was painted goes: the whole reach is new again.
        grow(this.fresh, this.reach[0], this.reach[1], this.reach[2], this.reach[3])
        this.stale = true
        if (!this.inBatch) this.project()
    }

    override commit(): CanvasStrokeResult | null {
        // The Pixel brush's newest pixel waits for the lift; it lands on the
        // screen now so the last projection carries it.
        if (this.screen) {
            this.screen.flushHeldPixel()
            if (this.newest) {
                grow(this.fresh, this.newest[0], this.newest[1], this.newest[2], this.newest[3])
                this.stale = true
            }
        }
        this.project()
        const result = this.canvas.commitStroke()
        this.dropScreen()
        return result
    }

    override cancel(): void {
        this.canvas.cancelStroke()
        this.dropScreen()
    }

    private project(): void {
        if (!this.stale || !this.screen) return
        const box = this.fresh
        this.fresh = emptyBox()
        this.stale = false
        const strokeTexture = this.screen.strokeLayerTextureId()
        const out = strokeTexture ? this.projector.project(strokeTexture, box) : null
        if (!out) return
        this.canvas.setStrokeLayer(out.textureId, out.rects)
        magerie.gpu?.releaseTexture(out.textureId)
        this.projections++
    }

    private dropScreen(): void {
        if (this.screen) {
            if (this.screen.isStrokeInProgress()) this.screen.cancelStroke()
            this.screen.release()
        }
        this.screen = null
        this.projector.release()
    }
}
