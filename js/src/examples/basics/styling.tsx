// Magerie UI - Advanced Styling Demo
// Demonstrates: Opacity, Shadows, Glow, and Gradients

import { useState } from "react"
import { View, Text, StyleSheet, createApp } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#2a2a3a",
        flexDirection: "column",
        padding: 24,
        gap: 20,
    },

    // Header with gradient
    header: {
        height: 70,
        borderRadius: 12,
        padding: 20,
        backgroundGradient: {
            type: "linear",
            angle: 135,
            colors: ["#667eea", "#764ba2"],
        },
        boxShadow: {
            offsetX: 0,
            offsetY: 4,
            blurRadius: 20,
            spreadRadius: 0,
            color: "rgba(102,126,234,0.4)",
        },
    },
    headerText: {
        fontSize: 26,
        fontWeight: "bold",
        color: "#ffffff",
    },
    headerSubtext: {
        fontSize: 14,
        color: "rgba(255,255,255,0.8)",
    },

    cardRow: {
        flexDirection: "row",
        gap: 16,
        height: 160,
    },

    // Shadow demo card
    shadowCard: {
        flex: 1,
        backgroundColor: "#1e1e2e",
        borderRadius: 12,
        padding: 16,
        boxShadow: {
            offsetX: 0,
            offsetY: 8,
            blurRadius: 24,
            spreadRadius: 0,
            color: "rgba(0,0,0,0.5)",
        },
    },

    // Glow demo card
    glowCard: {
        flex: 1,
        backgroundColor: "#1e1e2e",
        borderRadius: 12,
        padding: 16,
        glow: {
            radius: 25,
            color: "rgba(16,185,129,0.6)",
        },
    },

    cardTitle: {
        fontSize: 16,
        fontWeight: "semibold",
        color: "#ffffff",
    },
    cardDescription: {
        fontSize: 12,
        color: "#888888",
    },

    // Opacity demo section
    opacitySection: {
        flexDirection: "row",
        gap: 12,
        height: 80,
    },
    opacityBox: {
        flex: 1,
        backgroundColor: "#3b82f6",
        borderRadius: 8,
        justifyContent: "center",
        alignItems: "center",
    },
    opacityText: {
        fontSize: 14,
        fontWeight: "medium",
        color: "#ffffff",
    },

    // Gradient showcase
    gradientRow: {
        flexDirection: "row",
        gap: 12,
        height: 100,
    },
    linearGradientBox: {
        flex: 1,
        borderRadius: 12,
        justifyContent: "center",
        alignItems: "center",
        backgroundGradient: {
            type: "linear",
            angle: 90,
            colors: ["#f093fb", "#f5576c"],
        },
    },
    radialGradientBox: {
        flex: 1,
        borderRadius: 12,
        justifyContent: "center",
        alignItems: "center",
        backgroundGradient: {
            type: "radial",
            centerX: 0.5,
            centerY: 0.5,
            colors: ["#fbbf24", "#ea580c"],
        },
    },
    gradientText: {
        fontSize: 13,
        fontWeight: "semibold",
        color: "#ffffff",
    },

    // Interactive buttons
    buttonRow: {
        flexDirection: "row",
        gap: 12,
        height: 50,
    },
    primaryButton: {
        flex: 1,
        borderRadius: 10,
        justifyContent: "center",
        alignItems: "center",
        boxShadow: {
            offsetX: 0,
            offsetY: 4,
            blurRadius: 12,
            color: "rgba(59,130,246,0.4)",
        },
    },
    secondaryButton: {
        flex: 1,
        borderRadius: 10,
        borderColor: "rgba(255,255,255,0.2)",
        borderWidth: 1,
        justifyContent: "center",
        alignItems: "center",
    },
    buttonText: {
        fontSize: 15,
        fontWeight: "semibold",
        color: "#ffffff",
    },

    counterDisplay: {
        height: 80,
        backgroundColor: "#1e1e2e",
        borderRadius: 12,
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "center",
        gap: 20,
        boxShadow: {
            offsetX: 0,
            offsetY: 2,
            blurRadius: 8,
            color: "rgba(0,0,0,0.3)",
        },
    },
    counterLabel: {
        fontSize: 14,
        color: "#888888",
    },
    counterValue: {
        fontSize: 36,
        fontWeight: "bold",
        color: "#ffffff",
    },

    // Footer
    footer: {
        height: 40,
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        opacity: 0.6,
    },
    footerText: {
        fontSize: 12,
        color: "#666666",
    },
})

// Primary button with gradient and hover/press states
function PrimaryButton({ label, onPress }: { label: string; onPress?: () => void }) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    // Use solid colors for hover/pressed, gradient for normal
    const getBackgroundStyle = () => {
        if (isPressed) return { backgroundColor: "#0284c7" }
        if (isHovered) return { backgroundColor: "#0ea5e9" }
        return {
            backgroundGradient: {
                type: "linear" as const,
                angle: 90,
                colors: ["#06b6d4", "#3b82f6"] as [string, string],
            }
        }
    }

    return (
        <View
            style={[styles.primaryButton, getBackgroundStyle(), { transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out" }]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => { setIsHovered(false); setIsPressed(false) }}
            onPointerDown={() => setIsPressed(true)}
            onPointerUp={() => setIsPressed(false)}
            onPress={onPress}
        >
            <Text style={styles.buttonText}>{label}</Text>
        </View>
    )
}

// Secondary button with hover/press states
function SecondaryButton({ label, onPress }: { label: string; onPress?: () => void }) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    const bgColor = isPressed
        ? "rgba(255,255,255,0.05)"
        : isHovered
            ? "rgba(255,255,255,0.15)"
            : "rgba(255,255,255,0.1)"

    return (
        <View
            style={[styles.secondaryButton, { backgroundColor: bgColor, transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out" }]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => { setIsHovered(false); setIsPressed(false) }}
            onPointerDown={() => setIsPressed(true)}
            onPointerUp={() => setIsPressed(false)}
            onPress={onPress}
        >
            <Text style={styles.buttonText}>{label}</Text>
        </View>
    )
}

function App() {
    const [count, setCount] = useState(0)

    return (
        <View style={styles.container}>
            {/* Gradient Header */}
            <View style={styles.header}>
                <Text style={styles.headerText}>Magerie Styling</Text>
                <Text style={styles.headerSubtext}>Opacity, Shadows, Glow & Gradients</Text>
            </View>

            {/* Shadow & Glow Cards */}
            <View style={styles.cardRow}>
                <View style={styles.shadowCard}>
                    <Text style={styles.cardTitle}>Box Shadow</Text>
                    <Text style={styles.cardDescription}>Soft drop shadow with blur and offset</Text>
                </View>
                <View style={styles.glowCard}>
                    <Text style={styles.cardTitle}>Glow Effect</Text>
                    <Text style={styles.cardDescription}>SDF-based outer glow</Text>
                </View>
            </View>

            {/* Opacity Demo */}
            <View style={styles.opacitySection}>
                <View style={[styles.opacityBox, { opacity: 1.0 }]}>
                    <Text style={styles.opacityText}>100%</Text>
                </View>
                <View style={[styles.opacityBox, { opacity: 0.5 }]}>
                    <Text style={styles.opacityText}>50%</Text>
                </View>
                <View style={[styles.opacityBox, { opacity: 0.1 }]}>
                    <Text style={styles.opacityText}>10%</Text>
                </View>
            </View>

            {/* Gradient Showcase */}
            <View style={styles.gradientRow}>
                <View style={styles.linearGradientBox}>
                    <Text style={styles.gradientText}>Linear Gradient</Text>
                </View>
                <View style={styles.radialGradientBox}>
                    <Text style={styles.gradientText}>Radial Gradient</Text>
                </View>
            </View>

            {/* Counter Display */}
            <View style={styles.counterDisplay}>
                <Text style={styles.counterLabel}>Counter</Text>
                <Text style={styles.counterValue}>{count}</Text>
            </View>

            {/* Interactive Buttons */}
            <View style={styles.buttonRow}>
                <PrimaryButton label="Increment" onPress={() => setCount(c => c + 1)} />
                <SecondaryButton label="Reset" onPress={() => setCount(0)} />
            </View>

            {/* Footer */}
            <View style={styles.footer}>
                <Text style={styles.footerText}>Advanced Styling Features</Text>
                <Text style={styles.footerText}>v0.3.0</Text>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
