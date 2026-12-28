import React, { useState } from "react"
import { View, Text, Pressable, StyleSheet, createApp } from "magerie-react"

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: "#1a1a2e", padding: 40, gap: 20 },
    row: { flexDirection: "row", gap: 30 },
    cell: { alignItems: "center", width: 160, height: 160 },
    label: { fontSize: 11, color: "#cccccc", marginBottom: 8 },
    status: { fontSize: 10, color: "#888888", marginTop: 4 },
})

function HitBox({ label, transform }: { label: string; transform?: any[] }) {
    const [hovered, setHovered] = useState(false)
    const [clicks, setClicks] = useState(0)

    return (
        <View style={styles.cell}>
            <Text style={styles.label}>{label}</Text>
            <Pressable
                onPress={() => setClicks(c => c + 1)}
                onPointerEnter={() => setHovered(true)}
                onPointerLeave={() => setHovered(false)}
                style={{
                    width: 60,
                    height: 60,
                    backgroundColor: hovered ? "#22c55e" : "#3b82f6",
                    borderRadius: 8,
                    transform,
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                <Text style={{ color: "#ffffff", fontSize: 16 }}>{clicks.toString()}</Text>
            </Pressable>
            <Text style={styles.status}>{hovered ? "hovered" : "idle"}</Text>
        </View>
    )
}

function App() {
    return (
        <View style={styles.container}>
            <Text style={{ color: "#ffffff", fontSize: 16 }}>Transform Hit Test</Text>
            <Text style={{ color: "#888888", fontSize: 12 }}>
                Click/hover each box to verify hit testing. Counter increments on click.
            </Text>

            <View style={styles.row}>
                <HitBox label="no transform" />
                <HitBox label="translateX: 30" transform={[{ translateX: 30 }]} />
                <HitBox label="translateY: 30" transform={[{ translateY: 30 }]} />
            </View>

            <View style={styles.row}>
                <HitBox label="scale: 1.5" transform={[{ scale: 1.5 }]} />
                <HitBox label="scale: 0.5" transform={[{ scale: 0.5 }]} />
                <HitBox label="rotate: 45deg" transform={[{ rotate: "45deg" }]} />
            </View>

            <View style={styles.row}>
                <HitBox label="tx + rotate" transform={[{ translateX: 20 }, { rotate: "30deg" }]} />
                <HitBox label="scale + rotate" transform={[{ scale: 0.8 }, { rotate: "45deg" }]} />
                <HitBox label="all three" transform={[{ translateX: 15 }, { scale: 1.2 }, { rotate: "25deg" }]} />
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
