// Node Bevel / Inset Box-Shadow Test
// Tests the new inset box-shadow support for creating top glow / bevel effects on nodes.

import React from "react"
import { createApp, View, Text } from "magerie-react"

function Label({ text }: { text: string }) {
    return <Text style={{ color: "#999", fontSize: 11, fontWeight: "semibold", marginBottom: 4 }}>{text}</Text>
}

function NodeBevelTest() {
    const nodeBg = "#3c3c3c"
    const borderColor = "#1a1a1a"
    const nodeWidth = 220
    const nodeRadius = 8

    return (
        <View style={{ flex: 1, backgroundColor: "#292929", padding: 40, gap: 24 }}>
            <Text style={{ color: "#fff", fontSize: 20, fontWeight: "bold" }}>
                Inset Box-Shadow
            </Text>
            <Text style={{ color: "#999", fontSize: 12 }}>
                Testing inset box-shadow for node bevel / top glow effect.
            </Text>

            <View style={{ flexDirection: "row", gap: 24, flexWrap: "wrap" }}>

                {/* A: Baseline */}
                <View style={{ gap: 4 }}>
                    <Label text="A: Baseline (no shadow)" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

                {/* B: Inset top glow — the target effect */}
                <View style={{ gap: 4 }}>
                    <Label text="B: inset 0 1px 0 white 0.15" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                        boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.15)",
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

                {/* C: Brighter for visibility */}
                <View style={{ gap: 4 }}>
                    <Label text="C: inset 0 1px 0 white 0.3" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                        boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.3)",
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

                {/* D: Red debug */}
                <View style={{ gap: 4 }}>
                    <Label text="D: inset 0 1px 0 red (debug)" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                        boxShadow: "inset 0 1px 0 #ff0000",
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

                {/* E: With blur */}
                <View style={{ gap: 4 }}>
                    <Label text="E: inset 0 1px 2px white 0.2" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                        boxShadow: "inset 0 1px 2 rgba(255, 255, 255, 0.2)",
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

                {/* F: Outer shadow for comparison */}
                <View style={{ gap: 4 }}>
                    <Label text="F: Outer shadow (existing)" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                        boxShadow: "0 4px 8px rgba(0, 0, 0, 0.5)",
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

                {/* G: Object format */}
                <View style={{ gap: 4 }}>
                    <Label text="G: Object format { inset: true }" />
                    <View style={{
                        width: nodeWidth,
                        backgroundColor: nodeBg,
                        borderRadius: nodeRadius,
                        borderWidth: 1,
                        borderColor,
                        boxShadow: { offsetX: 0, offsetY: 1, blurRadius: 0, color: "rgba(255,255,255,0.25)", inset: true },
                    }}>
                        <View style={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontSize: 14, fontWeight: "semibold" }}>Node Title</Text>
                        </View>
                        <View style={{ height: 60, backgroundColor: "#333" }} />
                    </View>
                </View>

            </View>
        </View>
    )
}

createApp(<NodeBevelTest />, { nativeTitlebar: true })
