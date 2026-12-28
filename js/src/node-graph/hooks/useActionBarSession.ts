// Per-graph Action Bar wiring: slots and their persistence, Cmd+# assign,
// # recall by slot kind, the trigger flash, and the bridge refs.
// See js/src/action-bar.

import { useCallback, useMemo, useRef, useState } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, BoardReplayResult } from "../types"
import type { PenStroke } from "../../graph-model"
import type { Selection } from "../../lasso"
import type { ActionBarData, ActionBarSlot, BrushSlotSnapshot, ReplayableCommand } from "../../action-bar"
import { liveNodeGroup, isNodeGroupEmpty, commandMemoryFor, lastStepWasStroke, bindRefusal, ACTION_BAR_SLOT_COUNT } from "../../action-bar"
import type { ActionBarTrigger } from "../../action-bar"
import { useActionBar } from "./useActionBar"
import { useLogBound } from "./useLogBound"
import type { AssetRef } from "../../assets"
import { parseRef } from "../../assets"
import { resolveLibraryRef } from "../../library"
import { buildPortableBrushSlot, userLibBrushRef } from "../portableBrushSlot"
import { copyAssetTransfers } from "../copyAssetTransfers"
import type { ActionLog } from "../../actions"
import type { DesignTool } from "../../components"
import { useDocumentOptional } from "../../context"
import type { UseActionBarSessionOptions, UseActionBarSessionResult } from "./types"

let nextActionBarActionId = 0

/** A library brush's id is its asset ref (`mal:` / `userLib:`), recalled
 *  through the asset path; any other id recalls as a preset. */
function brushSlotFor(activePresetId: string): ActionBarSlot {
    if (activePresetId.startsWith("mal:") || activePresetId.startsWith("userLib:")) {
        const ref = parseRef(activePresetId)
        if (ref) return { kind: "brush", assetRef: ref }
    }
    return { kind: "brush", presetId: activePresetId }
}

/** Shift+# on a lasso slot: the union of the stored selection and the live
 *  one. Exact only when the live selection is made of replace / union ops
 *  (its first op becomes a union); one that subtracts or intersects would
 *  cut into the stored shape too, so it replaces the slot instead. */
function unionLasso(stored: Selection, live: Selection): Selection {
    if (!live.ops.every(op => op.type === "replace" || op.type === "union")) return live
    return { ...live, ops: [...stored.ops, ...live.ops.map(op => ({ ...op, type: "union" as const }))] }
}

/** Null with no vertices. */
function lassoWorldBounds(sel: Selection): { minX: number; minY: number; maxX: number; maxY: number } | null {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const op of sel.ops) {
        for (const p of op.polygon) {
            if (p.x < minX) minX = p.x
            if (p.y < minY) minY = p.y
            if (p.x > maxX) maxX = p.x
            if (p.y > maxY) maxY = p.y
        }
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

export function useActionBarSession(options: UseActionBarSessionOptions): UseActionBarSessionResult {
    const {
        initialActionBarProp,
        onActionBarChangeProp,
        onWorkspaceDirty,
        selectedNodeIdsRef,
        selectedConnectionIdsRef,
        selectedStrokeIdsRef,
        lassoSelectionRef,
        activeDesignToolRef,
        latestNodesRef,
        latestConnectionsRef,
        penStrokesRef,
        zoomToFitRef,
        recordLassoChangeRef,
        setLassoSelection,
        frameWorldBounds,
        selectNodes,
        setSelectedConnectionIds,
        setSelectedStrokeIds,
        onRecallColor,
        onRecallBrush,
        onRecallBrushAsset,
        onRecallReplay,
        toolSlots,
        onActivatePointerTool,
        onActivateLassoTool,
        actionLog,
        activeBrushPresetIdRef,
    } = options

    const docContext = useDocumentOptional()

    // The bar belongs to the graph on screen: the App seeds the level's bar
    // and routes edits (root -> workspace, subgraph -> its sidecar), so slot
    // ids always address this graph. Without an App router (tests,
    // examples) the document workspace is read and written directly.
    // Memoized on [prop, handle], not workspace.actionBar: the fallback
    // writes a fresh bar per edit and useActionBar re-seeds on identity.
    const initialActionBar = useMemo(
        () => initialActionBarProp ?? docContext?.handle?.document?.workspace?.actionBar,
        [initialActionBarProp, docContext?.handle],
    )
    const handleActionBarChange = useCallback((next: ActionBarData) => {
        if (onActionBarChangeProp) {
            onActionBarChangeProp(next)
            return
        }
        const handle = docContext?.handle
        if (handle && !handle.readOnly) {
            const ws = handle.document.workspace ?? {}
            handle.updateWorkspace({ ...ws, actionBar: next })
        }
        onWorkspaceDirty?.()
    }, [onActionBarChangeProp, docContext?.handle, onWorkspaceDirty])

    const { data: actionBarData, setSlot: setActionBarSlot, getSlot: getActionBarSlot } = useActionBar({
        initial: initialActionBar,
        onChange: handleActionBarChange,
    })

    const [assignedSlot, setAssignedSlot] = useState<{ index: number; token: number } | null>(null)

    // Every fill copies a User Library brush into the document first, so the
    // slot recalls without that library. The bytes are staged until a save
    // keeps the slot (#1081), and an undo still finds them. No writable
    // handle: the bare ref.
    const portableSlot = useCallback((value: ActionBarSlot | null): ActionBarSlot | null => {
        const ref = value && userLibBrushRef(value)
        const handle = docContext?.handle
        if (!value || !ref || !handle || handle.readOnly) return value
        const registry = resolveLibraryRef(ref)
        const existing = Array.from({ length: ACTION_BAR_SLOT_COUNT }, (_, i) => getActionBarSlot(i))
        const portable = buildPortableBrushSlot(value, registry, existing)
        if (!portable) return value
        if (registry) copyAssetTransfers(handle, portable.assetWrites, registry)
        return portable.slot
    }, [docContext?.handle, getActionBarSlot])

    // A step writes the bar mounted when applied, always this level's: steps
    // apply only at their level, and a document switch empties the history.
    const boundSetSlot = useLogBound(actionLog, "actionBar", setActionBarSlot)
    const recordSlotEdit = useCallback((slot: number, value: ActionBarSlot | null, label: string) => {
        const next = portableSlot(value)
        const before = getActionBarSlot(slot)
        if (before === next) return
        setActionBarSlot(slot, next)
        if (next) setAssignedSlot(prev => ({ index: slot, token: (prev?.token ?? 0) + 1 }))
        const put = (value: ActionBarSlot | null) => boundSetSlot()(slot, value)
        actionLog.append({
            id: `action-bar-${Date.now()}-${nextActionBarActionId++}`,
            scope: "graph",
            kind: "action-bar-slot",
            label,
            timestamp: Date.now(),
            apply()  { put(next) },
            revert() { put(before) },
        })
    }, [portableSlot, getActionBarSlot, setActionBarSlot, boundSetSlot, actionLog])

    /** A brush tool stores its brush; the Lasso tool (or a live lasso with no
     *  node-level selection) the lasso; otherwise the node selection. */
    const captureSlot = useCallback((): ActionBarSlot | null => {
        const brushId = activeBrushPresetIdRef.current
        if (brushId) return brushSlotFor(brushId)
        const hasNodeSelection = selectedNodeIdsRef.current.size > 0
            || selectedConnectionIdsRef.current.size > 0
            || selectedStrokeIdsRef.current.size > 0
        const liveLasso = lassoSelectionRef.current
        const lassoContext = activeDesignToolRef.current === "lasso" || (liveLasso !== null && !hasNodeSelection)
        // By reference: selections are immutable.
        if (lassoContext && liveLasso) return { kind: "lasso", selection: liveLasso }
        const nodeIds = Array.from(selectedNodeIdsRef.current)
        const connectionIds = Array.from(selectedConnectionIdsRef.current)
        const strokeIds = Array.from(selectedStrokeIdsRef.current)
        if (nodeIds.length === 0 && connectionIds.length === 0 && strokeIds.length === 0) return null
        return { kind: "nodeGroup", nodeIds, connectionIds, strokeIds }
    }, [activeBrushPresetIdRef, selectedNodeIdsRef, selectedConnectionIdsRef, selectedStrokeIdsRef,
        lassoSelectionRef, activeDesignToolRef])

    const assignActionBarSlot = useCallback((slot: number) => {
        const captured = captureSlot()
        if (!captured) return
        recordSlotEdit(slot, captured, `Assign Slot ${slot + 1}`)
    }, [captureSlot, recordSlotEdit])

    // Add-to-group: ids merge, lassos union; an empty slot, another kind or a
    // brush just takes the capture.
    const addToActionBarSlot = useCallback((slot: number) => {
        const captured = captureSlot()
        if (!captured) return
        const stored = getActionBarSlot(slot)
        let next: ActionBarSlot = captured
        if (stored?.kind === "nodeGroup" && captured.kind === "nodeGroup") {
            const merge = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]))
            next = {
                kind: "nodeGroup",
                nodeIds: merge(stored.nodeIds, captured.nodeIds),
                connectionIds: merge(stored.connectionIds, captured.connectionIds),
                strokeIds: merge(stored.strokeIds, captured.strokeIds),
            }
        } else if (stored?.kind === "lasso" && captured.kind === "lasso") {
            next = { kind: "lasso", selection: unionLasso(stored.selection, captured.selection) }
        }
        recordSlotEdit(slot, next, `Add to Slot ${slot + 1}`)
    }, [captureSlot, getActionBarSlot, recordSlotEdit])

    // Set by the recall (keys and clicks) and by a refused bind: the flash,
    // the peek, and the refusal shown above the bar.
    const [triggeredSlot, setTriggeredSlot] = useState<ActionBarTrigger | null>(null)

    // Cmd+Alt+#: the last board command still applied, with its parameters,
    // so the digit replays it on whatever is selected then. After a stroke,
    // the tool in hand with its brush and colour.
    const bindCommandSlot = useCallback((slot: number) => {
        const tool = lastStepWasStroke(actionLog) ? toolSlots?.capture() : null
        if (tool) {
            recordSlotEdit(slot, tool, `Bind ${tool.label} to Slot ${slot + 1}`)
            return
        }
        const command = commandMemoryFor(actionLog).last("board")
        if (command) {
            recordSlotEdit(slot, { kind: "command", command }, `Bind ${command.label} to Slot ${slot + 1}`)
            return
        }
        // Nothing to bind: say why above the bar, and change nothing.
        const refusal = bindRefusal(actionLog, slot, "Align Left", true)
        setTriggeredSlot(prev => ({ index: -1, token: (prev?.token ?? 0) + 1, refusal }))
    }, [actionLog, recordSlotEdit, toolSlots])

    const dropOnActionBarSlot = useCallback((slot: number, value: ActionBarSlot) => {
        recordSlotEdit(slot, value, `Drop on Slot ${slot + 1}`)
    }, [recordSlotEdit])

    // Recall switches tools to match: a colour sets the paint colour, a
    // lasso switches to Lasso, a brush picks the preset, a node group selects.
    // The bridge's board command replay, filled in once the bridge is built.
    const replayBoardCommandRef = useRef((_command: ReplayableCommand): BoardReplayResult => ({ ok: false, refusal: "" }))
    const recallActionBarSlot = useCallback((slot: number) => {
        const stored = getActionBarSlot(slot)
        if (!stored) return
        // Not for a node group whose members are all gone: a flash that does
        // nothing reads as a broken key.
        const flash = () => setTriggeredSlot(prev => ({ index: slot, token: (prev?.token ?? 0) + 1 }))
        if (stored.kind !== "nodeGroup") flash()

        if (stored.kind === "color") {
            onRecallColor?.(stored.color)
            return
        }
        if (stored.kind === "lasso") {
            // Already live (by reference): a repeat press zooms to fit.
            if (lassoSelectionRef.current === stored.selection) {
                const b = lassoWorldBounds(stored.selection)
                if (b) frameWorldBounds(b.minX, b.minY, b.maxX, b.maxY)
            } else {
                // append() applies only on redo.
                const before = lassoSelectionRef.current
                setLassoSelection(stored.selection)
                recordLassoChangeRef.current(before, stored.selection, "Recall lasso")
            }
            onActivateLassoTool?.()
            return
        }
        if (stored.kind === "command" && stored.command.view === "board") {
            // A refusal ("Flip Horizontal needs a selected Image node.") shows
            // above the bar while it peeks; nothing changed.
            const out = replayBoardCommandRef.current(stored.command)
            if (!out.ok && out.refusal) setTriggeredSlot(prev => ({ index: slot, token: (prev?.token ?? 0) + 1, refusal: out.refusal }))
            return
        }
        if (stored.kind === "tool" && toolSlots) {
            toolSlots.recall(stored)
            return
        }
        if (stored.kind === "command" || stored.kind === "tool") {
            onRecallReplay?.(stored)
            return
        }
        if (stored.kind === "brush") {
            // presetId recalls directly. An `embedded` assetRef is an
            // in-document brush node, recalled via its node-derived preset;
            // mal / userLib refs go to the App, from the snapshot if any.
            if (stored.presetId) {
                onRecallBrush?.(stored.presetId)
            } else if (stored.assetRef) {
                if (stored.assetRef.kind === "embedded") {
                    onRecallBrush?.(`node:${stored.assetRef.id}`)
                } else {
                    onRecallBrushAsset?.(stored.assetRef, stored.snapshot)
                }
            }
            return
        }

        // A repeat press on an already-matching selection zooms to fit.
        const liveNodeIds = new Set(latestNodesRef.current.map(n => n.id))
        const liveConnectionIds = new Set(latestConnectionsRef.current.map(c => c.id))
        const liveStrokeIds = new Set(penStrokesRef.current.map(s => s.id))
        const live = liveNodeGroup(stored, liveNodeIds, liveConnectionIds, liveStrokeIds)
        if (isNodeGroupEmpty(live)) return
        flash()

        onActivatePointerTool?.()

        const currentNodes = selectedNodeIdsRef.current
        const currentConns = selectedConnectionIdsRef.current
        const currentStrokes = selectedStrokeIdsRef.current
        const sameNodes = currentNodes.size === live.nodeIds.length
            && live.nodeIds.every(id => currentNodes.has(id))
        const sameConns = currentConns.size === live.connectionIds.length
            && live.connectionIds.every(id => currentConns.has(id))
        const sameStrokes = currentStrokes.size === live.strokeIds.length
            && live.strokeIds.every(id => currentStrokes.has(id))

        if (sameNodes && sameConns && sameStrokes) {
            zoomToFitRef.current()
        } else {
            selectNodes(live.nodeIds)
            setSelectedConnectionIds(new Set(live.connectionIds))
            setSelectedStrokeIds(new Set(live.strokeIds))
        }
    }, [getActionBarSlot, selectNodes, onRecallColor, onRecallBrush, onRecallBrushAsset, onRecallReplay, toolSlots,
        onActivatePointerTool, onActivateLassoTool, frameWorldBounds, setLassoSelection,
        lassoSelectionRef, recordLassoChangeRef, latestNodesRef, latestConnectionsRef,
        penStrokesRef, zoomToFitRef, selectedNodeIdsRef, selectedConnectionIdsRef,
        selectedStrokeIdsRef, setSelectedConnectionIds, setSelectedStrokeIds])

    // The only way to empty a colour or brush slot.
    const clearActionBarSlot = useCallback((slot: number) => {
        recordSlotEdit(slot, null, `Clear Slot ${slot + 1}`)
    }, [recordSlotEdit])

    // The digit keys live in the command registry (rebindable in Settings)
    // under the "node-graph" context, active while painting too, and reach
    // this graph through GraphCommandBridge.
    const recallActionBarSlotRef = useRef(recallActionBarSlot)
    recallActionBarSlotRef.current = recallActionBarSlot
    const assignActionBarSlotRef = useRef(assignActionBarSlot)
    assignActionBarSlotRef.current = assignActionBarSlot
    const addToActionBarSlotRef = useRef(addToActionBarSlot)
    addToActionBarSlotRef.current = addToActionBarSlot
    const bindCommandSlotRef = useRef(bindCommandSlot)
    bindCommandSlotRef.current = bindCommandSlot

    return {
        replayBoardCommandRef,
        actionBarData,
        setActionBarSlot,
        triggeredSlot,
        assignedSlot,
        assignActionBarSlot,
        addToActionBarSlot,
        dropOnActionBarSlot,
        recallActionBarSlot,
        clearActionBarSlot,
        recallActionBarSlotRef,
        assignActionBarSlotRef,
        addToActionBarSlotRef,
        bindCommandSlotRef,
    }
}
