// Magerie App Entry Point - Debug Visualization Test
import { View, Text, StyleSheet, createApp } from "magerie-react"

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
    subtitle: {
        fontSize: 14,
        color: "#888888",
        marginBottom: 20,
    },
    row: {
        flexDirection: "row",
        gap: 20,
        alignItems: "flex-start",
    },
    column: {
        gap: 12,
    },
    label: {
        fontSize: 12,
        color: "#666666",
        marginBottom: 4,
    },
    // Regular batch - no borderRadius (should be BLUE in debug mode)
    regularBox: {
        width: 120,
        height: 80,
        backgroundColor: "#3a5a8a",
    },
    // SDF batch - has borderRadius (should be GREEN in debug mode)
    sdfBox: {
        width: 120,
        height: 80,
        backgroundColor: "#5a3a8a",
        borderRadius: 12,
    },
    // Gradient batch (should be YELLOW in debug mode)
    gradientBox: {
        width: 120,
        height: 80,
        borderRadius: 8,
        backgroundGradient: {
            type: "linear",
            angle: 45,
            colors: ["#ff6b6b", "#4ecdc4"],
        },
    },
    // Nested example - parent with borderRadius, child without
    parentSDF: {
        padding: 16,
        backgroundColor: "#2a4a6a",
        borderRadius: 12,
    },
    childRegular: {
        width: 100,
        height: 50,
        backgroundColor: "#e94560",
    },
    childText: {
        fontSize: 13,
        color: "#ffffff",
    },
    // Text is Textured batch (should be ORANGE in debug mode)
    textDemo: {
        fontSize: 16,
        color: "#ffffff",
    },
})

function DebugVisualizationTest() {
    return (
        <View style={styles.container}>
            <Text style={styles.title}>Debug Visualization Test</Text>
            <Text style={styles.subtitle}>
                Press Cmd+Shift+D to toggle debug mode
            </Text>

            <View style={styles.row}>
                {/* Regular batch examples */}
                <View style={styles.column}>
                    <Text style={styles.label}>Regular (Blue)</Text>
                    <View style={styles.regularBox} />
                    <View style={[styles.regularBox, { backgroundColor: "#4a6a9a" }]} />
                </View>

                {/* SDF batch examples */}
                <View style={styles.column}>
                    <Text style={styles.label}>SDF (Green)</Text>
                    <View style={styles.sdfBox} />
                    <View style={[styles.sdfBox, { backgroundColor: "#6a4a9a" }]} />
                </View>

                {/* Gradient batch examples */}
                <View style={styles.column}>
                    <Text style={styles.label}>Gradient (Yellow)</Text>
                    <View style={styles.gradientBox} />
                    <View style={[styles.gradientBox, {
                        backgroundGradient: { type: "linear", angle: 135, colors: ["#667eea", "#764ba2"] }
                    }]} />
                </View>

                {/* Nested: SDF parent with Regular child */}
                <View style={styles.column}>
                    <Text style={styles.label}>Nested (Parent=Green, Child=Blue)</Text>
                    <View style={styles.parentSDF}>
                        <View style={styles.childRegular}>
                            <Text style={styles.childText}>Child</Text>
                        </View>
                    </View>
                </View>
            </View>

            {/* Text examples - Textured batch */}
            <View style={{ marginTop: 20 }}>
                <Text style={styles.label}>Text is Textured batch (Orange)</Text>
                <Text style={styles.textDemo}>This text renders as a textured quad</Text>
                <Text style={[styles.textDemo, { color: "#4ecdc4" }]}>Each Text element is tracked separately</Text>
            </View>

            {/* Draw order visualization */}
            <View style={{ marginTop: 20 }}>
                <Text style={styles.label}>Draw Order (brightness indicates order - brighter = later)</Text>
                <View style={styles.row}>
                    <View style={{ width: 60, height: 60, backgroundColor: "#e94560", borderRadius: 8 }} />
                    <View style={{ width: 60, height: 60, backgroundColor: "#4ecdc4", borderRadius: 8 }} />
                    <View style={{ width: 60, height: 60, backgroundColor: "#ffe66d", borderRadius: 8 }} />
                    <View style={{ width: 60, height: 60, backgroundColor: "#95e1d3", borderRadius: 8 }} />
                    <View style={{ width: 60, height: 60, backgroundColor: "#f38181", borderRadius: 8 }} />
                </View>
            </View>
        </View>
    )
}

createApp(<DebugVisualizationTest />, { nativeTitlebar: true })
