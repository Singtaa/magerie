// Node Anatomy Recipe
//
// A complete, copy-pasteable node body UI built from the Node surface shells
// in `js/src/components/nodes/`. Fork this when adding a new node type's
// parameter UI rather than reassembling row layout from raw View / Pressable.
//
// Run: ./run.sh node-anatomy
// Paired test: js/tests/recipe-node-anatomy.test.tsx

import React, { useState } from "react"
import { createApp, View, Text, Pressable } from "magerie-react"
import {
    NodeParamRow,
    NodeControlLabel,
    NodeSection,
    NodeSliderRow,
    NodeColorEditor,
    AppOverlayProvider,
    Switch,
} from "../../components"
import { ThemeProvider, carbonTheme, useColors, useNodeGraph } from "../../theme"

// Tiny inline widgets used inside the rows. In a real node UI you'd use the
// shipped controls from `js/src/node-graph/controls/` (NumberControl,
// ToggleControl, SelectControl, etc.). The recipe uses synthetic widgets so
// the focus stays on the SHELL composition, not on the controls themselves.
// The toggles are the shared Switch, though: never a hand-drawn pill, which
// misses fixes to the real one (the off-state outline).

function ValueText({ children }: { children: string }) {
    const colors = useColors()
    return (
        <Text style={{ color: colors.text, fontSize: 15 }}>{children}</Text>
    )
}

function MiniStepper({ value, onDelta }: { value: number; onDelta: (d: number) => void }) {
    const colors = useColors()
    const sz = (v: -1 | 1) => (
        <Pressable
            onPress={() => onDelta(v)}
            style={({ hovered }) => ({
                width: 22,
                height: 22,
                borderRadius: 4,
                backgroundColor: hovered ? colors.surfaceHover : colors.backgroundSecondary,
                justifyContent: "center",
                alignItems: "center",
            })}
        >
            <Text style={{ color: colors.text, fontSize: 14 }}>{v > 0 ? "+" : "-"}</Text>
        </Pressable>
    )
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {sz(-1)}
            <View style={{ minWidth: 24, alignItems: "center" }}>
                <Text style={{ color: colors.text, fontSize: 15 }}>{value}</Text>
            </View>
            {sz(1)}
        </View>
    )
}

// The recipe. Wraps the shells in a synthetic node body so the visual context
// matches a real node (#3c3c3c background, 8px border-radius, 14px horizontal
// padding to match NodeParameters.tsx).

function NodeAnatomyRecipe() {
    const colors = useColors()
    const ng = useNodeGraph()

    const [showOutline, setShowOutline] = useState(true)
    const [snapToGrid, setSnapToGrid] = useState(false)
    const [intensity, setIntensity] = useState(5)
    const [opacity, setOpacity] = useState(0.75)
    const [scale, setScale] = useState(1.5)
    const [fillColor, setFillColor] = useState("#e94560")
    const [strokeColor, setStrokeColor] = useState("#1a1a2e")

    return (
        <View style={{
            width: 280,
            backgroundColor: colors.nodeBackground,
            borderRadius: ng.nodeBorderRadius,
            borderWidth: ng.nodeBorderWidth,
            borderColor: colors.nodeBorder,
            boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
            paddingHorizontal: 14,
            paddingVertical: 8,
        }}>
            {/* ============================================================== */}
            {/* Single rows: label on the left, control on the right.          */}
            {/* ============================================================== */}

            <NodeParamRow label="Style" testID="anatomy-style">
                <ValueText>Solid</ValueText>
            </NodeParamRow>

            <NodeParamRow label="Mode" testID="anatomy-mode">
                <ValueText>Normal</ValueText>
            </NodeParamRow>

            {/* ============================================================== */}
            {/* Toggle row: pass onPress so the whole row flips the value.     */}
            {/* This is the standard pattern for boolean parameters.           */}
            {/* ============================================================== */}

            <NodeParamRow
                label="Show outline"
                onPress={() => setShowOutline(v => !v)}
                testID="anatomy-outline"
            >
                <Switch value={showOutline} onChange={setShowOutline} />
            </NodeParamRow>

            <NodeParamRow
                label="Snap to grid"
                onPress={() => setSnapToGrid(v => !v)}
                testID="anatomy-snap"
            >
                <Switch value={snapToGrid} onChange={setSnapToGrid} />
            </NodeParamRow>

            {/* ============================================================== */}
            {/* Section header: groups related rows under an uppercase title.  */}
            {/* ============================================================== */}

            <NodeSection title="Dynamics" testID="section-dynamics">
                <NodeParamRow label="Intensity" testID="anatomy-intensity">
                    <MiniStepper value={intensity} onDelta={(d) => setIntensity(v => v + d)} />
                </NodeParamRow>
                <NodeParamRow label="Falloff" testID="anatomy-falloff">
                    <ValueText>Linear</ValueText>
                </NodeParamRow>
            </NodeSection>

            {/* ============================================================== */}
            {/* NodeSliderRow: Procreate-style 2-row slider. Drag the track to */}
            {/* change value; click the value text to edit inline.             */}
            {/* ============================================================== */}

            <NodeSection title="Transform" testID="section-transform">
                <NodeSliderRow
                    label="Opacity"
                    value={opacity}
                    min={0}
                    max={1}
                    step={0.01}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => setOpacity(v)}
                    valueTestID="anatomy-opacity-value"
                />
                <NodeSliderRow
                    label="Scale"
                    value={scale}
                    min={0}
                    max={5}
                    step={0.1}
                    formatValue={(v) => `${v.toFixed(1)}x`}
                    onChange={(v) => setScale(v)}
                    valueTestID="anatomy-scale-value"
                />
            </NodeSection>

            {/* ============================================================== */}
            {/* NodeColorEditor: swatch + hex value + popover. Wrap it in a    */}
            {/* NodeParamRow with a NodeControlLabel for the row chrome.       */}
            {/* ============================================================== */}

            <NodeSection title="Colors" testID="section-colors">
                <NodeParamRow testID="anatomy-fill">
                    <NodeControlLabel label="Fill" width={60} />
                    <NodeColorEditor
                        value={fillColor}
                        onChange={(v) => setFillColor(v)}
                        testIDPrefix="anatomy-fill"
                    />
                </NodeParamRow>
                <NodeParamRow testID="anatomy-stroke">
                    <NodeControlLabel label="Stroke" width={60} />
                    <NodeColorEditor
                        value={strokeColor}
                        onChange={(v) => setStrokeColor(v)}
                        testIDPrefix="anatomy-stroke"
                    />
                </NodeParamRow>
            </NodeSection>
        </View>
    )
}

function App() {
    const colors = useColors()
    return (
        <View style={{
            flex: 1,
            backgroundColor: colors.backgroundSecondary,
            justifyContent: "center",
            alignItems: "center",
        }}>
            <NodeAnatomyRecipe />
        </View>
    )
}

createApp(
    <ThemeProvider theme={carbonTheme}>
        <AppOverlayProvider>
            <App />
        </AppOverlayProvider>
    </ThemeProvider>,
    { nativeTitlebar: true }
)
