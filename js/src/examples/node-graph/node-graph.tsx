// Node Graph Example - Demonstrates draggable nodes with connections

import React, { useCallback, useMemo, useRef, useEffect } from "react"
import { createApp, View, Text, Pressable } from "magerie-react"
import { useColors } from "../../theme"
import {
    NodeGraph,
    createGraphNode,
    useGraphActions,
    useUndoState,
    type Graph,
    type GraphNode,
    type NodeGraphAction,
} from "../../node-graph"
import { usePipeline, usePlaybackDisplay, toExecutableNode, toExecutableNodes } from "../../pipeline"
import { CommandProvider, CommandRegistry } from "../../commands"
import { KeybindingsProvider, useShortcut } from "../../keybindings"
import { registerUiIcons } from "../../components"

registerUiIcons()

const exampleRegistry = new CommandRegistry<{}>()

// Create demo graph
function createInitialGraph(): Graph {
    const noiseNode = createGraphNode({
        type: "noise",
        x: 50,
        y: 100,
        id: "source",
    })

    const blurNode = createGraphNode({
        type: "blur",
        x: 280,
        y: 80,
        id: "filter",
    })

    const exportNode = createGraphNode({
        type: "export",
        x: 510,
        y: 120,
        id: "export",
    })

    const imageNode = createGraphNode({
        type: "image",
        x: 50,
        y: 300,
        id: "image",
    })

    return {
        nodes: [noiseNode, blurNode, exportNode, imageNode],
        connections: [
            {
                id: "conn1",
                fromNodeId: "source",
                fromPortId: "source-out-image",
                toNodeId: "filter",
                toPortId: "filter-in-image",
            },
            {
                id: "conn2",
                fromNodeId: "filter",
                fromPortId: "filter-out-image",
                toNodeId: "export",
                toPortId: "export-in-image",
            },
        ],
    }
}

function NodeGraphInner() {
    const colors = useColors()
    const initialGraph = useMemo(() => createInitialGraph(), [])

    // Use the action-based hook for undo/redo
    const {
        graph,
        handleAction: historyHandleAction,
        undo,
        redo,
        actionLog,
    } = useGraphActions(initialGraph)
    const { canUndo, canRedo } = useUndoState(actionLog)

    // Setup pipeline
    const {
        setGraph: setPipelineGraph,
        updateNodeParams,
        addNode: pipelineAddNode,
        removeNode: pipelineRemoveNode,
        addConnection: pipelineAddConnection,
        removeConnection: pipelineRemoveConnection,
        execute,
        isPlaying,
        play,
        pause,
        resetTime,
        setManualTime,
        subscribePlayback,
        playbackStore,
    } = usePipeline({
        autoExecute: true,
        debounceMs: 50,
    })

    const { nodeOutputTextures, drivenParamValues, currentTime } = usePlaybackDisplay(subscribePlayback)

    const initialized = useRef(false)

    // Handle actions from NodeGraph — record in history AND sync to pipeline
    const handleAction = useCallback((action: NodeGraphAction) => {
        historyHandleAction(action)

        switch (action.type) {
            case "paramChange":
                updateNodeParams(action.nodeId, { [action.paramKey]: action.value })
                break
            case "addNode":
                pipelineAddNode(toExecutableNode(action.node))
                break
            case "removeNodes":
                for (const id of action.nodeIds) pipelineRemoveNode(id)
                execute()
                break
            case "addConnection":
                pipelineAddConnection(action.connection)
                execute()
                break
            case "removeConnections":
                for (const id of action.connectionIds) pipelineRemoveConnection(id)
                execute()
                break
            case "replaceConnection":
                pipelineRemoveConnection(action.removeConnectionId)
                pipelineAddConnection(action.connection)
                execute()
                break
            case "addNodeWithConnection":
                pipelineAddNode(toExecutableNode(action.node))
                pipelineAddConnection(action.connection)
                execute()
                break
        }
    }, [historyHandleAction, updateNodeParams, pipelineAddNode, pipelineRemoveNode, pipelineAddConnection, pipelineRemoveConnection, execute])

    // Initial pipeline setup — setGraph triggers autoExecute via debounce,
    // so no need to call execute(true) which would block startup
    useEffect(() => {
        if (!initialized.current) {
            initialized.current = true
            const executableNodes = toExecutableNodes(initialGraph.nodes)
            setPipelineGraph(executableNodes, initialGraph.connections)
        }
    }, [initialGraph, setPipelineGraph])

    useShortcut("Cmd+Z", useCallback(() => {
        if (canUndo) undo()
    }, [canUndo, undo]), { scope: "app" })

    useShortcut("Cmd+Shift+Z", useCallback(() => {
        if (canRedo) redo()
    }, [canRedo, redo]), { scope: "app" })

    return (
        <View style={{ flex: 1 }}>
            {/* Status bar */}
            <View
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: 8,
                    backgroundColor: colors.background,
                }}
            >
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                    Node Graph
                </Text>
                <View style={{ flexDirection: "row", gap: 8 }}>
                    <Pressable
                        onPress={canUndo ? undo : undefined}
                        disabled={!canUndo}
                        style={({ hovered }) => ({
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            backgroundColor: hovered && canUndo ? colors.backgroundTertiary : colors.backgroundSecondary,
                            borderRadius: 4,
                            opacity: canUndo ? 1 : 0.4,
                        })}
                    >
                        <Text style={{ color: colors.text, fontSize: 11 }}>
                            Undo
                        </Text>
                    </Pressable>
                    <Pressable
                        onPress={canRedo ? redo : undefined}
                        disabled={!canRedo}
                        style={({ hovered }) => ({
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            backgroundColor: hovered && canRedo ? colors.backgroundTertiary : colors.backgroundSecondary,
                            borderRadius: 4,
                            opacity: canRedo ? 1 : 0.4,
                        })}
                    >
                        <Text style={{ color: colors.text, fontSize: 11 }}>
                            Redo
                        </Text>
                    </Pressable>
                </View>
            </View>

            {/* Graph */}
            <NodeGraph
                initialGraph={graph}
                onAction={handleAction}
                playbackStore={playbackStore}
                actionLog={actionLog}
            />
        </View>
    )
}

function NodeGraphExample() {
    return (
        <CommandProvider getContext={() => ({})} registry={exampleRegistry}>
            <KeybindingsProvider>
                <NodeGraphInner />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

createApp(<NodeGraphExample />, { nativeTitlebar: true })
