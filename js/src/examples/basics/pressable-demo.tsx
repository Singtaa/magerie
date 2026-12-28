// Magerie App Entry Point - Pressable Demo
import { useState } from "react"
import { View, Text, Pressable, StyleSheet, createApp } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        padding: 40,
        gap: 24,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
    },
    subtitle: {
        fontSize: 14,
        color: "#888888",
        marginBottom: 8,
    },
    row: {
        flexDirection: "row",
        gap: 16,
    },
    buttonText: {
        fontSize: 14,
        fontWeight: "semibold",
        color: "#ffffff",
    },
    countText: {
        fontSize: 48,
        fontWeight: "bold",
        color: "#ffffff",
    },
})

function PressableDemo() {
    const [count, setCount] = useState(0)

    return (
        <View style={styles.container}>
            <Text style={styles.title}>Pressable Component Demo</Text>

            {/* Basic Pressable with style function */}
            <View>
                <Text style={styles.subtitle}>Style as function (hover + press states)</Text>
                <View style={styles.row}>
                    <Pressable
                        style={({ hovered, pressed }) => ({
                            backgroundColor: pressed ? "#c73e54" : hovered ? "#ff6b6b" : "#e94560",
                            paddingHorizontal: 24,
                            paddingVertical: 12,
                            borderRadius: 8,
                            transform: [{ scale: pressed ? 0.95 : hovered ? 1.02 : 1 }],
                            transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out",
                        })}
                        onPress={() => setCount(c => c + 1)}
                    >
                        <Text style={styles.buttonText}>Increment</Text>
                    </Pressable>

                    <Pressable
                        style={({ hovered, pressed }) => ({
                            backgroundColor: pressed ? "#1a4c7a" : hovered ? "#2a5c8a" : "#0f3460",
                            paddingHorizontal: 24,
                            paddingVertical: 12,
                            borderRadius: 8,
                            borderColor: "#e94560",
                            borderWidth: 2,
                            transform: [{ scale: pressed ? 0.95 : 1 }],
                            transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out",
                        })}
                        onPress={() => setCount(0)}
                    >
                        <Text style={styles.buttonText}>Reset</Text>
                    </Pressable>
                </View>
            </View>

            {/* Count display */}
            <View style={{ alignItems: "center", padding: 20 }}>
                <Text style={styles.countText}>{count}</Text>
            </View>

            {/* Children as function */}
            <View>
                <Text style={styles.subtitle}>Children as function (dynamic content)</Text>
                <Pressable
                    style={({ hovered, pressed }) => ({
                        backgroundColor: pressed ? "#7c3aed" : hovered ? "#8b5cf6" : "#6d28d9",
                        padding: 16,
                        borderRadius: 8,
                        transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out",
                    })}
                >
                    {({ hovered, pressed }) => (
                        <Text style={styles.buttonText}>
                            {pressed ? "Pressed!" : hovered ? "Hovering..." : "Hover or press me"}
                        </Text>
                    )}
                </Pressable>
            </View>

            {/* Disabled state */}
            <View>
                <Text style={styles.subtitle}>Disabled Pressable</Text>
                <Pressable
                    disabled
                    style={({ hovered, pressed }) => ({
                        backgroundColor: "#4a4a5a",
                        paddingHorizontal: 24,
                        paddingVertical: 12,
                        borderRadius: 8,
                        opacity: 0.5,
                    })}
                >
                    <Text style={styles.buttonText}>Disabled Button</Text>
                </Pressable>
            </View>
        </View>
    )
}

createApp(<PressableDemo />, { nativeTitlebar: true })
