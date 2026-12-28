// Time → Noise Animation Demo
// Demonstrates Time node driving Noise offset for scrolling noise
// Run: ./run.sh time-noise

import React, { useEffect, useMemo, useCallback, useRef } from "react"
import { createApp, View, Text } from "magerie-react"
import { NodeGraph, type Graph, type GraphNode, type NodeGraphAction, createGraphNode, useGraphActions } from "../../node-graph"
import { usePipeline, usePlaybackDisplay, toExecutableNode, toExecutableNodes } from "../../pipeline"
import { KeybindingsProvider } from "../../keybindings"
import { CommandProvider, CommandRegistry } from "../../commands"

const appRegistry = new CommandRegistry<{}>()

function createInitialGraph(): Graph {
    const timeNodeX = createGraphNode({
        type: "time",
        x: 80,
        y: 50,
    })

    const timeNodeY = createGraphNode({
        type: "time",
        x: 80,
        y: 260,
    })

    const noiseNode = createGraphNode({
        type: "noise",
        x: 400,
        y: 120,
    })

    const exportNode = createGraphNode({
        type: "export",
        x: 700,
        y: 140,
    })

    return {
        nodes: [timeNodeX, timeNodeY, noiseNode, exportNode],
        connections: [
            {
                id: "conn-tx-noise",
                fromNodeId: timeNodeX.id,
                fromPortId: `${timeNodeX.id}-out-value`,
                toNodeId: noiseNode.id,
                toPortId: `${noiseNode.id}-in-param-offsetX`,
            },
            {
                id: "conn-ty-noise",
                fromNodeId: timeNodeY.id,
                fromPortId: `${timeNodeY.id}-out-value`,
                toNodeId: noiseNode.id,
                toPortId: `${noiseNode.id}-in-param-offsetY`,
            },
            {
                id: "conn-noise-out",
                fromNodeId: noiseNode.id,
                fromPortId: `${noiseNode.id}-out-image`,
                toNodeId: exportNode.id,
                toPortId: `${exportNode.id}-in-image`,
            },
        ],
    }
}

function PlayButton({ isPlaying, onPress }: { isPlaying: boolean; onPress: () => void }) {
    return (
        <View
            testID="play-button"
            onPress={onPress}
            style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                backgroundColor: isPlaying ? "#e94560" : "#4aff7f",
                borderRadius: 6,
            }}
        >
            <Text style={{ color: isPlaying ? "#ffffff" : "#1a1a2e", fontSize: 13, fontWeight: 600 }}>
                {isPlaying ? "Pause" : "Play"}
            </Text>
        </View>
    )
}

function TimeNoiseInner() {
    const initialGraph = useMemo(() => createInitialGraph(), [])
    const { graph, handleAction: historyHandleAction, actionLog } = useGraphActions(initialGraph)

    const {
        setGraph: setPipelineGraph,
        updateNodeParams,
        addNode: pipelineAddNode,
        removeNode: pipelineRemoveNode,
        addConnection: pipelineAddConnection,
        removeConnection: pipelineRemoveConnection,
        execute,
        subscribePlayback,
        playbackStore,
        isPlaying,
        play,
        pause,
    } = usePipeline({
        autoExecute: true,
        debounceMs: 50,
    })

    const { currentTime } = usePlaybackDisplay(subscribePlayback)

    const initialized = useRef(false)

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

    useEffect(() => {
        if (!initialized.current) {
            initialized.current = true
            setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
            execute(true)
        }
    }, [initialGraph, setPipelineGraph, execute])

    const togglePlay = useCallback(() => {
        if (isPlaying) {
            pause()
        } else {
            play()
        }
    }, [isPlaying, play, pause])

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            {/* Toolbar */}
            <View style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 12,
                paddingVertical: 8,
                backgroundColor: "#16213e",
                gap: 12,
            }}>
                <PlayButton isPlaying={isPlaying} onPress={togglePlay} />
                <Text style={{ color: "#8888aa", fontSize: 12 }}>
                    {`t = ${currentTime.toFixed(2)}s`}
                </Text>
                <Text style={{ color: "#666680", fontSize: 11 }}>
                    Time X → Noise Offset X, Time Y → Noise Offset Y
                </Text>
            </View>

            {/* Node Graph */}
            <View style={{ flex: 1 }}>
                <NodeGraph
                    initialGraph={graph}
                    onAction={handleAction}
                    playbackStore={playbackStore}
                    actionLog={actionLog}
                />
            </View>
        </View>
    )
}

function TimeNoiseExample() {
    return (
        <CommandProvider getContext={() => ({})} registry={appRegistry}>
            <KeybindingsProvider>
                <TimeNoiseInner />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

createApp(<TimeNoiseExample />, { nativeTitlebar: true })
