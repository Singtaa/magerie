// Brush Advanced-view polish (#552 Phase 3): collapsed-header value
// summaries + modified dots + lead icons, accordion-by-default section
// toggling (shift-click = additive), and the Simple-mode "customized"
// macro dot for macros whose owned params were edited in Advanced mode.

import React, { useCallback, useRef } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames, click, drag,
    flushAll, elementExists, getText,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph, type NodeGraphAction } from "../src/node-graph"
import { getBrushSectionStatus } from "../src/node-graph/brush/brushSectionStatus"
import {
    getBrushCategory,
    categoryApplyEntries,
    isMacroCustomized,
} from "../src/brush-simple"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushNodeParams } from "../src/document"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

function shiftClick(testId: string): boolean {
    const result = magerie.injectClickOnElement(testId, { shiftKey: true })
    flushAll()
    return result
}

// Seeds the plain untuned BrushDefinition, NOT the node factory default: a
// fresh node is a Pencil (recipe + macros applied), while these tests read
// the Advanced sections of an untuned brush. The asset paths are set to
// undefined EXPLICITLY: createGraphNode spreads these params over the
// factory defaults, and an absent key would let Pencil's textures through.
function Harness({ params }: { params?: Record<string, unknown> }) {
    const initialGraph = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", x: 200, y: 100, id: "brush1", params: {
            ...createDefaultBrushDefinition(), shapeAssetPath: undefined, grainAssetPath: undefined, ...params,
        } })],
        connections: [],
    }).current
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 1200 }}>
                    <NodeGraph initialGraph={initialGraph} onAction={handleAction} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("brush section status — model", () => {
    const defaults = createDefaultBrushDefinition() as unknown as BrushNodeParams

    test("factory defaults: inert sections read inert and unmodified", () => {
        expect(getBrushSectionStatus("taper", defaults).summary).toBe("off")
        expect(getBrushSectionStatus("taper", defaults).modified).toBe(false)
        expect(getBrushSectionStatus("wet-mix", defaults).summary).toBe("dry")
        expect(getBrushSectionStatus("wet-mix", defaults).modified).toBe(false)
        expect(getBrushSectionStatus("pen", defaults).summary).toBe("default")
        expect(getBrushSectionStatus("pen", defaults).modified).toBe(false)
        expect(getBrushSectionStatus("grain", defaults).summary).toBe("none")
        expect(getBrushSectionStatus("grain", defaults).modified).toBe(false)
        expect(getBrushSectionStatus("shape", defaults).summary).toBe("random")
        expect(getBrushSectionStatus("rendering", defaults).summary).toBe("light glaze")
        expect(getBrushSectionStatus("stroke", defaults).summary).toBe("spacing 5%")
    })

    test("tuned params surface in the summary and light the dot", () => {
        const p: BrushNodeParams = {
            ...defaults,
            taperStartLength: 0.3, taperEndLength: 0.35,
            dilution: 0.4, pull: 0.2,
            jitterLateral: 0.3,
            renderingMode: "uniformBlending", wetEdges: 0.5,
            count: 3, roundness: 0.5,
            tiltSize: 0.6,
        }
        expect(getBrushSectionStatus("taper", p).summary).toBe("both ends")
        expect(getBrushSectionStatus("taper", p).modified).toBe(true)
        expect(getBrushSectionStatus("wet-mix", p).summary).toBe("pull · diluted")
        expect(getBrushSectionStatus("wet-mix", p).modified).toBe(true)
        expect(getBrushSectionStatus("stroke", p).summary).toBe("spacing 5% · jitter")
        expect(getBrushSectionStatus("rendering", p).summary).toBe("uniform blend · edges")
        expect(getBrushSectionStatus("shape", p).summary).toBe("random · x3 · oval")
        expect(getBrushSectionStatus("pen", p).summary).toBe("tilt")
        expect(getBrushSectionStatus("pen", p).modified).toBe(true)
    })

    test("inert-alone tweaks do not light the dot (blur jitter, tiltAngle, grainless depth)", () => {
        const p: BrushNodeParams = { ...defaults, wetMixBlurJitter: 0.9, tiltAngle: 30, grainDepth: 0.9 }
        expect(getBrushSectionStatus("wet-mix", p).modified).toBe(false)
        expect(getBrushSectionStatus("pen", p).modified).toBe(false)
        expect(getBrushSectionStatus("grain", p).modified).toBe(false)
        // With a grain source the depth tweak is live again — and the summary
        // NAMES the source (asset stem, or "input" for a Grain-port feed) so
        // recipe-embedded grain isn't spooky when the port shows nothing.
        const withGrain: BrushNodeParams = { ...p, grainAssetPath: "assets/brush-shapes/charcoal.jpg" }
        expect(getBrushSectionStatus("grain", withGrain).summary).toBe("charcoal · 90%")
        expect(getBrushSectionStatus("grain", withGrain).modified).toBe(true)
        expect(getBrushSectionStatus("grain", withGrain, { hasGrainInput: true }).summary).toBe("input · 90%")
    })

    test("isMacroCustomized: owned-param drift detected, macro move clears it", () => {
        const ink = getBrushCategory("ink")!
        const flex = ink.macros.find(m => m.key === "flex")!
        const base: Record<string, unknown> = {}
        for (const e of categoryApplyEntries(ink)) base[e.paramKey] = e.value
        expect(isMacroCustomized(flex, flex.defaultValue, base)).toBe(false)
        // Advanced edit to an owned param -> customized.
        expect(isMacroCustomized(flex, flex.defaultValue, { ...base, sizeMin: 0.5 })).toBe(true)
        // Edit to an UNOWNED param -> not this macro's problem.
        expect(isMacroCustomized(flex, flex.defaultValue, { ...base, spacing: 0.9 })).toBe(false)
        // Rounding noise stays quiet.
        const expected = flex.apply(flex.defaultValue).sizeMin as number
        expect(isMacroCustomized(flex, flex.defaultValue, { ...base, sizeMin: expected + 0.001 })).toBe(false)
    })
})

describe("brush built-in texture UX (#552; port badges removed 2026-09-03)", () => {
    const defaults = createDefaultBrushDefinition() as unknown as BrushNodeParams

    test("shape summary names the source like grain", () => {
        const withShape = { ...defaults, shapeAssetPath: "assets/brush-shapes/hard.png" } as BrushNodeParams
        expect(getBrushSectionStatus("shape", withShape).summary).toBe("hard · random")
        // A Shape-port connection overrides the asset at paint time -> label.
        expect(getBrushSectionStatus("shape", withShape, { hasShapeInput: true }).summary).toBe("input · random")
    })

    test("texture picker rows render in the expanded sections", () => {
        mountTestHarness(<Harness params={{ uiMode: "advanced", shapeAssetPath: "assets/brush-shapes/hard.png" }} />)
        advanceFrames(2)
        click("brush-section-shape-brush1")
        advanceFrames(2)
        // SelectControl renders sub-testIDs (-toggle / -value), no bare id.
        if (!elementExists("brush-select-shape-texture-brush1-toggle")) throw new Error("SHAPE texture row missing")
        expect(getText("brush-select-shape-texture-brush1-value")).toBe("Hard")
        shiftClick("brush-section-grain-brush1")
        advanceFrames(2)
        if (!elementExists("brush-select-grain-texture-brush1-toggle")) throw new Error("GRAIN texture row missing")
        expect(getText("brush-select-grain-texture-brush1-value")).toBe("None")
    })
})

describe("brush advanced polish — node UI", () => {
    test("collapsed headers render lead icon + summary; tuned section shows the dot", () => {
        mountTestHarness(<Harness params={{ uiMode: "advanced", taperStartLength: 0.3, taperSize: 1 }} />)
        advanceFrames(2)

        // Liveness: headers rendered.
        if (!elementExists("brush-section-taper-brush1")) throw new Error("TAPER header missing")
        // Lead icon + summary + modified dot.
        if (!elementExists("brush-section-taper-brush1-lead-icon")) throw new Error("TAPER lead icon missing")
        expect(getText("brush-section-taper-brush1-summary")).toBe("start")
        if (!elementExists("brush-section-taper-brush1-modified")) throw new Error("TAPER modified dot missing")
        // Inert section: summary present, no dot.
        expect(getText("brush-section-wet-mix-brush1-summary")).toBe("dry")
        if (elementExists("brush-section-wet-mix-brush1-modified")) throw new Error("WET MIX dot on inert section")
    })

    test("summary hides while the section is expanded and returns on fold", () => {
        mountTestHarness(<Harness params={{ uiMode: "advanced" }} />)
        advanceFrames(2)

        expect(getText("brush-section-stroke-brush1-summary")).toBe("spacing 5%")
        click("brush-section-stroke-brush1")
        advanceFrames(2)
        if (!elementExists("brush-slider-spacing-brush1")) throw new Error("STROKE did not expand (liveness)")
        if (elementExists("brush-section-stroke-brush1-summary")) throw new Error("summary still visible while expanded")
        click("brush-section-stroke-brush1")
        advanceFrames(2)
        expect(getText("brush-section-stroke-brush1-summary")).toBe("spacing 5%")
    })

    test("accordion by default: plain click swaps the open section; shift-click is additive", () => {
        mountTestHarness(<Harness params={{ uiMode: "advanced" }} />)
        advanceFrames(2)

        click("brush-section-stroke-brush1")
        advanceFrames(2)
        if (!elementExists("brush-slider-spacing-brush1")) throw new Error("STROKE did not open")

        // Plain click on SHAPE folds STROKE (accordion).
        click("brush-section-shape-brush1")
        advanceFrames(2)
        if (!elementExists("brush-slider-rotation-brush1")) throw new Error("SHAPE did not open")
        if (elementExists("brush-slider-spacing-brush1")) throw new Error("STROKE stayed open on plain click (accordion broken)")

        // Shift-click on GRAIN adds without folding SHAPE.
        shiftClick("brush-section-grain-brush1")
        advanceFrames(2)
        if (!elementExists("brush-slider-grain-depth-brush1")) throw new Error("GRAIN did not open on shift-click")
        if (!elementExists("brush-slider-rotation-brush1")) throw new Error("SHAPE folded on shift-click (should be additive)")

        // Plain click on the OPEN SHAPE folds everything.
        click("brush-section-shape-brush1")
        advanceFrames(2)
        if (elementExists("brush-slider-rotation-brush1")) throw new Error("SHAPE still open after folding click")
        if (elementExists("brush-slider-grain-depth-brush1")) throw new Error("GRAIN still open after folding click")
    })

    test("Grain Detail slider renders in height mode only (#552)", () => {
        // Height-mode brush: Detail joins Depth/Scale in the GRAIN section.
        mountTestHarness(<Harness params={{ uiMode: "advanced", grainApply: "height" }} />)
        advanceFrames(2)
        click("brush-section-grain-brush1")
        advanceFrames(2)
        if (!elementExists("brush-slider-grain-depth-brush1")) throw new Error("GRAIN did not open (liveness)")
        if (!elementExists("brush-slider-grain-detail-brush1")) throw new Error("Detail slider missing in height mode")
        if (!elementExists("brush-slider-grain-depth-min-brush1")) throw new Error("Depth Min slider missing in height mode")

        // Multiply-mode brush point-fetches the grain (no LOD) — no slider.
        mountTestHarness(<Harness params={{ uiMode: "advanced" }} />)
        advanceFrames(2)
        click("brush-section-grain-brush1")
        advanceFrames(2)
        if (!elementExists("brush-slider-grain-depth-brush1")) throw new Error("GRAIN did not open (liveness 2)")
        if (elementExists("brush-slider-grain-detail-brush1")) throw new Error("Detail slider rendered in multiply mode")
        if (elementExists("brush-slider-grain-depth-min-brush1")) throw new Error("Depth Min slider rendered in multiply mode")
    })

    test("customized macro shows the dot; moving the macro clears it", () => {
        // Ink category with sizeMin overridden away from what the flex macro
        // would write (Advanced-mode edit) -> dot on the Flex row.
        const params: Record<string, unknown> = { uiMode: "simple" }
        for (const e of categoryApplyEntries(getBrushCategory("ink")!)) params[e.paramKey] = e.value
        params.sizeMin = 0.5
        mountTestHarness(<Harness params={params} />)
        advanceFrames(2)

        if (!elementExists("brush-macro-flex-brush1")) throw new Error("Flex macro missing (liveness)")
        if (!elementExists("brush-macro-flex-brush1-indicator")) throw new Error("customized dot missing on overridden Flex macro")
        // Unaffected macro stays clean.
        if (elementExists("brush-macro-inkFlow-brush1-indicator")) throw new Error("Ink Flow macro dotted without an override")

        // Moving the macro re-asserts ownership -> dot clears.
        if (!drag("brush-macro-flex-brush1", 30, 0)) throw new Error("drag injection failed on Flex macro")
        advanceFrames(3)
        if (elementExists("brush-macro-flex-brush1-indicator")) throw new Error("customized dot still shown after macro re-assert")
    })
})
