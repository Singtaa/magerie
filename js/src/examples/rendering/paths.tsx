// Path Demo - Showcases the new Path component
import { View, Text, Path, StyleSheet, createApp, PathBuilder, createBezierEdge } from "magerie-react"

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: "#1a1a2e", padding: 30, gap: 20 },
    title: { fontSize: 18, color: "#ffffff", fontWeight: "bold" },
    subtitle: { fontSize: 14, color: "#888888" },
    row: { flexDirection: "row", gap: 30, alignItems: "center" },
    cell: { alignItems: "center", gap: 8, width: 140 },
    label: { fontSize: 11, color: "#666666" },
})

function App() {
    // Simple line path
    const linePath = new PathBuilder()
        .moveTo(10, 50)
        .lineTo(130, 50)
        .toString()

    // Quadratic bezier curve
    const quadPath = new PathBuilder()
        .moveTo(10, 80)
        .quadTo(70, 10, 130, 80)
        .toString()

    // Cubic bezier curve
    const cubicPath = new PathBuilder()
        .moveTo(10, 80)
        .cubicTo(30, 10, 110, 10, 130, 80)
        .toString()

    // Triangle (filled)
    const trianglePath = new PathBuilder()
        .moveTo(70, 10)
        .lineTo(130, 90)
        .lineTo(10, 90)
        .close()
        .toString()

    // Star shape
    const starPath = new PathBuilder()
        .moveTo(70, 10)
        .lineTo(85, 40)
        .lineTo(120, 45)
        .lineTo(95, 65)
        .lineTo(105, 100)
        .lineTo(70, 80)
        .lineTo(35, 100)
        .lineTo(45, 65)
        .lineTo(20, 45)
        .lineTo(55, 40)
        .close()
        .toString()

    // Node graph style edge
    const edgePath = createBezierEdge(10, 50, 130, 50, 0.4)

    // Circle using PathBuilder
    const circlePath = new PathBuilder()
        .circle(70, 50, 40)
        .toString()

    // Rounded rectangle
    const roundRectPath = new PathBuilder()
        .roundRect(10, 20, 120, 60, 10)
        .toString()

    return (
        <View style={styles.container}>
            <Text style={styles.title}>Path Component Demo</Text>
            <Text style={styles.subtitle}>Vector paths with stroke and fill</Text>

            {/* Row 1: Basic strokes */}
            <View style={styles.row}>
                <View style={styles.cell}>
                    <Text style={styles.label}>Line</Text>
                    <Path
                        d={linePath}
                        style={{ stroke: "#ef4444", strokeWidth: 3 }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Quadratic Bezier</Text>
                    <Path
                        d={quadPath}
                        style={{ stroke: "#22c55e", strokeWidth: 3, strokeCap: "round" }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Cubic Bezier</Text>
                    <Path
                        d={cubicPath}
                        style={{ stroke: "#3b82f6", strokeWidth: 3, strokeCap: "round" }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Edge (Node Graph)</Text>
                    <Path
                        d={edgePath}
                        style={{ stroke: "#8b5cf6", strokeWidth: 2 }}
                    />
                </View>
            </View>

            {/* Row 2: Filled shapes */}
            <View style={styles.row}>
                <View style={styles.cell}>
                    <Text style={styles.label}>Triangle (filled)</Text>
                    <Path
                        d={trianglePath}
                        style={{ fill: "#f97316" }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Star (filled)</Text>
                    <Path
                        d={starPath}
                        style={{ fill: "#eab308" }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Circle</Text>
                    <Path
                        d={circlePath}
                        style={{ fill: "#06b6d4" }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Rounded Rect</Text>
                    <Path
                        d={roundRectPath}
                        style={{ fill: "#ec4899" }}
                    />
                </View>
            </View>

            {/* Row 3: Stroke + Fill combinations */}
            <View style={styles.row}>
                <View style={styles.cell}>
                    <Text style={styles.label}>Stroke + Fill</Text>
                    <Path
                        d={trianglePath}
                        style={{ fill: "#3b82f622", stroke: "#3b82f6", strokeWidth: 2 }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Thick Stroke</Text>
                    <Path
                        d={quadPath}
                        style={{ stroke: "#22c55e", strokeWidth: 8, strokeCap: "round", strokeJoin: "round" }}
                    />
                </View>
                <View style={styles.cell}>
                    <Text style={styles.label}>Dashed (TBD)</Text>
                    <Path
                        d={linePath}
                        style={{ stroke: "#888888", strokeWidth: 2 }}
                    />
                </View>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
