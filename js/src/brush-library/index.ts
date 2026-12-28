// Brush Library — preset collection state, default brushes, and conversion
// utilities between BrushPreset, BrushNodeParams, and BrushSettings.

export type { BrushPreset, BrushDefinition, BrushLibraryAction, BrushLibraryState, UseBrushLibraryOptions, UseBrushLibraryResult, ResolvedLibraryBrush, ResolvedSlotBrush, SlotBrushSnapshot } from "./types"

export { useBrushLibrary, brushDefinitionToSettings, presetToBrushSettings, brushNodeParamsToBrushSettings, brushNodeToPreset, brushNodesPresetKey, hydrateBrushNodeFromConnections } from "./useBrushLibrary"

export { dedupePresetsByNodeId } from "./dedupe"
export { malBrushNodeToPreset, getMalBrushPresets, dedupeMalAgainstGraph } from "./malPresets"

export { resolveLibraryBrush, resolveSlotBrush } from "./resolveLibraryBrush"

export { DEFAULT_BRUSH_PRESETS } from "./defaults"
