// The overlays above the world container (Pen, Laser, Lasso, the lasso's
// Transform box) and the Frame's layers between them, which come from the
// frame domain (frame/FrameOverlayLayers): one viewport (the SharedValues +
// screenToWorld) for all, and sibling order is paint and hit order. This
// wrapper computes each core child's `active` predicate and places the
// Frame's runs; the Frame's values reach those through FrameBoardProvider,
// not these props.

import * as React from "react"
import type { SharedValue } from "../animation"
import type { PointerEvent } from "../styles"
import type { DesignTool } from "../components"
import type { ToolMode } from "../document"
import type { PenStroke } from "../graph-model"
import { FrameToolLayers, FrameMemberLayers, FrameRulerLayer } from "./frame"
import { LassoOverlay, type AntsPolyline, type LassoOverlayMode, type SelectionOp } from "../lasso"
import { PenOverlay } from "./PenOverlay"
import { LaserPointerOverlay } from "./LaserPointerOverlay"
import { voicePointerUp } from "../voice"
import { ZoomTrackingTransformOverlay } from "./ZoomTrackingTransformOverlay"
import type { SelectModifiers } from "./types"
import type { UseLassoTransformResult } from "./hooks"

export interface DesignToolOverlaysProps {
    activeDesignTool: DesignTool | null
    toolMode: ToolMode

    // Shared viewport: one GPU pan/zoom transform.
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    screenToWorld: (sx: number, sy: number) => { x: number; y: number }

    penStrokes: PenStroke[]
    selectedStrokeIds: Set<string>
    penColor: string
    penSize: number
    onPenStrokeCommit: (stroke: PenStroke) => void
    onStrokePointerDown?: (strokeId: string, modifiers: SelectModifiers, e: PointerEvent) => void
    onStrokeDragMove?: (dx: number, dy: number) => void
    onStrokeDragEnd?: (strokeId: string, dx: number, dy: number) => void
    onStrokeDragCancel?: () => void

    /** The text chrome, the style bar and the transform boxes re-render
     *  themselves on zoom via `useWorldScale`, so nothing above them renders
     *  per wheel tick. */
    subscribeScale: (listener: () => void) => () => void

    laserColor: string
    laserSize: number

    lassoMode: LassoOverlayMode
    lassoAntsPolylines: ReadonlyArray<AntsPolyline>
    lassoTransformActive: boolean
    /** Ants follow the lifted pixels of a V-drag by this delta. */
    antsTranslate: { x: number; y: number } | undefined
    onLassoCommit: (op: SelectionOp) => void

    lassoTransform: UseLassoTransformResult
    /** NodeGraph's node panel layer (NodePanelHost). */
    panels?: React.ReactNode
}

// Calls of the body: the pin that a Frame-only change renders the Frame's
// layers and not these overlays (#926 A10 step 6).
let overlaysRenders = 0
/** Test seam. */
export function _getDesignToolOverlaysRenderCountForTests(): number { return overlaysRenders }

export const DesignToolOverlays = React.memo(function DesignToolOverlays({
    activeDesignTool,
    toolMode,
    viewportX,
    viewportY,
    viewportScale,
    screenToWorld,
    penStrokes,
    selectedStrokeIds,
    penColor,
    penSize,
    onPenStrokeCommit,
    onStrokePointerDown,
    onStrokeDragMove,
    onStrokeDragEnd,
    onStrokeDragCancel,
    subscribeScale,
    laserColor,
    laserSize,
    lassoMode,
    lassoAntsPolylines,
    lassoTransformActive,
    antsTranslate,
    onLassoCommit,
    lassoTransform,
    panels,
}: DesignToolOverlaysProps) {
    overlaysRenders++
    const view = { activeDesignTool, toolMode, viewportX, viewportY, viewportScale, subscribeScale, screenToWorld }
    return (
        <>
            {/* Pen tool overlay — renders strokes in world space and captures
                input when the pen tool is active. Sits above all nodes so
                left-clicks land on the input layer before reaching a node.
                When the Pointer (V) tool is active, strokes become pickable so
                they can be selected/dragged/deleted alongside nodes and
                connections. */}
            <PenOverlay
                active={activeDesignTool === "pen"}
                interactive={activeDesignTool === "pointer" && toolMode === "select"}
                strokes={penStrokes}
                selectedStrokeIds={selectedStrokeIds}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                screenToWorld={screenToWorld}
                strokeColor={penColor}
                strokeSize={penSize}
                onStrokeCommit={onPenStrokeCommit}
                onStrokePointerDown={onStrokePointerDown}
                onStrokeDragMove={onStrokeDragMove}
                onStrokeDragEnd={onStrokeDragEnd}
                onStrokeDragCancel={onStrokeDragCancel}
            />

            {/* The shape tools' and the Pen's capture, and the text tool. */}
            <FrameToolLayers {...view} />

            {/* Laser pointer overlay — ephemeral strokes that fade out after
                pointer-up. No commit handler; strokes never leave the
                overlay. */}
            <LaserPointerOverlay
                active={activeDesignTool === "laser-pointer"}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                screenToWorld={screenToWorld}
                color={laserColor}
                size={laserSize}
                onRelease={voicePointerUp}
            />

            {/* Lasso overlay — captures freeform polygon input when the lasso
                tool is active (and not in Transform sub-mode) and renders the
                marching ants for any committed selection. */}
            <LassoOverlay
                active={activeDesignTool === "lasso" && !lassoTransformActive}
                mode={lassoMode}
                antsPolylines={lassoAntsPolylines}
                antsTranslate={antsTranslate}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                screenToWorld={screenToWorld}
                onSelectionCommit={onLassoCommit}
            />

            {/* The Frames' grid and guides, the member box and the path
                chrome with its style bar, the snap guides and the spacing
                handles: over the lasso, under the node panels. */}
            <FrameMemberLayers {...view} />

            {/* Node panels (#750): above every input layer here, so a panel you
                opened takes your presses whatever the tool; under the
                transform overlays, so a floating paste stays modal. */}
            {panels}

            {/* Transform overlay — bbox + handles + pivot. Mounted iff the
                lasso tool's Transform sub-mode is active and the hook captured
                a valid bbox at lift time. */}
            {lassoTransform.localRect && lassoTransform.transformation && (
                <ZoomTrackingTransformOverlay
                    subscribeScale={subscribeScale}
                    active={lassoTransform.isActive}
                    // Negative scale commits, so dragging past the opposite
                    // edge mirrors the piece.
                    allowFlip
                    localRect={lassoTransform.localRect}
                    transformation={lassoTransform.transformation}
                    viewportX={viewportX}
                    viewportY={viewportY}
                    viewportScale={viewportScale}
                    screenToWorld={screenToWorld}
                    onTransformationChange={lassoTransform.setTransformation}
                    onGestureCommit={lassoTransform.commitGesture}
                />
            )}

            {/* The rulers: over everything here, the lasso box too. */}
            <FrameRulerLayer {...view} />
        </>
    )
})
