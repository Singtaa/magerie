// Keyboard shortcuts live in the app command system; this bridge exposes graph
// operations for commands to invoke. Per-render wrappers are mirrored into
// refs so the cached bridge object reads fresh state without changing
// identity.
//
// Every graph-mutating handler skips during paint, mid-gesture, and across
// the subgraph navigation window (isGraphMutationBlocked).

import { useCallback, useEffect, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { SharedValue } from "../../animation"
import type { Graph, GraphNode, Connection, NodeGraphAction, GraphCommandBridge, SubgraphEditResult, ToolMode, ConnectionDragState } from "../types"
import { NODE_WIDTH, NODE_HEIGHT, HEADER_HEIGHT, isCrossDocRef } from "../types"
import type { Annotations } from "../../graph-model"
import { renameNodeAndInstances } from "../../graph-model"
import { usePaintBridgeSurface } from "./usePaintBridgeSurface"
import { nodeRegistry } from "../../nodes"
import { nodeCanCollapse, getMinimalGeometryFor, NODE_PREVIEW_PADDING_H } from "../nodePreviewLayout"
import { calculateNodeMinSize } from "../nodeFactory"
import { applyGraphAction } from "../applyGraphAction"
import { convertSelectionToSubgraph } from "../convertToSubgraph"
import { createInterfacesForOpenPorts } from "../openPortInterfaces"
import type { OmniMode } from "../OmniMenu"
import type { NodePackage, BoardView } from "../../document"
import { useScope, useShortcut } from "../../keybindings"
import type { AlignMode, DistributeAxis } from "../../frame-snap"
import type { ReplayableCommand } from "../../action-bar"
import { useSlotCommands } from "../../action-bar"
import { fitRatioCommand, noteBoardCommand, realSizeCommand, replayBoardCommand, toSubgraphCommand } from "../boardCommands"
import { getActiveLayer } from "./paintingLayerState"
import type { UseFloatingPixelDragResult, InstanceDragState, SetViewOptions, UseGraphCommandBridgeOptions, UseGraphCommandBridgeResult } from "./types"

export function useGraphCommandBridge(options: UseGraphCommandBridgeOptions): UseGraphCommandBridgeResult {
    const {
        onBridgeReady,
        handleLayerActionRef,
        handleImageActionRef,
        actionLog,
        replayBoardCommandRef: sessionReplayRef,
        nodes,
        selectedConnectionIds,
        selectedStrokeIds,
        dragState,
        toolModeRef,
        interimGestureActiveRef,
        showHiddenNodesRef,
        selectedNodeIdsRef,
        selectedStrokeIdsRef,
        latestNodesRef,
        latestConnectionsRef,
        getAnnotations,
        omniOpenRef,
        instanceDragRef,
        instanceDragActive,
        floatingPixelDragRef,
        vDragSelectionBeforeRef,
        zoomToFitRef,
        importPackageAtScreenPositionRef,
        isScreenPosOverCanvasRef,
        recallActionBarSlotRef,
        assignActionBarSlotRef,
        addToActionBarSlotRef,
        bindCommandSlotRef,
        containerSize,
        deleteSelectedNodes,
        deleteSelectedConnections,
        deleteSelectedStrokes,
        copySelectedNodes,
        pasteNodes,
        pasteAs,
        copyLassoPixels,
        memberClipboard,
        cutLassoPixels,
        zoomToFit,
        frameToBounds,
        resetZoom,
        imageFitRatio,
        imageRealSize,
        alignMembers,
        distributeMembers,
        alignNodes,
        distributeNodes,
        tidyMembers,
        selectFrameLevel,
        getViewport,
        getBoardView,
        isStroking,
        finishPendingSettle,
        cancelHeldStroke,
        paintSurfaceArgs,
        agentPaintInterruptRef,
        isPanningRef,
        openOmni,
        getPointerSpawn,
        closeOmni,
        cancelInstanceDrag,
        cancelDrag,
        handleInvertLassoKey,
        handleToggleHistoryPopover,
        selectNodes,
        setNodes,
        setConnections,
        setShowHiddenNodes,
        setRenameTarget,
        emitAction,
        triggerRender,
        setView,
        viewportX,
        viewportY,
        viewportScale,
    } = options

    const bridgeRef = useRef<GraphCommandBridge | null>(null)

    // The OLD NodeGraph instance still holds the bridge during the navigation
    // gap, but the App drops its mutations once the new instance reads from
    // managedGraph. One gate, so new methods stay consistent.
    const isGraphMutationBlocked = (): boolean => (
        toolModeRef.current === "brush"
        || toolModeRef.current === "eraser"
        || toolModeRef.current === "smudge"
        || toolModeRef.current === "clone"
        || toolModeRef.current === "heal"
        || toolModeRef.current === "spot"
        || interimGestureActiveRef.current
    )

    // Wrappers are re-created each render and assigned into stable refs the
    // cached bridge dispatches through.
    const deleteSelectedRef = useRef(() => {})
    deleteSelectedRef.current = () => {
        if (isGraphMutationBlocked()) return
        if (selectedNodeIdsRef.current.size > 0) {
            deleteSelectedNodes()
        } else if (selectedConnectionIds.size > 0) {
            deleteSelectedConnections()
        }
        // One Delete clears a box-select of nodes and strokes alike.
        if (selectedStrokeIdsRef.current.size > 0) {
            deleteSelectedStrokes()
        }
    }

    const selectAllRef = useRef(() => {})
    selectAllRef.current = () => {
        if (isGraphMutationBlocked()) return
        if (selectFrameLevel?.()) return
        const visible = showHiddenNodesRef.current ? nodes : nodes.filter(n => !n.hidden)
        selectNodes(visible.map(n => n.id))
    }

    const setSelectionRef = useRef((_nodeIds: string[]) => {})
    setSelectionRef.current = (nodeIds: string[]) => {
        if (isGraphMutationBlocked()) return
        // A stale id must not leave a phantom selection entry.
        const known = new Set(latestNodesRef.current.map(n => n.id))
        selectNodes(nodeIds.filter(id => known.has(id)))
    }

    const copyRef = useRef(() => {})
    copyRef.current = () => {
        if (isGraphMutationBlocked()) return
        // With marching ants up, Cmd+C copies the selected pixels, not the node.
        if (copyLassoPixels()) return
        if (memberClipboard()?.copy()) return
        copySelectedNodes()
    }

    const cutRef = useRef(() => {})
    cutRef.current = () => {
        if (isGraphMutationBlocked()) return
        if (cutLassoPixels()) return
        if (memberClipboard()?.cut()) return
        copySelectedNodes(); deleteSelectedNodes()
    }

    const pasteRef = useRef(() => {})
    pasteRef.current = () => {
        if (isGraphMutationBlocked()) return
        // The last copy was members: they paste into a Frame.
        if (memberClipboard()?.paste()) return
        pasteNodes()
    }

    const pasteAsTextRef = useRef(() => {})
    pasteAsTextRef.current = () => {
        if (isGraphMutationBlocked()) return
        pasteAs("text")
    }

    zoomToFitRef.current = (options?: SetViewOptions) => {
        const selectedNodeIds = selectedNodeIdsRef.current
        const hasAny = selectedNodeIds.size > 0 || selectedConnectionIds.size > 0 || selectedStrokeIds.size > 0
        if (hasAny) {
            zoomToFit(
                Array.from(selectedNodeIds),
                Array.from(selectedConnectionIds),
                Array.from(selectedStrokeIds),
                options,
            )
        } else {
            zoomToFit(undefined, undefined, undefined, options)
        }
    }

    // frameBounds takes explicit world bounds (no React-state node lookup), so
    // it frames right after an MCP mutation, before the new nodes render.
    const frameToBoundsRef = useRef(frameToBounds)
    frameToBoundsRef.current = frameToBounds

    // Keys live in the command registry (graph.invertSelection /
    // graph.toggleHistory).
    const invertLassoSelectionRef = useRef(handleInvertLassoKey)
    invertLassoSelectionRef.current = handleInvertLassoKey
    const toggleNodeHistoryRef = useRef(handleToggleHistoryPopover)
    toggleNodeHistoryRef.current = handleToggleHistoryPopover
    const paintSurface = usePaintBridgeSurface(paintSurfaceArgs)
    const paintSurfaceRef = useRef(paintSurface)
    paintSurfaceRef.current = paintSurface

    const openOmniRef = useRef((_mode: OmniMode = "nodes") => {})
    openOmniRef.current = (mode: OmniMode = "nodes") => {
        if (!omniOpenRef.current) {
            openOmni(getPointerSpawn(), mode)
        }
    }

    const hasSelectionRef = useRef(() => selectedNodeIdsRef.current.size > 0)
    hasSelectionRef.current = () => selectedNodeIdsRef.current.size > 0
    const hasDeletableRef = useRef((): boolean => false)
    hasDeletableRef.current = () =>
        selectedNodeIdsRef.current.size > 0 || selectedConnectionIds.size > 0 || selectedStrokeIdsRef.current.size > 0

    const cancelRef = useRef((): boolean => false)
    cancelRef.current = () => {
        // V-drag first: Esc puts the lifted pieces back without committing.
        if (floatingPixelDragRef.current.isDragging) {
            floatingPixelDragRef.current.cancelDrag()
            vDragSelectionBeforeRef.current = null
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            return true
        }
        if (omniOpenRef.current) {
            closeOmni()
        } else if (instanceDragRef.current) {
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            cancelInstanceDrag()
        } else if (dragState) {
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            cancelDrag()
        } else {
            return false
        }
        return true
    }

    // A drag in flight is the edit:drag scope and holds its Escape, so what the
    // user is doing now cancels first: over a node's Escape (a selected clip),
    // and over GRAPH_CANCEL, which keeps the presses with no drag.
    const dragInFlight = floatingPixelDragRef.current.isDragging || instanceDragActive || dragState !== null
    useScope("edit:drag", dragInFlight)
    useShortcut("Escape", useCallback(() => { cancelRef.current() }, []), { scope: "edit:drag", enabled: dragInFlight })

    const imageFitRatioRef = useRef(() => {})
    imageFitRatioRef.current = () => { if (isGraphMutationBlocked()) return; noteBoardCommand(actionLog, fitRatioCommand(), imageFitRatio) }

    const imageRealSizeRef = useRef(() => {})
    imageRealSizeRef.current = () => { if (isGraphMutationBlocked()) return; noteBoardCommand(actionLog, realSizeCommand(), imageRealSize) }

    // The Arrange commands act on the selected Frame members when there are
    // any, and otherwise on the selected nodes (#852): the selection decides.
    const membersPicked = () => memberClipboard()?.hasSelection() ?? false
    const alignMembersRef = useRef((_mode: AlignMode) => {})
    alignMembersRef.current = (mode: AlignMode) => {
        if (isGraphMutationBlocked()) return
        if (membersPicked()) alignMembers(mode)
        else alignNodes(mode)
    }
    const distributeMembersRef = useRef((_axis: DistributeAxis) => {})
    distributeMembersRef.current = (axis: DistributeAxis) => {
        if (isGraphMutationBlocked()) return
        if (membersPicked()) distributeMembers(axis)
        else distributeNodes(axis)
    }
    const tidyMembersRef = useRef(() => {})
    tidyMembersRef.current = () => { if (isGraphMutationBlocked()) return; tidyMembers() }

    const toggleShowHiddenRef = useRef(() => {})
    toggleShowHiddenRef.current = () => {
        setShowHiddenNodes(prev => !prev)
    }

    const hideSelectedRef = useRef(() => {})
    hideSelectedRef.current = () => {
        if (isGraphMutationBlocked()) return
        if (selectedNodeIdsRef.current.size === 0) return
        const ids = Array.from(selectedNodeIdsRef.current)
        setNodes(prev => {
            const next = prev.map(n => ids.includes(n.id) ? { ...n, hidden: true } : n)
            latestNodesRef.current = next
            return next
        })
        emitAction({ type: "setNodeHidden", nodeIds: ids, hidden: true })
    }

    const unhideSelectedRef = useRef(() => {})
    unhideSelectedRef.current = () => {
        if (isGraphMutationBlocked()) return
        if (selectedNodeIdsRef.current.size === 0) return
        const ids = Array.from(selectedNodeIdsRef.current)
        setNodes(prev => {
            const next = prev.map(n => ids.includes(n.id) ? { ...n, hidden: undefined } : n)
            latestNodesRef.current = next
            return next
        })
        emitAction({ type: "setNodeHidden", nodeIds: ids, hidden: false })
    }

    const handleToggleExport = useCallback((nodeId: string) => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        const newExported = !node?.exported
        setNodes(prev => {
            const next = prev.map(n =>
                n.id === nodeId ? { ...n, exported: newExported || undefined } : n
            )
            latestNodesRef.current = next
            return next
        })
        emitAction({ type: "setNodeExported", nodeIds: [nodeId], exported: newExported })
    }, [emitAction, latestNodesRef, setNodes])

    // The node's display name everywhere: title pill, MAL listings, Omni,
    // PaintToolbar, `.mage`, subgraph port seeding. EditableLabel drops
    // empty / unchanged labels before this.
    //
    // Instances mirror their source, so renaming a local instance renames
    // the source. Cross-doc instances (mal:/userLib:) keep a local label: the
    // library source can't be renamed from here.
    const handleRenameNode = useCallback((nodeId: string, label: string) => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        const targetId = node.instanceOf && !isCrossDocRef(node.instanceOf)
            ? node.instanceOf
            : nodeId
        const target = latestNodesRef.current.find(n => n.id === targetId)
        if (!target || target.label === label) return
        setNodes(prev => {
            const next = renameNodeAndInstances(prev, targetId, label)
            latestNodesRef.current = next
            return next
        })
        emitAction({ type: "renameNode", nodeId: targetId, label, previousLabel: target.label })
    }, [emitAction, latestNodesRef, setNodes])

    /**
     * A port and the inner node it exports share ONE name, so this can't be a
     * `paramChange("portSlots")`: the write must reach the inner node inside
     * `sourceNode.subgraph`. The live view runs the SAME reducer, which also
     * carries the name to every wrapper over that interior.
     *
     * Connections are applied too (commitSubgraph prunes wires to vanished
     * ports): a rename never removes one, but applying half a reducer's output
     * is how the view and document drift apart.
     */
    const handleRenameSubgraphPort = useCallback((nodeId: string, slotNodeId: string, label: string) => {
        const action = { type: "renameSubgraphPort" as const, nodeId, slotNodeId, label }
        const before: Graph = { nodes: latestNodesRef.current, connections: latestConnectionsRef.current }
        const after = applyGraphAction(before, action)
        if (after === before) return          // unknown wrapper or slot: no undo entry
        setNodes(() => { latestNodesRef.current = after.nodes; return after.nodes })
        setConnections(() => { latestConnectionsRef.current = after.connections; return after.connections })
        emitAction(action)
    }, [emitAction, latestNodesRef, latestConnectionsRef, setNodes, setConnections])

    // Entering minimal shifts and shrinks the node so the collapsed rect lands
    // exactly over its preview area: the chrome implodes rather than the
    // preview growing. Exit reverses the shift and recomputes the content
    // height. Ineligible ids are skipped.
    const handleToggleMinimal = useCallback((nodeIds: string[]) => {
        const current = latestNodesRef.current
        const eligible = nodeIds.filter(id => {
            const n = current.find(x => x.id === id)
            if (!n) return false
            const def = nodeRegistry.get(n.type)
            return nodeCanCollapse(def)
        })
        if (eligible.length === 0) return

        // Any not minimal: all enter; else all exit.
        const anyNotMinimal = eligible.some(id => {
            const n = current.find(x => x.id === id)
            return n && !n.minimal
        })
        const newMinimal = anyNotMinimal

        const eligibleSet = new Set(eligible)
        setNodes(prev => {
            const next = prev.map(n => {
                if (!eligibleSet.has(n.id)) return n
                const definition = nodeRegistry.get(n.type)
                if (newMinimal) {
                    const fullW = n.width ?? NODE_WIDTH
                    const geom = getMinimalGeometryFor(definition, fullW, HEADER_HEIGHT)
                    return {
                        ...n,
                        minimal: true,
                        x: n.x + geom.xShift,
                        y: n.y + geom.yShift,
                        width: geom.width,
                        height: geom.height,
                    }
                }
                // Reverse of entry: width +2 * padding, x/y back by the same
                // deltas (brush and non-brush share them; only height differs).
                const fullW = (n.width ?? NODE_WIDTH) + NODE_PREVIEW_PADDING_H * 2
                const geom = getMinimalGeometryFor(definition, fullW, HEADER_HEIGHT)
                const naturalHeight = calculateNodeMinSize(
                    n.type,
                    n.params as Record<string, unknown> | undefined,
                    false,
                ).height
                return {
                    ...n,
                    minimal: undefined,
                    x: n.x - geom.xShift,
                    y: n.y - geom.yShift,
                    width: fullW,
                    height: naturalHeight,
                }
            })
            latestNodesRef.current = next
            return next
        })
        emitAction({ type: "setNodeMinimal", nodeIds: eligible, minimal: newMinimal })
    }, [emitAction, latestNodesRef, setNodes])

    const handleToggleMinimalSingle = useCallback((nodeId: string) => {
        handleToggleMinimal([nodeId])
    }, [handleToggleMinimal])

    const toggleMinimalSelectedRef = useRef(() => {})
    toggleMinimalSelectedRef.current = () => {
        if (isGraphMutationBlocked()) return
        if (selectedNodeIdsRef.current.size === 0) return
        handleToggleMinimal(Array.from(selectedNodeIdsRef.current))
    }

    // Single selection only. The nonce re-opens the editor on a repeat F2
    // (e.g. after Esc).
    const renameSelectedRef = useRef(() => {})
    renameSelectedRef.current = () => {
        if (selectedNodeIdsRef.current.size !== 1) return
        const nodeId = Array.from(selectedNodeIdsRef.current)[0]
        setRenameTarget(prev => ({
            nodeId,
            nonce: prev?.nodeId === nodeId ? prev.nonce + 1 : 1,
        }))
    }

    // Replaces the selection with a Subgraph wrapper containing it; boundary
    // connections go through typed proxy primitives inside. One setGraph, so
    // one undo step. Shared by the UI (selection) and agents (explicit ids).
    const convertNodesToSubgraph = (ids: ReadonlySet<string>): SubgraphEditResult => {
        if (isGraphMutationBlocked()) return { ok: false, reason: "blocked" }
        const present = new Set(latestNodesRef.current.map(n => n.id))
        const unknownIds = [...ids].filter(id => !present.has(id))
        if (ids.size === 0) return { ok: false, reason: "nothing", unknownIds }
        // The whole annotations: the App takes this graph as the level, and a
        // save writes it (#894: strokes alone dropped a Frame's members).
        const inputGraph: Graph = {
            nodes: latestNodesRef.current,
            connections: latestConnectionsRef.current,
            annotations: getAnnotations(),
        }
        const result = convertSelectionToSubgraph(inputGraph, ids)
        if (!result) return { ok: false, reason: "nothing", unknownIds }
        for (const w of result.warnings) console.warn(`[convertToSubgraph] ${w}`)

        // Local for a responsive UI; emitAction advances managedGraph and
        // history (as Release Instances does).
        setNodes(result.graph.nodes)
        latestNodesRef.current = result.graph.nodes
        setConnections(result.graph.connections)
        latestConnectionsRef.current = result.graph.connections

        emitAction({ type: "setGraph", graph: result.graph, label: "Convert to Subgraph" })
        selectNodes([result.wrapperId])
        // No auto-frame: the wrapper lands at the selection's centroid, and
        // `zoomToFit` reads React state that lacks the wrapper until commit.
        return { ok: true, ids: [result.wrapperId], warnings: result.warnings, unknownIds }
    }
    const convertNodesToSubgraphRef = useRef(convertNodesToSubgraph)
    convertNodesToSubgraphRef.current = convertNodesToSubgraph
    const convertSelectionToSubgraphRef = useRef(() => {})
    convertSelectionToSubgraphRef.current = () => {
        noteBoardCommand(actionLog, toSubgraphCommand(), () => { convertNodesToSubgraph(selectedNodeIdsRef.current) })
    }

    // An Action Bar board command, run again through the functions above on
    // the selection now.
    const replayBoardCommandRef = useRef((_command: ReplayableCommand) => ({ ok: false, refusal: "" }))
    // A slot command the board does not run (an extension's): the App's.
    const slotCommands = useSlotCommands()
    const slotCommandsRef = useRef(slotCommands)
    slotCommandsRef.current = slotCommands
    replayBoardCommandRef.current = (command: ReplayableCommand) => {
        if (isGraphMutationBlocked()) return { ok: false, refusal: `${command.title} can't run now.` }
        return replayBoardCommand({
            log: actionLog,
            align: mode => alignMembersRef.current(mode),
            distribute: axis => distributeMembersRef.current(axis),
            tidy: () => tidyMembersRef.current(),
            fitRatio: () => imageFitRatioRef.current(),
            realSize: () => imageRealSizeRef.current(),
            toSubgraph: () => convertSelectionToSubgraphRef.current(),
            selectedImageNodes: () => latestNodesRef.current
                .filter(n => n.type === "image" && selectedNodeIdsRef.current.has(n.id))
                .map(n => ({ id: n.id, activeLayerId: getActiveLayer(n)?.layerId })),
            imageAction: (nodeId, action) => handleImageActionRef.current(nodeId, action),
            layerAction: (nodeId, action) => handleLayerActionRef.current(nodeId, action),
            other: (cmd) => slotCommandsRef.current?.replay(cmd) ?? null,
        }, command)
    }
    sessionReplayRef.current = command => replayBoardCommandRef.current(command)

    // An exported interface primitive for every open primary port of the
    // selection. Separate from Convert, so Cmd+G never adds interface nodes
    // unasked. One setGraph = one undo step.
    const exportOpenPortsOf = (ids: ReadonlySet<string>): SubgraphEditResult => {
        if (isGraphMutationBlocked()) return { ok: false, reason: "blocked" }
        const present = new Set(latestNodesRef.current.map(n => n.id))
        const unknownIds = [...ids].filter(id => !present.has(id))
        if (ids.size === 0) return { ok: false, reason: "nothing", unknownIds }
        const inputGraph: Graph = {
            nodes: latestNodesRef.current,
            connections: latestConnectionsRef.current,
            annotations: getAnnotations(),
        }
        const result = createInterfacesForOpenPorts(inputGraph, ids)
        if (!result) return { ok: false, reason: "nothing", unknownIds }
        for (const w of result.warnings) console.warn(`[exportOpenPorts] ${w}`)
        if (result.createdIds.length === 0) return { ok: false, reason: "nothing", unknownIds }

        setNodes(result.graph.nodes)
        latestNodesRef.current = result.graph.nodes
        setConnections(result.graph.connections)
        latestConnectionsRef.current = result.graph.connections

        emitAction({ type: "setGraph", graph: result.graph, label: "Export Open Ports" })
        return { ok: true, ids: result.createdIds, warnings: result.warnings, unknownIds }
    }
    const exportOpenPortsOfRef = useRef(exportOpenPortsOf)
    exportOpenPortsOfRef.current = exportOpenPortsOf
    const exportOpenPortsRef = useRef(() => {})
    exportOpenPortsRef.current = () => { exportOpenPortsOf(selectedNodeIdsRef.current) }

    // Instance badge -> source navigation.
    const handleNavigateToSource = useCallback((sourceId: string) => {
        const source = latestNodesRef.current.find(n => n.id === sourceId)
        if (!source) return
        const nodeW = source.width ?? NODE_WIDTH
        const nodeH = source.height ?? NODE_HEIGHT
        const centerX = source.x + nodeW / 2
        const centerY = source.y + nodeH / 2
        const { width: cw, height: ch } = containerSize.current
        const scale = viewportScale.value as number
        setView({ x: cw / 2 - centerX * scale, y: ch / 2 - centerY * scale, scale })
        selectNodes([sourceId])
    }, [viewportScale, containerSize, setView, selectNodes, latestNodesRef])

    const updateNodeParamRef = useRef((nodeId: string, key: string, value: unknown) => {
        setNodes(prev => {
            const next = prev.map(n =>
                n.id === nodeId ? { ...n, params: { ...n.params, [key]: value } } : n
            )
            latestNodesRef.current = next
            return next
        })
    })

    // Built once; refs never change identity.
    if (!bridgeRef.current) {
        bridgeRef.current = {
            deleteSelected: () => deleteSelectedRef.current(),
            selectAll: () => selectAllRef.current(),
            copy: () => copyRef.current(),
            cut: () => cutRef.current(),
            paste: () => pasteRef.current(),
            pasteAsText: () => pasteAsTextRef.current(),
            zoomToFit: (options?: SetViewOptions) => zoomToFitRef.current(options),
            frameBounds: (bounds: { minX: number; minY: number; maxX: number; maxY: number }, options?: SetViewOptions) =>
                frameToBoundsRef.current(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, "fit", options),
            openOmniNodes: () => openOmniRef.current("nodes"),
            openLibrary: () => openOmniRef.current("library"),
            hasSelection: () => hasSelectionRef.current(),
            hasMemberSelection: () => memberClipboard()?.hasSelection() ?? false,
            hasDeletableSelection: () => hasDeletableRef.current(),
            cancel: () => cancelRef.current(),
            isStroking: () => isStroking(),
            finishPendingSettle: () => finishPendingSettle(),
            cancelHeldStroke: () => cancelHeldStroke(),
            imageFitRatio: () => imageFitRatioRef.current(),
            imageRealSize: () => imageRealSizeRef.current(),
            alignMembers: (mode: AlignMode) => alignMembersRef.current(mode),
            distributeMembers: (axis: DistributeAxis) => distributeMembersRef.current(axis),
            tidyMembers: () => tidyMembersRef.current(),
            toggleShowHidden: () => toggleShowHiddenRef.current(),
            hideSelected: () => hideSelectedRef.current(),
            unhideSelected: () => unhideSelectedRef.current(),
            toggleMinimalSelected: () => toggleMinimalSelectedRef.current(),
            renameSelected: () => renameSelectedRef.current(),
            convertSelectionToSubgraph: () => convertSelectionToSubgraphRef.current(),
            exportOpenPorts: () => exportOpenPortsRef.current(),
            convertNodesToSubgraph: (nodeIds) => convertNodesToSubgraphRef.current(new Set(nodeIds)),
            exportOpenPortsOf: (nodeIds) => exportOpenPortsOfRef.current(new Set(nodeIds)),
            imageLayerAction: (nodeId, action) => handleLayerActionRef.current(nodeId, action),
            replayBoardCommand: (command) => replayBoardCommandRef.current(command),
            updateNodeParam: (nodeId, key, value) => updateNodeParamRef.current(nodeId, key, value),
            getViewport: () => {
                const vp = getViewport()
                return { x: vp.x, y: vp.y, scale: vp.scale, width: containerSize.current.width, height: containerSize.current.height }
            },
            setViewport: (view) => setView({ x: view.x, y: view.y, scale: view.scale }, { animate: false }),
            getBoardView: (viewport) => getBoardView(viewport),
            getSelectedNodeIds: () => Array.from(selectedNodeIdsRef.current),
            setSelection: (nodeIds) => setSelectionRef.current(nodeIds),
            resetZoom: () => resetZoom(),
            importPackageAtScreenPosition: (pkg, x, y) => importPackageAtScreenPositionRef.current?.(pkg, x, y) ?? false,
            isScreenPosOverCanvas: (x, y) => isScreenPosOverCanvasRef.current(x, y),
            recallActionBarSlot: (i) => recallActionBarSlotRef.current(i),
            assignActionBarSlot: (i) => assignActionBarSlotRef.current(i),
            addToActionBarSlot: (i) => addToActionBarSlotRef.current(i),
            bindCommandSlot: (i) => bindCommandSlotRef.current(i),
            invertLassoSelection: () => invertLassoSelectionRef.current(),
            toggleNodeHistory: () => toggleNodeHistoryRef.current(),
            // "scripted" is the pen device class (mouse synthetic taper and
            // other device policies must not reshape stated pressures) but
            // NOT plain "pen", which would also apply the global calibration.
            beginPaintStroke: (cx, cy, pressure, vpScale, tiltX, tiltY, timestamp, settingsOverride) =>
                paintSurfaceRef.current.beginStroke(cx, cy, pressure, vpScale, tiltX, tiltY, timestamp, "scripted", settingsOverride),
            // usePaintBridgeSurface's continueStroke adapts the modifiers
            // slot; tilt is positional.
            continuePaintStroke: (cx, cy, pressure, tiltX, tiltY) =>
                paintSurfaceRef.current.continueStroke(cx, cy, pressure, tiltX, tiltY),
            endPaintStroke: () => paintSurfaceRef.current.endStroke(),
            beginSurfaceStroke: (spec, x, y, pressure, tiltX, tiltY, timestamp, pointerType) =>
                paintSurfaceRef.current.beginSurfaceStroke(spec, x, y, pressure, tiltX, tiltY, timestamp, pointerType),
            continueSurfaceStroke: (x, y, pressure, tiltX, tiltY, timestamp, injected) =>
                paintSurfaceRef.current.continueSurfaceStroke(x, y, pressure, tiltX, tiltY, timestamp, injected),
            endSurfaceStroke: () => paintSurfaceRef.current.endStroke(),
            getBrushSettings: () => paintSurfaceRef.current.getBrushSettings(),
            subscribeBrushSettings: (listener) => paintSurfaceRef.current.subscribeBrushSettings(listener),
            setAgentPaintInterrupt: (interrupt) => { agentPaintInterruptRef.current = interrupt },
            isViewGestureActive: () => isPanningRef.current,
            beginPaintGroup: () => paintSurfaceRef.current.beginPaintGroup(),
            endPaintGroup: (label) => paintSurfaceRef.current.endPaintGroup(label),
            getPaintTarget: (nodeId) => paintSurfaceRef.current.getPaintTarget(nodeId),
            floodFillPaint: (nodeId, seedX, seedY, color, threshold) =>
                paintSurfaceRef.current.floodFillPaint(nodeId, seedX, seedY, color, threshold),
            selectPaintFrame: (nodeId, frame) => paintSurfaceRef.current.selectPaintFrame(nodeId, frame),
        }
    }

    useEffect(() => {
        onBridgeReady?.(bridgeRef.current)
        return () => onBridgeReady?.(null)
    }, [onBridgeReady])

    return {
        bridgeRef,
        isGraphMutationBlocked,
        handleToggleExport,
        handleRenameNode,
        handleRenameSubgraphPort,
        handleToggleMinimal,
        handleToggleMinimalSingle,
        handleNavigateToSource,
        convertSelectionToSubgraphRef,
        openOmniRef,
        toggleShowHiddenRef,
        hideSelectedRef,
        unhideSelectedRef,
    }
}
