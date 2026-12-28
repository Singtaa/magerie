// useNodeGraphPointerHandlers
//
// Owns the root-level pointer handlers attached to the NodeGraph container
// View. The gesture state machine that branches between pan, design-tool
// passthrough, V-drag (lasso pixel translation), brush/eraser stroke,
// double-click omni, box-select pre-track, and connection-drag commit
// all lived inline in NodeGraph.tsx; this hook pulls each handler out so
// the dispatch logic has a named home with a clear contract.
//
// Behavior identical to the previous inline handlers (#129 step 1, see
// audit findings B1 / E1). The wide options interface is unavoidable
// for a behavior-preserving lift: the original handlers reached into
// ~30 distinct refs + state setters + callbacks + SharedValues, and the
// hook needs every one. Subsequent #129 steps will collapse some refs
// into smaller hook-owned units.
//
// This file grows one handler at a time across the #129 sub-commits.
// First landing: onPointerDown.

import { useCallback, useRef } from "react"
import { isBrushToolMode, picksColorOnAlt } from "../../document"
import type { MutableRefObject } from "react"
import type { PointerEvent } from "../../styles"
import type { SharedValue } from "../../animation"
import type {
    ContextMenuItem,
    ConnectionDragState,
    PortIdentifier,
    PortSide,
    SelectModifiers,
    ToolMode,
} from "../types"
import { NODE_HEIGHT, NODE_WIDTH, PORT_SIZE } from "../types"
import type { DesignTool } from "../../components"
import type { Connection as ConnectionData, GraphNode, PenStroke } from "../../graph-model"
import type { CommitChange, Selection } from "../../lasso"
import { translateSelection } from "../../lasso"
import { bezierIntersectsRect } from "../bezierGeometry"
import { strokeOverlapsRect } from "../penStrokeGeometry"
import { splitQuietPorts } from "../repeatedInputs"
import type { RingPointerStore } from "../ringPointer"
import type { CursorClaim, PressTime } from "../../utils"
import { pressTime, isDoublePress } from "../../utils"
import { livePointerCatchup } from "./paintLivePointer"
import { overMiddlePanOwner } from "../middlePanOwners"
import type { UseFloatingPixelDragResult, BoxSelectState } from "./types"
import type { UseNodeGraphPointerHandlersOptions, UseNodeGraphPointerHandlersResult } from "./types/gestures"
import { voicePointerDown } from "../../voice"

/**
 * Returns the root pointer-down handler wired to NodeGraph's gesture
 * state. Reactive deps: openOmni, screenToWorld, viewportX/Y/scale,
 * beginStroke. Every other input flows through refs to keep handler
 * identity stable.
 */
export function useNodeGraphPointerHandlers(
    options: UseNodeGraphPointerHandlersOptions,
): UseNodeGraphPointerHandlersResult {
    // Pan-gesture / click-tracking refs owned entirely by this hook.
    // Lifted out of NodeGraph's option-bag (issue #193 Wave B #5b) since
    // no other caller reads or writes them.
    const panStartScreenRef = useRef({ x: 0, y: 0 })
    const panStartViewportRef = useRef({ x: 0, y: 0 })
    const didPanRef = useRef(false)
    const lastClickTimeRef = useRef<PressTime | null>(null)
    const lastClickPosRef = useRef({ x: 0, y: 0 })
    // The Frame whose empty area took an Alt press: a box from there
    // picks its members only; a click there is the Frame's own.
    const frameBoxRef = useRef<string | null>(null)
    const onPanRef = useRef<(() => void) | undefined>(undefined)

    const {
        isPanningRef,
        onPan,
        panCursor,
        spaceHeldRef,

        spacePannedRef,
        modifiersRef,
        boxSelectStartPosRef,
        activeDesignToolRef,
        toolModeRef,
        lassoSelectionRef,
        vDragSelectionBeforeRef,
        floatingPixelDragRef,
        dragStateRef,
        hoveredPortRef,
        validDropTargetsRef,
        getPortScreenPositionRef,
        mousePosRef,
        nodeMapRef,
        measuredNodeHeightsRef,
        showHiddenNodesRef,
        penStrokesRef,
        frameMarquee,
        selectedNodeIdsRef,
        selectedConnectionIdsRef,
        selectedStrokeIdsRef,
        onOpenContextMenuRef,
        boxSelect,
        dragState,
        hoveredPort,
        nodes,
        visibleConnections,
        validDropTargetsByNode,
        validDropTargets,
        setBrushStroking,
        setHoveredPort,
        setPanVersion,
        setLassoSelection,
        setSelectedConnectionIds,
        setSelectedStrokeIds,
        openOmni,
        closeOmni,
        screenToWorld,
        beginStroke,
        agentPaintInterruptRef,
        cloneSourceAnchorRef,
        setCloneSource,
        spotHeal,
        pickColorAt,
        onPickColorRef,
        continueStroke,
        updateCursor,
        updateBoxSelect,
        tryStartBoxSelect,
        endBoxSelectGesture,
        endPaintStroke,
        isStroking,
        worldToScreen,
        getPortScreenPosition,
        endDrag,
        cancelDrag,
        refuseDrop,
        handleConnectionCreate,
        dropMediaWireOnTimeline,
        dropSignalWireOnTimeline,
        timelineDropPreviewBumpRef,
        clearSelection,
        clearNodeSelection,
        selectNodes,
        tryCreateDefaultNodeForDrag,
        openOmniForWire,
        recordVDragUndo,
        recordLassoChangeRef,
        releaseCommitChanges,
        getBackgroundMenuItems,
        getSelectionMenuItems,
        getBrushPreviewMenuItems,
        viewportX,
        viewportY,
        viewportScale,
        brushCursorX,
        brushCursorY,
        ringPointer,
        pixelBrushActive,
        canvasPixelAt,
    } = options
    onPanRef.current = onPan

    const beginPan = useCallback((e: PointerEvent) => {
        isPanningRef.current = true
        panStartScreenRef.current = { x: e.x, y: e.y }
        panStartViewportRef.current = {
            x: viewportX.value as number,
            y: viewportY.value as number,
        }
        panCursor.set("grabbing")
        magerie.findElementByTestId("node-graph")?.setPointerCapture?.()
    }, [isPanningRef, panStartScreenRef, panStartViewportRef, viewportX, viewportY, panCursor])

    // A Space pan and a middle-button pan start here, before a node, port,
    // label, control or Frame member under the press can take it: both pan
    // wherever they start (else a middle drag selected and dragged
    // Frame members). An element with its own middle drag (a Video
    // Timeline's lanes and ruler pan its time, #418) registers as a middle
    // pan owner and keeps the press; the board then pans in onPointerDown
    // when that element lets it through.
    const onPointerDownCapture = useCallback((e: PointerEvent) => {
        // Voice Notes' acts: each press on the board, before any child takes it.
        voicePointerDown(e)
        if (e.button === 1) {
            if (overMiddlePanOwner(e.x, e.y)) return
            e.stopPropagation()
            beginPan(e)
            return
        }
        if (e.button !== 0 || !spaceHeldRef.current) return
        e.stopPropagation()
        if (spacePannedRef) spacePannedRef.current = true
        beginPan(e)
    }, [spaceHeldRef, spacePannedRef, beginPan])

    const onPointerDown = useCallback((e: PointerEvent) => {
        // The user wins over a paced agent paint call (mcp/paint.ts): end the
        // agent's stroke NOW, before this press can begin a stroke of its own
        // (a new beginStroke would abandon the agent's into it). A press that
        // starts a PAN (middle button, Space+left) only moves the view - the
        // way a user follows the drawing - so it leaves the call running
        // (agent review item 15). onPointerDownCapture takes a Space press
        // before it gets here.
        if (e.button !== 1) agentPaintInterruptRef?.current?.()
        // A middle press a middle pan owner let through (onPointerDownCapture
        // takes every other one).
        if (e.button === 1) {
            beginPan(e)
            return
        }

        // Right-click → context menu. A click inside the active lasso
        // selection opens the dedicated selection menu (Content-Aware
        // Fill etc.); anywhere else gets the background menu.
        if (e.button === 2) {
            e.stopPropagation()
            const items = getBrushPreviewMenuItems({ x: e.x, y: e.y })
                ?? getSelectionMenuItems({ x: e.x, y: e.y })
                ?? getBackgroundMenuItems({ x: e.x, y: e.y })
            onOpenContextMenuRef.current?.(items, { x: e.x, y: e.y })
            return
        }

        // Ignore other non-left buttons
        if (e.button !== 0) return

        // Close omni menu on background click (event still continues for graph interaction)
        closeOmni()

        // ── Pen / laser-pointer / lasso tools (Design toolbar) ────
        // Each overlay handles input via its own input layer, but the root
        // handler still runs because pointer events bubble up. Bail out so
        // left-clicks don't start box-select or clear selection while drawing.
        if (
            activeDesignToolRef.current === "pen" ||
            activeDesignToolRef.current === "laser-pointer" ||
            activeDesignToolRef.current === "lasso"
        ) {
            return
        }

        // ── Pointer tool: lasso-pixel translation (V-drag) ────────
        // When in plain pointer mode (the V tool, no design overlay) and a
        // lasso selection exists, a click INSIDE the selection lifts those
        // pixels off their source nodes for drag-translation. Click outside
        // the selection (or no selection) falls through to the normal
        // pointer behavior — node-select, box-select, etc.
        if (toolModeRef.current === "select") {
            const wp = screenToWorld(e.containerX, e.containerY)
            // Snapshot the pre-drag selection BEFORE tryStartDrag so the
            // commit can attach it to the undo entry. We grab it
            // unconditionally then discard if no drag started.
            const selectionBeforeAttempt = lassoSelectionRef.current
            // Alt held at drag-start → clone mode: lift duplicates the
            // selected pixels, source stays intact. We snapshot Alt at
            // drag-start (Photoshop-style) — toggling Alt mid-drag does NOT
            // change behavior, since flipping the cut/restore mid-stream
            // would entangle with the engine's undo stack.
            if (floatingPixelDragRef.current.tryStartDrag(wp.x, wp.y, { cloneMode: e.altKey })) {
                vDragSelectionBeforeRef.current = selectionBeforeAttempt
                magerie.findElementByTestId("node-graph")?.setPointerCapture?.()
                e.stopPropagation()
                return
            }
        }

        // ── Spot/blemish removal ─────────────────────────────────
        // One click: auto-pick a clean nearby source and heal the spot in place.
        if (toolModeRef.current === "spot") {
            spotHeal(e.containerX, e.containerY, viewportScale.value as number)
            e.stopPropagation()
            return
        }

        // ── Clone stamp ──────────────────────────────────────────
        // Alt-click sets the source anchor (no paint); a plain click clones
        // from that anchor. Without an anchor there's nothing to sample, so a
        // plain click is a no-op until the user alt-clicks a source.
        if (toolModeRef.current === "clone" || toolModeRef.current === "heal") {
            const wp = screenToWorld(e.containerX, e.containerY)
            if (e.altKey) {
                setCloneSource(wp.x, wp.y)
                e.stopPropagation()
                return
            }
            if (!cloneSourceAnchorRef.current) {
                e.stopPropagation()
                return
            }
            setBrushStroking(true)
            beginStroke(e.containerX, e.containerY, e.pressure ?? 1, viewportScale.value as number, e.tiltX ?? 0, e.tiltY ?? 0, e.timestamp, e.pointerType)
            magerie.findElementByTestId("node-graph")?.setPointerCapture?.()
            e.stopPropagation()
            return
        }

        // ── Alt-to-pick ──────────────────────────────────────────
        // Alt with Brush, Eraser or Smudge takes the colour under the
        // pointer into the brush colour, and no stroke starts.
        if (e.altKey && picksColorOnAlt(toolModeRef.current)) {
            const color = pickColorAt(e.containerX, e.containerY)
            if (color) onPickColorRef.current?.(color)
            e.stopPropagation()
            return
        }

        // ── Brush / eraser / smudge painting ─────────────────────
        // The paint tools left once Spot, Clone and Heal have returned above.
        // Eraser uses the same stroke pipeline; `effectiveBrushSettings`
        // carries `blendMode: "erase"` so the composite step turns it into
        // destination-out.
        if (isBrushToolMode(toolModeRef.current)) {
            // Painting from a scrubbed-back cursor is allowed and goes
            // through the same begin/continue/endStroke path. The
            // scrub-discard confirm (if `scrubConfirmThreshold` is met)
            // fires inside `endStroke` AFTER the native stroke commits
            // — the JS Action is held, the dialog surfaces, and the
            // user picks Keep (append the Action, truncating the redo
            // branch) or Undo (revert the native stroke, preserving
            // the redo branch). pointerDown stays simple.
            setBrushStroking(true) // Signal BrushCursor to switch to crosshair
            beginStroke(e.containerX, e.containerY, e.pressure ?? 1, viewportScale.value as number, e.tiltX ?? 0, e.tiltY ?? 0, e.timestamp, e.pointerType)
            magerie.findElementByTestId("node-graph")?.setPointerCapture?.()
            e.stopPropagation()
            return
        }

        // Track modifiers for click handlers
        modifiersRef.current = { metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey }

        // Check for double-click (within 300ms and 10px)
        // Use screen coords for double-click detection (consistent across events)
        const now = pressTime(e)
        const dx = e.x - lastClickPosRef.current.x
        const dy = e.y - lastClickPosRef.current.y
        const distSq = dx * dx + dy * dy

        frameBoxRef.current = frameMarquee.frameAt(nodeMapRef.current, screenToWorld(e.containerX, e.containerY), showHiddenNodesRef.current)
        if (isDoublePress(lastClickTimeRef.current, now, 300) && distSq < 100 && !frameBoxRef.current) {
            // Double-click detected - open omni menu at click position. The
            // user chose that point: what they add lands on it.
            const worldPos = screenToWorld(e.containerX, e.containerY)
            openOmni({ ...worldPos, chosen: true })
            lastClickTimeRef.current = null // Reset to prevent triple-click
            return
        }

        lastClickTimeRef.current = now
        lastClickPosRef.current = { x: e.x, y: e.y }

        // Start tracking for potential box selection
        // Use containerX/Y for box coords since the box is rendered inside the container
        boxSelectStartPosRef.current = { x: e.containerX, y: e.containerY }
        didPanRef.current = false
    }, [
        openOmni, screenToWorld, viewportX, viewportY, viewportScale, beginStroke,
        closeOmni, getBackgroundMenuItems, getSelectionMenuItems, setBrushStroking,
        isPanningRef, panCursor, panStartScreenRef, panStartViewportRef, spaceHeldRef,
        didPanRef, modifiersRef, lastClickTimeRef, lastClickPosRef, boxSelectStartPosRef,
        activeDesignToolRef, toolModeRef,
        lassoSelectionRef, vDragSelectionBeforeRef, floatingPixelDragRef,
        onOpenContextMenuRef, pickColorAt, onPickColorRef, beginPan, frameMarquee,
    ])

    // Where the pointer is, from every move over the board: the capture
    // phase runs before any control under the pointer can stop the move from
    // bubbling (#912). The Slider stops every move, so over one the ring kept
    // showing and Tab added at the last board point it had seen.
    const onPointerMoveCapture = useCallback((e: PointerEvent) => {
        // ── Update brush cursor position (SharedValue — no React re-render) ──
        // Every brush tool, from the one list NodeGraph draws the ring for (a
        // copy of it drifts: the ring froze under Spot Removal).
        // A replayed move (macOS delivery backlog) places it at the live
        // pointer, never at the past position it describes (#767).
        if (isBrushToolMode(toolModeRef.current)) {
            const live = livePointerCatchup.ringPosition(e.containerX, e.containerY, e.x, e.y, e.timestamp)
            brushCursorX.value = live ? live.x : e.containerX
            brushCursorY.value = live ? live.y : e.containerY
            if (pixelBrushActive()) ringPointer.noteCanvasPixel(canvasPixelAt(e.containerX, e.containerY))
        }
        ringPointer.note(e.pointerType)
        ringPointer.notePress(e.isPressTarget)
        // Where Tab adds (F7). Container coordinates: relative to the board.
        mousePosRef.current = { x: e.containerX, y: e.containerY }
    }, [brushCursorX, brushCursorY, ringPointer, pixelBrushActive, canvasPixelAt, toolModeRef, mousePosRef])

    const onPointerMove = useCallback((e: PointerEvent) => {
        // ── Space+drag / middle-mouse pan ────────────────────────
        if (isPanningRef.current) {
            viewportX.value = panStartViewportRef.current.x + (e.x - panStartScreenRef.current.x)
            viewportY.value = panStartViewportRef.current.y + (e.y - panStartScreenRef.current.y)
            didPanRef.current = true
            onPanRef.current?.()
            return
        }

        // ── Move (V) tool: drag in progress ──────────────────────
        if (floatingPixelDragRef.current.isDragging) {
            const wp = screenToWorld(e.containerX, e.containerY)
            floatingPixelDragRef.current.updateDrag(wp.x, wp.y)
            return
        }

        // ── Brush stroke in progress ─────────────────────────────
        if (continueStroke(e.containerX, e.containerY, e.pressure ?? 1, { shift: e.shiftKey }, e.tiltX ?? 0, e.tiltY ?? 0, e.timestamp, e.x, e.y, e.injected)) {
            return
        }

        // Update connection drag cursor position using containerX/containerY
        // These are computed by the engine relative to the current handler element,
        // which is this View. Unlike offsetX/offsetY (relative to target element),
        // containerX/containerY are recalculated for each element during bubbling.
        updateCursor(e.containerX, e.containerY, e.x, e.y)

        // Proximity-based port hover detection during connection drag.
        // Replaces reliance on Port's onPointerEnter which has a race condition
        // with React render timing (isValidDropTarget may be stale when C++ dispatches hover).
        if (dragStateRef.current) {
            const targets = validDropTargetsRef.current
            const cursorX = e.containerX
            const cursorY = e.containerY
            const scale = viewportScale.value as number
            const hitDist = (PORT_SIZE / 2 + 10) * scale

            let closestPort: PortIdentifier | null = null
            let closestDist = Infinity

            for (const target of targets) {
                const pos = getPortScreenPositionRef.current(target.nodeId, target.portId, target.isOutput)
                if (!pos) continue
                const dx = pos.x - cursorX
                const dy = pos.y - cursorY
                const dist = Math.sqrt(dx * dx + dy * dy)
                if (dist < hitDist && dist < closestDist) {
                    closestDist = dist
                    closestPort = target
                }
            }

            // Only update if changed (avoid unnecessary re-renders)
            const current = hoveredPortRef.current
            const isSame = closestPort?.nodeId === current?.nodeId &&
                           closestPort?.portId === current?.portId
            if (!isSame) {
                setHoveredPort(closestPort)
            }

            // #419 V2x: while a VIDEO or IMAGE out-wire drags, bump the timeline
            // drop-preview overlay so its ghost + highlight track the cursor's
            // lane/time. Per-move via a bump (NOT setState) so the board stays
            // frozen (#267); the overlay's own resolver decides whether the cursor
            // is over a timeline.
            const ds = dragStateRef.current
            if (ds && ds.sourceIsOutput && (ds.sourcePortType === "video" || ds.sourcePortType === "image")) {
                timelineDropPreviewBumpRef.current?.()
            }
        }

        // Update existing box selection using container coordinates
        if (boxSelect) {
            updateBoxSelect(e.containerX, e.containerY)
            return
        }

        // Check if we should start box selection (mouse moved past threshold)
        if (boxSelectStartPosRef.current) {
            if (tryStartBoxSelect(e.containerX, e.containerY)) {
                // Capture pointer to ensure we receive all move/up events during box selection
                const container = magerie.findElementByTestId("node-graph")
                container?.setPointerCapture?.()
                didPanRef.current = true  // Mark that we've done something (no clear selection on up)
                return
            }
        }
    }, [
        boxSelect, updateCursor, setHoveredPort,
        viewportX, viewportY, viewportScale,
        continueStroke, updateBoxSelect, tryStartBoxSelect,
        toolModeRef, isPanningRef, panStartScreenRef, panStartViewportRef, didPanRef,
        floatingPixelDragRef, screenToWorld,
        dragStateRef, validDropTargetsRef, getPortScreenPositionRef, hoveredPortRef,
        boxSelectStartPosRef,
    ])

    const onPointerUp = useCallback((e: PointerEvent) => {
        // ── End space+drag / middle-mouse pan ────────────────────
        if (isPanningRef.current) {
            isPanningRef.current = false
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            // A Space still held shows its own grab under this.
            panCursor.release()
            setPanVersion(v => v + 1)
            return
        }

        // ── End Move (V) tool drag — commit pixels to destinations ──
        if (floatingPixelDragRef.current.isDragging) {
            // endDrag snaps the final drag delta internally to the first
            // source's canvas pixel grid (matches updateDrag's snap so the
            // overlay's last-rendered position matches where pixels commit
            // — no jump on mouse-up). After endDrag returns, we read the
            // snapped delta from the (now-cleared) state via a snapshot.
            const wp = screenToWorld(e.containerX, e.containerY)
            // Snapshot snapped delta BEFORE endDrag clears the state. The
            // hook already snaps continuously in updateDrag, so the
            // current dragWorldDelta is the snapped value matching the
            // last-rendered overlay position.
            const snappedDelta = { ...floatingPixelDragRef.current.dragWorldDelta }
            const result = floatingPixelDragRef.current.endDrag(wp.x, wp.y)
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            // Translate the underlying selection by the SNAPPED delta. The
            // selection is a fixed world-space shape (concrete ops), so the
            // whole thing follows the pixels with no clipping to Image-node
            // bounds. Pixels that land off every node were already discarded
            // at commit time (i.e. erased), and the ants are free to come to
            // rest over empty board.
            if (snappedDelta.x !== 0 || snappedDelta.y !== 0) {
                setLassoSelection(prev =>
                    prev ? translateSelection(prev, snappedDelta.x, snappedDelta.y) : prev,
                )
            }
            // Push the undo entry. A pixel move bundles the layer swaps AND
            // the selection translate into one v-drag entry. A marquee-only
            // move (no pixels under the selection — e.g. it sits entirely
            // over empty board) has no swaps, so record the selection
            // translate as a graph-scope lasso-change instead, so Cmd+Z still
            // restores the marquee position.
            const selectionBefore = vDragSelectionBeforeRef.current
            vDragSelectionBeforeRef.current = null
            const moved = snappedDelta.x !== 0 || snappedDelta.y !== 0
            if (result && result.swapCountsByNodeId.size > 0) {
                recordVDragUndo(result.swapCountsByNodeId, selectionBefore)
            } else if (selectionBefore && moved) {
                recordLassoChangeRef.current(
                    selectionBefore,
                    translateSelection(selectionBefore, snappedDelta.x, snappedDelta.y),
                    "Move selection",
                )
            }
            // Release the per-CommitChange `previousTextureId` retains
            // taken inside commitFloatingBuffer. The V-drag undo path uses
            // engine.undo() (which has its own undo stack with the prev
            // textures), so the CommitChange's extra retain is unused —
            // dropping it without releasing would leak one refcount per
            // touched dest per drag for the document lifetime.
            if (result) releaseCommitChanges(result.changes)
            return
        }

        // ── End brush stroke ─────────────────────────────────────
        // (usePainting's onStrokeEnded releases capture and clears the
        // stroking cursor state for every end path.)
        if (isStroking()) {
            endPaintStroke()
            return
        }

        // Track if this interaction started on the background (not a node/connection/port)
        const wasBackgroundClick = boxSelectStartPosRef.current !== null

        // Reset box select start position tracking
        boxSelectStartPosRef.current = null

        // End connection drag if active
        if (dragState) {
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()

            // B3: If no port is hovered, check if cursor is over a node with valid targets
            if (!hoveredPort) {
                const scale = viewportScale.value as number
                const cursorX = dragState.cursorX
                const cursorY = dragState.cursorY
                // The first node under the cursor that takes none of the
                // wire's ports: the drop makes nothing there (#1060). A Frame
                // is a region, so a drop on its empty area is a drop on the
                // board; a hidden node is not there.
                let refusedBy: string | null = null
                const there = (node: GraphNode) => node.type !== "vectorFrame" && !(node.hidden && !showHiddenNodesRef.current)
                // A port sits just outside the node's edge: let go on one
                // that won't take the wire, the drop is on that node.
                const portReach = PORT_SIZE * scale
                const edgeReach = 2 * portReach
                const onRefusingPort = (node: GraphNode) => {
                    const targets = validDropTargetsByNode.get(node.id)
                    const near = (portId: string, isOutput: boolean) => {
                        if (targets?.has(portId)) return false
                        const at = getPortScreenPosition(node.id, portId, isOutput)
                        return !!at && Math.hypot(at.x - cursorX, at.y - cursorY) <= portReach
                    }
                    // A quiet input that won't take the wire is not drawn.
                    return splitQuietPorts(node, node.inputs, visibleConnections).placed.some(p => near(p.id, false)) || node.outputs.some(p => near(p.id, true))
                }

                // Find which node the cursor is over
                for (const node of nodes) {
                    const screenPos = worldToScreen(node.x, node.y)
                    const nodeWidth = (node.width ?? NODE_WIDTH) * scale
                    const nodeHeight = (measuredNodeHeightsRef.current.get(node.id) ?? node.height ?? NODE_HEIGHT) * scale

                    if (cursorX >= screenPos.x && cursorX <= screenPos.x + nodeWidth &&
                        cursorY >= screenPos.y && cursorY <= screenPos.y + nodeHeight) {
                        // #419 V2v: a VIDEO out-wire dropped on a Video Timeline BODY
                        // (no port hovered) places a clip at the pointed time; an
                        // IMAGE out-wire places a still (video/still.ts). Works for
                        // every video source's wire, resolving through pass-throughs
                        // like a Monitor (#423), and renders a not-yet-rendered source
                        // first. #423: a media wire over the timeline body is ALWAYS
                        // swallowed - even when the drop fails (unresolvable source) -
                        // so it never falls through to tryCreateDefaultNodeForDrag and
                        // spawns a stray node on top of the timeline.
                        if (node.type === "videoTimeline" && dragState.sourceIsOutput
                            && (dragState.sourcePortType === "video" || dragState.sourcePortType === "image")) {
                            const wp = screenToWorld(cursorX, cursorY)
                            dropMediaWireOnTimeline(dragState.sourceNodeId, dragState.sourcePortId, dragState.sourcePortType, node.id, wp.x, wp.y)
                            cancelDrag()
                            return
                        }
                        // Sibling of the above for SIGNAL wires: dropping one on
                        // a clip connects it and binds that clip's opacity in one
                        // gesture (docs/signal-design.md). Swallowed either way -
                        // like the video case - so a miss never falls through and
                        // spawns a stray node on top of the timeline.
                        if (node.type === "videoTimeline" && dragState.sourceIsOutput && dragState.sourcePortType === "signal") {
                            const wp = screenToWorld(cursorX, cursorY)
                            dropSignalWireOnTimeline(dragState.sourceNodeId, dragState.sourcePortId, node.id, wp.x, wp.y)
                            cancelDrag()
                            return
                        }
                        // Cursor is over this node — find closest valid port on it
                        // Let go on a port that won't take it, or on a node that
                        // takes it nowhere: refused, not wired to another port.
                        const nodeTargets = validDropTargetsByNode.get(node.id)
                        if (!nodeTargets || nodeTargets.size === 0 || onRefusingPort(node)) {
                            if (refusedBy === null && there(node)) refusedBy = node.id
                            continue
                        }

                        let closestPort: { nodeId: string; portId: string; isOutput: boolean } | null = null
                        let closestDist = Infinity
                        for (const portId of nodeTargets) {
                            // Paint ports may be output→output targets
                            const targetOutput = validDropTargets.find(
                                t => t.nodeId === node.id && t.portId === portId
                            )
                            const isOutput = targetOutput?.isOutput ?? !dragState.sourceIsOutput
                            const pos = getPortScreenPosition(node.id, portId, isOutput)
                            if (!pos) continue
                            const dx = pos.x - cursorX
                            const dy = pos.y - cursorY
                            const dist = Math.sqrt(dx * dx + dy * dy)
                            if (dist < closestDist) {
                                closestDist = dist
                                closestPort = { nodeId: node.id, portId, isOutput }
                            }
                        }
                        if (!closestPort && refusedBy === null && there(node)) refusedBy = node.id

                        if (closestPort) {
                            setHoveredPort(closestPort)
                            // Paint output→output: drag direction = routing direction
                            const bothOutputs = dragState.sourceIsOutput && closestPort.isOutput
                            const fromNodeId = bothOutputs ? dragState.sourceNodeId
                                : dragState.sourceIsOutput ? dragState.sourceNodeId : closestPort.nodeId
                            const fromPortId = bothOutputs ? dragState.sourcePortId
                                : dragState.sourceIsOutput ? dragState.sourcePortId : closestPort.portId
                            const toNodeId = bothOutputs ? closestPort.nodeId
                                : dragState.sourceIsOutput ? closestPort.nodeId : dragState.sourceNodeId
                            const toPortId = bothOutputs ? closestPort.portId
                                : dragState.sourceIsOutput ? closestPort.portId : dragState.sourcePortId

                            handleConnectionCreate({
                                fromNodeId, fromPortId, toNodeId, toPortId,
                            })
                            cancelDrag()
                            return
                        }
                    } else if (refusedBy === null && there(node)
                        && cursorX >= screenPos.x - edgeReach && cursorX <= screenPos.x + nodeWidth + edgeReach
                        && cursorY >= screenPos.y - edgeReach && cursorY <= screenPos.y + nodeHeight + edgeReach
                        && onRefusingPort(node)) {
                        refusedBy = node.id
                    }
                }

                // Still no target. Alt+release lets the user choose the node
                // (F1), wherever it is let go.
                if (e.altKey) {
                    openOmniForWire({ ...dragState })
                    cancelDrag()
                    return
                }
                // Over a node that refuses the wire: nothing made, the reason
                // shown at the drop, never a new node on top of the target.
                if (refusedBy !== null) {
                    refuseDrop(refusedBy, cursorX, cursorY)
                    return
                }
                // Drag-out into empty space: a plain release spawns the
                // default node for this port's type. With no default it never
                // cancels silently: the Omni menu opens on the nodes that fit,
                // as Alt+release. A system-owned wire falls through to endDrag().
                const spawned = tryCreateDefaultNodeForDrag(dragState)
                if (spawned === "none") openOmniForWire({ ...dragState })
                if (spawned !== "refused") {
                    cancelDrag()
                    return
                }
            }

            endDrag()
            return
        }

        // Complete box selection
        if (boxSelect) {
            // Release pointer capture
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()

            const bounds = endBoxSelectGesture()
            if (bounds) {
                const { minX, maxX, minY, maxY } = bounds

                // Find nodes that intersect with the box (skip hidden nodes when not shown)
                const scale = viewportScale.value as number
                const inFrame = frameBoxRef.current !== null
                const nodesInBox = inFrame ? [] : nodes.filter(node => {
                    // Skip hidden nodes when hidden layer is not visible
                    if (node.hidden && !showHiddenNodesRef.current) return false

                    const screenPos = worldToScreen(node.x, node.y)
                    const nodeWidth = node.width ?? NODE_WIDTH
                    const nodeHeight = measuredNodeHeightsRef.current.get(node.id) ?? node.height ?? NODE_HEIGHT
                    const nodeRight = screenPos.x + nodeWidth * scale
                    const nodeBottom = screenPos.y + nodeHeight * scale

                    return screenPos.x < maxX && nodeRight > minX &&
                           screenPos.y < maxY && nodeBottom > minY
                })

                // Find connections that intersect with the box
                const connectionsInBox = inFrame ? [] : visibleConnections.filter(conn => {
                    const fromPos = getPortScreenPosition(conn.fromNodeId, conn.fromPortId, true)
                    const toPos = getPortScreenPosition(conn.toNodeId, conn.toPortId, false)

                    if (!fromPos || !toPos) return false

                    // Look up port sides for directed bezier matching
                    const fromNode = nodeMapRef.current.get(conn.fromNodeId)
                    const fromPort = fromNode?.outputs.find(p => p.id === conn.fromPortId)
                    const toNode = nodeMapRef.current.get(conn.toNodeId)
                    const toPort = toNode?.inputs.find(p => p.id === conn.toPortId)
                        ?? toNode?.outputs.find(p => p.id === conn.toPortId)
                    const fSide: PortSide = fromPort?.side ?? "right"
                    const tSide: PortSide = toPort?.side ?? "left"

                    return bezierIntersectsRect(
                        fromPos.x, fromPos.y,
                        toPos.x, toPos.y,
                        minX, minY, maxX, maxY,
                        fSide, tSide
                    )
                })

                // Pen strokes: convert screen-space box → world rect, then do a
                // partial-overlap test (any point or segment crossing the rect).
                const topLeftWorld = screenToWorld(minX, minY)
                const bottomRightWorld = screenToWorld(maxX, maxY)
                const worldRect = {
                    minX: Math.min(topLeftWorld.x, bottomRightWorld.x),
                    minY: Math.min(topLeftWorld.y, bottomRightWorld.y),
                    maxX: Math.max(topLeftWorld.x, bottomRightWorld.x),
                    maxY: Math.max(topLeftWorld.y, bottomRightWorld.y),
                }
                const strokesInBox = inFrame ? [] : penStrokesRef.current.filter(s =>
                    strokeOverlapsRect(s, worldRect)
                )

                // Cmd/Ctrl/Shift held during the drag → additive merge
                // (mirrors the click path's modifier semantics). Otherwise
                // the box replaces selection per the original behavior.
                // Frame members: every kind, a group as one; Cmd/Ctrl picks
                // grouped members themselves.
                const additive = e.metaKey || e.ctrlKey || e.shiftKey
                const membersHit = frameMarquee.selectMembersInBox(worldRect, additive, e.metaKey || e.ctrlKey)
                const anyHit = nodesInBox.length > 0 || connectionsInBox.length > 0 || strokesInBox.length > 0 || membersHit

                if (additive) {
                    if (nodesInBox.length > 0) {
                        const merged = new Set(selectedNodeIdsRef.current)
                        for (const n of nodesInBox) merged.add(n.id)
                        selectNodes(Array.from(merged))
                    }
                    if (connectionsInBox.length > 0) {
                        const merged = new Set(selectedConnectionIdsRef.current)
                        for (const c of connectionsInBox) merged.add(c.id)
                        setSelectedConnectionIds(merged)
                    }
                    if (strokesInBox.length > 0) {
                        const merged = new Set(selectedStrokeIdsRef.current)
                        for (const s of strokesInBox) merged.add(s.id)
                        setSelectedStrokeIds(merged)
                    }
                    // Empty additive box: no-op (don't clear).
                } else if (anyHit) {
                    if (nodesInBox.length > 0) {
                        selectNodes(nodesInBox.map(n => n.id))
                    } else {
                        clearNodeSelection()
                    }

                    if (connectionsInBox.length > 0) {
                        setSelectedConnectionIds(new Set(connectionsInBox.map(c => c.id)))
                    } else {
                        setSelectedConnectionIds(new Set())
                    }

                    if (strokesInBox.length > 0) {
                        setSelectedStrokeIds(new Set(strokesInBox.map(s => s.id)))
                    } else {
                        setSelectedStrokeIds(new Set())
                    }
                } else {
                    clearSelection()
                }
            }
            return
        }

        // Clear selection on background click (only if this click started on
        // the background, didn't turn into a drag/box-select, and the user
        // isn't holding cmd/ctrl/shift — additive-modifier-click on empty
        // space is a no-op, not a clear).
        if (wasBackgroundClick && !didPanRef.current && !frameBoxRef.current && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
            clearSelection()
        }
    }, [
        dragState, endDrag, cancelDrag, refuseDrop, hoveredPort, validDropTargetsByNode,
        validDropTargets, handleConnectionCreate, dropMediaWireOnTimeline, dropSignalWireOnTimeline, clearSelection, clearNodeSelection,
        boxSelect, endBoxSelectGesture, isStroking, endPaintStroke,
        screenToWorld, nodes, visibleConnections, worldToScreen, viewportScale,
        selectNodes, getPortScreenPosition, tryCreateDefaultNodeForDrag, openOmniForWire,
        recordVDragUndo, recordLassoChangeRef, releaseCommitChanges,
        setPanVersion, setLassoSelection, setSelectedConnectionIds, setSelectedStrokeIds,
        setBrushStroking, setHoveredPort,
        isPanningRef, panCursor, spaceHeldRef, didPanRef, boxSelectStartPosRef,
        floatingPixelDragRef, vDragSelectionBeforeRef,
        nodeMapRef, measuredNodeHeightsRef, showHiddenNodesRef, penStrokesRef,
        frameMarquee,
        selectedNodeIdsRef, selectedConnectionIdsRef, selectedStrokeIdsRef,
    ])

    // Pointer capture lost mid-stroke (the window lost focus, the capture was
    // taken): no Up will come for this stroke, so it ends here and keeps what
    // was painted. Before this, nothing ended it off the Mac physical-lift
    // path: undo stayed swallowed, autosave deferred, the hover path painted
    // (#767). After a normal end, the capture release lands here harmlessly.
    // A pan ends the same way, or it would go on at the next move and its
    // grabbing would stay (docs/cursor-states.md C1).
    const onLostPointerCapture = useCallback(() => {
        if (isStroking()) endPaintStroke()
        if (isPanningRef.current) {
            isPanningRef.current = false
            panCursor.release()
            setPanVersion(v => v + 1)
        }
    }, [isStroking, endPaintStroke, isPanningRef, panCursor, setPanVersion])

    return { onPointerDown, onPointerDownCapture, onPointerMoveCapture, onPointerMove, onPointerUp, onLostPointerCapture }
}
