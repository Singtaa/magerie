// Apply helpers: turn a category pick or a macro move into the param-entry
// list the graph commits (NodeGraph's onParamsChange → commitParamsChange,
// one state pass + ONE history entry per gesture).

import type { BrushDefinition } from "../node-types"
import type { BrushCategoryDef, BrushMacroDef, BrushParamEntry } from "./types"

const round3 = (v: number): number => Math.round(v * 1000) / 1000

/** Linear interpolation rounded to 3 decimals, so macro output values stay
 *  stable/readable in params, undo entries, and serialized documents. */
export function lerp(a: number, b: number, t: number): number {
    return round3(a + (b - a) * t)
}

/**
 * The params that applying `category` to a brush node produces: the full
 * recipe, every macro at its default position, and the simple-mode
 * bookkeeping fields (`simpleCategory`, `simpleMacros`). The recipe is a
 * complete BrushDefinition, so switching categories fully resets the
 * technical surface; `shapeAssetPath` / `grainAssetPath` / `pixelShape` /
 * `previewBackdrop` are
 * present even when absent from the recipe (value `undefined`) so a category
 * without a shape clears the previous one, and one that is not Pixel lays
 * soft dabs again. Also the source of a fresh node's default
 * params (the brush definition's getDefaultParams applies the first
 * category), so a chip click and a new node cannot drift apart.
 */
export function categoryParams(category: BrushCategoryDef): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...category.recipe }
    merged.shapeAssetPath = category.recipe.shapeAssetPath
    merged.grainAssetPath = category.recipe.grainAssetPath
    merged.pixelShape = category.recipe.pixelShape
    merged.previewBackdrop = category.recipe.previewBackdrop
    const macros: Record<string, number> = {}
    for (const m of category.macros) {
        macros[m.key] = m.defaultValue
        Object.assign(merged, m.apply(m.defaultValue))
    }
    merged.simpleCategory = category.id
    merged.simpleMacros = macros
    return merged
}

/** `categoryParams` in the entry-list shape `onParamsChange` consumes. */
export function categoryApplyEntries(category: BrushCategoryDef): BrushParamEntry[] {
    return Object.entries(categoryParams(category)).map(([paramKey, value]) => ({ paramKey, value }))
}

/**
 * Entries for a macro release-commit: the macro's owned params at `t` plus
 * the updated `simpleMacros` record. Only the owned params are written, so
 * Advanced-mode edits to unrelated params survive.
 */
export function macroApplyEntries(
    category: BrushCategoryDef,
    macroKey: string,
    t: number,
    currentMacros: Record<string, number> | undefined,
): BrushParamEntry[] {
    const macro = category.macros.find(m => m.key === macroKey)
    if (!macro) return []
    const entries: BrushParamEntry[] = Object.entries(macro.apply(t))
        .map(([paramKey, value]) => ({ paramKey, value }))
    entries.push({ paramKey: "simpleMacros", value: { ...currentMacros, [macroKey]: t } })
    return entries
}

/**
 * True when any of the macro's OWNED params no longer matches what
 * `apply(value)` would write — i.e. the user edited it in Advanced mode.
 * Drives the "customized" dot on the macro row (#552 Phase 3); moving the
 * macro re-asserts ownership and clears it. Numbers compare with a small
 * tolerance (macro outputs are round3'd; Advanced sliders emit raw floats).
 */
export function isMacroCustomized(
    macro: BrushMacroDef,
    value: number,
    params: Partial<BrushDefinition>,
): boolean {
    const record = params as Record<string, unknown>
    for (const [key, expected] of Object.entries(macro.apply(value))) {
        const actual = record[key]
        if (typeof expected === "number" && typeof actual === "number") {
            if (Math.abs(actual - expected) > 0.002) return true
        } else if (actual !== expected) {
            return true
        }
    }
    return false
}

/**
 * Merge a macro position into a params snapshot without committing — the
 * interim path that drives the live auto-preview during a macro drag.
 */
export function macroPreviewParams<P extends BrushDefinition>(
    params: P,
    category: BrushCategoryDef,
    macroKey: string,
    t: number,
): P {
    const macro = category.macros.find(m => m.key === macroKey)
    if (!macro) return params
    return { ...params, ...macro.apply(t) }
}
