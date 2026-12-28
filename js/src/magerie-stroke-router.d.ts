// src/core/stroke/DabRouter.h. JS side: js/src/node-graph/hooks/nativeDabRouter.ts and usePainting's dab
// region.

import type { Dab } from "./magerie-stroke"

/** One node a dab can land on, every number resolved as usePainting reads
 *  it (`node.width ?? NODE_WIDTH`, `node.rotation ?? 0`, ...). */
export interface DabRouterNode {
    id: string
    /** The recording brush node (its preview pad); false for a paintable
     *  image or flipbook node. */
    brush: boolean
    x: number
    y: number
    w: number
    h: number
    rotation: number
    /** Brush node: the preview's side padding (0 when minimal). */
    previewPad: number
    /** Brush node: header + top padding above the preview (0 when minimal). */
    headerOffset: number
}

/** What the router asks JS for, synchronously and in walk order. `walkIndex`
 *  indexes the walk last passed to `setContext`. */
export interface DabRouterHooks {
    /** An image node's first overlapped dab this stroke: its stamp plan's
     *  contain transform as [scale, offsetX, offsetY], or null when the node
     *  is skipped for the rest of the stroke. */
    plan(walkIndex: number, dab: Dab): readonly [number, number, number] | null
    /** The full image stamp path (stampDabOnImageNode with the node's plan).
     *  Returns [canvasId, trackingKey] when the node's session is active
     *  afterwards, so the router stamps it itself from then on. */
    stampImage(nodeId: string, dab: Dab, texX: number, texY: number, texSize: number): readonly [string, string] | null
    /** The full brush-node path for a dab inside the preview pad. Returns
     *  [canvasId, trackingKey] when the brush node's session is active
     *  afterwards. */
    stampBrush(walkIndex: number, dab: Dab, localX: number, localY: number): readonly [string, string] | null
}

/** A native dab router: handleWorldDab's per-dab work, in C++. */
export interface DabRouterHandle {
    /** Route one world dab. The three wet terms are defined exactly when the
     *  dab has `wet`. Throws what a hook threw. */
    dab(x: number, y: number, pressure: number, size: number, dabOpacity: number, rotation: number,
        flow: number, velocity: number, tiltX: number, tiltY: number, final: boolean,
        wetPull?: number, wetDeposit?: number, wetBlurRadius?: number, roundness?: number): void
    /** The router's inputs: the walk (buildStrokeWalkList order), whether
     *  brush settings are set, whether a brush node is recording,
     *  BRUSH_PREVIEW_HEIGHT, and whether a dab's size is a diameter in canvas
     *  pixels (the Pixel brush: radius size / 2, no node fit). */
    setContext(walk: readonly DabRouterNode[], hasSettings: boolean, recording: boolean, brushPreviewHeight: number,
        pixelSized?: boolean): void
    /** Drop the stamp plans and the solo node (a fresh stroke, the end). */
    resetStroke(): void
    /** usePainting's activeStrokes keys, mirrored (activeStrokes.ts). */
    engineAdded(key: string): void
    engineRemoved(key: string): void
    enginesCleared(): void
    /** [dabs the router stamped itself, dabs that went through a hook]. */
    stats(): [number, number]
}

declare module "./magerie-stroke" {
    interface MagerieStrokeNS {
        /** A dab router over the app's canvases, calling `hooks` on a node's
         *  first hit. Null when the canvas registry is not up.
         *  @owns nothing to call: the router is freed with the handle (a finalizer) */
        createDabRouter(hooks: DabRouterHooks): DabRouterHandle | null
    }
}
