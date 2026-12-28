// Brush Library Types
// Shape file for the brush preset library.
// Defines brush presets, library state, and action types.

import type { BrushBlendMode, BrushRenderingMode, RotationMode, BrushDefinition } from "../brush"
import type { LibraryRegistry } from "../library"
import type { BrushNodeParams } from "../document"

export type { BrushBlendMode, BrushRenderingMode, BrushDefinition }

/** Backward-compatible alias for RotationMode */
export type BrushRotationMode = RotationMode

/**
 * A brush preset stored in the document.
 *
 * Shape textures are referenced by file path (shapeAssetPath).
 * Built-in brushes use paths extracted from default-brushes.mage.
 * When shapeAssetPath is undefined, the brush uses a procedural circle.
 */
export interface BrushPreset {
    /** Unique identifier (e.g., "builtin:charcoal" or UUID for custom) */
    id: string
    /** Display name */
    name: string
    /** Category for grouping in the library panel */
    category: string
    /** Whether this is a built-in brush (cannot be deleted, params can be reset) */
    isBuiltIn: boolean
    /** Sort order within category */
    sortOrder: number
    /** Whether this brush is public (visible when others import this .mage file) */
    isPublic: boolean
    /** Where this brush came from (for display in the UI) */
    source?: "builtin" | "custom" | "imported"
    /** Original .mage file path this brush was imported from (for reference) */
    importedFrom?: string

    /** The brush itself — the canonical, shared definition (shape, stroke
     *  path, dynamics, wet-mix, grain, rendering). Identical shape to the
     *  Brush node's params payload. */
    definition: BrushDefinition
}

/** Actions dispatched against the brush library */
export type BrushLibraryAction =
    | { type: "select"; presetId: string }
    | { type: "update"; presetId: string; changes: Partial<BrushDefinition> }
    | { type: "create" }
    | { type: "duplicate"; sourceId: string }
    | { type: "delete"; presetId: string }
    | { type: "rename"; presetId: string; name: string }
    | { type: "import"; presets: BrushPreset[] }
    | { type: "togglePublic"; presetId: string }

/** State of the brush library */
export interface BrushLibraryState {
    /** All brush presets (built-in + custom), ordered */
    presets: BrushPreset[]
    /** Currently selected preset ID */
    selectedPresetId: string | null
    /** All unique categories derived from presets */
    categories: string[]
    /** Currently active category filter (null = show all) */
    activeCategory: string | null
}

export interface ResolvedLibraryBrush {
    /** The brush node from the library (type === "brush"). */
    node: NonNullable<ReturnType<LibraryRegistry["getNode"]>>
    /** Resolvable file path of the brush's shape texture, or null if none. */
    shapePath: string | null
    /** Resolvable file path of the brush's grain texture, or null if none.
     *  Twin of `shapePath` — grain lives on the library brush's in-grain
     *  connection (not in its params), so consumers can't derive it from
     *  `node.params` and must carry it alongside. */
    grainPath: string | null
}

/** A brush slot's own copy of a library brush (the Action Bar's
 *  `BrushSlotSnapshot`, #273), structurally: `shape` / `grain` are texture refs. */
export interface SlotBrushSnapshot {
    label: string
    params: Record<string, unknown>
    shape?: string
    grain?: string
}

/** What a library brush slot recalls and draws: params plus texture paths. */
export interface ResolvedSlotBrush {
    params: BrushNodeParams
    label: string
    shapePath: string | null
    grainPath: string | null
}

export interface UseBrushLibraryOptions {
    /** Initial presets loaded from the document */
    initialPresets: BrushPreset[]
    /** Initially selected preset ID */
    selectedPresetId?: string | null
}

export interface UseBrushLibraryResult {
    state: BrushLibraryState
    dispatch: (action: BrushLibraryAction) => void
    setActiveCategory: (category: string | null) => void
}
