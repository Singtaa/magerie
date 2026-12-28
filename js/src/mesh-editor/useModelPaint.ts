// The Paint tool (docs/design/3d-paint-on-model.md): a left press on the
// model starts a stroke with the board's own brush, through the board's
// painting (MeshEditorBoard.paint). The viewport in paint mode passes the
// press up to the stage, which takes the pointer here. Each stroke names its
// picture (the material slot under the pen), its camera at pen-down and the
// projector that carries the screen stroke onto that picture
// (mesh-paint's createModelProjector); everything else, dynamics and undo
// included, is the board's.

import { useCallback, useEffect, useMemo, useRef } from "react"
import { useSharedValue } from "../animation"
import type { SharedValue } from "../animation"
import type { BrushSettings, BrushSettingsSource } from "../brush"
import type { Graph } from "../graph-model"
import type { MeshViewElement, PointerEvent } from "../magerie"
import { createModelProjector, releaseMeshPaintCache } from "../mesh-paint"
import { createRingPointerStore } from "../node-graph"
import type { GraphCommandBridge, RingPointerStore, SurfaceStrokeSpec } from "../node-graph"
import type { MeshEditorBoard, MeshEditorController, MeshModelPaint } from "./types"
import { partSlot, paintTargetProblem, slotPaintTarget } from "./uvLayout"

// Screen canvas pixels a view point: a dab is placed as finely as the view
// shows it, and the projector's work grows with the square of this.
const PIXELS_PER_POINT = 1

const NO_UVS = "Nothing to paint: this model has no UVs. Unwrap it in the UV menu first."

export interface ModelPaintHandlers {
    onPointerDown(e: PointerEvent): void
    onPointerMove(e: PointerEvent): void
    onPointerUp(e: PointerEvent): void
    /** Every move over the views (the 3D view and the UV view), before
     *  anything in them can stop it: feeds the brush ring. */
    onPointerMoveCapture(e: PointerEvent): void
    /** The pointer left the views (for a panel, the dock, the title bar). */
    onPointerLeave(): void
    ring: ModelBrushRing
}

/** The board's BrushCursor as the Paint tool feeds it: where the pointer
 *  is on the stage, and whether a press there paints. A dab is placed on the
 *  screen and projected onto the model, so the screen ring is the brush's
 *  footprint as the eye sees it, on a slope too. */
export interface ModelBrushRing {
    x: SharedValue<number>
    y: SharedValue<number>
    /** Pointer kind; a press paints only over the model (not over the sky or
     *  a panel); a Pixel brush's screen points per picture pixel. */
    pointer: RingPointerStore
}

/** The stage's pointer handlers for the Paint tool. `say` shows a notice
 *  (what to wire first, or why a brush cannot paint on the model). */
export function useModelPaint(
    editor: MeshEditorController,
    view: { current: MeshViewElement | null },
    board: MeshEditorBoard | undefined,
    nodeId: string,
    meshId: string,
    say: (text: string) => void,
): ModelPaintHandlers {
    const stroking = useRef(false)
    const live = useRef({ editor, board, say })
    live.current = { editor, board, say }
    const ringX = useSharedValue(0)
    const ringY = useSharedValue(0)
    const ring = useMemo<ModelBrushRing>(() => ({ x: ringX, y: ringY, pointer: createRingPointerStore() }), [ringX, ringY])
    // The mesh's surface is kept between strokes (three picture-sized
    // textures); it goes with the editor.
    useEffect(() => releaseMeshPaintCache, [])
    // The ring asks, on every move, whether the part under it paints: the
    // answer by part, until the board changes (a wire made or cut).
    const hoverTargets = useRef(new Map<number, ReturnType<MeshModelPaint["target"]>>())
    useEffect(() => {
        hoverTargets.current.clear()
        return board?.subscribe(() => { hoverTargets.current.clear() })
    }, [board, nodeId, meshId])

    const onPointerDown = useCallback((e: PointerEvent) => {
        const { editor: ed, board: b, say: tell } = live.current
        const v = view.current
        hoverTargets.current.clear()
        if (ed.tool !== "paint" || e.button !== 0 || e.altKey || !v) return
        const local = v.localPoint(e.x, e.y)
        const hit = local ? v.surfaceAt(local.x, local.y) : null
        // Over empty space a press paints nothing.
        if (!hit) return
        e.stopPropagation()
        const paint = b?.paint
        if (!paint) {
            tell("Painting on the model needs the board.")
            return
        }
        if (!hit.mapped) {
            tell(NO_UVS)
            return
        }
        const target = paint.target(nodeId, meshId, hit.part)
        if ("problem" in target) {
            tell(target.problem)
            return
        }
        const camera = v.paintCamera()
        if (!camera) {
            tell("The 3D view is not ready yet.")
            return
        }
        // The body as the eye sees it at pen-down: a clip's frame or a bend
        // poses it, and the stroke lands on that pose.
        const pose = v.paintPose()
        const k = PIXELS_PER_POINT
        const spec: SurfaceStrokeSpec = {
            imageNodeId: target.imageNodeId,
            toCanvas: (x, y) => {
                const p = view.current?.localPoint(x, y) ?? { x: 0, y: 0 }
                return { x: p.x * k, y: p.y * k }
            },
            pixelsPerPoint: k,
            // A texel is 1/size of the picture across: on screen it spans
            // that much of the screen points one UV unit covers here.
            pixelsPerTexel: (w, h) => hit.pixelsPerUV * k / Math.sqrt(Math.max(1, w * h)),
            projector: (w, h, pixel) => createModelProjector({
                meshId, camera, pictureWidth: w, pictureHeight: h, pixelsPerPoint: k,
                mirror: ed.symmetry, grazingFade: ed.grazingFade, parts: target.parts, pixel,
                body: { pose, snapshot: () => v.paintSnapshot() },
            }),
        }
        const begun = paint.begin(spec, e.x, e.y, e.pressure ?? 1, e.tiltX ?? 0, e.tiltY ?? 0, e.timestamp, e.pointerType)
        if ("error" in begun) {
            tell(begun.error)
            return
        }
        stroking.current = true
        e.currentTarget.setPointerCapture()
    }, [view, nodeId, meshId])

    const onPointerMove = useCallback((e: PointerEvent) => {
        if (!stroking.current) return
        live.current.board?.paint?.move(e.x, e.y, e.pressure ?? 1, e.tiltX ?? 0, e.tiltY ?? 0, e.timestamp, e.injected)
    }, [])

    const onPointerUp = useCallback((e: PointerEvent) => {
        if (!stroking.current) return
        stroking.current = false
        live.current.board?.paint?.end()
        e.currentTarget.releasePointerCapture()
    }, [])

    const onPointerMoveCapture = useCallback((e: PointerEvent) => {
        const { editor: ed, board: b } = live.current
        if (ed.tool !== "paint") return
        ring.x.value = e.containerX
        ring.y.value = e.containerY
        ring.pointer.note(e.pointerType)
        // Mid-stroke the ring follows the pen wherever it goes.
        if (stroking.current) return
        const v = view.current
        const local = v ? v.localPoint(e.x, e.y) : null
        const hit = local && v ? v.surfaceAt(local.x, local.y) : null
        // Over the sky (or the UV view) a press paints nothing, and over a
        // part it cannot paint (no UVs, no picture wired) the arrow shows in
        // place of the ring; a press there says why. Not isPressTarget: the
        // 3D view takes the press itself, then hands it up.
        const paint = b?.paint
        let target: ReturnType<MeshModelPaint["target"]> | null = null
        if (hit && hit.mapped && paint) {
            target = hoverTargets.current.get(hit.part) ?? paint.target(nodeId, meshId, hit.part)
            hoverTargets.current.set(hit.part, target)
        }
        ring.pointer.notePress(target !== null && !("problem" in target))
        if (!hit || !target || "problem" in target || !paint || !paint.brush().pixel) return
        const size = paint.pictureSize(target.imageNodeId)
        // As beginSurfaceStroke sizes a Pixel stroke: screen points per
        // picture pixel at the point under the pen.
        ring.pointer.noteCanvasPixel(size ? hit.pixelsPerUV * PIXELS_PER_POINT / Math.sqrt(Math.max(1, size.width * size.height)) : null)
    }, [ring, view, nodeId, meshId])

    const onPointerLeave = useCallback(() => {
        if (!stroking.current) ring.pointer.notePress(false)
    }, [ring])

    return { onPointerDown, onPointerMove, onPointerUp, onPointerMoveCapture, onPointerLeave, ring }
}

// What the ring shows before the board's bridge is up: nothing (size 0).
const NO_BRUSH: BrushSettings = { size: 0, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }
const noSubscribe = () => () => {}

/** MeshEditorBoard.paint over the board's graph and command bridge (App's
 *  and the test harness's board alike): the target is the material slot
 *  under the pen (slotPaintTarget), or what to wire first. */
export function boardModelPaint(graph: () => Graph, bridge: () => GraphCommandBridge | null): MeshModelPaint {
    return {
        target(meshNodeId, meshId, part) {
            const found = slotPaintTarget(graph(), meshNodeId, meshId, part)
            return found
                ? { imageNodeId: found.imageNodeId, parts: found.parts }
                : { problem: paintTargetProblem(graph(), meshNodeId, partSlot(meshId, part)) }
        },
        begin: (spec, x, y, pressure, tiltX, tiltY, timestamp, pointerType) =>
            bridge()?.beginSurfaceStroke(spec, x, y, pressure, tiltX, tiltY, timestamp, pointerType) ?? { error: "The board is not ready yet." },
        move: (x, y, pressure, tiltX, tiltY, timestamp, injected) => { bridge()?.continueSurfaceStroke(x, y, pressure, tiltX, tiltY, timestamp, injected) },
        end: () => bridge()?.endSurfaceStroke(),
        brush: () => {
            const b = bridge()?.getBrushSettings()
            return { size: b?.size ?? 0, pixel: !!b?.pixelShape }
        },
        settings: brushSource(bridge),
        pictureSize: (imageNodeId) => {
            const t = bridge()?.getPaintTarget(imageNodeId)
            return t ? { width: t.texW, height: t.texH } : null
        },
    }
}

function brushSource(bridge: () => GraphCommandBridge | null): BrushSettingsSource {
    return {
        get: () => bridge()?.getBrushSettings() ?? NO_BRUSH,
        subscribe: (listener) => bridge()?.subscribeBrushSettings?.(listener) ?? noSubscribe(),
    }
}
