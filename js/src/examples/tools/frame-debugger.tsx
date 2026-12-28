import React, { useState, useRef } from "react"
import { createApp, View, Text, ScrollView, Button } from "magerie-react"
import {
    captureFrame, diffFrames, formatSnapshot, formatDiff,
    startRecording, stopRecording, captureRecordingFrame, formatRecording,
    type FrameSnapshot,
} from "../../frame-debugger"

interface LogEntry {
    text: string
    color: string
}

function getLogColor(msg: string): string {
    if (msg.startsWith("---")) return "#ffd43b"
    if (msg.startsWith("Frame") || msg.startsWith("📸") || msg.startsWith("🔴") || msg.startsWith("⏹")) return "#4a9eff"
    if (msg.startsWith("{") || msg.startsWith("[")) return "#a29bfe"
    return "#b2bec3"
}

function App() {
    const [log, setLog] = useState<LogEntry[]>([{ text: "Ready. Click a button to test.", color: "#b2bec3" }])
    const [count, setCount] = useState(0)
    const [showPanel, setShowPanel] = useState(false)
    const [panelOpacity, setPanelOpacity] = useState(1)
    const lastFrame = useRef<FrameSnapshot | null>(null)
    const recording = useRef(false)

    const addLog = (msg: string) => {
        setLog(prev => [...prev.slice(-30), { text: msg, color: getLogColor(msg) }])
    }

    const capture = () => {
        const frame = captureFrame()
        lastFrame.current = frame
        addLog("--- CAPTURE ---")
        addLog(formatSnapshot(frame, "minimal"))
    }

    const captureStandard = () => {
        const frame = captureFrame()
        lastFrame.current = frame
        addLog("--- CAPTURE (standard) ---")
        addLog(formatSnapshot(frame, "standard"))
    }

    const captureFull = () => {
        const frame = captureFrame()
        lastFrame.current = frame
        addLog("--- CAPTURE (full) ---")
        addLog(formatSnapshot(frame, "full"))
    }

    const captureAndDiff = () => {
        if (!lastFrame.current) {
            addLog("No previous frame. Capture first.")
            return
        }
        const now = captureFrame()
        const diff = diffFrames(lastFrame.current, now)
        lastFrame.current = now
        addLog("--- DIFF ---")
        addLog(formatDiff(diff))
    }

    const rawStats = () => {
        const stats = magerie.getRenderStats()
        addLog("--- RAW RENDER STATS ---")
        addLog(JSON.stringify(stats, null, 2))
    }

    const rawTiming = () => {
        const timing = magerie.getFrameTiming()
        addLog("--- RAW TIMING ---")
        addLog(JSON.stringify(timing))
    }

    const rawTree = () => {
        const tree = magerie.snapshotElementTree({ testIdOnly: true })
        addLog("--- RAW TREE (testIdOnly) ---")
        addLog(JSON.stringify(tree, null, 2))
    }

    const toggleRecording = () => {
        if (!recording.current) {
            startRecording()
            recording.current = true
            addLog("🔴 Recording started. Interact, then stop.")
        } else {
            const rec = stopRecording()
            recording.current = false
            addLog("⏹ Recording stopped.")
            addLog(formatRecording(rec, "minimal"))
        }
    }

    const captureRecFrame = () => {
        if (!recording.current) {
            addLog("Not recording. Start first.")
            return
        }
        captureRecordingFrame()
        addLog("📸 Frame captured in recording.")
    }

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 16 }}>
            <Text style={{ color: "#fff", fontSize: 18, marginBottom: 12 }}>
                Frame Debugger Playground
            </Text>

            {/* Controls row */}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <Button testID="btn-capture" label="Capture (minimal)" variant="outline" color="#4a9eff" onPress={capture} />
                <Button testID="btn-standard" label="Capture (standard)" variant="outline" color="#4a9eff" onPress={captureStandard} />
                <Button testID="btn-full" label="Capture (full)" variant="outline" color="#4a9eff" onPress={captureFull} />
                <Button testID="btn-diff" label="Diff vs Last" variant="outline" color="#ff9f43" onPress={captureAndDiff} />
            </View>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <Button testID="btn-stats" label="Raw Stats" variant="outline" color="#a29bfe" onPress={rawStats} />
                <Button testID="btn-timing" label="Raw Timing" variant="outline" color="#a29bfe" onPress={rawTiming} />
                <Button testID="btn-tree" label="Raw Tree" variant="outline" color="#a29bfe" onPress={rawTree} />
            </View>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                <Button
                    testID="btn-record"
                    label={recording.current ? "Stop Recording" : "Start Recording"}
                    variant="outline"
                    color="#ff6b6b"
                    onPress={toggleRecording}
                />
                <Button testID="btn-rec-frame" label="Capture Rec Frame" variant="outline" color="#ff6b6b" onPress={captureRecFrame} />
            </View>

            {/* Mutable UI to generate diffs */}
            <View style={{ flexDirection: "row", gap: 12, marginBottom: 12, alignItems: "center" }}>
                <Text style={{ color: "#ccc", fontSize: 13 }}>Mutate UI:</Text>
                <Button
                    testID="btn-increment"
                    label={`Count: ${count}`}
                    variant="outline"
                    color="#2ed573"
                    onPress={() => setCount(c => c + 1)}
                />
                <Button
                    testID="btn-toggle"
                    label={showPanel ? "Hide Panel" : "Show Panel"}
                    variant="outline"
                    color="#2ed573"
                    onPress={() => setShowPanel(s => !s)}
                />
                <Button
                    testID="btn-opacity"
                    label={`Opacity: ${panelOpacity.toFixed(1)}`}
                    variant="outline"
                    color="#2ed573"
                    onPress={() => setPanelOpacity(o => o <= 0.2 ? 1 : o - 0.2)}
                />
            </View>

            {showPanel && (
                <View
                    testID="dynamic-panel"
                    style={{
                        backgroundColor: "#2d3436",
                        borderRadius: 8,
                        padding: 12,
                        marginBottom: 12,
                        opacity: panelOpacity,
                    }}
                >
                    <Text testID="panel-text" style={{ color: "#dfe6e9", fontSize: 13 }}>
                        Dynamic panel (opacity: {panelOpacity.toFixed(1)})
                    </Text>
                    <Text testID="counter-display" style={{ color: "#74b9ff", fontSize: 16 }}>
                        Counter: {count}
                    </Text>
                </View>
            )}

            {/* Log output — colored per line via nested Text segments */}
            <View style={{ flex: 1, backgroundColor: "#0d0d1a", borderRadius: 6, padding: 10 }}>
                <ScrollView style={{ flex: 1 }}>
                    <Text
                        selectable
                        testID="log-output"
                        style={{ fontSize: 11 }}
                    >
                        {log.map((entry, i) => (
                            <Text key={i} style={{ color: entry.color }}>
                                {entry.text + "\n"}
                            </Text>
                        ))}
                    </Text>
                </ScrollView>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
