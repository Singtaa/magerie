// Visual Inspection API Demo
// Demonstrates the new testing APIs: getStyle, readPixel, captureScreenshot

import React, { useState, useCallback } from "react"
import { createApp, View, Text, Pressable } from "magerie-react"

declare const magerie: {
    findElementByTestId(testId: string): any
    flushLayout(): void
    captureScreenshot(path: string): boolean
    readPixel(x: number, y: number): { r: number; g: number; b: number; a: number } | null
    fs?: { tempDir: string }
}

function ColorSwatch({ color, label }: { color: string; label: string }) {
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
                style={{
                    width: 24,
                    height: 24,
                    backgroundColor: color,
                    borderRadius: 4,
                    borderWidth: 1,
                    borderColor: "#ffffff40",
                }}
            />
            <Text style={{ color: "#ffffff", fontSize: 12 }}>{label}</Text>
        </View>
    )
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
    const [hovered, setHovered] = useState(false)
    const [pressed, setPressed] = useState(false)

    return (
        <Pressable
            onPress={onPress}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onPressIn={() => setPressed(true)}
            onPressOut={() => setPressed(false)}
            style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                backgroundColor: pressed ? "#1d4ed8" : hovered ? "#3b82f6" : "#2563eb",
                borderRadius: 6,
            }}
        >
            <Text style={{ color: "#ffffff", fontSize: 13, fontWeight: 600 }}>{label}</Text>
        </Pressable>
    )
}

function VisualInspectionDemo() {
    const [inspectionResult, setInspectionResult] = useState<string>("")
    const [pixelColor, setPixelColor] = useState<{ r: number; g: number; b: number; a: number } | null>(null)
    const [lastClickPos, setLastClickPos] = useState<{ x: number; y: number } | null>(null)

    const inspectRedBox = useCallback(() => {
        const elem = magerie.findElementByTestId("red-box")
        if (elem) {
            const bg = elem.getStyle("backgroundColor")
            const radius = elem.getStyle("borderRadius")
            const rect = elem.getScreenRect()
            setInspectionResult(
                `Red Box:\n` +
                `  backgroundColor: ${bg}\n` +
                `  borderRadius: ${radius}\n` +
                `  position: (${rect.x}, ${rect.y})\n` +
                `  size: ${rect.width}x${rect.height}`
            )
        }
    }, [])

    const inspectShadowBox = useCallback(() => {
        const elem = magerie.findElementByTestId("shadow-box")
        if (elem) {
            const bg = elem.getStyle("backgroundColor")
            const hasShadow = elem.getStyle("hasBoxShadow")
            const shadow = elem.getStyle("boxShadow")
            setInspectionResult(
                `Shadow Box:\n` +
                `  backgroundColor: ${bg}\n` +
                `  hasBoxShadow: ${hasShadow}\n` +
                `  shadow.offsetX: ${shadow?.offsetX}\n` +
                `  shadow.offsetY: ${shadow?.offsetY}\n` +
                `  shadow.blurRadius: ${shadow?.blurRadius}\n` +
                `  shadow.color.hex: ${shadow?.color?.hex}`
            )
        }
    }, [])

    const inspectGradientBox = useCallback(() => {
        const elem = magerie.findElementByTestId("gradient-box")
        if (elem) {
            const hasGradient = elem.getStyle("hasLinearGradient")
            const gradient = elem.getStyle("linearGradient")
            const stops = gradient?.stops?.map((s: any) => `${s.color.hex} @ ${s.position}`).join(", ")
            setInspectionResult(
                `Gradient Box:\n` +
                `  hasLinearGradient: ${hasGradient}\n` +
                `  angle: ${gradient?.angle}°\n` +
                `  stops: ${stops}`
            )
        }
    }, [])

    const inspectGlowBox = useCallback(() => {
        const elem = magerie.findElementByTestId("glow-box")
        if (elem) {
            const bg = elem.getStyle("backgroundColor")
            const hasGlow = elem.getStyle("hasGlow")
            const glow = elem.getStyle("glow")
            setInspectionResult(
                `Glow Box:\n` +
                `  backgroundColor: ${bg}\n` +
                `  hasGlow: ${hasGlow}\n` +
                `  glow.radius: ${glow?.radius}\n` +
                `  glow.color.hex: ${glow?.color?.hex}`
            )
        }
    }, [])

    const takeScreenshot = useCallback(() => {
        const tempDir = typeof magerie.fs !== "undefined" ? magerie.fs.tempDir : "/tmp"
        const path = `${tempDir}/magerie-visual-demo.png`
        const success = magerie.captureScreenshot(path)
        if (success) {
            setInspectionResult(`Screenshot saved to:\n${path}`)
        } else {
            setInspectionResult(`Screenshot failed!\n(Drawable may not be available)`)
        }
    }, [])

    const handlePointerDown = useCallback((e: any) => {
        const x = Math.round(e.x)
        const y = Math.round(e.y)
        setLastClickPos({ x, y })

        const pixel = magerie.readPixel(x, y)
        setPixelColor(pixel)

        if (pixel) {
            const hex = `#${pixel.r.toString(16).padStart(2, "0")}${pixel.g.toString(16).padStart(2, "0")}${pixel.b.toString(16).padStart(2, "0")}`
            setInspectionResult(
                `Pixel at (${x}, ${y}):\n` +
                `  R: ${pixel.r}\n` +
                `  G: ${pixel.g}\n` +
                `  B: ${pixel.b}\n` +
                `  A: ${pixel.a}\n` +
                `  Hex: ${hex}`
            )
        } else {
            setInspectionResult(`readPixel(${x}, ${y}) returned null\n(Drawable may not be available)`)
        }
    }, [])

    return (
        <View style={{ flex: 1, backgroundColor: "#0f0f1a", padding: 20 }}>
            <Text style={{ color: "#ffffff", fontSize: 18, fontWeight: "bold", marginBottom: 16 }}>
                Visual Inspection API Demo
            </Text>

            <View style={{ flexDirection: "row", gap: 24 }}>
                {/* Left panel: Sample elements */}
                <View style={{ gap: 16 }}>
                    <Text style={{ color: "#888888", fontSize: 12, marginBottom: 4 }}>
                        SAMPLE ELEMENTS (click to read pixel)
                    </Text>

                    <View
                        testID="click-area"
                        onPointerDown={handlePointerDown}
                        style={{ gap: 12, padding: 16, backgroundColor: "#1a1a2e", borderRadius: 8 }}
                    >
                        {/* Red box */}
                        <View
                            testID="red-box"
                            style={{
                                width: 120,
                                height: 60,
                                backgroundColor: "#e94560",
                                borderRadius: 8,
                            }}
                        />

                        {/* Shadow box */}
                        <View
                            testID="shadow-box"
                            style={{
                                width: 120,
                                height: 60,
                                backgroundColor: "#22c55e",
                                borderRadius: 8,
                                boxShadow: {
                                    offsetX: 4,
                                    offsetY: 4,
                                    blurRadius: 12,
                                    spreadRadius: 0,
                                    color: "#00000080",
                                },
                            }}
                        />

                        {/* Gradient box */}
                        <View
                            testID="gradient-box"
                            style={{
                                width: 120,
                                height: 60,
                                borderRadius: 8,
                                backgroundGradient: {
                                    type: "linear",
                                    angle: 45,
                                    colors: ["#8b5cf6", "#ec4899"],
                                },
                            }}
                        />

                        {/* Glow box */}
                        <View
                            testID="glow-box"
                            style={{
                                width: 120,
                                height: 60,
                                backgroundColor: "#3b82f6",
                                borderRadius: 8,
                                glow: {
                                    radius: 16,
                                    color: "#3b82f680",
                                },
                            }}
                        />
                    </View>
                </View>

                {/* Middle panel: Inspection buttons */}
                <View style={{ gap: 12 }}>
                    <Text style={{ color: "#888888", fontSize: 12, marginBottom: 4 }}>
                        INSPECT WITH getStyle()
                    </Text>

                    <Button label="Inspect Red Box" onPress={inspectRedBox} />
                    <Button label="Inspect Shadow Box" onPress={inspectShadowBox} />
                    <Button label="Inspect Gradient Box" onPress={inspectGradientBox} />
                    <Button label="Inspect Glow Box" onPress={inspectGlowBox} />

                    <View style={{ height: 16 }} />

                    <Text style={{ color: "#888888", fontSize: 12, marginBottom: 4 }}>
                        SCREENSHOT
                    </Text>
                    <Button label="Take Screenshot" onPress={takeScreenshot} />
                </View>

                {/* Right panel: Results */}
                <View style={{ flex: 1, gap: 12 }}>
                    <Text style={{ color: "#888888", fontSize: 12 }}>
                        INSPECTION RESULT
                    </Text>

                    <View
                        style={{
                            flex: 1,
                            backgroundColor: "#1a1a2e",
                            borderRadius: 8,
                            padding: 16,
                        }}
                    >
                        <Text
                            style={{
                                color: "#22c55e",
                                fontSize: 12,
                                fontFamily: "monospace",
                            }}
                        >
                            {inspectionResult || "Click a button or click on an element to inspect..."}
                        </Text>
                    </View>

                    {/* Pixel color preview */}
                    {lastClickPos && (
                        <View style={{ gap: 8 }}>
                            <Text style={{ color: "#888888", fontSize: 12 }}>
                                LAST PIXEL READ
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                                {pixelColor && (
                                    <ColorSwatch
                                        color={`rgb(${pixelColor.r}, ${pixelColor.g}, ${pixelColor.b})`}
                                        label={`(${lastClickPos.x}, ${lastClickPos.y})`}
                                    />
                                )}
                            </View>
                        </View>
                    )}
                </View>
            </View>

            {/* Footer */}
            <View style={{ marginTop: 16 }}>
                <Text style={{ color: "#666666", fontSize: 11 }}>
                    Note: readPixel and captureScreenshot require an active drawable. They work during interactive use but may fail in automated tests.
                </Text>
            </View>
        </View>
    )
}

createApp(<VisualInspectionDemo />, { nativeTitlebar: true })
