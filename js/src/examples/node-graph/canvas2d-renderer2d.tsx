// Canvas2D mode demo — Text node (set to JavaScript) feeding a Renderer2D.
// Shows the JS execution path through the Canvas2D ctx wrapper. Click Play
// to animate; edit the Text node's code to retarget the live preview.
//
// Run: ./run.sh canvas2d-renderer2d

import React, { useEffect, useMemo, useCallback, useRef } from "react"
import { createApp, View, Text } from "magerie-react"
import { NodeGraph, type Graph, type GraphNode, type NodeGraphAction, createGraphNode, useGraphActions } from "../../node-graph"
import { usePipeline, usePlaybackDisplay, toExecutableNode, toExecutableNodes } from "../../pipeline"
import { KeybindingsProvider } from "../../keybindings"
import { CommandProvider, CommandRegistry } from "../../commands"
import { registerUiIcons } from "../../components/Icon/bundles/ui-icons"

registerUiIcons()

const appRegistry = new CommandRegistry<{}>()

// Canvas2D snippet exercising the full Phase 1 surface:
//   - background fillRect
//   - rotated fillRect (uses blitTextureAffine + 4× SSAA)
//   - circular ctx.fill() via the path-rasterisation pipeline
//   - circular ctx.stroke() (outline polygon → mask → composite)
//   - ctx.clip() with state-stack save/restore — clipped ring of squares
const DEFAULT_JS = `\
ctx.fillStyle = "rgb(20, 25, 40)"
ctx.fillRect(0, 0, width, height)

const cx = width / 2
const cy = height / 2

// Rotating square (rotated rect via blitTextureAffine).
ctx.save()
ctx.translate(cx, cy)
ctx.rotate(time * 0.5)
ctx.fillStyle = "rgba(255, 80, 100, 0.85)"
ctx.fillRect(-60, -60, 120, 120)
ctx.restore()

// Pulsing circle (path fill with a radial gradient).
const radial = ctx.createRadialGradient(cx, cy, 0, cx, cy, 80)
radial.addColorStop(0, "rgba(80, 220, 255, 0.95)")
radial.addColorStop(1, "rgba(20, 60, 120, 0)")
ctx.fillStyle = radial
ctx.beginPath()
const radius = 40 + 15 * Math.sin(time * 1.5)
ctx.arc(cx, cy, radius, 0, Math.PI * 2)
ctx.fill()

// Stroked sine-wave (path stroke - outline polygon via miter joins).
ctx.strokeStyle = "rgba(180, 255, 180, 0.9)"
ctx.lineWidth = 3
ctx.beginPath()
for (let x = 20; x <= width - 20; x += 3) {
    const wy = cy + 80 * Math.sin((x - cx) * 0.04 + time * 2)
    if (x === 20) ctx.moveTo(x, wy)
    else ctx.lineTo(x, wy)
}
ctx.stroke()

// Clip-bounded ring of squares. Clip radius is below the orbital radius
// so each square gets visibly cropped on its outer edge - without that
// the clip just barely trims corners and the effect is hard to spot.
ctx.save()
ctx.beginPath()
ctx.arc(cx, cy, 95, 0, Math.PI * 2)
ctx.clip()
for (let i = 0; i < 12; i++) {
    const a = time * 0.4 + i * (Math.PI * 2 / 12)
    const px = cx + 100 * Math.cos(a)
    const py = cy + 100 * Math.sin(a)
    ctx.fillStyle = "rgba(255, 220, 100, 0.9)"
    ctx.fillRect(px - 8, py - 8, 16, 16)
}
ctx.restore()

// Outer border with a horizontal linear gradient stroke.
const linear = ctx.createLinearGradient(0, 0, width, 0)
linear.addColorStop(0, "rgba(255, 200, 100, 1)")
linear.addColorStop(1, "rgba(100, 200, 255, 1)")
ctx.strokeStyle = linear
ctx.lineWidth = 3
ctx.strokeRect(20, 20, width - 40, height - 40)
`

function createInitialGraph(): Graph {
    const codeNode = createGraphNode({
        type: "javascript",
        x: 60,
        y: 80,
        params: { code: DEFAULT_JS },
    })
    const renderer = createGraphNode({
        type: "renderer2d",
        x: 460,
        y: 80,
    })
    return {
        nodes: [codeNode, renderer],
        connections: [
            {
                id: "conn-code-renderer",
                fromNodeId: codeNode.id,
                fromPortId: `${codeNode.id}-out-renderer2d`,
                toNodeId: renderer.id,
                toPortId: `${renderer.id}-in-renderer2d`,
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

function StopButton({ onPress }: { onPress: () => void }) {
    return (
        <View
            testID="stop-button"
            onPress={onPress}
            style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                backgroundColor: "#3a3a5c",
                borderRadius: 6,
            }}
        >
            <Text style={{ color: "#e0e0e8", fontSize: 13, fontWeight: 600 }}>Stop</Text>
        </View>
    )
}

function Canvas2DDemoInner() {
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
        resetTime,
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
        }
    }, [historyHandleAction, updateNodeParams, pipelineAddNode, pipelineRemoveNode, pipelineAddConnection, pipelineRemoveConnection, execute])

    useEffect(() => {
        if (!initialized.current) {
            initialized.current = true
            setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
            execute(true)
        }
    }, [initialGraph, setPipelineGraph, execute])

    const handleStop = useCallback(() => {
        pause()
        resetTime()
        // Re-execute so the canvas redraws at t=0 immediately rather than
        // waiting for the next playback tick (which won't fire while paused).
        execute()
    }, [pause, resetTime, execute])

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
                <StopButton onPress={handleStop} />
                <Text style={{ color: "#8888aa", fontSize: 12 }}>
                    {`t = ${currentTime.toFixed(2)}s`}
                </Text>
                <Text style={{ color: "#666680", fontSize: 11 }}>
                    Text (JavaScript) → Renderer2D - Canvas2D ctx wrapper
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

function Canvas2DDemo() {
    return (
        <CommandProvider getContext={() => ({})} registry={appRegistry}>
            <KeybindingsProvider>
                <Canvas2DDemoInner />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

createApp(<Canvas2DDemo />, { nativeTitlebar: true })
