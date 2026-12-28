// Slider Example - Demonstrates the Slider component and Blender-style NumberControl

import React, { useState } from "react"
import { createApp, View, Text } from "magerie-react"
import { Slider } from "../../components"
import { NumberControl } from "../../node-graph"

function SliderExample() {
    // Single value sliders
    const [basicValue, setBasicValue] = useState(50)
    const [withButtons, setWithButtons] = useState(0.5)
    const [stepped, setStepped] = useState(5)

    // Range slider
    const [rangeValue, setRangeValue] = useState<[number, number]>([25, 75])

    // Custom formatted
    const [percent, setPercent] = useState(0.65)

    // NumberControl demos
    const [numSlider, setNumSlider] = useState(0.5)
    const [numUnbounded, setNumUnbounded] = useState(100)
    const [numInt, setNumInt] = useState(5)

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 40 }}>
            <Text style={{ color: "#ffffff", fontSize: 24, marginBottom: 30, fontWeight: "bold" }}>
                Slider & NumberControl
            </Text>

            {/* NumberControl demos */}
            <Section title="NumberControl (Blender-style)">
                <Text style={{ color: "#ccc", fontSize: 12, marginBottom: 8 }}>
                    Click to edit, drag to change. Shift=fine.
                </Text>
                <View style={{ width: 200, gap: 4 }}>
                    <NumberControl
                        label="Opacity"
                        value={numSlider}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={(v) => setNumSlider(v)}
                    />
                    <NumberControl
                        label="Width"
                        value={numInt}
                        min={1}
                        max={20}
                        step={1}
                        onChange={(v) => setNumInt(v)}
                    />
                    <NumberControl
                        label="Offset"
                        value={numUnbounded}
                        step={1}
                        onChange={(v) => setNumUnbounded(v)}
                    />
                </View>
            </Section>

            {/* Basic slider */}
            <Section title="Basic Slider">
                <Text style={{ color: "#ccc", fontSize: 12, marginBottom: 8 }}>
                    Click and drag to change value. Value: {basicValue}
                </Text>
                <Slider
                    value={basicValue}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(v) => setBasicValue(v as number)}
                />
            </Section>

            {/* With +/- buttons */}
            <Section title="With Buttons">
                <Text style={{ color: "#ccc", fontSize: 12, marginBottom: 8 }}>
                    Use buttons or drag. Value: {withButtons.toFixed(2)}
                </Text>
                <Slider
                    value={withButtons}
                    min={0}
                    max={1}
                    step={0.01}
                    showButtons
                    onChange={(v) => setWithButtons(v as number)}
                />
            </Section>

            {/* Stepped slider */}
            <Section title="Stepped (step=5)">
                <Text style={{ color: "#ccc", fontSize: 12, marginBottom: 8 }}>
                    Snaps to multiples of 5. Value: {stepped}
                </Text>
                <Slider
                    value={stepped}
                    min={0}
                    max={50}
                    step={5}
                    showButtons
                    onChange={(v) => setStepped(v as number)}
                />
            </Section>

            {/* Range slider */}
            <Section title="Range Slider">
                <Text style={{ color: "#ccc", fontSize: 12, marginBottom: 8 }}>
                    Click near a handle to drag it. Range: {rangeValue[0]} – {rangeValue[1]}
                </Text>
                <Slider
                    value={rangeValue}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(v) => setRangeValue(v as [number, number])}
                />
            </Section>

            {/* Custom format */}
            <Section title="Custom Format (percentage)">
                <Text style={{ color: "#ccc", fontSize: 12, marginBottom: 8 }}>
                    formatValue shows as percentage
                </Text>
                <Slider
                    value={percent}
                    min={0}
                    max={1}
                    step={0.01}
                    formatValue={(v) => `${Math.round((v as number) * 100)}%`}
                    onChange={(v) => setPercent(v as number)}
                />
            </Section>

            {/* Different heights */}
            <Section title="Different Heights">
                <View style={{ gap: 12 }}>
                    <Text style={{ color: "#ccc", fontSize: 10 }}>h=16</Text>
                    <Slider value={50} min={0} max={100} height={16} onChange={() => {}} />
                    <Text style={{ color: "#ccc", fontSize: 10 }}>h=20</Text>
                    <Slider value={50} min={0} max={100} height={20} onChange={() => {}} />
                    <Text style={{ color: "#ccc", fontSize: 10 }}>h=24</Text>
                    <Slider value={50} min={0} max={100} height={24} onChange={() => {}} />
                </View>
            </Section>
        </View>
    )
}

// Section helper component
function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ marginBottom: 24 }}>
            <Text style={{ color: "#e94560", fontSize: 14, marginBottom: 8, fontWeight: "semibold" }}>
                {title}
            </Text>
            {children}
        </View>
    )
}

createApp(<SliderExample />, { nativeTitlebar: true })
