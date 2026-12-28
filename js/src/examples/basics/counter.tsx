// Magerie UI Entry Point
// This file demonstrates rendering a React component tree to native elements

import React, { useState } from "react"
import { View, Text, StyleSheet, createApp } from "magerie-react"

// StyleSheet definitions
const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        flexDirection: "column",
        padding: 20,
    },
    header: {
        backgroundColor: "#16213e",
        borderRadius: 8,
        height: 60,
        padding: 16,
        marginBottom: 16,
    },
    headerText: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
    },
    content: {
        borderRadius: 8,
        padding: 16,
        flex: 1,
        flexDirection: "column",
        gap: 12,
    },
    subtitle: {
        fontSize: 14,
        color: "#e0e0e0",
    },
    countText: {
        fontSize: 18,
        fontWeight: "medium",
        color: "#ffffff",
    },
    buttonRow: {
        flexDirection: "row",
        gap: 12,
        height: 40,
        marginTop: 16,
    },
    primaryButton: {
        borderRadius: 6,
        width: 100,
        height: 40,
        justifyContent: "center",
        alignItems: "center",
    },
    secondaryButton: {
        borderRadius: 6,
        borderColor: "#e94560",
        borderWidth: 2,
        width: 80,
        height: 40,
        justifyContent: "center",
        alignItems: "center",
    },
    buttonText: {
        fontSize: 14,
        fontWeight: "medium",
        color: "#ffffff",
    },
    secondaryButtonText: {
        fontSize: 14,
        fontWeight: "medium",
        color: "#e94560",
    },
    footer: {
        backgroundColor: "#16213e",
        borderRadius: 8,
        height: 50,
        padding: 12,
        marginTop: 16,
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
    },
    footerText: {
        fontSize: 12,
        color: "#888888",
    },
    versionText: {
        fontSize: 12,
        color: "#666666",
    },
})

// Primary button with hover/press states
function PrimaryButton({ label, onPress }: { label: string; onPress?: () => void }) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    const bgColor = isPressed ? "#c73e54" : isHovered ? "#ff6b6b" : "#e94560"

    return (
        <View
            style={[styles.primaryButton, { backgroundColor: bgColor, transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out" }]}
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

    const bgColor = isPressed ? "#0a2540" : isHovered ? "#1a4c7a" : "#0f3460"

    return (
        <View
            style={[styles.secondaryButton, { backgroundColor: bgColor, transition: "opacity 150ms ease-out, backgroundColor 150ms ease-out" }]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => { setIsHovered(false); setIsPressed(false) }}
            onPointerDown={() => setIsPressed(true)}
            onPointerUp={() => setIsPressed(false)}
            onPress={onPress}
        >
            <Text style={styles.secondaryButtonText}>{label}</Text>
        </View>
    )
}

// Content panel with hover state
function ContentPanel({ children }: { children: React.ReactNode }) {
    const [isHovered, setIsHovered] = useState(false)

    const bgColor = isHovered ? "#2a5078" : "#1f4068"

    return (
        <View
            style={[styles.content, { backgroundColor: bgColor, transition: "backgroundColor 200ms ease-out" }]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => setIsHovered(false)}
        >
            {children}
        </View>
    )
}

// Demo App Component
function App() {
    const [count, setCount] = useState(0)

    return (
        <View style={styles.container}>
            {/* Header */}
            <View style={styles.header}>
                <Text style={styles.headerText}>Magerie + React!!!x</Text>
            </View>

            {/* Content */}
            <ContentPanel>
                <Text style={styles.subtitle}>
                    React controlling native elements via QuickJS!
                </Text>

                <Text style={styles.countText}>{`Count: ${count}`}</Text>

                {/* Button Row */}
                <View style={styles.buttonRow}>
                    <PrimaryButton label="Increment" onPress={() => setCount((c) => c + 1)} />
                    <SecondaryButton label="Reset" onPress={() => setCount(0)} />
                </View>
            </ContentPanel>

            {/* Footer */}
            <View style={styles.footer}>
                <Text style={styles.footerText}>Phase 2: QuickJS + React Reconciler</Text>
                <Text style={styles.versionText}>v0.2.0</Text>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
