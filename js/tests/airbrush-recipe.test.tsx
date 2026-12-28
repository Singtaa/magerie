// The Airbrush picked from blind trials against Procreate's Soft Airbrush
// (#962): a Blending mode, so overlapping strokes build; Procreate's
// one-stroke darkness at a full press; a faint mist at a light touch; a tip
// that holds still. In the Simple-mode recipe at its macro defaults and in the
// shipped MAL Airbrush. Its Buildup macro is gone (buildup only acts in the
// Glaze modes), and a saved Glaze Airbrush keeps buildup in Advanced.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, click, elementExists } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { BRUSH_CATEGORIES, categoryParams } from "../src/brush-simple"
import { getMalSingleton } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"

const FIELDS = ["renderingMode", "flow", "opacityMin", "buildup", "jitterLateral", "spacingJitter", "rotationMode", "rotationScatter", "flowSizeFrom", "flowSizeTo", "flowSizeGain"]

const airbrush = () => BRUSH_CATEGORIES.find(c => c.id === "airbrush")!
const airbrushRecipe = () => categoryParams(airbrush())

const emptyRegistry = new CommandRegistry<{}>()

function BrushBoard({ params }: { params: Record<string, unknown> }) {
    const graph = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", x: 200, y: 200, id: "air1", params })],
        connections: [],
    }).current
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 1000 }}>
                    <NodeGraph initialGraph={graph} onAction={() => {}} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("Airbrush recipe (#962)", () => {
    test("the recipe is a Blending mode with Procreate's full-press flow", () => {
        const p = airbrushRecipe()
        expect(p.renderingMode).toBe("uniformBlending")
        expect(p.flow as number).toBeWithin(0.6, 1e-9)
        expect(p.buildup).toBe(0)
        // Flow rises with the tip above the 24.5 px mark's (43 px), all of
        // the way by 150 px, short of the 120 px mark's (205 px).
        expect(p.flowSizeFrom).toBe(45)
        expect(p.flowSizeTo).toBe(150)
        expect(p.flowSizeGain as number).toBeWithin(0.04, 1e-9)
    })

    test("the recipe mists at a light touch and holds its tip still, with no jitter", () => {
        const p = airbrushRecipe()
        expect(p.opacityMin as number).toBeWithin(0.01, 1e-9)
        expect(p.opacityMax).toBe(1)
        expect(p.rotationMode).toBe("fixed")
        expect(p.rotationScatter).toBe(0)
        expect(p.jitterLateral).toBe(0)
        expect(p.spacingJitter).toBe(0)
    })

    test("the Simple-mode Airbrush has Flow and Overspray, no Buildup", () => {
        expect(airbrush().macros.map(m => m.key)).toEqual(["flow", "overspray"])
    })

    test("the shipped MAL Airbrush matches the recipe on every changed field", () => {
        const mal = getMalSingleton()
        expect(mal ? "the bundled library" : "no library").toBe("the bundled library")
        const preset = getMalBrushPresets(mal!).find(p => p.id === "mal:mal-airbrush-brush")
        expect(preset ? "Airbrush" : "no Airbrush").toBe("Airbrush")
        const d = preset!.definition as unknown as Record<string, unknown>
        const p = airbrushRecipe()
        for (const key of FIELDS) {
            expect(`${key}: ${JSON.stringify(d[key])}`).toBe(`${key}: ${JSON.stringify(p[key])}`)
        }
    })

    test("the library ships Airbrush alone, no trial copies", () => {
        const names = getMalBrushPresets(getMalSingleton()!).map(p => p.name).filter(n => n.startsWith("Airbrush"))
        expect(names).toEqual(["Airbrush"])
    })

    test("a saved Glaze Airbrush still reaches its buildup in Advanced", () => {
        // The Airbrush as it shipped before: lightGlaze with buildup 0.525.
        mountTestHarness(<BrushBoard params={{ uiMode: "advanced", renderingMode: "lightGlaze", buildup: 0.525 }} />)
        advanceFrames(2)
        expect(elementExists("brush-slider-buildup-air1")).toBe(false)
        expect(click("brush-section-rendering-air1")).toBe(true)
        advanceFrames(2)
        expect(elementExists("brush-slider-buildup-air1")).toBe(true)
    })

    test("a saved Simple Airbrush with a Buildup macro value shows Flow and Overspray only", () => {
        mountTestHarness(<BrushBoard params={{
            ...airbrushRecipe(), uiMode: "simple", simpleCategory: "airbrush",
            simpleMacros: { flow: 0.4, buildup: 0.5, overspray: 0.2 },
        }} />)
        advanceFrames(2)
        // Liveness: the Simple view is up, with the Airbrush's macros.
        expect(elementExists("brush-macro-flow-air1")).toBe(true)
        expect(elementExists("brush-macro-overspray-air1")).toBe(true)
        expect(elementExists("brush-macro-buildup-air1")).toBe(false)
    })
})
