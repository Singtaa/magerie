// Property Panel Recipe
//
// One properties card from the kit (js/src/components/property-panel/):
// every field one row shape, sections, key marks, a colour, a choice, axes
// and the Shown switch. The Scene editor composes its column this way.
//
// Run: ./run.sh property-panel
// Paired test: js/tests/property-panel.test.tsx

import React, { useState } from "react"
import { createApp, View, Text } from "magerie-react"
import { PropertyCard, PropertyRow, PropertySection, PropertyValue, PropertyAxes, PropertySwitch, PropertyNumber, PropertyPercent } from "../../components"
import type { PropertyAnchor, PropertyKeyMark } from "../../components"
import { ThemeProvider, carbonTheme, useColors, useSpacing, useTypography } from "../../theme"
import { registerUiIcons } from "../../components"

const PANEL_WIDTH = 300

function PropertyPanelRecipe() {
    const colors = useColors()
    const spacing = useSpacing()
    const t = useTypography()
    const [shown, setShown] = useState(true)
    const [strength, setStrength] = useState(2.5)
    const [opacity, setOpacity] = useState(0.8)
    const [turnKey, setTurnKey] = useState<PropertyKeyMark>("on")
    const [pressed, setPressed] = useState("Press a value box")
    const say = (what: string) => (a: PropertyAnchor) => setPressed(`${what} at ${Math.round(a.x)}, ${Math.round(a.y)}`)
    return (
        <View style={{ width: PANEL_WIDTH, gap: spacing.sm }}>
            <PropertyCard title="Torch light" type="Light">
                <PropertyRow label="Kind"><PropertyValue text="Point" choice onPress={say("Kind")} /></PropertyRow>
                <PropertySection title="Place" />
                <PropertyRow label="Position" keyMark="off"><PropertyAxes values={["-1.4", "1.8", "0.6"]} onPress={(i, a) => say(`Axis ${i}`)(a)} /></PropertyRow>
                <PropertyRow label="Turn" keyMark={turnKey} onKey={() => setTurnKey(k => k === "on" ? "off" : "on")}><PropertyValue text="35°" /></PropertyRow>
                <PropertySection title="Light" />
                <PropertyRow label="Colour" keyMark="on"><PropertyValue text="Torch orange" swatch="#ff8a3d" onPress={say("Colour")} /></PropertyRow>
                <PropertyRow label="Strength" keyMark="on"><PropertyNumber value={strength} step={0.1} min={0} onChange={setStrength} /></PropertyRow>
                <PropertyRow label="Opacity" keyMark="off"><PropertyPercent value={opacity} onChange={setOpacity} /></PropertyRow>
                <PropertySwitch label="Shown" value={shown} onChange={setShown} />
            </PropertyCard>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.textSecondary }}>{pressed}</Text>
        </View>
    )
}

function App() {
    const colors = useColors()
    const spacing = useSpacing()
    return (
        <View style={{ flex: 1, backgroundColor: colors.background, padding: spacing.xl }}>
            <PropertyPanelRecipe />
        </View>
    )
}

registerUiIcons()

createApp(
    <ThemeProvider theme={carbonTheme}>
        <App />
    </ThemeProvider>,
    { nativeTitlebar: true }
)
