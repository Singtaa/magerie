// Border Styles Demo
// Demonstrates: solid, dashed, and dotted borders + per-corner radius

import { View, Text, createApp } from "magerie-react"

function BorderStylesDemo() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 32, gap: 24 }}>
            <Text style={{ color: "#ffffff", fontSize: 20, fontWeight: "bold" }}>
                Border Styles
            </Text>

            {/* Row 1: Border styles */}
            <View style={{ flexDirection: "row", gap: 16 }}>
                <View style={{ gap: 8, alignItems: "center" }}>
                    <View style={{
                        width: 120, height: 80,
                        backgroundColor: "#334155",
                        borderColor: "#f59e0b", borderWidth: 2,
                        borderStyle: "solid",
                    }} />
                    <Text style={{ color: "#ccc", fontSize: 12 }}>solid</Text>
                </View>

                <View style={{ gap: 8, alignItems: "center" }}>
                    <View style={{
                        width: 120, height: 80,
                        backgroundColor: "#334155",
                        borderColor: "#f59e0b", borderWidth: 2,
                        borderStyle: "dashed",
                    }} />
                    <Text style={{ color: "#ccc", fontSize: 12 }}>dashed</Text>
                </View>

                <View style={{ gap: 8, alignItems: "center" }}>
                    <View style={{
                        width: 120, height: 80,
                        backgroundColor: "#334155",
                        borderColor: "#f59e0b", borderWidth: 2,
                        borderStyle: "dotted",
                    }} />
                    <Text style={{ color: "#ccc", fontSize: 12 }}>dotted</Text>
                </View>
            </View>

            {/* Row 2: Different border widths */}
            <Text style={{ color: "#ffffff", fontSize: 16, fontWeight: "semibold" }}>
                Varying Width
            </Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
                {[1, 2, 4].map((w, i) => (
                    <View key={i} style={{ gap: 8, alignItems: "center" }}>
                        <View style={{
                            width: 120, height: 60,
                            backgroundColor: "#1e293b",
                            borderColor: "#10b981", borderWidth: w,
                            borderStyle: "dashed",
                        }} />
                        <Text style={{ color: "#ccc", fontSize: 12 }}>
                            {`dashed ${w}px`}
                        </Text>
                    </View>
                ))}
            </View>

            <View style={{ flexDirection: "row", gap: 16 }}>
                {[1, 2, 4].map((w, i) => (
                    <View key={i} style={{ gap: 8, alignItems: "center" }}>
                        <View style={{
                            width: 120, height: 60,
                            backgroundColor: "#1e293b",
                            borderColor: "#8b5cf6", borderWidth: w,
                            borderStyle: "dotted",
                        }} />
                        <Text style={{ color: "#ccc", fontSize: 12 }}>
                            {`dotted ${w}px`}
                        </Text>
                    </View>
                ))}
            </View>

            {/* Row 3: Per-corner radius */}
            <Text style={{ color: "#ffffff", fontSize: 16, fontWeight: "semibold" }}>
                Per-Corner Radius
            </Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
                <View style={{ gap: 8, alignItems: "center" }}>
                    <View style={{
                        width: 100, height: 80,
                        backgroundColor: "#f97316",
                        borderTopLeftRadius: 24,
                        borderTopRightRadius: 4,
                        borderBottomRightRadius: 24,
                        borderBottomLeftRadius: 4,
                    }} />
                    <Text style={{ color: "#ccc", fontSize: 12 }}>diagonal</Text>
                </View>

                <View style={{ gap: 8, alignItems: "center" }}>
                    <View style={{
                        width: 100, height: 80,
                        backgroundColor: "#3b82f6",
                        borderTopLeftRadius: 32,
                        borderTopRightRadius: 32,
                        borderBottomRightRadius: 0,
                        borderBottomLeftRadius: 0,
                    }} />
                    <Text style={{ color: "#ccc", fontSize: 12 }}>top only</Text>
                </View>

                <View style={{ gap: 8, alignItems: "center" }}>
                    <View style={{
                        width: 100, height: 80,
                        backgroundColor: "#ec4899",
                        borderRadius: 8,
                        borderTopLeftRadius: 32,
                    }} />
                    <Text style={{ color: "#ccc", fontSize: 12 }}>mixed</Text>
                </View>
            </View>

        </View>
    )
}

createApp(<BorderStylesDemo />, { nativeTitlebar: true })
