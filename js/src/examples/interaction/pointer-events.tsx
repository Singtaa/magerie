// Pointer Events Demo - onPointerDown, onPointerUp, onPointerEnter, onPointerLeave
import { useState } from "react"
import { View, Text, StyleSheet, createApp } from "magerie-react"
import type { PointerEvent } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        justifyContent: "center",
        alignItems: "center",
        gap: 20,
    },
    box: {
        width: 200,
        height: 100,
        backgroundColor: "#2a2a4e",
        borderRadius: 8,
        justifyContent: "center",
        alignItems: "center",
    },
    boxHover: {
        backgroundColor: "#3a3a6e",
    },
    boxPressed: {
        backgroundColor: "#4a4a8e",
    },
    text: {
        fontSize: 16,
        color: "#ffffff",
    },
    infoText: {
        fontSize: 14,
        color: "#aaaaaa",
    },
})

function App() {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)
    const [lastEvent, setLastEvent] = useState("")

    const handlePointerDown = (e: PointerEvent) => {
        setIsPressed(true)
        const modifiers = []
        if (e.shiftKey) modifiers.push("Shift")
        if (e.ctrlKey) modifiers.push("Ctrl")
        if (e.altKey) modifiers.push("Alt")
        if (e.metaKey) modifiers.push("Cmd")
        const modStr = modifiers.length > 0 ? ` [${modifiers.join("+")}]` : ""
        setLastEvent(`Down at (${Math.round(e.x)}, ${Math.round(e.y)}) offset=(${Math.round(e.offsetX)}, ${Math.round(e.offsetY)})${modStr}`)
    }

    const handlePointerUp = (e: PointerEvent) => {
        setIsPressed(false)
        setLastEvent(`Up at (${Math.round(e.x)}, ${Math.round(e.y)})`)
    }

    return (
        <View style={styles.container}>
            <Text style={styles.text}>Pointer Events Test</Text>
            <View
                style={[
                    styles.box,
                    isHovered && styles.boxHover,
                    isPressed && styles.boxPressed,
                ]}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
                onPointerEnter={() => setIsHovered(true)}
                onPointerLeave={() => {
                    setIsHovered(false)
                    setIsPressed(false)
                }}
            >
                <Text style={styles.text}>
                    {isPressed ? "Pressed!" : isHovered ? "Hovering" : "Click me"}
                </Text>
            </View>
            <Text style={styles.infoText}>{lastEvent || "No events yet"}</Text>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
