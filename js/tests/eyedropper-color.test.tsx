// Eyedropper -> global color
//
// The `I` shortcut and the PaintToolbar button both sample a screen color and
// have to commit it to the app-level global (#356). The shortcut used to write
// `updateToolSettings("brush", { color })` instead, which is a silent no-op:
// `effectiveBrushSettings` overrides `color` from the global on every read, so
// the swatch and the next stroke kept the old color. These pin the sink.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, click, expectElement, getText, stubNative } from "./framework"
import { View } from "magerie-react"
import { NodeColorEditor, ContextMenuProvider } from "../src/components"
import { PaintToolbar } from "../src/panels"
import { TooltipProvider } from "../src/tooltip"
import { parseEyedropperHex, pickColorWithEyedropper, liftGlobalColor, paintToolFor } from "../src/paint-tool-contract"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import type { BrushPreset } from "../src/brush-library"

const SETTINGS: BrushSettings = {
    size: 24,
    color: { r: 1, g: 0, b: 0 },
    opacity: 0.8,
    spacing: 0.15,
    blendMode: "normal",
}

const PRESETS: BrushPreset[] = [{
    id: "charcoal",
    name: "Charcoal",
    category: "Dry Media",
    isBuiltIn: true,
    isPublic: true,
    sortOrder: 0,
    definition: createDefaultBrushDefinition(),
}]

/** Replace the native sampler with one that answers `hex`, for the call's duration. */
function withSampler(hex: string, body: () => void): void {
    const restore = stubNative(magerie.dialog, "showEyedropper", ((cb: (r: { color: string }) => void) => cb({ color: hex })) as typeof magerie.dialog.showEyedropper)
    body()
    restore()
}

describe("Eyedropper - result parsing", () => {
    test("plain #rrggbb maps to 0-1 channels", () => {
        expect(parseEyedropperHex("#ff8000")).toEqual({ r: 1, g: 128 / 255, b: 0 })
    })

    test("alpha is dropped from #rrggbbaa", () => {
        // The sampler appends alpha for translucent pixels; the eyedropper sets
        // a paint color, not an opacity. Without the trim, `hexToRgb` reads the
        // 8-digit value as one number and returns the wrong channels.
        expect(parseEyedropperHex("#ff800080")).toEqual({ r: 1, g: 128 / 255, b: 0 })
    })

    test("shorthand expands, with #rgba's alpha dropped too", () => {
        expect(parseEyedropperHex("#f80")).toEqual({ r: 1, g: 136 / 255, b: 0 })
        expect(parseEyedropperHex("#f808")).toEqual({ r: 1, g: 136 / 255, b: 0 })
    })

    test("cancel and garbage yield null (never a NaN color)", () => {
        // Cancelling the sampler answers "" — committing that would paint NaN.
        expect(parseEyedropperHex("")).toBe(null)
        expect(parseEyedropperHex(undefined)).toBe(null)
        expect(parseEyedropperHex("#zzzzzz")).toBe(null)
        expect(parseEyedropperHex("#ff800")).toBe(null)
        expect(parseEyedropperHex("not-a-color")).toBe(null)
    })
})

describe("Eyedropper - commits to the global color", () => {
    test("the pick is emitted as a color partial", () => {
        const seen: Array<Partial<BrushSettings>> = []
        withSampler("#3fc7eb", () => pickColorWithEyedropper(p => seen.push(p)))
        expect(seen).toHaveLength(1)
        expect(seen[0].color).toEqual({ r: 63 / 255, g: 199 / 255, b: 235 / 255 })
    })

    test("a cancelled sample commits nothing", () => {
        const seen: Array<Partial<BrushSettings>> = []
        withSampler("", () => pickColorWithEyedropper(p => seen.push(p)))
        expect(seen).toHaveLength(0)
    })

    test("the pick lands on the GLOBAL color, not the per-tool slot", () => {
        // Mirrors App's handlePartialBrushSettingsChange: liftGlobalColor routes
        // `color` to the global setter and returns only the per-tool remainder.
        // This is the assertion the old shortcut failed — it wrote the color
        // into the tool slot, where effectiveBrushSettings ignores it.
        const globalWrites: string[] = []
        const toolWrites: Array<Partial<BrushSettings>> = []
        const sink = (partial: Partial<BrushSettings>) => {
            const rest = liftGlobalColor(partial, hex => globalWrites.push(hex))
            if (rest) toolWrites.push(rest)
        }

        withSampler("#00ff80", () => pickColorWithEyedropper(sink))

        expect(globalWrites).toEqual(["#00ff80"])
        expect(toolWrites).toHaveLength(0)
    })

    test("the global write is tool-independent", () => {
        // Same pick while Eraser is the active tool still goes global — color is
        // one app-level value, so no paint tool owns its own.
        const globalWrites: string[] = []
        const toolWrites: Array<{ tool: string; partial: Partial<BrushSettings> }> = []
        const activeTool = paintToolFor("eraser")
        const sink = (partial: Partial<BrushSettings>) => {
            const rest = liftGlobalColor(partial, hex => globalWrites.push(hex))
            if (rest) toolWrites.push({ tool: activeTool, partial: rest })
        }

        withSampler("#123456", () => pickColorWithEyedropper(sink))

        expect(globalWrites).toEqual(["#123456"])
        expect(toolWrites).toHaveLength(0)
    })
})

describe("Eyedropper - PaintToolbar button", () => {
    function Harness({ onSettingsChangeSpy }: { onSettingsChangeSpy: (p: Partial<BrushSettings>) => void }) {
        const [settings, setSettings] = useState<BrushSettings>(SETTINGS)
        return (
            <ContextMenuProvider>
                <TooltipProvider>
                    <View style={{ width: 600, height: 900, position: "relative" }}>
                        <PaintToolbar
                            toolMode="brush"
                            brushSettings={settings}
                            activePresetId="charcoal"
                            brushPresets={PRESETS}
                            onSettingsChange={(partial) => {
                                setSettings(prev => ({ ...prev, ...partial }))
                                onSettingsChangeSpy(partial)
                            }}
                            onPresetChange={() => {}}
                        />
                    </View>
                </TooltipProvider>
            </ContextMenuProvider>
        )
    }

    test("clicking the button routes the pick through onSettingsChange", () => {
        const seen: Array<Partial<BrushSettings>> = []
        mountTestHarness(<Harness onSettingsChangeSpy={(p) => seen.push(p)} />)
        withSampler("#3fc7eb", () => click("tool-eyedropper"))
        expect(seen).toHaveLength(1)
        expect(seen[0].color).toEqual({ r: 63 / 255, g: 199 / 255, b: 235 / 255 })
        // The color is the ONLY thing an eyedropper commits — size/opacity and
        // the rest of the active brush must survive the pick untouched.
        expect(Object.keys(seen[0])).toEqual(["color"])
    })
})

// The second sink: every `type: "color"` node param renders NodeColorEditor, so
// one eyedropper there serves Color Key (sample the background you want gone),
// glow/shadow colors, SDF fills, and the rest.
describe("Eyedropper - node color param", () => {

    function ColorParamHarness({ spy }: { spy: (v: string) => void }) {
        const [value, setValue] = useState("#ffffff")
        return (
            <View style={{ width: 260, padding: 8 }}>
                <NodeColorEditor
                    value={value}
                    onChange={(v) => { spy(v); setValue(v) }}
                    testIDPrefix="ckcolor"
                />
            </View>
        )
    }

    test("the eyedropper button renders in the param row", () => {
        mountTestHarness(<ColorParamHarness spy={() => {}} />)
        expectElement("ckcolor-eyedropper").toBeVisible()
        expectElement("ckcolor-eyedropper").toHaveNonZeroSize()
    })

    test("clicking it commits the sampled color to the param", () => {
        const seen: string[] = []
        mountTestHarness(<ColorParamHarness spy={(v) => seen.push(v)} />)
        withSampler("#3fc7eb", () => click("ckcolor-eyedropper"))
        expect(seen).toEqual(["#3fc7eb"])
        expect(getText("ckcolor-value")).toBe("#3fc7eb")
    })

    test("a cancelled pick leaves the param untouched", () => {
        const seen: string[] = []
        mountTestHarness(<ColorParamHarness spy={(v) => seen.push(v)} />)
        withSampler("", () => click("ckcolor-eyedropper"))
        expect(seen).toHaveLength(0)
        expect(getText("ckcolor-value")).toBe("#ffffff")
    })

    test("sampled alpha is dropped rather than written into the param", () => {
        // Same rule as the paint path: the sampler reports #rrggbbaa over a
        // translucent pixel, and letting that reach a param would silently
        // halve the opacity of whatever consumes it.
        const seen: string[] = []
        mountTestHarness(<ColorParamHarness spy={(v) => seen.push(v)} />)
        withSampler("#3fc7eb80", () => click("ckcolor-eyedropper"))
        expect(seen).toEqual(["#3fc7eb"])
    })
})
