// Brush Simple Mode — shape file.
// Category + macro definitions for the Brush node's Simple view: the user
// picks a physical category (Charcoal / Ink / Paint / ...) and tunes a small
// set of physically-named macro sliders; each macro maps its 0-1 position
// onto the technical BrushDefinition params it owns.

import type { BrushDefinition } from "../node-types"

/** Node-body UI mode for the Brush node. Absent on params = "advanced"
 *  (pre-simple-mode documents keep the full param view they were authored
 *  in); freshly-created nodes default to "simple". */
export type BrushUiMode = "simple" | "advanced"

/**
 * One physical macro control in the Simple view. A macro is a lens over the
 * technical params: moving it writes ONLY the params it owns (its `apply`
 * key set), so Advanced-mode edits to unrelated params survive macro moves.
 */
export interface BrushMacroDef {
    /** Stable key, unique within its category ("softness"). Also the key
     *  under `params.simpleMacros`. */
    key: string
    /** Row label ("Softness"). */
    label: string
    /** Physical word at t=0 ("Hard"). Rendered under the track's left end. */
    minLabel: string
    /** Physical word at t=1 ("Soft"). Rendered under the track's right end. */
    maxLabel: string
    /** Position (0-1) applied when the category is picked. `apply(defaultValue)`
     *  merged over the recipe defines the category's baseline brush, so tune
     *  the two together. */
    defaultValue: number
    /**
     * Map a macro position to the technical params this macro owns.
     * MUST return the same key set for every t — the stable owned set is the
     * contract that keeps macros composable with Advanced edits (and lets a
     * later "customized" indicator diff against it). No two macros in one
     * category may own the same param. Pinned by brush-simple-mode tests.
     */
    apply: (t: number) => Partial<BrushDefinition>
}

/** A Simple-mode brush category ("what kind of brush is this physically"). */
export interface BrushCategoryDef {
    /** Stable id persisted in `params.simpleCategory` ("charcoal"). */
    id: string
    /** Chip label ("Charcoal"). */
    label: string
    /** Icon registry name for the chip. */
    icon: string
    /**
     * Baseline recipe applied when the category is picked. A COMPLETE
     * BrushDefinition (spread from `createDefaultBrushDefinition()`) so
     * switching categories fully resets the technical surface — no residue
     * from the previous category survives the switch.
     */
    recipe: BrushDefinition
    /** Physical macro controls, rendered in order. */
    macros: BrushMacroDef[]
}

/** One param write, in the shape `onParamsChange` consumes. */
export interface BrushParamEntry {
    paramKey: string
    value: unknown
}
