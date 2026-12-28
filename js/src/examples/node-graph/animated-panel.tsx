// Animated panel demo (#422 P3)
// A JavaScript node drives a motion-graphics panel with magerie.anim - an
// opacity envelope (fade in / hold / fade out), a seeded shake twitch, and a
// typewriter title reveal - feeding a Renderer2D node and then an Image to Video node.
// Click Play to watch it animate; the Image to Video node shows a "Script: 3s" chip
// (the //@duration the script declared) that its Duration can adopt in one tap,
// and Render bakes the 3-second clip.
//
// Run: ./run.sh animated-panel

import React, { useEffect, useMemo, useCallback, useRef } from "react"
import { createApp, View, Text, Pressable } from "magerie-react"
import { NodeGraph, type Graph, type NodeGraphAction, createGraphNode, useGraphActions, syncCodeSourceNode } from "../../node-graph"
import { usePipeline, usePlaybackDisplay, toExecutableNode, toExecutableNodes } from "../../pipeline"
import { getCodeSource } from "../../nodes"
import { KeybindingsProvider } from "../../keybindings"
import { CommandProvider, CommandRegistry } from "../../commands"
import { registerUiIcons } from "../../components/Icon/bundles/ui-icons"

registerUiIcons()

const appRegistry = new CommandRegistry<{}>()

const DEMO_CODE = `//@output renderer2d out 320x180
//@duration 3
const title = "MAGERIE"
out.draw((ctx, time) => {
    // Opacity fades in over 0.5s, holds, fades back out ending at 3s.
    const op = magerie.anim.envelope(time, { fadeIn: 0.5, fadeOut: 0.6, duration: 3 })
    // Deterministic twitch (seeded, so the bake reproduces Play exactly).
    const s = magerie.anim.shake(time, { freq: 9, amp: 2.5, seed: 3 })

    ctx.fillStyle = \`rgba(30, 34, 54, \${0.85 * op})\`
    ctx.beginPath()
    ctx.roundRect(24 + s.x, 24 + s.y, 272, 132, 16)
    ctx.fill()

    // Title typed out after a short delay.
    const shown = magerie.anim.typewriter(title, time, { cps: 6, delay: 0.6 })
    if (shown.length > 0) {
        ctx.fillStyle = \`rgba(233, 69, 96, \${op})\`
        ctx.font = "40px sans-serif"
        ctx.fillText(shown, 44 + s.x, 104 + s.y)
    }
})
`

function createInitialGraph(): Graph {
    const jsNode = createGraphNode({
        type: "javascript",
        x: 40,
        y: 80,
        params: { code: DEMO_CODE, outputManifest: [{ name: "out", type: "renderer2d" }] },
    })
    const renderer = createGraphNode({ type: "renderer2d", x: 420, y: 80 })
    // Duration deliberately starts at 5s so the "Script: 3s" chip is visible.
    const videoRender = createGraphNode({ type: "videoRender", x: 720, y: 80, params: { durationSec: 5 } })

    return {
        nodes: [jsNode, renderer, videoRender],
        connections: [
            {
                id: "conn-js-renderer",
                fromNodeId: jsNode.id,
                fromPortId: `${jsNode.id}-out-out`,
                toNodeId: renderer.id,
                toPortId: `${renderer.id}-in-renderer2d`,
            },
            {
                id: "conn-renderer-video",
                fromNodeId: renderer.id,
                fromPortId: `${renderer.id}-out-image`,
                toNodeId: videoRender.id,
                toPortId: `${videoRender.id}-in-image`,
            },
        ],
    }
}

function PlayButton({ isPlaying, onPress }: { isPlaying: boolean; onPress: () => void }) {
    return (
        <Pressable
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
        </Pressable>
    )
}

function AnimatedPanelDemoInner() {
    const initialGraph = useMemo(() => createInitialGraph(), [])
    const { graph, handleAction: historyHandleAction } = useGraphActions(initialGraph)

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
    } = usePipeline({ autoExecute: true, debounceMs: 50 })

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
            case "nodeButtonPress":
                if (getCodeSource(action.nodeType) && action.buttonKey === "syncManifest") {
                    const result = syncCodeSourceNode(graph.nodes, graph.connections, action.nodeId)
                    if (!result.changed) break
                    historyHandleAction({
                        type: "setGraph",
                        graph: { nodes: result.nodes, connections: result.connections },
                        label: "Sync code directives",
                        nonUndoable: true,
                    })
                    setPipelineGraph(toExecutableNodes(result.nodes), result.connections)
                    execute()
                }
                break
        }
    }, [historyHandleAction, updateNodeParams, pipelineAddNode, pipelineRemoveNode, pipelineAddConnection, pipelineRemoveConnection, execute, graph.nodes, graph.connections, setPipelineGraph])

    useEffect(() => {
        if (!initialized.current) {
            initialized.current = true
            setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
            execute(true)
        }
    }, [initialGraph, setPipelineGraph, execute])

    const togglePlay = useCallback(() => {
        if (isPlaying) pause()
        else play()
    }, [isPlaying, play, pause])

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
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
                    {"magerie.anim -> Renderer2D -> Image to Video"}
                </Text>
            </View>
            <View style={{ flex: 1 }}>
                <NodeGraph
                    initialGraph={graph}
                    onAction={handleAction}
                    playbackStore={playbackStore}
                />
            </View>
        </View>
    )
}

function AnimatedPanelDemo() {
    return (
        <CommandProvider getContext={() => ({})} registry={appRegistry}>
            <KeybindingsProvider>
                <AnimatedPanelDemoInner />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

createApp(<AnimatedPanelDemo />, { nativeTitlebar: true })
