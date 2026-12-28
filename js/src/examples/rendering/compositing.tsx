// Compositing Layer Demo
// Shows the difference between per-primitive opacity and group opacity (compositing layer).

import React from "react"
import { createApp, View, Text } from "magerie-react"

const CHECKER_SIZE = 12
const CHECKER_LIGHT = "#3a3a4a"
const CHECKER_DARK = "#2a2a3a"

function Checkerboard({ width, height }: { width: number; height: number }) {
    const cols = Math.ceil(width / CHECKER_SIZE)
    const rows = Math.ceil(height / CHECKER_SIZE)
    const cells: React.ReactNode[] = []
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const isLight = (r + c) % 2 === 0
            cells.push(
                <View
                    key={`${r}-${c}`}
                    style={{
                        position: "absolute",
                        left: c * CHECKER_SIZE,
                        top: r * CHECKER_SIZE,
                        width: CHECKER_SIZE,
                        height: CHECKER_SIZE,
                        backgroundColor: isLight ? CHECKER_LIGHT : CHECKER_DARK,
                    }}
                />
            )
        }
    }
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width, height, overflow: "hidden" }}>
            {cells}
        </View>
    )
}

function CheckeredPanel({ width, height, children }: { width: number; height: number; children: React.ReactNode }) {
    return (
        <View style={{ width, height, position: "relative" }}>
            <Checkerboard width={width} height={height} />
            {children}
        </View>
    )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 8 }}>
            <Text style={{ color: "#ffffff", fontSize: 14, fontWeight: "bold" }}>{title}</Text>
            {children}
        </View>
    )
}

function CompositingDemo() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 32, gap: 32 }}>
            <Text style={{ color: "#ffffff", fontSize: 20, fontWeight: "bold" }}>
                Compositing Layer (Group Opacity)
            </Text>

            <View style={{ flexDirection: "row", gap: 48 }}>
                {/* Per-primitive opacity (single element, no children) */}
                <Section title="Single element at 50% (no compositing)">
                    <CheckeredPanel width={200} height={120}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                width: 120,
                                height: 120,
                                backgroundColor: "#e94560",
                                opacity: 0.5,
                                borderRadius: 8,
                            }}
                        />
                    </CheckeredPanel>
                </Section>

                {/* Group opacity with overlapping children */}
                <Section title="Overlapping children at 50% (group compositing)">
                    <CheckeredPanel width={200} height={120}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                width: 200,
                                height: 120,
                                opacity: 0.5,
                            }}
                        >
                            <View
                                style={{
                                    position: "absolute",
                                    left: 0,
                                    top: 0,
                                    width: 120,
                                    height: 120,
                                    backgroundColor: "#e94560",
                                    borderRadius: 8,
                                }}
                            />
                            <View
                                style={{
                                    position: "absolute",
                                    left: 60,
                                    top: 0,
                                    width: 120,
                                    height: 120,
                                    backgroundColor: "#e94560",
                                    borderRadius: 8,
                                }}
                            />
                        </View>
                    </CheckeredPanel>
                </Section>

                {/* Without compositing (what it would look like) */}
                <Section title="Without compositing (overlap artifacts)">
                    <CheckeredPanel width={200} height={120}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                width: 120,
                                height: 120,
                                backgroundColor: "#e94560",
                                opacity: 0.5,
                                borderRadius: 8,
                            }}
                        />
                        <View
                            style={{
                                position: "absolute",
                                left: 60,
                                top: 0,
                                width: 120,
                                height: 120,
                                backgroundColor: "#e94560",
                                opacity: 0.5,
                                borderRadius: 8,
                            }}
                        />
                    </CheckeredPanel>
                </Section>
            </View>

            <View style={{ flexDirection: "row", gap: 48 }}>
                {/* Nested opacity groups */}
                <Section title="Nested opacity (0.5 x 0.7 = 0.35)">
                    <CheckeredPanel width={200} height={120}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                opacity: 0.5,
                                width: 200,
                                height: 120,
                            }}
                        >
                            <View
                                style={{
                                    opacity: 0.7,
                                    width: 200,
                                    height: 120,
                                }}
                            >
                                <View
                                    style={{
                                        width: 200,
                                        height: 120,
                                        backgroundColor: "#3b82f6",
                                        borderRadius: 8,
                                    }}
                                />
                            </View>
                        </View>
                    </CheckeredPanel>
                </Section>

                {/* Opacity + rounded corners + shadow */}
                <Section title="Opacity + shadow + rounded corners">
                    <CheckeredPanel width={230} height={140}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                opacity: 0.6,
                                width: 230,
                                height: 140,
                            }}
                        >
                            <View
                                style={{
                                    position: "absolute",
                                    left: 10,
                                    top: 5,
                                    width: 200,
                                    height: 120,
                                    backgroundColor: "#22c55e",
                                    borderRadius: 16,
                                    boxShadow: {
                                        offsetX: 6,
                                        offsetY: 6,
                                        blurRadius: 16,
                                        spreadRadius: 0,
                                        color: "#00000080",
                                    },
                                }}
                            />
                        </View>
                    </CheckeredPanel>
                </Section>

                {/* Gradient at full opacity (reference) */}
                <Section title="Gradient at 100% (reference)">
                    <CheckeredPanel width={200} height={120}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                width: 120,
                                height: 120,
                                backgroundGradient: "linear-gradient(135deg, #667eea, #764ba2)",
                                borderRadius: 8,
                            }}
                        />
                        <View
                            style={{
                                position: "absolute",
                                left: 60,
                                top: 0,
                                width: 120,
                                height: 120,
                                backgroundGradient: "linear-gradient(135deg, #667eea, #764ba2)",
                                borderRadius: 8,
                            }}
                        />
                    </CheckeredPanel>
                </Section>

                {/* Opacity + gradient */}
                <Section title="Gradient at 50% (group compositing)">
                    <CheckeredPanel width={200} height={120}>
                        <View
                            style={{
                                position: "absolute",
                                left: 0,
                                top: 0,
                                opacity: 0.5,
                                width: 200,
                                height: 120,
                            }}
                        >
                            <View
                                style={{
                                    position: "absolute",
                                    left: 0,
                                    top: 0,
                                    width: 120,
                                    height: 120,
                                    backgroundGradient: "linear-gradient(135deg, #667eea, #764ba2)",
                                    borderRadius: 8,
                                }}
                            />
                            <View
                                style={{
                                    position: "absolute",
                                    left: 60,
                                    top: 0,
                                    width: 120,
                                    height: 120,
                                    backgroundGradient: "linear-gradient(135deg, #667eea, #764ba2)",
                                    borderRadius: 8,
                                }}
                            />
                        </View>
                    </CheckeredPanel>
                </Section>
            </View>

            <Text style={{ color: "#cccccc", fontSize: 12 }}>
                The middle example in the top row should show uniform color across the overlap.
                The right example shows the artifact when each child has its own opacity.
                The checkerboard pattern shows through transparent areas.
            </Text>
        </View>
    )
}

createApp(<CompositingDemo />, { nativeTitlebar: true })
