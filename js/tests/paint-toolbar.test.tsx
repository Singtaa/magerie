// PaintToolbar Tests

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    expectElement,
    auditLayout,
    pointerSequence,
} from "./framework"
import { click, drag, getElement, getText, elementExists, type, pressKey, flushAll, getRect } from "./framework/utils"
import { View } from "magerie-react"
import { PaintToolbar } from "../src/panels"
import { ContextMenuProvider } from "../src/components"
import { TooltipProvider } from "../src/tooltip"
import type { BrushSettings } from "../src/brush"
import type { BrushPreset } from "../src/brush-library"
import { createDefaultBrushDefinition, setInterimBrushSettings, clearInterimBrushSettings, getInterimBrushSettings, nudgeBrushSize, nextBrushSize, MAX_BRUSH_SIZE, MIN_BRUSH_SIZE } from "../src/brush"
import type { ToolMode } from "../src/node-graph/types"

const DEFAULT_SETTINGS: BrushSettings = {
    size: 24,
    color: { r: 1, g: 0, b: 0 },
    opacity: 0.8,
    spacing: 0.15,
    blendMode: "normal",
}

/** Mock brush presets from the brush library */
const MOCK_BRUSH_PRESETS: BrushPreset[] = [
    {
        id: "charcoal",
        name: "Charcoal",
        category: "Dry Media",
        isBuiltIn: true,
        isPublic: true,
        sortOrder: 0,
        definition: {
            ...createDefaultBrushDefinition(),
            spacing: 0.15,
            rotationMode: "followStroke",
            jitterLateral: 0.15,
            smoothing: 0.3,
            opacityMin: 1,
            opacityMax: 1,
        },
    },
    {
        id: "acrylic",
        name: "Acrylic",
        category: "Paint",
        isBuiltIn: true,
        isPublic: true,
        sortOrder: 1,
        definition: {
            ...createDefaultBrushDefinition(),
            spacing: 0.2,
            opacityMin: 1,
            opacityMax: 1,
        },
    },
    {
        id: "ink",
        name: "Ink",
        category: "Ink",
        isBuiltIn: true,
        isPublic: true,
        sortOrder: 2,
        definition: {
            ...createDefaultBrushDefinition(),
            spacing: 0.12,
            rotationMode: "followStroke",
            opacityMin: 1,
            opacityMax: 1,
        },
    },
]

function TestPaintToolbar({
    initialToolMode = "brush" as ToolMode,
    initialSettings,
    brushPresets = MOCK_BRUSH_PRESETS,
    hasUnexportedBrush = false,
    onSettingsChangeSpy,
    onPresetChangeSpy,
    pickerToggleRef,
}: {
    initialToolMode?: ToolMode
    initialSettings?: BrushSettings
    brushPresets?: BrushPreset[]
    hasUnexportedBrush?: boolean
    pickerToggleRef?: React.MutableRefObject<(() => void) | null>
    onSettingsChangeSpy?: (settings: Partial<BrushSettings>) => void
    onPresetChangeSpy?: (id: string, settings?: Partial<BrushSettings>) => void
}) {
    const [settings, setSettings] = useState<BrushSettings>(initialSettings ?? DEFAULT_SETTINGS)
    const [activePresetId, setActivePresetId] = useState("charcoal")

    const handleSettingsChange = (partial: Partial<BrushSettings>) => {
        setSettings(prev => ({ ...prev, ...partial }))
        onSettingsChangeSpy?.(partial)
    }

    const handlePresetChange = (id: string, s?: Partial<BrushSettings>) => {
        setActivePresetId(id)
        onPresetChangeSpy?.(id, s)
    }

    return (
        <ContextMenuProvider>
            <TooltipProvider>
                <View style={{ width: 600, height: 900, position: "relative" }}>
                    <PaintToolbar
                        toolMode={initialToolMode}
                        brushSettings={settings}
                        activePresetId={activePresetId}
                        brushPresets={brushPresets}
                        hasUnexportedBrush={hasUnexportedBrush}
                        onSettingsChange={handleSettingsChange}
                        onPresetChange={handlePresetChange}
                        titlebarHeight={28}
                        pickerToggleRef={pickerToggleRef}
                    />
                </View>
            </TooltipProvider>
        </ContextMenuProvider>
    )
}

/**
 * Harness that mirrors GraphContentArea's tool-aware routing: Brush and
 * Eraser each have their own BrushSettings and activePresetId, and slot
 * clicks update whichever tool is currently selected.
 */
function TestPaintToolbarWithTools({
    initialToolMode = "brush" as ToolMode,
    initialBrushPresetId = "charcoal",
    initialEraserPresetId = "acrylic",
    brushPresets = MOCK_BRUSH_PRESETS,
}: {
    initialToolMode?: ToolMode
    initialBrushPresetId?: string
    initialEraserPresetId?: string
    brushPresets?: BrushPreset[]
}) {
    const [toolMode, setToolMode] = useState<ToolMode>(initialToolMode)

    const [brushSettings, setBrushSettings] = useState<BrushSettings>({
        ...DEFAULT_SETTINGS,
        blendMode: "normal",
    })
    const [brushActiveId, setBrushActiveId] = useState(initialBrushPresetId)

    const [eraserSettings, setEraserSettings] = useState<BrushSettings>({
        ...DEFAULT_SETTINGS,
        size: 30,
        blendMode: "erase",
    })
    const [eraserActiveId, setEraserActiveId] = useState(initialEraserPresetId)

    const effectiveSettings: BrushSettings = toolMode === "eraser"
        ? { ...eraserSettings, blendMode: "erase" }
        : brushSettings
    const effectiveActiveId = toolMode === "eraser" ? eraserActiveId : brushActiveId

    const handlePartial = (partial: Partial<BrushSettings>) => {
        if (toolMode === "eraser") {
            setEraserSettings(prev => ({ ...prev, ...partial, blendMode: "erase" }))
        } else {
            setBrushSettings(prev => ({ ...prev, ...partial }))
        }
    }

    const handlePresetChange = (id: string, s?: Partial<BrushSettings>) => {
        if (toolMode === "eraser") {
            setEraserActiveId(id)
            if (s) setEraserSettings(prev => ({ ...prev, ...s, blendMode: "erase" }))
        } else {
            setBrushActiveId(id)
            if (s) setBrushSettings(prev => ({ ...prev, ...s }))
        }
    }

    return (
        <ContextMenuProvider>
            <TooltipProvider>
                <View style={{ width: 600, height: 900, position: "relative" }}>
                    <PaintToolbar
                        toolMode={toolMode}
                        brushSettings={effectiveSettings}
                        activePresetId={effectiveActiveId}
                        brushPresets={brushPresets}
                        onSettingsChange={handlePartial}
                        onPresetChange={handlePresetChange}
                        titlebarHeight={28}
                    />
                    {/* Debug mirrors for assertion */}
                    <View style={{ position: "absolute", left: -9999 }}>
                        <View testID="debug-brush-active">
                            <View testID={`debug-brush-active-${brushActiveId}`} />
                        </View>
                        <View testID="debug-eraser-active">
                            <View testID={`debug-eraser-active-${eraserActiveId}`} />
                        </View>
                        <View testID={`debug-brush-size-${brushSettings.size}`} />
                        <View testID={`debug-eraser-size-${eraserSettings.size}`} />
                    </View>
                </View>
            </TooltipProvider>
        </ContextMenuProvider>
    )
}

describe("PaintToolbar", () => {
    test("renders with correct testID", () => {
        mountTestHarness(<TestPaintToolbar />)
        getElement("paint-toolbar")
    })

    test("layout: paint-toolbar, sliders, brush slot all visible and well-formed", () => {
        mountTestHarness(<TestPaintToolbar />)
        expectElement("paint-toolbar").toBeVisible()
        expectElement("paint-toolbar").toHaveNonZeroSize()
        expectElement("size-slider-value").toBeVisible()
        expectElement("size-slider-value").toBeInsideOf("paint-toolbar")
        expectElement("brush-slot").toBeInsideOf("paint-toolbar")
        const errors = auditLayout("paint-toolbar").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    // The color swatch + picker moved to the TitleBar tools pill (#356); see
    // titlebar-color.test.tsx. The paint toolbar no longer hosts a swatch.
    test("paint toolbar no longer renders a color swatch", () => {
        mountTestHarness(<TestPaintToolbar />)
        expect(elementExists("paint-color-swatch")).toBe(false)
    })


    test("size slider displays current value", () => {
        mountTestHarness(<TestPaintToolbar />)
        const valueText = getText("size-slider-value")
        expect(valueText).toBe("24")
    })

    test("opacity slider displays current value", () => {
        mountTestHarness(<TestPaintToolbar />)
        const valueText = getText("opacity-slider-value")
        expect(valueText).toBe("80")
    })

    test("renders a single brush slot (not a row of five)", () => {
        mountTestHarness(<TestPaintToolbar />)
        getElement("brush-slot")
        expect(elementExists("brush-slot-0")).toBe(false)
        expect(elementExists("brush-slot-1")).toBe(false)
    })

    test("clicking the brush slot opens the dropdown panel", () => {
        mountTestHarness(<TestPaintToolbar />)
        expect(elementExists("brush-dropdown-panel")).toBe(false)
        click("brush-slot")
        getElement("brush-dropdown-panel")
    })

    test("clicking the slot again closes the dropdown", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        getElement("brush-dropdown-panel")
        click("brush-slot")
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    // #593: B while already in the Brush tool toggles the picker. The command
    // layer reaches the toolbar's local dropdown state through pickerToggleRef,
    // which PaintToolbar points at the same handler the slot click uses.
    test("pickerToggleRef toggles the dropdown, same as clicking the slot (#593)", () => {
        const toggleRef = React.createRef<(() => void) | null>() as React.MutableRefObject<(() => void) | null>
        toggleRef.current = null
        mountTestHarness(<TestPaintToolbar pickerToggleRef={toggleRef} />)

        // Liveness gate: the toolbar really published its toggle, so the
        // assertions below are not passing against a null ref that never fired.
        expect(typeof toggleRef.current).toBe("function")
        expect(elementExists("brush-dropdown-panel")).toBe(false)

        toggleRef.current!()
        flushAll()
        getElement("brush-dropdown-panel")

        toggleRef.current!()
        flushAll()
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    // On #593: the picker sat the toolbar pill's 7px padding low, because it
    // anchored to the brush slot (the pill's first child) rather than the
    // pill itself.
    test("picker top aligns with the toolbar, not the brush slot", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        flushAll()

        const toolbar = getRect("paint-toolbar")
        const panel = getRect("brush-dropdown-panel")
        const slot = getRect("brush-slot")

        // Liveness gate: the slot really is inset from the pill top, so this
        // cannot pass by the two simply being equal for unrelated reasons.
        expect(slot.y > toolbar.y).toBe(true)
        expect(Math.abs(panel.y - toolbar.y) <= 1).toBe(true)
    })

    // Also on #593: hover / arrow-key focus was too faint to read at a
    // glance. The focused tile now uses dedicated tokens that are clearly
    // stronger than the resting tile, while amber stays exclusive to the
    // SELECTED tile so the two states remain distinguishable.
    test("focused picker tile is visibly stronger than a resting one", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        magerie.setFocusByTestId("brush-picker-search")

        // charcoal is active AND index 0; move the highlight onto a DIFFERENT
        // tile so what we measure is the focus treatment, not the active one.
        pressKey("ArrowRight", "ArrowRight")
        // Liveness gate: the highlight really moved, so the style read below
        // is of a genuinely focused tile.
        expect(getText("brush-picker-debug-highlight")).toBe("1")

        // Assert the RELATIONSHIP rather than exact values: the engine
        // normalises rgba() to #rrggbbaa, and "prominent" is a comparison, not
        // a constant. acrylic is focused, ink is resting (charcoal is index 0
        // and active, so it is not a fair resting sample).
        const alphaOf = (id: string, prop: string): number => {
            const el = getElement(id) as unknown as { getStyle?: (p: string) => unknown } | undefined
            const raw = String(el?.getStyle?.(prop) ?? "")
            return raw.length >= 9 ? parseInt(raw.slice(7, 9), 16) : 255
        }
        const focusBg = alphaOf("dropdown-preset-acrylic", "backgroundColor")
        const restBg = alphaOf("dropdown-preset-ink", "backgroundColor")
        const focusBorder = alphaOf("dropdown-preset-acrylic", "borderColor")
        const restBorder = alphaOf("dropdown-preset-ink", "borderColor")

        // Clearly stronger, not marginally: the old focus border was 0.18 over
        // a 0.08 resting border, which is what read as too faint.
        expect(focusBg > restBg).toBe(true)
        expect(focusBorder > restBorder * 3).toBe(true)
    })

    test("dropdown shows brush presets", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        getElement("dropdown-preset-charcoal")
        getElement("dropdown-preset-acrylic")
        getElement("dropdown-preset-ink")
    })

    test("empty picker nudges toward Export when the doc has an unexported brush", () => {
        mountTestHarness(<TestPaintToolbar brushPresets={[]} hasUnexportedBrush={true} />)
        click("brush-slot")
        expect(getText("brush-dropdown-empty")).toBe("Toggle Export on a brush node to paint with it.")
    })

    test("empty picker shows the bare message when there's nothing to export", () => {
        mountTestHarness(<TestPaintToolbar brushPresets={[]} hasUnexportedBrush={false} />)
        click("brush-slot")
        expect(getText("brush-dropdown-empty")).toBe("No brushes available")
    })

    test("dropdown groups presets into category sections", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        getElement("dropdown-section-dry-media")
        getElement("dropdown-section-paint")
        getElement("dropdown-section-ink")
    })

    test("each preset tile shows its name under the thumbnail", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        expect(getText("dropdown-preset-name-charcoal")).toBe("Charcoal")
        // Note: toBeVisible() is a false positive here — the framework flags any
        // element outside paint-toolbar-container's rect as clipped, but the
        // popover intentionally renders beside the toolbar (overflow visible).
        expectElement("dropdown-preset-name-charcoal").toHaveNonZeroSize()
        expectElement("dropdown-preset-name-charcoal").toBeInsideOf("dropdown-preset-charcoal")
    })

    test("long preset names stay contained in their tile", () => {
        const presets: BrushPreset[] = [
            {
                id: "longname",
                name: "Extraordinarily Long Brush Preset Name",
                category: "Paint",
                isBuiltIn: true,
                isPublic: true,
                sortOrder: 0,
                definition: { ...createDefaultBrushDefinition(), opacityMin: 1, opacityMax: 1 },
            },
        ]
        mountTestHarness(<TestPaintToolbar brushPresets={presets} />)
        click("brush-slot")
        const tileRect = getElement("dropdown-preset-longname").getScreenRect()
        expect(tileRect.width).toBe(82)
        expectElement("dropdown-preset-name-longname").toBeInsideOf("dropdown-preset-longname")
        const errors = auditLayout("brush-dropdown-panel").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    test("picker layout audit is clean", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        expectElement("brush-dropdown-panel").toHaveNonZeroSize()
        expectElement("brush-picker-search").toBeInsideOf("brush-dropdown-panel")
        expectElement("dropdown-preset-charcoal").toBeInsideOf("brush-dropdown-panel")
        const errors = auditLayout("brush-dropdown-panel").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    // Fuzzy search

    test("search filters presets by fuzzy name match", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        type("brush-picker-search", "cha")
        getElement("dropdown-preset-charcoal")
        expect(elementExists("dropdown-preset-acrylic")).toBe(false)
        expect(elementExists("dropdown-preset-ink")).toBe(false)
        // Sections collapse into a single ranked Results list while searching
        getElement("dropdown-section-results")
    })

    test("search matches category names as a fallback", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        // "dry" matches no preset name but matches the Dry Media category
        type("brush-picker-search", "dry")
        getElement("dropdown-preset-charcoal")
        expect(elementExists("dropdown-preset-acrylic")).toBe(false)
    })

    test("search with no matches shows an empty state", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        type("brush-picker-search", "zzzz")
        expect(getText("brush-picker-no-results")).toBe('No brushes match "zzzz"')
        expect(elementExists("dropdown-preset-charcoal")).toBe(false)
    })

    test("Enter selects the top search match and closes the picker", () => {
        const calls: Array<{ id: string }> = []
        mountTestHarness(
            <TestPaintToolbar onPresetChangeSpy={(id) => calls.push({ id })} />
        )
        click("brush-slot")
        type("brush-picker-search", "acr")
        pressKey("Enter", "Enter")
        expect(calls.length).toBe(1)
        expect(calls[0].id).toBe("acrylic")
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    test("Escape closes the picker", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        magerie.setFocusByTestId("brush-picker-search")
        pressKey("Escape", "Escape")
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    test("arrow keys move the highlight; Enter picks the highlighted preset", () => {
        const calls: Array<{ id: string }> = []
        mountTestHarness(
            <TestPaintToolbar onPresetChangeSpy={(id) => calls.push({ id })} />
        )
        click("brush-slot")
        magerie.setFocusByTestId("brush-picker-search")
        expect(getText("brush-picker-debug-highlight")).toBe("0")
        pressKey("ArrowRight", "ArrowRight")
        expect(getText("brush-picker-debug-highlight")).toBe("1")
        pressKey("Enter", "Enter")
        // Flattened order follows category sections: charcoal, acrylic, ink
        expect(calls.length).toBe(1)
        expect(calls[0].id).toBe("acrylic")
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    test("selecting a brush from the dropdown updates the active preset and closes", () => {
        const calls: Array<{ id: string; settings?: Partial<BrushSettings> }> = []
        mountTestHarness(
            <TestPaintToolbar
                onPresetChangeSpy={(id, settings) => calls.push({ id, settings })}
            />
        )
        click("brush-slot")
        getElement("brush-dropdown-panel")
        click("dropdown-preset-ink")
        expect(calls.length).toBe(1)
        expect(calls[0].id).toBe("ink")
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    test("dropdown shows custom brush presets when provided", () => {
        const presets: BrushPreset[] = [
            {
                id: "custom-brush-1",
                name: "Custom Brush",
                category: "Custom",
                isBuiltIn: false,
                isPublic: true,
                sortOrder: 0,
                definition: { ...createDefaultBrushDefinition(), opacityMin: 1, opacityMax: 1 },
            },
        ]
        mountTestHarness(<TestPaintToolbar brushPresets={presets} />)
        click("brush-slot")
        getElement("dropdown-section-custom")
        getElement("dropdown-preset-custom-brush-1")
    })

    test("clicking backdrop closes dropdown", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        getElement("brush-dropdown-panel")
        click("brush-picker-backdrop")
        expect(elementExists("brush-dropdown-panel")).toBe(false)
    })

    test("eyedropper button exists", () => {
        mountTestHarness(<TestPaintToolbar />)
        getElement("tool-eyedropper")
    })

    test("debug state shows active preset", () => {
        mountTestHarness(<TestPaintToolbar />)
        const debugText = getText("debug-active-preset")
        expect(debugText).toBe("charcoal")
    })

    // Superseded by "picker top aligns with the toolbar, not the brush slot".
    // This used to pin the panel to the SLOT's y; field feedback on #593 was
    // that it read as misaligned, because the slot is inset by the toolbar
    // pill's 7px padding. The anchor is now the pill itself, so the panel sits
    // one padding step HIGHER than the slot - asserted here in the direction
    // that would catch a silent revert.
    test("brush dropdown sits above the slot that opened it, level with the pill", () => {
        mountTestHarness(<TestPaintToolbar />)
        click("brush-slot")
        const slotRect = getElement("brush-slot").getScreenRect()
        const panelRect = getElement("brush-dropdown-panel").getScreenRect()
        expect(panelRect.y < slotRect.y).toBe(true)
        // Still anchored near the slot, not floating off somewhere.
        expect(slotRect.y - panelRect.y).toBeLessThanOrEqual(12)
    })

    // ── Eraser / Smudge tool selection tests — removed; tool buttons now
    // live in the TitleBar tools pill (see titlebar-buttons.test.tsx).

    test("size slider reflects props when in eraser mode", () => {
        // PaintToolbar is a dumb view — whatever `brushSettings` is passed in
        // is what the sliders show. The parent (GraphContentArea) is
        // responsible for swapping in the eraser's own size via
        // `effectiveBrushSettings`. Simulate that by passing eraser-shaped
        // settings and confirming the display wires through unchanged.
        const eraserSettings: BrushSettings = {
            ...DEFAULT_SETTINGS,
            size: 42,
            opacity: 1.0,
            blendMode: "erase",
        }
        mountTestHarness(
            <TestPaintToolbar
                initialToolMode="eraser"
                initialSettings={eraserSettings}
            />
        )
        expect(getText("size-slider-value")).toBe("42")
        expect(getText("opacity-slider-value")).toBe("100")
    })

    // Tool-isolated preset memory (Procreate-style)
    // These tests use TestPaintToolbarWithTools which mirrors
    // GraphContentArea's tool-aware routing. They verify that Brush and
    // Eraser each remember their own active preset and settings.

    test("picking a brush in eraser mode updates eraser preset, not brush", () => {
        mountTestHarness(
            <TestPaintToolbarWithTools
                initialToolMode="eraser"
                initialBrushPresetId="charcoal"
                initialEraserPresetId="acrylic"
            />
        )
        // Debug state starts: brush=charcoal, eraser=acrylic
        getElement("debug-brush-active-charcoal")
        getElement("debug-eraser-active-acrylic")

        // Open the single brush slot's dropdown and pick the "ink" preset.
        click("brush-slot")
        click("dropdown-preset-ink")

        // Brush stays on charcoal — eraser moves to ink.
        getElement("debug-brush-active-charcoal")
        getElement("debug-eraser-active-ink")
    })

    test("per-tool sizes are independent across tool-mode mounts", () => {
        // Brush mode: harness init size = 24
        mountTestHarness(
            <TestPaintToolbarWithTools
                initialToolMode="brush"
                initialBrushPresetId="charcoal"
                initialEraserPresetId="charcoal"
            />
        )
        expect(getText("size-slider-value")).toBe("24")

        // Eraser mode: harness init size = 30
        mountTestHarness(
            <TestPaintToolbarWithTools
                initialToolMode="eraser"
                initialBrushPresetId="charcoal"
                initialEraserPresetId="charcoal"
            />
        )
        expect(getText("size-slider-value")).toBe("30")
    })

    // ── Smudge tool selection tests — removed (now handled by TitleBar).
})

// [ / ] presses (#767)
// Field 2026-10-09: at a very large size the bracket keys seemed dead. Two
// defects on the size side: a press at the end of the range did nothing with
// no sign of why, and presses landing before a re-render all computed the
// same next size from one stale value.
describe("[ / ] brush size presses (#767)", () => {
    test("presses before a re-render each take their own step", () => {
        let size = 50
        const update = (step: (s: number) => number) => { size = step(size) }
        const twoUp = nextBrushSize(nextBrushSize(50, 1), 1)
        expect(twoUp).toBeGreaterThan(nextBrushSize(50, 1))
        // Both presses see the size as last rendered (50).
        nudgeBrushSize(1, 50, update)
        nudgeBrushSize(1, 50, update)
        expect(size).toBe(twoUp)
        nudgeBrushSize(-1, twoUp, update)
        nudgeBrushSize(-1, twoUp, update)
        expect(size).toBe(50)
    })

    test("a press at the end of the range changes nothing and says so in the size readout", async () => {
        mountTestHarness(<TestPaintToolbar initialSettings={{ ...DEFAULT_SETTINGS, size: MAX_BRUSH_SIZE }} />)
        expect(getText("size-slider-value")).toBe(String(MAX_BRUSH_SIZE))
        let applied = 0
        nudgeBrushSize(1, MAX_BRUSH_SIZE, () => { applied++ })
        flushAll()
        expect(applied).toBe(0)
        expect(getText("size-slider-value")).toBe("Max")
        // It is a moment's notice, then the size again.
        await new Promise(r => setTimeout(r, 1100))
        flushAll()
        expect(getText("size-slider-value")).toBe(String(MAX_BRUSH_SIZE))
        mountTestHarness(<TestPaintToolbar initialSettings={{ ...DEFAULT_SETTINGS, size: MIN_BRUSH_SIZE }} />)
        nudgeBrushSize(-1, MIN_BRUSH_SIZE, () => { applied++ })
        flushAll()
        expect(applied).toBe(0)
        expect(getText("size-slider-value")).toBe("Min")
    })

    test("the Min / Max notice gives way at once when the size moves off the limit", () => {
        // Live app 2026-10-10: [ at 1 showed "Min", the ] right after it did
        // step the size to 2, but the readout said "Min" for the rest of the
        // notice: it read as a dead key.
        let size = MIN_BRUSH_SIZE
        mountTestHarness(<TestPaintToolbar initialSettings={{ ...DEFAULT_SETTINGS, size: MIN_BRUSH_SIZE }} onSettingsChangeSpy={p => { if (p.size !== undefined) size = p.size }} />)
        nudgeBrushSize(-1, MIN_BRUSH_SIZE, () => {})
        flushAll()
        expect(getText("size-slider-value")).toBe("Min")
        drag("size-slider", 0, -60)
        flushAll()
        expect(size).toBeGreaterThan(MIN_BRUSH_SIZE)   // liveness: the size moved
        expect(getText("size-slider-value")).toBe(String(Math.round(size)))
    })

    test("a press that moves the size shows the size, not a limit", () => {
        mountTestHarness(<TestPaintToolbar initialSettings={{ ...DEFAULT_SETTINGS, size: 100 }} />)
        let applied = 0
        nudgeBrushSize(1, 100, () => { applied++ })
        flushAll()
        expect(applied).toBe(1)
        expect(getText("size-slider-value")).toBe("100")
    })
})

// Interim slider gestures (#503 P0-F)
// With onSettingsInterim wired (as GraphContentArea does), a size drag must
// stream per-move values through the interim path and commit EXACTLY ONCE on
// release — the per-move React state commits were re-rendering the whole
// NodeGraph tree at pen rate. The slider's readout must stay live from its
// local drag value even though the parent never re-renders mid-gesture.
describe("PaintToolbar interim slider gestures (#503 P0-F)", () => {
    function sliderValueText(): string {
        const el = getElement("size-slider-value")
        if (!el) throw new Error("size-slider-value not found")
        return (el as unknown as { getText(): string }).getText()
    }

    function InterimHarness({ record }: {
        record: { interim: Array<Partial<BrushSettings>>; commits: Array<Partial<BrushSettings>> }
    }) {
        const [settings, setSettings] = useState<BrushSettings>(DEFAULT_SETTINGS)
        // Mirrors index.tsx routing: interim -> store only; commit -> clear
        // store + state.
        const handleInterim = (partial: Partial<BrushSettings>) => {
            record.interim.push(partial)
            setInterimBrushSettings(partial)
        }
        const handleCommit = (partial: Partial<BrushSettings>) => {
            record.commits.push(partial)
            clearInterimBrushSettings()
            setSettings(prev => ({ ...prev, ...partial }))
        }
        return (
            <ContextMenuProvider>
                <TooltipProvider>
                    <View style={{ width: 600, height: 900, position: "relative" }}>
                        <PaintToolbar
                            toolMode="brush"
                            brushSettings={settings}
                            activePresetId="charcoal"
                            brushPresets={MOCK_BRUSH_PRESETS}
                            onSettingsChange={handleCommit}
                            onSettingsInterim={handleInterim}
                            onPresetChange={() => {}}
                            titlebarHeight={28}
                        />
                    </View>
                </TooltipProvider>
            </ContextMenuProvider>
        )
    }

    test("size drag streams interim, commits once on release, clears the store", () => {
        const record = { interim: [] as Array<Partial<BrushSettings>>, commits: [] as Array<Partial<BrushSettings>> }
        mountTestHarness(<InterimHarness record={record} />)

        const slider = getElement("size-slider")
        if (!slider) throw new Error("size-slider not found")
        const r = slider.getScreenRect()
        const cx = r.x + r.width / 2

        pointerSequence([{ type: "down", x: cx, y: r.y + r.height * 0.7 }])
        pointerSequence([{ type: "move", x: cx, y: r.y + r.height * 0.5 }])
        pointerSequence([{ type: "move", x: cx, y: r.y + r.height * 0.3 }])

        // Mid-gesture: interim stream flowing, ZERO commits, overlay live.
        expect(record.interim.length >= 3).toBe(true)
        expect(record.commits.length).toBe(0)
        const lastInterim = record.interim[record.interim.length - 1]?.size
        expect(getInterimBrushSettings()?.size).toBe(lastInterim)
        // Readout tracks the local drag value with no parent re-render.
        expect(sliderValueText()).toBe(`${Math.round(lastInterim ?? -1)}`)

        pointerSequence([{ type: "up", x: cx, y: r.y + r.height * 0.3 }])

        // Release: exactly one commit carrying the final interim value; the
        // store hands back to the committed path.
        expect(record.commits.length).toBe(1)
        expect(record.commits[0]?.size).toBe(lastInterim)
        expect(getInterimBrushSettings()).toBe(null)
        expect(sliderValueText()).toBe(`${Math.round(lastInterim ?? -1)}`)
    })

    test("legacy behavior without onSettingsInterim: every move commits", () => {
        const commits: Array<Partial<BrushSettings>> = []
        mountTestHarness(
            <TestPaintToolbar onSettingsChangeSpy={(p) => commits.push(p)} />
        )
        const slider = getElement("size-slider")
        if (!slider) throw new Error("size-slider not found")
        const r = slider.getScreenRect()
        const cx = r.x + r.width / 2
        pointerSequence([{ type: "down", x: cx, y: r.y + r.height * 0.7 }])
        pointerSequence([{ type: "move", x: cx, y: r.y + r.height * 0.4 }])
        pointerSequence([{ type: "up", x: cx, y: r.y + r.height * 0.4 }])
        expect(commits.length >= 2).toBe(true)
    })
})
