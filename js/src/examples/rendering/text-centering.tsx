// Text Vertical Centering Verification
// Run: ./run.sh text-centering
// The red hairline marks the exact center of each container.
// Text should sit symmetrically around it.

import React from "react"
import { createApp, View, Text } from "magerie-react"

function CenterLine({ height }: { height: number }) {
    return (
        <View style={{
            position: "absolute",
            top: height / 2,
            left: 0,
            right: 0,
            height: 1,
            backgroundColor: "#ff000066",
        }} />
    )
}

function TestBox({ height, fontSize, label, mode }: {
    height: number
    fontSize: number
    label: string
    mode: "justify" | "row" | "both"
}) {
    const isRow = mode === "row" || mode === "both"
    return (
        <View style={{
            height,
            width: 220,
            backgroundColor: "#2a2a4e",
            flexDirection: isRow ? "row" : "column",
            justifyContent: isRow ? undefined : "center",
            alignItems: "center",
            borderWidth: 1,
            borderColor: "#444",
        }}>
            <CenterLine height={height} />
            <Text style={{ color: "#fff", fontSize }}>{label}</Text>
        </View>
    )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 8 }}>
            <Text style={{ color: "#aaa", fontSize: 13, fontWeight: 600 }}>{title}</Text>
            <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>{children}</View>
        </View>
    )
}

function App() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 32, gap: 20 }}>
            <Text style={{ color: "#fff", fontSize: 18, fontWeight: "bold" }}>
                Text Vertical Centering
            </Text>
            <Text style={{ color: "#888", fontSize: 11 }}>
                Red hairline = exact center. Text should be symmetric around it. Cmd+Shift+D for debug frames.
            </Text>

            <Section title="Fixed containers (h=40), various font sizes">
                {[10, 11, 12, 13, 14, 16, 20].map(fs => (
                    <TestBox key={fs} height={40} fontSize={fs} label={`${fs}pt`} mode="justify" />
                ))}
            </Section>

            <Section title="Fixed containers (h=32), row alignItems center">
                {[10, 11, 12, 13, 14, 16].map(fs => (
                    <TestBox key={fs} height={32} fontSize={fs} label={`${fs}pt`} mode="row" />
                ))}
            </Section>

            <Section title="Different container heights, fontSize=13">
                {[24, 28, 32, 40, 50, 60].map(h => (
                    <TestBox key={h} height={h} fontSize={13} label={`h=${h}`} mode="justify" />
                ))}
            </Section>

            <Section title="Typical UI controls (buttons, labels)">
                <View style={{ height: 28, paddingHorizontal: 12, backgroundColor: "#3a5cd7", borderRadius: 6, justifyContent: "center", alignItems: "center" }}>
                    <CenterLine height={28} />
                    <Text style={{ color: "#fff", fontSize: 12, fontWeight: 600 }}>Button 28px</Text>
                </View>
                <View style={{ height: 32, paddingHorizontal: 14, backgroundColor: "#3a5cd7", borderRadius: 6, justifyContent: "center", alignItems: "center" }}>
                    <CenterLine height={32} />
                    <Text style={{ color: "#fff", fontSize: 13, fontWeight: 600 }}>Button 32px</Text>
                </View>
                <View style={{ height: 36, paddingHorizontal: 16, backgroundColor: "#3a5cd7", borderRadius: 6, justifyContent: "center", alignItems: "center" }}>
                    <CenterLine height={36} />
                    <Text style={{ color: "#fff", fontSize: 14, fontWeight: 600 }}>Button 36px</Text>
                </View>
            </Section>

            <Section title="Descenders and mixed case">
                {["Typography", "Hello gyjpq", "UPPERCASE", "lowercase", "100.0%", "AaBbCc"].map(text => (
                    <View key={text} style={{
                        height: 40, width: 180, backgroundColor: "#2a2a4e",
                        justifyContent: "center", alignItems: "center",
                        borderWidth: 1, borderColor: "#444",
                    }}>
                        <CenterLine height={40} />
                        <Text style={{ color: "#fff", fontSize: 13 }}>{text}</Text>
                    </View>
                ))}
            </Section>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
