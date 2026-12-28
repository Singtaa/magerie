// Brush Library Tests (#40)
//
// Exercises the brush library reducer (create/duplicate/delete/rename/update/
// import/togglePublic/select/category filter) and the pure conversion helper
// presetToBrushSettings. Goes through the useBrushLibrary hook via a tiny
// harness component so the reducer runs in real React context.

import React from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
} from "./framework"
import {
    useBrushLibrary,
    presetToBrushSettings,
    DEFAULT_BRUSH_PRESETS,
    resolveLibraryBrush,
    type BrushPreset,
    type BrushDefinition,
    type BrushLibraryAction,
    type BrushLibraryState,
} from "../src/brush-library"
import { createDefaultBrushDefinition } from "../src/brush"
import type { LibraryRegistry } from "../src/library"

// Harness — exposes the hook's state + dispatch through module-scoped refs

interface HookRefs {
    state: BrushLibraryState | null
    dispatch: ((action: BrushLibraryAction) => void) | null
    setActiveCategory: ((category: string | null) => void) | null
}

const refs: HookRefs = { state: null, dispatch: null, setActiveCategory: null }

function Harness({
    initialPresets,
    selectedPresetId,
}: {
    initialPresets: BrushPreset[]
    selectedPresetId?: string | null
}) {
    const lib = useBrushLibrary({ initialPresets, selectedPresetId })
    refs.state = lib.state
    refs.dispatch = lib.dispatch
    refs.setActiveCategory = lib.setActiveCategory
    return null
}

function mount(initialPresets: BrushPreset[], selectedPresetId?: string | null) {
    refs.state = null
    refs.dispatch = null
    refs.setActiveCategory = null
    mountTestHarness(<Harness initialPresets={initialPresets} selectedPresetId={selectedPresetId} />)
}

function dispatch(action: BrushLibraryAction) {
    if (!refs.dispatch) throw new Error("Harness not mounted")
    refs.dispatch(action)
    flushAll()
}

function state(): BrushLibraryState {
    if (!refs.state) throw new Error("Harness not mounted")
    return refs.state
}

// Test fixtures

function makePreset(
    overrides: Partial<Omit<BrushPreset, "definition">> & { definition?: Partial<BrushDefinition> } = {},
): BrushPreset {
    const { definition: defOverrides, ...envelope } = overrides
    return {
        id: "id-1",
        name: "Test",
        category: "Custom",
        isBuiltIn: false,
        sortOrder: 0,
        isPublic: false,
        source: "custom",
        ...envelope,
        definition: { ...createDefaultBrushDefinition(), ...defOverrides },
    }
}

// select

describe("brush-library: select", () => {
    test("selecting a preset sets selectedPresetId", () => {
        mount([
            makePreset({ id: "p1", name: "One" }),
            makePreset({ id: "p2", name: "Two", sortOrder: 1 }),
        ])
        expect(state().selectedPresetId).toBe(null)
        dispatch({ type: "select", presetId: "p2" })
        expect(state().selectedPresetId).toBe("p2")
    })

    test("mount with selectedPresetId uses it as the initial selection", () => {
        mount([makePreset({ id: "initial" })], "initial")
        expect(state().selectedPresetId).toBe("initial")
    })
})

// create

describe("brush-library: create", () => {
    test("create adds a new preset and selects it", () => {
        mount([makePreset({ id: "existing" })])
        expect(state().presets.length).toBe(1)
        dispatch({ type: "create" })
        const s = state()
        expect(s.presets.length).toBe(2)
        expect(s.selectedPresetId).not.toBe(null)
        expect(s.selectedPresetId).not.toBe("existing")
    })

    test("create assigns a sortOrder after the highest existing one", () => {
        mount([
            makePreset({ id: "a", sortOrder: 5 }),
            makePreset({ id: "b", sortOrder: 10 }),
        ])
        dispatch({ type: "create" })
        const created = state().presets.find(p => p.id !== "a" && p.id !== "b")
        expect(created).toBeDefined()
        expect(created!.sortOrder).toBe(11)
    })
})

// duplicate

describe("brush-library: duplicate", () => {
    test("duplicating a preset creates a non-builtin copy with ' Copy' suffix", () => {
        mount([makePreset({ id: "src", name: "Ink Pen", isBuiltIn: true, source: "builtin" })])
        dispatch({ type: "duplicate", sourceId: "src" })
        const s = state()
        expect(s.presets.length).toBe(2)
        const copy = s.presets.find(p => p.id !== "src")!
        expect(copy.name).toBe("Ink Pen Copy")
        expect(copy.isBuiltIn).toBe(false)
        expect(copy.source).toBe("custom")
        expect(copy.isPublic).toBe(false)
    })

    test("duplicate selects the new copy", () => {
        mount([makePreset({ id: "src" })])
        dispatch({ type: "duplicate", sourceId: "src" })
        expect(state().selectedPresetId).not.toBe("src")
        expect(state().selectedPresetId).not.toBe(null)
    })

    test("duplicate on unknown source is a no-op", () => {
        mount([makePreset({ id: "a" })])
        dispatch({ type: "duplicate", sourceId: "does-not-exist" })
        expect(state().presets.length).toBe(1)
    })
})

// delete

describe("brush-library: delete", () => {
    test("deleting a custom preset removes it", () => {
        mount([
            makePreset({ id: "keep" }),
            makePreset({ id: "doomed", sortOrder: 1 }),
        ])
        dispatch({ type: "delete", presetId: "doomed" })
        expect(state().presets.map(p => p.id)).toEqual(["keep"])
    })

    test("deleting a built-in preset is rejected", () => {
        mount([makePreset({ id: "builtin", isBuiltIn: true })])
        dispatch({ type: "delete", presetId: "builtin" })
        expect(state().presets.length).toBe(1)
    })

    test("deleting the selected preset moves selection to the previous one", () => {
        mount([
            makePreset({ id: "a" }),
            makePreset({ id: "b", sortOrder: 1 }),
            makePreset({ id: "c", sortOrder: 2 }),
        ], "b")
        dispatch({ type: "delete", presetId: "b" })
        expect(state().selectedPresetId).toBe("a")
    })

    test("deleting the only preset clears the selection", () => {
        mount([makePreset({ id: "alone" })], "alone")
        dispatch({ type: "delete", presetId: "alone" })
        expect(state().selectedPresetId).toBe(null)
    })
})

// rename + update

describe("brush-library: rename", () => {
    test("rename changes only the name", () => {
        mount([makePreset({ id: "p", name: "Old", definition: { spacing: 0.1 } })])
        dispatch({ type: "rename", presetId: "p", name: "New Name" })
        const p = state().presets.find(pp => pp.id === "p")!
        expect(p.name).toBe("New Name")
        expect(p.definition.spacing).toBe(0.1)
    })
})

describe("brush-library: update", () => {
    test("update modifies allowed fields", () => {
        mount([makePreset({ id: "p", definition: { spacing: 0.1, smoothing: 0 } })])
        dispatch({ type: "update", presetId: "p", changes: { spacing: 0.5, smoothing: 0.3 } })
        const p = state().presets.find(pp => pp.id === "p")!
        expect(p.definition.spacing).toBe(0.5)
        expect(p.definition.smoothing).toBe(0.3)
    })

    test("update ignores protected fields (id, isBuiltIn, source, importedFrom)", () => {
        mount([makePreset({ id: "p", isBuiltIn: false, source: "custom" })])
        dispatch({
            type: "update",
            presetId: "p",
            // Not actually possible via types, but the reducer is the last line of defence
            changes: {
                id: "hacked",
                isBuiltIn: true,
                source: "builtin",
            } as unknown as Partial<BrushPreset>,
        })
        const p = state().presets.find(pp => pp.id === "p")!
        expect(p.id).toBe("p")
        expect(p.isBuiltIn).toBe(false)
        expect(p.source).toBe("custom")
    })
})

// import

describe("brush-library: import", () => {
    test("imported presets are appended with sequential sortOrders", () => {
        mount([makePreset({ id: "existing", sortOrder: 5 })])
        dispatch({
            type: "import",
            presets: [
                makePreset({ id: "i1", sortOrder: 0, name: "Imported One" }),
                makePreset({ id: "i2", sortOrder: 0, name: "Imported Two" }),
            ],
        })
        const s = state()
        expect(s.presets.length).toBe(3)
        const i1 = s.presets.find(p => p.id === "i1")!
        const i2 = s.presets.find(p => p.id === "i2")!
        // Should be assigned sortOrders maxSort+1, maxSort+2 = 6, 7
        expect(i1.sortOrder).toBe(6)
        expect(i2.sortOrder).toBe(7)
    })
})

// togglePublic

describe("brush-library: togglePublic", () => {
    test("togglePublic flips isPublic", () => {
        mount([makePreset({ id: "p", isPublic: false })])
        dispatch({ type: "togglePublic", presetId: "p" })
        expect(state().presets.find(p => p.id === "p")!.isPublic).toBe(true)
        dispatch({ type: "togglePublic", presetId: "p" })
        expect(state().presets.find(p => p.id === "p")!.isPublic).toBe(false)
    })
})

// categories

describe("brush-library: categories", () => {
    test("categories are derived in first-seen order from presets", () => {
        mount([
            makePreset({ id: "a", category: "Ink" }),
            makePreset({ id: "b", category: "Paint", sortOrder: 1 }),
            makePreset({ id: "c", category: "Ink", sortOrder: 2 }),
        ])
        expect(state().categories).toEqual(["Ink", "Paint"])
    })

    test("setActiveCategory filters the visible presets", () => {
        mount([
            makePreset({ id: "a", category: "Ink" }),
            makePreset({ id: "b", category: "Paint", sortOrder: 1 }),
        ])
        expect(state().presets.length).toBe(2)
        refs.setActiveCategory!("Paint")
        flushAll()
        const s = state()
        expect(s.presets.length).toBe(1)
        expect(s.presets[0].id).toBe("b")
        expect(s.activeCategory).toBe("Paint")
    })

    test("setActiveCategory(null) restores all presets", () => {
        mount([
            makePreset({ id: "a", category: "Ink" }),
            makePreset({ id: "b", category: "Paint", sortOrder: 1 }),
        ])
        refs.setActiveCategory!("Paint")
        flushAll()
        expect(state().presets.length).toBe(1)
        refs.setActiveCategory!(null)
        flushAll()
        expect(state().presets.length).toBe(2)
    })
})

// presetToBrushSettings — pure function

describe("presetToBrushSettings", () => {
    const color = { r: 0.1, g: 0.2, b: 0.3 }

    test("returns size, color, opacity from toolbar params", () => {
        const preset = makePreset({})
        const s = presetToBrushSettings(preset, 42, color, 0.75)
        expect(s.size).toBe(42)
        expect(s.color).toEqual(color)
        expect(s.opacity).toBe(0.75)
    })

    test("builds identity dynamics for disabled pressure channels (no-op)", () => {
        // Post-0a the hydrate always builds dynamics from the flat fields; an
        // identity range (min === max === 1) resolves to a no-op multiplier in
        // the StrokeCoordinator, so it's behavior-equivalent to "no dynamics".
        const preset = makePreset({
            definition: {
                sizeMin: 1, sizeMax: 1, sizeCurve: 1,
                opacityMin: 1, opacityMax: 1, opacityCurve: 1,
                flow: 1,
            },
        })
        const s = presetToBrushSettings(preset, 10, color, 1)
        expect(s.dynamics?.size).toEqual({ min: 1, max: 1, curve: 1 })
        expect(s.dynamics?.opacity).toEqual({ min: 1, max: 1, curve: 1 })
        expect(s.dynamics?.flow).toEqual({ min: 1, max: 1, curve: 1 })
    })

    test("includes dynamics.size from the definition's size range", () => {
        const preset = makePreset({
            definition: { sizeMin: 0.2, sizeMax: 0.9, sizeCurve: 1.5 },
        })
        const s = presetToBrushSettings(preset, 10, color, 1)
        expect(s.dynamics?.size).toEqual({ min: 0.2, max: 0.9, curve: 1.5 })
    })

    test("mirrors shapeAssetPath into shapeTexturePath", () => {
        const preset = makePreset({ definition: { shapeAssetPath: "assets/brushes/ink.jpg" } })
        const s = presetToBrushSettings(preset, 10, color, 1)
        expect(s.shapeTexturePath).toBe("assets/brushes/ink.jpg")
    })

    test("passes through blend mode and smoothing", () => {
        const preset = makePreset({ definition: { blendMode: "multiply", smoothing: 0.42 } })
        const s = presetToBrushSettings(preset, 10, color, 1)
        expect(s.blendMode).toBe("multiply")
        expect(s.smoothing).toBe(0.42)
    })
})

// defaults

describe("brush-library: defaults", () => {
    test("DEFAULT_BRUSH_PRESETS is a non-empty array", () => {
        expect(Array.isArray(DEFAULT_BRUSH_PRESETS)).toBe(true)
        expect(DEFAULT_BRUSH_PRESETS.length).toBeGreaterThan(0)
    })

    test("every default preset has a unique id", () => {
        const ids = new Set(DEFAULT_BRUSH_PRESETS.map(p => p.id))
        expect(ids.size).toBe(DEFAULT_BRUSH_PRESETS.length)
    })

    test("mounting with DEFAULT_BRUSH_PRESETS renders without crashing", () => {
        mount([...DEFAULT_BRUSH_PRESETS])
        expect(state().presets.length).toBe(DEFAULT_BRUSH_PRESETS.length)
    })
})

// resolveLibraryBrush (#259 / #275)
// Pure resolution seam shared by Action Bar brush-slot recall + chip thumbnail:
// given a resolved library registry + brush id, return the brush node and its
// shape-texture path (or null when the id isn't a brush). Tested with a stub
// registry so the composition (the App's recall/thumbnail rely on) is covered
// without the App's React/GPU coupling.
describe("resolveLibraryBrush", () => {
    function stubRegistry(node: unknown, shapePath: string | null = null, grainPath: string | null = null): LibraryRegistry {
        return {
            getNode: (id: string) => ((node as { id?: string })?.id === id ? node : null),
            getBrushShapePath: () => shapePath,
            getBrushGrainPath: () => grainPath,
        } as unknown as LibraryRegistry
    }

    test("returns the brush node + its shape path", () => {
        const node = { id: "b1", type: "brush", params: { spacing: 0.1 }, label: "Ink" }
        const r = resolveLibraryBrush(stubRegistry(node, "/tmp/ink.png"), "b1")
        expect(r?.node).toBe(node)
        expect(r?.shapePath).toBe("/tmp/ink.png")
    })

    test("returns the grain path alongside the shape (recall must not drop grain)", () => {
        const node = { id: "b1", type: "brush", params: {}, label: "Chalk" }
        const r = resolveLibraryBrush(stubRegistry(node, "/tmp/chalk.png", "/tmp/paper.png"), "b1")
        expect(r?.grainPath).toBe("/tmp/paper.png")
    })

    test("returns a null shape path when the brush has no shape blob", () => {
        const node = { id: "b1", type: "brush", params: {}, label: "Ink" }
        const r = resolveLibraryBrush(stubRegistry(node, null), "b1")
        expect(r?.shapePath).toBeNull()
        expect(r?.grainPath).toBeNull()
    })

    test("returns null for a non-brush node (e.g. an image)", () => {
        const node = { id: "i1", type: "image", params: {}, label: "Pic" }
        expect(resolveLibraryBrush(stubRegistry(node), "i1")).toBeNull()
    })

    test("returns null when the id isn't in the registry", () => {
        expect(resolveLibraryBrush(stubRegistry(null), "missing")).toBeNull()
    })
})
