// Blur & Backdrop Blur Demo
// Visual showcase of content blur and frosted glass (backdrop blur) effects.

import React, { useState } from "react"
import { createApp, View, Text, Pressable, ScrollView } from "magerie-react"

const CHECKER_SIZE = 10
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

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 8 }}>
            <Text style={{ color: "#ffffff", fontSize: 14, fontWeight: "bold" }}>{title}</Text>
            {description && <Text style={{ color: "#999999", fontSize: 11 }}>{description}</Text>}
            {children}
        </View>
    )
}

function ContentBlurDemo() {
    return (
        <View style={{ gap: 24 }}>
            <Text style={{ color: "#e8a838", fontSize: 16, fontWeight: "bold" }}>
                Content Blur (blur)
            </Text>
            <Text style={{ color: "#cccccc", fontSize: 12 }}>
                Blurs the element and all its children. Like applying a Gaussian blur filter.
            </Text>

            <View style={{ flexDirection: "row", gap: 32, flexWrap: "wrap" }}>
                {/* No blur reference */}
                <Section title="No blur (reference)">
                    <View style={{ width: 160, height: 160, position: "relative" }}>
                        <Checkerboard width={160} height={160} />
                        <View style={{
                            position: "absolute", left: 30, top: 30,
                            width: 100, height: 100,
                            backgroundColor: "#e94560", borderRadius: 12,
                        }} />
                    </View>
                </Section>

                {/* Blur 3 */}
                <Section title="blur: 3" description="Subtle softening">
                    <View style={{ width: 160, height: 160, position: "relative" }}>
                        <Checkerboard width={160} height={160} />
                        <View style={{
                            position: "absolute", left: 30, top: 30,
                            blur: 3,
                            width: 100, height: 100,
                        }}>
                            <View style={{
                                width: 100, height: 100,
                                backgroundColor: "#e94560", borderRadius: 12,
                            }} />
                        </View>
                    </View>
                </Section>

                {/* Blur 8 */}
                <Section title="blur: 8" description="Medium blur">
                    <View style={{ width: 160, height: 160, position: "relative" }}>
                        <Checkerboard width={160} height={160} />
                        <View style={{
                            position: "absolute", left: 30, top: 30,
                            blur: 8,
                            width: 100, height: 100,
                        }}>
                            <View style={{
                                width: 100, height: 100,
                                backgroundColor: "#e94560", borderRadius: 12,
                            }} />
                        </View>
                    </View>
                </Section>

                {/* Blur 20 */}
                <Section title="blur: 20" description="Heavy blur">
                    <View style={{ width: 160, height: 160, position: "relative" }}>
                        <Checkerboard width={160} height={160} />
                        <View style={{
                            position: "absolute", left: 30, top: 30,
                            blur: 20,
                            width: 100, height: 100,
                        }}>
                            <View style={{
                                width: 100, height: 100,
                                backgroundColor: "#e94560", borderRadius: 12,
                            }} />
                        </View>
                    </View>
                </Section>

                {/* Blur on text */}
                <Section title="Blurred text" description="blur: 4 on text content">
                    <View style={{ width: 160, height: 160, position: "relative", backgroundColor: "#1e1e3a" }}>
                        <View style={{
                            position: "absolute", left: 10, top: 20,
                            blur: 4, width: 140, height: 120,
                        }}>
                            <Text style={{ color: "#ffffff", fontSize: 16, fontWeight: "bold" }}>Hello World</Text>
                            <Text style={{ color: "#e94560", fontSize: 12, marginTop: 8 }}>This text is blurred</Text>
                            <View style={{
                                marginTop: 12, width: 80, height: 40,
                                backgroundColor: "#3b82f6", borderRadius: 6,
                            }} />
                        </View>
                    </View>
                </Section>

                {/* Blur + opacity */}
                <Section title="blur: 10 + opacity: 0.5" description="Combined effects">
                    <View style={{ width: 160, height: 160, position: "relative" }}>
                        <Checkerboard width={160} height={160} />
                        <View style={{
                            position: "absolute", left: 30, top: 30,
                            blur: 10, opacity: 0.5,
                            width: 100, height: 100,
                        }}>
                            <View style={{
                                width: 100, height: 100,
                                backgroundColor: "#22c55e", borderRadius: 12,
                            }} />
                        </View>
                    </View>
                </Section>
            </View>
        </View>
    )
}

function BackdropBlurDemo() {
    return (
        <View style={{ gap: 24 }}>
            <Text style={{ color: "#e8a838", fontSize: 16, fontWeight: "bold" }}>
                Backdrop Blur (backdropBlur)
            </Text>
            <Text style={{ color: "#cccccc", fontSize: 12 }}>
                Blurs everything behind the element - frosted glass effect. Best with semi-transparent backgrounds.
            </Text>

            <View style={{ flexDirection: "row", gap: 32, flexWrap: "wrap" }}>
                {/* Backdrop blur on colorful background */}
                <Section title="Frosted glass over colors" description="backdropBlur: 15">
                    <View style={{ width: 240, height: 180, position: "relative", overflow: "hidden", borderRadius: 8 }}>
                        {/* Colorful background */}
                        <View style={{ position: "absolute", left: 0, top: 0, width: 240, height: 180 }}>
                            <View style={{ position: "absolute", left: 10, top: 10, width: 80, height: 80, backgroundColor: "#e94560", borderRadius: 40 }} />
                            <View style={{ position: "absolute", left: 60, top: 40, width: 80, height: 80, backgroundColor: "#3b82f6", borderRadius: 40 }} />
                            <View style={{ position: "absolute", left: 140, top: 20, width: 80, height: 80, backgroundColor: "#22c55e", borderRadius: 40 }} />
                            <View style={{ position: "absolute", left: 100, top: 90, width: 80, height: 80, backgroundColor: "#e8a838", borderRadius: 40 }} />
                        </View>
                        {/* Frosted panel */}
                        <View style={{
                            position: "absolute", left: 40, top: 40,
                            width: 160, height: 100,
                            backdropBlur: 15,
                            backgroundColor: "rgba(255,255,255,0.15)",
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: "rgba(255,255,255,0.2)",
                        }}>
                            <View style={{ padding: 12 }}>
                                <Text style={{ color: "#ffffff", fontSize: 13, fontWeight: "bold" }}>Frosted Glass</Text>
                                <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 11, marginTop: 4 }}>Content on top stays sharp</Text>
                            </View>
                        </View>
                    </View>
                </Section>

                {/* Comparison: no blur vs backdrop blur */}
                <Section title="No backdrop blur (comparison)" description="Same layout, no blur">
                    <View style={{ width: 240, height: 180, position: "relative", overflow: "hidden", borderRadius: 8 }}>
                        <View style={{ position: "absolute", left: 0, top: 0, width: 240, height: 180 }}>
                            <View style={{ position: "absolute", left: 10, top: 10, width: 80, height: 80, backgroundColor: "#e94560", borderRadius: 40 }} />
                            <View style={{ position: "absolute", left: 60, top: 40, width: 80, height: 80, backgroundColor: "#3b82f6", borderRadius: 40 }} />
                            <View style={{ position: "absolute", left: 140, top: 20, width: 80, height: 80, backgroundColor: "#22c55e", borderRadius: 40 }} />
                            <View style={{ position: "absolute", left: 100, top: 90, width: 80, height: 80, backgroundColor: "#e8a838", borderRadius: 40 }} />
                        </View>
                        <View style={{
                            position: "absolute", left: 40, top: 40,
                            width: 160, height: 100,
                            backgroundColor: "rgba(255,255,255,0.15)",
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: "rgba(255,255,255,0.2)",
                        }}>
                            <View style={{ padding: 12 }}>
                                <Text style={{ color: "#ffffff", fontSize: 13, fontWeight: "bold" }}>No Blur</Text>
                                <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 11, marginTop: 4 }}>Colors bleed through clearly</Text>
                            </View>
                        </View>
                    </View>
                </Section>

                {/* Backdrop blur on checkerboard */}
                <Section title="Over checkerboard" description="backdropBlur: 10">
                    <View style={{ width: 200, height: 180, position: "relative", overflow: "hidden", borderRadius: 8 }}>
                        <Checkerboard width={200} height={180} />
                        <Text style={{ color: "#ff6b6b", fontSize: 24, fontWeight: "bold", position: "absolute", left: 10, top: 10 }}>
                            SHARP
                        </Text>
                        <Text style={{ color: "#6bff6b", fontSize: 24, fontWeight: "bold", position: "absolute", left: 10, top: 140 }}>
                            TEXT
                        </Text>
                        <View style={{
                            position: "absolute", left: 30, top: 50,
                            width: 140, height: 80,
                            backdropBlur: 10,
                            backgroundColor: "rgba(0,0,0,0.2)",
                            borderRadius: 8,
                        }}>
                            <View style={{ padding: 8 }}>
                                <Text style={{ color: "#ffffff", fontSize: 11 }}>Blurred area</Text>
                            </View>
                        </View>
                    </View>
                </Section>
            </View>

            {/* Edge cases: border radius vs no border radius */}
            <Text style={{ color: "#e8a838", fontSize: 14, fontWeight: "bold", marginTop: 16 }}>
                Edge Cases: Blur Clipping
            </Text>
            <Text style={{ color: "#cccccc", fontSize: 12 }}>
                Blur should not bleed beyond the element bounds. Compare with/without borderRadius.
            </Text>

            <View style={{ flexDirection: "row", gap: 32, flexWrap: "wrap" }}>
                {/* Titlebar-style: full-width, NO border radius */}
                <Section title="No borderRadius (titlebar)" description="backdropBlur: 12, borderRadius: 0">
                    <View style={{ width: 400, height: 120, position: "relative", overflow: "hidden" }}>
                        {/* Colorful background — sharp horizontal bands */}
                        <View style={{ position: "absolute", left: 0, top: 0, width: 400, height: 40, backgroundColor: "#e94560" }} />
                        <View style={{ position: "absolute", left: 0, top: 40, width: 400, height: 40, backgroundColor: "#3b82f6" }} />
                        <View style={{ position: "absolute", left: 0, top: 80, width: 400, height: 40, backgroundColor: "#22c55e" }} />
                        {/* Frosted titlebar — no border radius */}
                        <View style={{
                            position: "absolute", left: 0, top: 0,
                            width: 400, height: 40,
                            backdropBlur: 12,
                            backgroundColor: "rgba(13, 13, 20, 0.7)",
                        }}>
                            <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 16 }}>
                                <Text style={{ color: "#ffffff", fontSize: 13 }}>Titlebar (borderRadius: 0)</Text>
                            </View>
                        </View>
                    </View>
                </Section>

                {/* Same but WITH border radius for comparison */}
                <Section title="With borderRadius (titlebar)" description="backdropBlur: 12, borderRadius: 8">
                    <View style={{ width: 400, height: 120, position: "relative", overflow: "hidden" }}>
                        <View style={{ position: "absolute", left: 0, top: 0, width: 400, height: 40, backgroundColor: "#e94560" }} />
                        <View style={{ position: "absolute", left: 0, top: 40, width: 400, height: 40, backgroundColor: "#3b82f6" }} />
                        <View style={{ position: "absolute", left: 0, top: 80, width: 400, height: 40, backgroundColor: "#22c55e" }} />
                        <View style={{
                            position: "absolute", left: 0, top: 0,
                            width: 400, height: 40,
                            backdropBlur: 12,
                            backgroundColor: "rgba(13, 13, 20, 0.7)",
                            borderRadius: 8,
                        }}>
                            <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 16 }}>
                                <Text style={{ color: "#ffffff", fontSize: 13 }}>Titlebar (borderRadius: 8)</Text>
                            </View>
                        </View>
                    </View>
                </Section>

                {/* Small panel, no border radius */}
                <Section title="Small panel, no radius" description="backdropBlur: 15, borderRadius: 0">
                    <View style={{ width: 200, height: 200, position: "relative", overflow: "hidden" }}>
                        <Checkerboard width={200} height={200} />
                        <View style={{ position: "absolute", left: 20, top: 20, width: 80, height: 80, backgroundColor: "#e94560", borderRadius: 40 }} />
                        <View style={{ position: "absolute", left: 100, top: 80, width: 80, height: 80, backgroundColor: "#3b82f6", borderRadius: 40 }} />
                        <View style={{
                            position: "absolute", left: 40, top: 60,
                            width: 120, height: 80,
                            backdropBlur: 15,
                            backgroundColor: "rgba(255,255,255,0.1)",
                            borderWidth: 1,
                            borderColor: "rgba(255,255,255,0.3)",
                        }}>
                            <View style={{ padding: 8 }}>
                                <Text style={{ color: "#ffffff", fontSize: 11 }}>No radius</Text>
                            </View>
                        </View>
                    </View>
                </Section>

                {/* Same panel WITH border radius */}
                <Section title="Small panel, with radius" description="backdropBlur: 15, borderRadius: 12">
                    <View style={{ width: 200, height: 200, position: "relative", overflow: "hidden" }}>
                        <Checkerboard width={200} height={200} />
                        <View style={{ position: "absolute", left: 20, top: 20, width: 80, height: 80, backgroundColor: "#e94560", borderRadius: 40 }} />
                        <View style={{ position: "absolute", left: 100, top: 80, width: 80, height: 80, backgroundColor: "#3b82f6", borderRadius: 40 }} />
                        <View style={{
                            position: "absolute", left: 40, top: 60,
                            width: 120, height: 80,
                            backdropBlur: 15,
                            backgroundColor: "rgba(255,255,255,0.1)",
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: "rgba(255,255,255,0.3)",
                        }}>
                            <View style={{ padding: 8 }}>
                                <Text style={{ color: "#ffffff", fontSize: 11 }}>With radius</Text>
                            </View>
                        </View>
                    </View>
                </Section>
            </View>
        </View>
    )
}

function InteractiveDemo() {
    const [blurAmount, setBlurAmount] = useState(0)
    const blurSteps = [0, 2, 5, 10, 20, 40]

    return (
        <View style={{ gap: 24 }}>
            <Text style={{ color: "#e8a838", fontSize: 16, fontWeight: "bold" }}>
                Interactive
            </Text>

            <View style={{ flexDirection: "row", gap: 12 }}>
                {blurSteps.map(step => (
                    <Pressable
                        key={step}
                        onPress={() => setBlurAmount(step)}
                        style={({ hovered, pressed }) => ({
                            paddingHorizontal: 12, paddingVertical: 6,
                            backgroundColor: blurAmount === step ? "#3b82f6" : hovered ? "#333355" : "#2a2a3a",
                            borderRadius: 6,
                            opacity: pressed ? 0.8 : 1,
                        })}
                    >
                        <Text style={{ color: "#ffffff", fontSize: 12 }}>
                            {step === 0 ? "None" : `blur: ${step}`}
                        </Text>
                    </Pressable>
                ))}
            </View>

            <View style={{ flexDirection: "row", gap: 32 }}>
                <View style={{ width: 240, height: 180, position: "relative", overflow: "hidden", borderRadius: 8 }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: 240, height: 180, backgroundColor: "#1e1e3a" }}>
                        <View style={{ position: "absolute", left: 20, top: 20, width: 60, height: 60, backgroundColor: "#e94560", borderRadius: 8 }} />
                        <View style={{ position: "absolute", left: 100, top: 10, width: 60, height: 60, backgroundColor: "#3b82f6", borderRadius: 30 }} />
                        <View style={{ position: "absolute", left: 160, top: 50, width: 60, height: 60, backgroundColor: "#22c55e", borderRadius: 8 }} />
                        <Text style={{ color: "#ffffff", fontSize: 14, position: "absolute", left: 20, top: 100 }}>Hello World</Text>
                        <View style={{ position: "absolute", left: 20, top: 130, width: 200, height: 3, backgroundColor: "#e8a838" }} />
                        <View style={{ position: "absolute", left: 20, top: 140, width: 150, height: 3, backgroundColor: "#764ba2" }} />
                        <View style={{ position: "absolute", left: 20, top: 150, width: 100, height: 3, backgroundColor: "#667eea" }} />
                    </View>
                    {/* Content blur overlay */}
                    {blurAmount > 0 && (
                        <View style={{
                            position: "absolute", left: 0, top: 0,
                            width: 240, height: 180,
                            blur: blurAmount,
                        }}>
                            {/* Re-render the same content inside the blur container */}
                            <View style={{ width: 240, height: 180, backgroundColor: "#1e1e3a" }}>
                                <View style={{ position: "absolute", left: 20, top: 20, width: 60, height: 60, backgroundColor: "#e94560", borderRadius: 8 }} />
                                <View style={{ position: "absolute", left: 100, top: 10, width: 60, height: 60, backgroundColor: "#3b82f6", borderRadius: 30 }} />
                                <View style={{ position: "absolute", left: 160, top: 50, width: 60, height: 60, backgroundColor: "#22c55e", borderRadius: 8 }} />
                                <Text style={{ color: "#ffffff", fontSize: 14, position: "absolute", left: 20, top: 100 }}>Hello World</Text>
                                <View style={{ position: "absolute", left: 20, top: 130, width: 200, height: 3, backgroundColor: "#e8a838" }} />
                                <View style={{ position: "absolute", left: 20, top: 140, width: 150, height: 3, backgroundColor: "#764ba2" }} />
                                <View style={{ position: "absolute", left: 20, top: 150, width: 100, height: 3, backgroundColor: "#667eea" }} />
                            </View>
                        </View>
                    )}
                </View>

                <View style={{ width: 240, height: 180, position: "relative", overflow: "hidden", borderRadius: 8 }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: 240, height: 180, backgroundColor: "#1e1e3a" }}>
                        <View style={{ position: "absolute", left: 20, top: 20, width: 60, height: 60, backgroundColor: "#e94560", borderRadius: 8 }} />
                        <View style={{ position: "absolute", left: 100, top: 10, width: 60, height: 60, backgroundColor: "#3b82f6", borderRadius: 30 }} />
                        <View style={{ position: "absolute", left: 160, top: 50, width: 60, height: 60, backgroundColor: "#22c55e", borderRadius: 8 }} />
                        <Text style={{ color: "#ffffff", fontSize: 14, position: "absolute", left: 20, top: 100 }}>Hello World</Text>
                        <View style={{ position: "absolute", left: 20, top: 130, width: 200, height: 3, backgroundColor: "#e8a838" }} />
                        <View style={{ position: "absolute", left: 20, top: 140, width: 150, height: 3, backgroundColor: "#764ba2" }} />
                        <View style={{ position: "absolute", left: 20, top: 150, width: 100, height: 3, backgroundColor: "#667eea" }} />
                    </View>
                    {/* Backdrop blur panel in the center */}
                    <View style={{
                        position: "absolute", left: 40, top: 30,
                        width: 160, height: 120,
                        backdropBlur: blurAmount > 0 ? blurAmount : 0,
                        backgroundColor: blurAmount > 0 ? "rgba(255,255,255,0.1)" : "transparent",
                        borderRadius: 12,
                        borderWidth: blurAmount > 0 ? 1 : 0,
                        borderColor: "rgba(255,255,255,0.2)",
                    }}>
                        {blurAmount > 0 && (
                            <View style={{ padding: 12 }}>
                                <Text style={{ color: "#ffffff", fontSize: 12, fontWeight: "bold" }}>Backdrop</Text>
                                <Text style={{ color: "rgba(255,255,255,0.7)", fontSize: 10, marginTop: 4 }}>backdropBlur: {blurAmount}</Text>
                            </View>
                        )}
                    </View>
                </View>
            </View>

            <View style={{ flexDirection: "row", gap: 32 }}>
                <Text style={{ color: "#999999", fontSize: 11, width: 240 }}>Content blur (left): blurs element + children</Text>
                <Text style={{ color: "#999999", fontSize: 11, width: 240 }}>Backdrop blur (right): blurs what's behind</Text>
            </View>
        </View>
    )
}

function BlurDemo() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            <ScrollView style={{ flex: 1 }}>
                <View style={{ padding: 32, gap: 40 }}>
                    <Text style={{ color: "#ffffff", fontSize: 22, fontWeight: "bold" }}>
                        Blur & Backdrop Blur
                    </Text>

                    <ContentBlurDemo />
                    <BackdropBlurDemo />
                    <InteractiveDemo />
                </View>
            </ScrollView>
        </View>
    )
}

createApp(<BlurDemo />, { nativeTitlebar: true })
