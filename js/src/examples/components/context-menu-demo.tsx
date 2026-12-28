// Magerie App Entry Point - Context Menu Demo
import { useState } from "react"
import {
    createApp,
    View,
    Text,
    StyleSheet,
    PointerEvent,
    ContextMenuProvider,
    useContextMenu,
} from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        padding: 40,
        gap: 20,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
    },
    label: {
        fontSize: 14,
        color: "#888888",
        marginBottom: 4,
    },
    status: {
        fontSize: 12,
        color: "#666666",
        marginTop: 8,
    },
    box: {
        width: 200,
        height: 100,
        backgroundColor: "#2a4a6a",
        borderRadius: 8,
        justifyContent: "center",
        alignItems: "center",
    },
    boxText: {
        fontSize: 13,
        color: "#aaccee",
    },
})

function ContextMenuDemo() {
    const [lastAction, setLastAction] = useState("")
    const { openContextMenu } = useContextMenu()

    const handleRightClick = (e: PointerEvent) => {
        if (e.button === 2) {
            e.stopPropagation()
            openContextMenu(
                [
                    { label: "Delete", onSelect: () => setLastAction("Delete") },
                    { label: "Cut", shortcut: "Cmd+X", onSelect: () => setLastAction("Cut") },
                    { label: "Copy", shortcut: "Cmd+C", onSelect: () => setLastAction("Copy") },
                    { label: "Paste", shortcut: "Cmd+V", onSelect: () => setLastAction("Paste") },
                    { separator: true },
                    { label: "Disabled Item", onSelect: () => {}, disabled: true },
                ],
                { x: e.x, y: e.y }
            )
        }
    }

    return (
        <View style={styles.container}>
            <Text style={styles.title}>Context Menu Demo</Text>

            <View>
                <Text style={styles.label}>Right-click the box below:</Text>
                <View style={styles.box} onPointerDown={handleRightClick}>
                    <Text style={styles.boxText}>Right-click me</Text>
                </View>
                {lastAction && <Text style={styles.status}>Last action: {lastAction}</Text>}
            </View>
        </View>
    )
}

createApp(
    <ContextMenuProvider>
        <ContextMenuDemo />
    </ContextMenuProvider>,
    { nativeTitlebar: true }
)
