// Text & Clipping Features Demo
// Tests: text caching, text wrapping, overflow clipping

import { useState } from "react"
import { createApp, View, Text, StyleSheet } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        padding: 24,
        gap: 20,
    },
    section: {
        gap: 8,
    },
    sectionTitle: {
        fontSize: 14,
        fontWeight: "bold",
        color: "#4a9eff",
    },
    card: {
        backgroundColor: "#2a2a3e",
        borderRadius: 8,
        padding: 16,
    },

    // Text wrapping demo
    wrapBox: {
        width: 250,
        backgroundColor: "#2a2a3e",
        padding: 12,
        borderRadius: 8,
    },
    wrapText: {
        fontSize: 14,
        color: "#cccccc",
    },

    // Clipping demo
    clipContainer: {
        width: 200,
        height: 60,
        backgroundColor: "#2a2a3e",
        borderRadius: 8,
        overflow: "hidden",
    },
    clipContent: {
        padding: 12,
    },
    overflowingBox: {
        width: 300,
        height: 100,
        backgroundColor: "#4a9eff",
        borderRadius: 4,
    },

    // Counter demo (tests text caching with changing content)
    counterRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    counterButton: {
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: 6,
    },
    counterButtonText: {
        fontSize: 14,
        fontWeight: "bold",
        color: "#ffffff",
    },
    counterValue: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
    },

    // Nested clipping demo
    outerClip: {
        width: 180,
        height: 80,
        backgroundColor: "#3a3a4e",
        borderRadius: 12,
        overflow: "hidden",
        padding: 8,
    },
    innerClip: {
        width: 200,
        height: 100,
        backgroundColor: "#4a4a5e",
        borderRadius: 8,
        overflow: "hidden",
        padding: 8,
    },
    deepContent: {
        width: 250,
        height: 120,
        backgroundColor: "#e94560",
        borderRadius: 4,
    },

    infoText: {
        fontSize: 12,
        color: "#666666",
    },
})

// Counter button with hover/press states
function CounterButton({ label, onPress }: { label: string; onPress?: () => void }) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    const bgColor = isPressed ? "#3a8adf" : isHovered ? "#6ab0ff" : "#4a9eff"

    return (
        <View
            style={[styles.counterButton, { backgroundColor: bgColor, transition: "backgroundColor 150ms ease-out" }]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => { setIsHovered(false); setIsPressed(false) }}
            onPointerDown={() => setIsPressed(true)}
            onPointerUp={() => setIsPressed(false)}
            onPress={onPress}
        >
            <Text style={styles.counterButtonText}>{label}</Text>
        </View>
    )
}

function TextAndClippingExample() {
    const [count, setCount] = useState(0)

    return (
        <View style={styles.container}>
            {/* Text Wrapping Demo */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Text Wrapping</Text>
                <View style={styles.wrapBox}>
                    <Text style={styles.wrapText}>
                        This text will automatically wrap to multiple lines when it exceeds the container width. The layout system measures and renders wrapped text correctly.
                    </Text>
                </View>
                <Text style={styles.infoText}>Box width: 250px</Text>
            </View>

            {/* Text Caching Demo */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Text Caching (Counter)</Text>
                <View style={styles.counterRow}>
                    <CounterButton label="-" onPress={() => setCount(c => c - 1)} />
                    <Text style={styles.counterValue}>{count}</Text>
                    <CounterButton label="+" onPress={() => setCount(c => c + 1)} />
                </View>
                <Text style={styles.infoText}>Static text is cached, changing values create new cache entries</Text>
            </View>

            {/* Overflow Clipping Demo */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Overflow Clipping</Text>
                <View style={styles.clipContainer}>
                    <View style={styles.clipContent}>
                        <View style={styles.overflowingBox} />
                    </View>
                </View>
                <Text style={styles.infoText}>Blue box (300x100) clipped to container (200x60)</Text>
            </View>

            {/* Nested Clipping Demo */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Nested Clipping</Text>
                <View style={styles.outerClip}>
                    <View style={styles.innerClip}>
                        <View style={styles.deepContent} />
                    </View>
                </View>
                <Text style={styles.infoText}>Multiple nested clip regions stack correctly</Text>
            </View>
        </View>
    )
}

createApp(<TextAndClippingExample />, { nativeTitlebar: true })
