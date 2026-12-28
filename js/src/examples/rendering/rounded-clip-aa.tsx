// Rounded Clip Anti-Aliasing Test
// Tests overflow: "hidden" + borderRadius clipping quality at various radii and scales.
// Look for jagged/aliased edges where the fill bar meets the rounded corners.

import React, { useState } from "react"
import { createApp, View, Text } from "magerie-react"
import { Slider } from "../../components"

function FillBar({ percent, fillColor, radius, height }: {
    percent: number
    fillColor: string
    radius: number
    height: number
}) {
    return (
        <View style={{
            height,
            borderRadius: radius,
            overflow: "hidden",
            backgroundColor: "#111",
        }}>
            <View style={{
                position: "absolute",
                left: 0,
                top: 0,
                bottom: 0,
                width: `${percent}%`,
                backgroundColor: fillColor,
            }} />
        </View>
    )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 6 }}>
            <Text style={{ color: "#999", fontSize: 11, fontWeight: "semibold" }}>{title}</Text>
            {children}
        </View>
    )
}

function RoundedClipAATest() {
    const [fill, setFill] = useState(72)

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 40, gap: 24 }}>
            <Text style={{ color: "#fff", fontSize: 20, fontWeight: "bold" }}>
                Rounded Clip Anti-Aliasing
            </Text>
            <Text style={{ color: "#999", fontSize: 12 }}>
                Check the rounded corners for jagged edges. The fill bar is clipped by overflow: hidden + borderRadius.
            </Text>

            {/* Control fill percentage */}
            <View style={{ width: 300 }}>
                <Slider value={fill} min={0} max={100} step={1} onChange={v => setFill(v as number)} />
            </View>

            {/* Varying border radius */}
            <Section title="Varying borderRadius (height=24)">
                <View style={{ gap: 8, width: 300 }}>
                    {[2, 4, 6, 8, 12].map(r => (
                        <View key={r} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text style={{ color: "#666", fontSize: 10, width: 30 }}>r={r}</Text>
                            <View style={{ flex: 1 }}>
                                <FillBar percent={fill} fillColor="#e94560" radius={r} height={24} />
                            </View>
                        </View>
                    ))}
                </View>
            </Section>

            {/* Fully round (pill) */}
            <Section title="Pill shape (radius = height/2)">
                <View style={{ gap: 8, width: 300 }}>
                    {[16, 20, 24, 32].map(h => (
                        <View key={h} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text style={{ color: "#666", fontSize: 10, width: 30 }}>h={h}</Text>
                            <View style={{ flex: 1 }}>
                                <FillBar percent={fill} fillColor="#4a9eff" radius={h / 2} height={h} />
                            </View>
                        </View>
                    ))}
                </View>
            </Section>

            {/* Small sizes (worst case for AA) */}
            <Section title="Small sizes (worst case for AA)">
                <View style={{ gap: 6, width: 200 }}>
                    {[6, 8, 10, 12].map(h => (
                        <View key={h} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text style={{ color: "#666", fontSize: 10, width: 30 }}>h={h}</Text>
                            <View style={{ flex: 1 }}>
                                <FillBar percent={fill} fillColor="#50c878" radius={h / 2} height={h} />
                            </View>
                        </View>
                    ))}
                </View>
            </Section>

            {/* High contrast edge test */}
            <Section title="High contrast (white on black)">
                <View style={{ gap: 8, width: 300 }}>
                    <FillBar percent={fill} fillColor="#ffffff" radius={12} height={24} />
                    <FillBar percent={fill} fillColor="#ff0000" radius={12} height={24} />
                    <FillBar percent={fill} fillColor="#00ff00" radius={12} height={24} />
                </View>
            </Section>

            {/* Actual Slider component */}
            <Section title="Actual Slider component (borderRadius=4)">
                <View style={{ width: 300, gap: 8 }}>
                    <Slider value={fill} min={0} max={100} step={1} onChange={v => setFill(v as number)} />
                    <Slider value={fill} min={0} max={100} step={1} showButtons onChange={v => setFill(v as number)} />
                </View>
            </Section>
        </View>
    )
}

createApp(<RoundedClipAATest />, { nativeTitlebar: true })
