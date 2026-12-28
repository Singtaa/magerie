// Marching ants demo — visual smoke test for the Lasso Phase 1 primitive.
//
// Renders a few selection outlines over different backgrounds so you can
// eyeball: (1) the dashes animate, (2) the underlay/overlay contrast holds
// on dark, light, and busy backgrounds, (3) corners look clean, (4) the
// stroke and dash sizes stay screen-constant when you change the viewport
// scale (use the +/- buttons).
//
// Run: ./run.sh marching-ants

import { useState } from "react"
import { View, Text, Pressable, createApp } from "magerie-react"
import { useSharedValue } from "../../animation"
import { MarchingAnts, type AntsPolyline } from "../../lasso"

const RECT: AntsPolyline = {
    points: [
        { x: 40, y: 30 },
        { x: 240, y: 30 },
        { x: 240, y: 150 },
        { x: 40, y: 150 },
    ],
    closed: true,
}

const FREEFORM: AntsPolyline = {
    points: [
        { x: 60, y: 40 },
        { x: 100, y: 25 },
        { x: 160, y: 30 },
        { x: 220, y: 60 },
        { x: 230, y: 110 },
        { x: 200, y: 145 },
        { x: 130, y: 155 },
        { x: 70, y: 130 },
        { x: 45, y: 90 },
    ],
    closed: true,
}

const TWO_DISJOINT: AntsPolyline[] = [
    {
        points: [
            { x: 40, y: 30 },
            { x: 130, y: 30 },
            { x: 130, y: 90 },
            { x: 40, y: 90 },
        ],
        closed: true,
    },
    {
        points: [
            { x: 160, y: 70 },
            { x: 250, y: 70 },
            { x: 250, y: 150 },
            { x: 160, y: 150 },
        ],
        closed: true,
    },
]

const BACKGROUNDS = [
    { name: "Dark", color: "#1a1a2e" },
    { name: "Light", color: "#f4f4f4" },
    { name: "Busy", color: "#5a3" },
]

function Panel({ title, bg, children }: { title: string; bg: string; children: React.ReactNode }) {
    return (
        <View style={{ flexDirection: "column", gap: 6 }}>
            <Text style={{ fontSize: 11, color: "#888" }}>{title}</Text>
            <View style={{ width: 280, height: 180, backgroundColor: bg, position: "relative" }}>
                {children}
            </View>
        </View>
    )
}

function ZoomButton({ label, onPress }: { label: string; onPress: () => void }) {
    return (
        <Pressable
            onPress={onPress}
            style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                backgroundColor: "#333",
                borderRadius: 4,
            }}
        >
            <Text style={{ color: "#fff", fontSize: 13 }}>{label}</Text>
        </Pressable>
    )
}

function App() {
    // viewportScale is shared across all the demo panels so the +/- buttons
    // affect every marching ants instance simultaneously. At scale=1 a 4px
    // dash should look like 4 native pixels; at scale=2 it should still look
    // like 4 native pixels (because MarchingAnts inverts the scale for stroke
    // width and dash size).
    const viewportScale = useSharedValue(1)
    const [scaleDisplay, setScaleDisplay] = useState(1)

    const setScale = (v: number) => {
        viewportScale.value = v
        setScaleDisplay(v)
    }

    return (
        <View style={{ flex: 1, backgroundColor: "#0c0c1a", padding: 20, gap: 20 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <Text style={{ fontSize: 16, color: "#fff", fontWeight: "bold" }}>
                    MarchingAnts visual smoke test
                </Text>
                <View style={{ flex: 1 }} />
                <Text style={{ color: "#888", fontSize: 12 }}>scale = {scaleDisplay.toFixed(2)}</Text>
                <ZoomButton label="−" onPress={() => setScale(Math.max(0.25, scaleDisplay / 1.5))} />
                <ZoomButton label="1×" onPress={() => setScale(1)} />
                <ZoomButton label="+" onPress={() => setScale(Math.min(8, scaleDisplay * 1.5))} />
            </View>

            <Text style={{ color: "#888", fontSize: 11 }}>
                Closed rectangle on three backgrounds. Look for: contrast holds, dashes
                animate continuously, no corner glitches.
            </Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
                {BACKGROUNDS.map(bg => (
                    <Panel key={bg.name} title={bg.name} bg={bg.color}>
                        <MarchingAnts
                            polylines={[RECT]}
                            viewportScale={viewportScale}
                            testID={`rect-${bg.name}`}
                        />
                    </Panel>
                ))}
            </View>

            <Text style={{ color: "#888", fontSize: 11 }}>
                Closed freeform shape (~9 vertices) and two disjoint rects (one selection,
                two outlines). Stroke width and dash size should stay screen-constant
                when you change scale.
            </Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
                <Panel title="Freeform" bg="#1a1a2e">
                    <MarchingAnts
                        polylines={[FREEFORM]}
                        viewportScale={viewportScale}
                        testID="freeform"
                    />
                </Panel>
                <Panel title="Two disjoint" bg="#1a1a2e">
                    <MarchingAnts
                        polylines={TWO_DISJOINT}
                        viewportScale={viewportScale}
                        testID="disjoint"
                    />
                </Panel>
                <Panel title="Custom dash 8px @ slow" bg="#1a1a2e">
                    <MarchingAnts
                        polylines={[RECT]}
                        viewportScale={viewportScale}
                        dashSizePx={8}
                        speedPxPerSec={10}
                        testID="custom"
                    />
                </Panel>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
