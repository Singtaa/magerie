// Pipeline Demo - Interactive example of the Processing Pipeline
// Run with: ./run.sh pipeline-demo

import React, { useState, useCallback, useEffect, useRef } from "react"
import { createApp, View, Text, Pressable } from "magerie-react"
import { usePipeline } from "../../pipeline"
import type { ExecutableNode } from "../../pipeline"
import type { ConnectionData as Connection } from "../../node-graph"

// Demo nodes - a simple chain: Noise -> Blur -> Export
const demoNodes: ExecutableNode[] = [
    {
        id: "noise1",
        type: "noise",
        label: "Noise",
        params: { noiseType: "perlin", scale: 1.0, seed: 42, octaves: 4 },
        inputs: [],
        outputs: [{ id: "out", type: "image", name: "Output" }],
        x: 100,
        y: 100,
    },
    {
        id: "blur1",
        type: "blur",
        label: "Blur",
        params: { radius: 5 },
        inputs: [{ id: "in", type: "image", name: "Input" }],
        outputs: [{ id: "out", type: "image", name: "Output" }],
        x: 300,
        y: 100,
    },
    {
        id: "export1",
        type: "export",
        label: "Export",
        params: { format: "png", quality: 100 },
        inputs: [{ id: "in", type: "image", name: "Input" }],
        outputs: [], // Export node has no outputs
        x: 500,
        y: 100,
    },
]

const demoConnections: Connection[] = [
    {
        id: "conn1",
        fromNodeId: "noise1",
        fromPortId: "out",
        toNodeId: "blur1",
        toPortId: "in",
    },
    {
        id: "conn2",
        fromNodeId: "blur1",
        fromPortId: "out",
        toNodeId: "export1",
        toPortId: "in",
    },
]

function Button({
    label,
    onPress,
    disabled = false,
}: {
    label: string
    onPress: () => void
    disabled?: boolean
}) {
    return (
        <Pressable
            onPress={onPress}
            disabled={disabled}
            style={{
                backgroundColor: disabled ? "#555" : "#4a9eff",
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 4,
                marginRight: 8,
            }}
        >
            <Text style={{ color: disabled ? "#999" : "#fff", fontSize: 13 }}>
                {label}
            </Text>
        </Pressable>
    )
}

function PipelineDemo() {
    const [log, setLog] = useState<string[]>(["Pipeline demo ready."])
    const [blurRadius, setBlurRadius] = useState(5)
    const [clickCount, setClickCount] = useState(0)
    const initialized = useRef(false)

    const addLog = useCallback((msg: string) => {
        setLog((prev) => [...prev.slice(-19), msg])
    }, [])

    const {
        engine,
        state,
        setGraph,
        execute,
        getNodeOutput,
        updateNodeParams,
        cacheStats,
        lastError,
        lastResult,
    } = usePipeline({
        autoExecute: false,
        debounceMs: 100,
    })

    // Initialize graph once
    useEffect(() => {
        if (!initialized.current) {
            initialized.current = true
            setGraph(demoNodes, demoConnections)
            addLog("Graph initialized: Noise -> Blur -> Export")
        }
    }, [setGraph, addLog])

    // Log errors
    useEffect(() => {
        if (lastError) {
            addLog(`Error: ${lastError.message}`)
        }
    }, [lastError, addLog])

    // Log completed nodes
    useEffect(() => {
        if (lastResult) {
            const cached = lastResult.fromCache ? " (cached)" : ""
            addLog(`Completed: ${lastResult.nodeId} in ${lastResult.duration}ms${cached}`)
        }
    }, [lastResult, addLog])

    const handleExecute = useCallback(() => {
        addLog("Running pipeline...")
        console.log("handleExecute called")
        execute().then(() => {
            console.log("execute() completed")
            addLog("Pipeline finished")
        }).catch((err) => {
            console.log("execute() error:", err)
            addLog(`Pipeline error: ${err}`)
        })
    }, [execute, addLog])

    const handleIncrementBlur = useCallback(() => {
        const newRadius = blurRadius + 2
        setBlurRadius(newRadius)
        updateNodeParams("blur1", { radius: newRadius })
        addLog(`Blur radius -> ${newRadius} (node marked dirty)`)
    }, [blurRadius, updateNodeParams, addLog])

    const handleDecrementBlur = useCallback(() => {
        const newRadius = Math.max(1, blurRadius - 2)
        setBlurRadius(newRadius)
        updateNodeParams("blur1", { radius: newRadius })
        addLog(`Blur radius -> ${newRadius} (node marked dirty)`)
    }, [blurRadius, updateNodeParams, addLog])

    const handleShowState = useCallback(() => {
        addLog(`Status: ${state.status}`)
        const nodeIds = Array.from(state.nodeStates.keys())
        addLog(`Nodes: ${nodeIds.join(", ")}`)
        for (const [nodeId, nodeState] of state.nodeStates) {
            addLog(`  ${nodeId}: ${nodeState}`)
        }
    }, [state, addLog])

    const handleShowCache = useCallback(() => {
        addLog(`Cache: ${cacheStats.entries} entries, ${cacheStats.hits} hits, ${cacheStats.misses} misses`)
        addLog(`Cache size: ${cacheStats.size} / ${cacheStats.maxSize} bytes`)
    }, [cacheStats, addLog])

    const handleShowOutput = useCallback(() => {
        const output = getNodeOutput("export1", "in")
        if (output) {
            addLog(`Export node received: type=${output.type}`)
            if (output.type === "image") {
                addLog(`  Image: ${output.handle.width}x${output.handle.height}`)
            }
        } else {
            addLog("Export node has no cached result yet")
        }
    }, [getNodeOutput, addLog])

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <Text style={{ color: "#fff", fontSize: 18, marginBottom: 16 }}>
                Processing Pipeline Demo
            </Text>

            {/* Node graph visualization */}
            <View
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    marginBottom: 20,
                    padding: 16,
                    backgroundColor: "#252540",
                    borderRadius: 8,
                }}
            >
                <NodeBox
                    label="Noise"
                    state={state.nodeStates.get("noise1") ?? "clean"}
                />
                <Arrow />
                <NodeBox
                    label={`Blur (r=${blurRadius})`}
                    state={state.nodeStates.get("blur1") ?? "clean"}
                />
                <Arrow />
                <NodeBox
                    label="Export"
                    state={state.nodeStates.get("export1") ?? "clean"}
                />
            </View>

            {/* Controls */}
            <View style={{ flexDirection: "row", marginBottom: 16, flexWrap: "wrap" }}>
                <Button
                    label="Execute"
                    onPress={handleExecute}
                    disabled={state.status === "executing"}
                />
                <Button label="Blur -" onPress={handleDecrementBlur} />
                <Button label="Blur +" onPress={handleIncrementBlur} />
                <Button label="State" onPress={handleShowState} />
                <Button label="Cache" onPress={handleShowCache} />
                <Button label="Output" onPress={handleShowOutput} />
                <Button
                    label={`Test (${clickCount})`}
                    onPress={() => {
                        console.log("Test button clicked")
                        setClickCount((c) => c + 1)
                        addLog(`Test click #${clickCount + 1}`)
                    }}
                />
            </View>

            {/* Log */}
            <View
                style={{
                    flex: 1,
                    backgroundColor: "#1a1a3a",
                    borderRadius: 8,
                    padding: 12,
                }}
            >
                <Text style={{ color: "#ffff00", fontSize: 13, marginBottom: 8 }}>
                    LOG ({log.length} entries)
                </Text>
                {log.map((line, i) => (
                    <Text
                        key={i}
                        style={{ color: "#ffffff", fontSize: 13, marginBottom: 4 }}
                    >
                        {line}
                    </Text>
                ))}
            </View>
        </View>
    )
}

function NodeBox({ label, state }: { label: string; state: string }) {
    const bgColor =
        state === "dirty"
            ? "#665500"
            : state === "executing"
              ? "#0066aa"
              : state === "error"
                ? "#aa3333"
                : "#333355"

    return (
        <View
            style={{
                width: 100,
                height: 60,
                backgroundColor: bgColor,
                borderRadius: 6,
                justifyContent: "center",
                alignItems: "center",
                borderWidth: 1,
                borderColor: "#555",
            }}
        >
            <Text style={{ color: "#fff", fontSize: 12 }}>{label}</Text>
            <Text style={{ color: "#999", fontSize: 10 }}>{state}</Text>
        </View>
    )
}

function Arrow() {
    return (
        <View style={{ paddingHorizontal: 8 }}>
            <Text style={{ color: "#666", fontSize: 16 }}>→</Text>
        </View>
    )
}

createApp(<PipelineDemo />, { nativeTitlebar: true })
