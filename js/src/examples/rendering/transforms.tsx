import { View, Text, StyleSheet, createApp } from "magerie-react"

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: "#1a1a2e", padding: 30, gap: 20 },
    row: { flexDirection: "row", gap: 30 },
    label: { fontSize: 11, color: "#888888" },
    cell: { alignItems: "center", width: 100, height: 120 },
})

const colors = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"]

const boxes = [
    { label: "none", transform: undefined },
    { label: "translateX: 20", transform: [{ translateX: 20 }] },
    { label: "translateY: 20", transform: [{ translateY: 20 }] },
    { label: "scale: 0.7", transform: [{ scale: 0.7 }] },
    { label: "scale: 1.3", transform: [{ scale: 1.3 }] },
    { label: "rotate: 15deg", transform: [{ rotate: "15deg" }] },
    { label: "rotate: 45deg", transform: [{ rotate: "45deg" }] },
    { label: "combined", transform: [{ translateX: 50 }, { scale: 0.9 }, { rotate: "20deg" }] },
]

function App() {
    return (
        <View style={styles.container}>
            <View style={styles.row}>
                {boxes.slice(0, 4).map((b, i) => (
                    <View key={i} style={styles.cell}>
                        <Text style={styles.label}>{b.label}</Text>
                        <View style={{ width: 60, height: 60, backgroundColor: colors[i], borderRadius: 8, transform: b.transform }} />
                    </View>
                ))}
            </View>
            <View style={styles.row}>
                {boxes.slice(4).map((b, i) => (
                    <View key={i} style={styles.cell}>
                        <Text style={styles.label}>{b.label}</Text>
                        <View style={{ width: 60, height: 60, backgroundColor: colors[i + 4], borderRadius: 8, transform: b.transform }} />
                    </View>
                ))}
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
