// Hidden debug-state probes for the NodeGraph. Each `<Text>` exposes a slice
// of internal state via a `testID` so framework tests can inspect what the
// reconciler would otherwise hide (drag state, viewport, history scrubber,
// native canvas ids, …) without drilling into hook internals.
//
// Off-screen (`left/top: -9999`), and mounted only on the test surface
// (`magerie.testSurface`: --test, --dev-ui), the only place its testIDs can be
// read: a shipped app renders none of it. Extracted from NodeGraph.tsx so the
// host component's body stays focused on user-facing rendering.

import React, { memo, useSyncExternalStore } from "react"
import { View, Text } from "../components"
import { NodeInteractionStore, useSelectionSet, useDraggingSet } from "./interactionStore"
import type { ActionLog } from "../actions"
import { useActionLogTick } from "./hooks/useActionLogTick"
import type { SharedValue } from "../animation"
import type { ActionBarData } from "../action-bar"
import type { PortIdentifier, ToolMode, ConnectionDragState } from "./types"
import type { NativeSessionEntry } from "./hooks/usePainting"
import type { ActiveStrokes } from "./hooks/activeStrokes"
import { useStrokeActive } from "./hooks/strokeActive"
import type { StrokeActiveChannel, NodePaintSignal, BoxSelectState } from "./hooks/types"

// NodeGraph calls, bailouts included: a call React bails out of after a
// same-value set still runs the body, and commits nothing, so the probe's
// text below misses it until the next commit. Render-count pins read this.
let nodeGraphCalls = 0
export function countNodeGraphCall(): number {
    return ++nodeGraphCalls
}
export function getNodeGraphRenderCount(): number {
    return nodeGraphCalls
}

export interface NodeGraphDebugStateProps {
    /** Interaction store carrying node selection + dragging sets (#314).
     *  The probe subscribes itself so NodeGraph doesn't re-render to feed it. */
    store: NodeInteractionStore
    selectedConnectionIds: Set<string>
    selectedStrokeIds: Set<string>
    dragState: ConnectionDragState | null
    boxSelect: BoxSelectState | null
    hoveredPort: PortIdentifier | null
    validDropTargets: PortIdentifier[]
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    toolMode: ToolMode
    actionLog: ActionLog
    nativeSessionsRef: React.MutableRefObject<Map<string, NativeSessionEntry>>
    floatingPixelDragDebugState: {
        isDragging: boolean
        sourceCount: number
        dragDeltaX: number
        dragDeltaY: number
        cloneMode: boolean
    }
    activeStrokes: ActiveStrokes
    brushCursorVisible: boolean
    /** The stroke-active channel; the probe subscribes itself (#784). A test
     *  asserting the ring survives a stroke reads it to prove the stroke
     *  started, else "still visible" passes for free when the press missed. */
    strokeActive: StrokeActiveChannel
    /** Paint-session begins; the canvas-ids probe re-reads on any (#784). */
    paintSignal: NodePaintSignal
    showHiddenNodes: boolean
    actionBar: ActionBarData
    /** Active scrub-preview override (#458 Phase 0): the node whose
     *  ImageNode is displaying a read-only history frame, and the
     *  native scratch texture it is bound to. Null at rest. */
    historyPreview: { nodeId: string; textureId: string } | null
    /** NodeGraph render-body execution count — the gesture-isolation and
     *  gesture-render tests pin that per-move gesture frames AND gesture
     *  edges (select / drag promote, #314) don't re-run the full render. */
    renderCount: number
}

export const NodeGraphDebugState = memo(function NodeGraphDebugState({
    store,
    selectedConnectionIds,
    selectedStrokeIds,
    dragState,
    boxSelect,
    hoveredPort,
    validDropTargets,
    viewportX,
    viewportY,
    viewportScale,
    toolMode,
    actionLog,
    nativeSessionsRef,
    floatingPixelDragDebugState,
    activeStrokes,
    brushCursorVisible,
    strokeActive,
    paintSignal,
    showHiddenNodes,
    actionBar,
    historyPreview,
    renderCount,
}: NodeGraphDebugStateProps) {
    const selectedNodeIds = useSelectionSet(store)
    const draggingNodeIds = useDraggingSet(store)
    useActionLogTick(actionLog)
    const brushStrokingNow = useStrokeActive(strokeActive)
    useSyncExternalStore(paintSignal.subscribeAll, paintSignal.revisionAll)
    return (
        <View style={{ position: "absolute", left: -9999, top: -9999, width: 0, height: 0 }}>
            <Text testID="debug-selected-nodes">
                {JSON.stringify(Array.from(selectedNodeIds))}
            </Text>
            <Text testID="debug-selected-connections">
                {JSON.stringify(Array.from(selectedConnectionIds))}
            </Text>
            <Text testID="debug-selected-strokes">
                {JSON.stringify(Array.from(selectedStrokeIds))}
            </Text>
            <Text testID="debug-drag-state">
                {dragState ? "connection" : boxSelect ? "box-select" : draggingNodeIds.size > 0 ? "nodes" : "idle"}
            </Text>
            <Text testID="debug-hovered-port">
                {hoveredPort ? `${hoveredPort.nodeId}:${hoveredPort.portId}` : ""}
            </Text>
            <Text testID="debug-valid-drop-targets">
                {JSON.stringify(validDropTargets.map(t => `${t.nodeId}:${t.portId}`))}
            </Text>
            <Text testID="debug-viewport">
                {JSON.stringify({ x: viewportX.value, y: viewportY.value, scale: viewportScale.value })}
            </Text>
            <Text testID="debug-tool-mode">
                {toolMode}
            </Text>
            <Text testID="debug-render-count">
                {String(renderCount)}
            </Text>
            {/* Per-node history scrubber state — exposes the global
                cursor's position within each node's scope so tests
                can verify the scrubber tracks Cmd+Z without having
                to drill into Slider internals. Updated every render
                via the actionLog stateChanged subscription. */}
            <Text testID="debug-history-cursors">
                {(() => {
                    const counts: Record<string, { applied: number; total: number }> = {}
                    const cursor = actionLog.getCursor()
                    const allActions = actionLog.getActions()
                    for (let j = 0; j < allActions.length; j++) {
                        const action = allActions[j]
                        if (!action.scope.startsWith("node:")) continue
                        const slot = counts[action.scope] ?? { applied: 0, total: 0 }
                        slot.total++
                        if (j < cursor) slot.applied++
                        counts[action.scope] = slot
                    }
                    return JSON.stringify(counts)
                })()}
            </Text>
            {/* Per-Image-node scrubbed composite texture id, keyed
                by node id. Since the scrubber now drives ActionLog
                directly (issue #147 R9), the "scrubbed" texture IS
                the live composite — populated whenever a session
                exists. Tests use this to verify pixel-level
                correctness without driving layout-dependent
                screen-pixel readback. */}
            <Text testID="debug-history-display-textures">
                {(() => {
                    const out: Record<string, string> = {}
                    for (const [nodeId, entry] of nativeSessionsRef.current) {
                        const tex = entry.session.compositeTextureId
                        if (tex) out[nodeId] = tex
                    }
                    return JSON.stringify(out)
                })()}
            </Text>
            <Text testID="debug-floating-pixel-drag">
                {JSON.stringify(floatingPixelDragDebugState)}
            </Text>
            <Text testID="debug-paint-target">
                {activeStrokes.keys().join(",")}
            </Text>
            {/* Exposes the per-Image-node native canvas id so integration
                tests can `magerie.canvas.get(canvasId).compositeTextureId()`
                and pixel-readback the displayed content without
                needing access to usePainting's internal refs. JSON shape:
                `{ [nodeId]: canvasId, ... }`. Empty `{}` if no native
                sessions are alive. */}
            <Text testID="debug-native-canvas-ids">
                {(() => {
                    const out: Record<string, string> = {}
                    for (const [nid, entry] of nativeSessionsRef.current) {
                        out[nid] = entry.session.canvasId
                    }
                    return JSON.stringify(out)
                })()}
            </Text>
            {/* Scrub-preview override state (#458 Phase 0). Tests assert a
                drag/playback preview binds the read-only history frame
                (nodeId + textureId) and that commits / new strokes clear
                it back to "null". */}
            <Text testID="debug-history-preview">
                {historyPreview ? JSON.stringify(historyPreview) : "null"}
            </Text>
            <Text testID="debug-brush-cursor">
                {brushCursorVisible ? "visible" : "hidden"}
            </Text>
            <Text testID="debug-brush-stroking">
                {brushStrokingNow ? "true" : "false"}
            </Text>
            <Text testID="debug-show-hidden-nodes">
                {showHiddenNodes ? "true" : "false"}
            </Text>
            <Text testID="debug-action-bar">
                {JSON.stringify(actionBar)}
            </Text>
        </View>
    )
})
