// node-types' runtime values. The types two of them define (NodeCategory,
// SignalBindableParam) are in types/.

/** A paint scope's step cap: none (#766). The native history tiers' shared
 *  budget bounds paint undo (HistoryStore.h); set explicitly, since an
 *  uncapped scope's native default is 20. */
export const PAINT_SCOPE_CAP = Number.MAX_SAFE_INTEGER

/** One list drives both the NodeCategory union and the Omni menu's order, so
 *  a new category cannot be silently dropped from the menu (#64). */
export const NODE_CATEGORIES = ["INPUT", "GENERATORS", "FILTERS", "BLEND", "3D", "OUTPUT"] as const

/** What a person reads for each category (the Omni menu's chips and headers). */
export const NODE_CATEGORY_LABELS: Record<typeof NODE_CATEGORIES[number], string> = {
    INPUT: "Input", GENERATORS: "Generators", FILTERS: "Filters", BLEND: "Blend", "3D": "3D", OUTPUT: "Output",
}

/** Families: related nodes inside one category that the Omni menu folds
 *  into one row (Flood Fill and its five variants), and search tags with
 *  the family's name. A node joins one with `family: "<id>"` beside its
 *  `category`, which must be the family's. Every family name a person reads
 *  is in this list. A family shows as a row only while two or more of its
 *  nodes are in the menu. */
export const NODE_FAMILIES = [
    { id: "video", label: "Video", category: "INPUT" },
    { id: "signals", label: "Signals", category: "GENERATORS" },
    { id: "numbers", label: "Numbers", category: "GENERATORS" },
    { id: "adjustments", label: "Adjustments", category: "FILTERS" },
    { id: "channels", label: "Channels", category: "FILTERS" },
    { id: "warp", label: "Warp", category: "FILTERS" },
    { id: "shadowGlow", label: "Shadow & Glow", category: "FILTERS" },
    { id: "heightNormal", label: "Height & Normal", category: "FILTERS" },
    { id: "floodFill", label: "Flood Fill", category: "FILTERS" },
    { id: "frames", label: "Frames", category: "FILTERS" },
    { id: "material", label: "Material", category: "FILTERS" },
    { id: "creature", label: "Creature", category: "3D" },
    { id: "modifiers", label: "Modifiers", category: "3D" },
] as const satisfies readonly { id: string; label: string; category: typeof NODE_CATEGORIES[number] }[]

/** Clip transform fields a signal can drive. All five lower identically (one
 *  field name), so the set is the transform snapshot minus nothing. Volume is
 *  deliberately absent: it needs `volumeRamps`, a different lowering. */
export const SIGNAL_BINDABLE_PARAMS = ["opacity", "scale", "x", "y", "rotation"] as const
