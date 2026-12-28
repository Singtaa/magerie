// The brush picker's list at its fixed height: when the brushes overflow it,
// it shows that it scrolls. A walk at main 11cb9787a (24 Nov, the Handbook
// review note section 4) found the 13 shipped brushes 20 points taller than
// the list: the last row's labels were cut by the list's bottom edge, and the
// engine draws no scrollbar, so nothing said more was below.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, expectElement, flushAll, auditLayout } from "./framework"
import { click, elementExists, getElement, getRect } from "./framework/utils"
import { View } from "magerie-react"
import { PaintToolbar } from "../src/panels"
import { ContextMenuProvider } from "../src/components"
import { TooltipProvider } from "../src/tooltip"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import type { BrushPreset } from "../src/brush-library"

// The list's height when it overflows: the fix keeps the picker this size.
const LIST_HEIGHT = 420

const SETTINGS: BrushSettings = { size: 12, color: { r: 0.5, g: 0.3, b: 1 }, opacity: 1, spacing: 0.15, blendMode: "normal" }

function presets(n: number): BrushPreset[] {
    return Array.from({ length: n }, (_, i) => ({
        id: `more-below-${i}`,
        name: `Brush ${i + 1}`,
        category: "Library",
        isBuiltIn: false,
        isPublic: false,
        sortOrder: i,
        source: "custom" as const,
        definition: createDefaultBrushDefinition(),
    }))
}

function Picker({ list }: { list: BrushPreset[] }) {
    const [settings, setSettings] = useState<BrushSettings>(SETTINGS)
    return (
        <ContextMenuProvider>
            <TooltipProvider>
                <View testID="more-below-root" style={{ width: 600, height: 760, position: "relative" }}>
                    <PaintToolbar
                        toolMode="brush"
                        brushSettings={settings}
                        activePresetId={list[0].id}
                        brushPresets={list}
                        onSettingsChange={p => setSettings(prev => ({ ...prev, ...p }))}
                        onPresetChange={() => {}}
                        titlebarHeight={28}
                    />
                </View>
            </TooltipProvider>
        </ContextMenuProvider>
    )
}

function open(n: number): BrushPreset[] {
    const list = presets(n)
    mountTestHarness(<Picker list={list} />)
    click("brush-slot")
    flushAll()
    expectElement("brush-picker-list").toHaveNonZeroSize()
    return list
}

const bottom = (r: { y: number; height: number }) => r.y + r.height

describe("brush picker: a list taller than the picker shows that it scrolls", () => {
    test("13 brushes: the list keeps its height, and a fade along its bottom says more is below", () => {
        const list = open(13)
        const listRect = getRect("brush-picker-list")
        expect(listRect.height).toBe(LIST_HEIGHT)
        // Liveness: the last row really runs past the list (the case the walk met).
        const last = getRect(`dropdown-preset-name-${list[12].id}`)
        expect(bottom(last) > bottom(listRect)).toBe(true)

        expectElement("brush-picker-more-below").toBeVisible()
        const fade = getRect("brush-picker-more-below")
        expect(bottom(fade)).toBe(bottom(listRect))
        expect(fade.x).toBe(listRect.x)
        expect(fade.width).toBe(listRect.width)
        // Every label the list cuts is under the fade, never cut in plain view.
        for (const p of list) {
            const label = getRect(`dropdown-preset-name-${p.id}`)
            const cut = label.y < bottom(listRect) && bottom(label) > bottom(listRect)
            if (cut) expect(label.y >= fade.y - 1).toBe(true)
        }
    })

    test("scrolled to the end, the last row's labels sit wholly above the fade", () => {
        const list = open(13)
        getElement("brush-picker-list").setScrollOffset(0, 10000)
        flushAll()
        const fade = getRect("brush-picker-more-below")
        for (const p of list.slice(12)) {
            const label = getRect(`dropdown-preset-name-${p.id}`)
            expect(bottom(label) <= fade.y).toBe(true)
        }
    })

    test("4 brushes fit: no fade, every label inside the list", () => {
        const list = open(4)
        expect(elementExists("brush-picker-more-below")).toBe(false)
        for (const p of list) expectElement(`dropdown-preset-name-${p.id}`).toBeInsideOf("brush-picker-list")
        expect(auditLayout("brush-dropdown-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
