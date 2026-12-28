// Built-in Brush Presets
// Default brushes that ship with every new document.
// Shape textures use bundled asset paths (definition.shapeAssetPath).

import type { BrushPreset } from "./types"
import { createDefaultBrushDefinition } from "../brush"

/**
 * Default brush presets auto-populated into new documents.
 * Built-in brushes have stable IDs prefixed with "builtin:".
 *
 * Each preset = a library envelope + a BrushDefinition. The definition spreads
 * createDefaultBrushDefinition() and overrides only what gives the brush its
 * character. Note: the legacy built-ins shipped with opacity-pressure
 * dynamics DISABLED, so we collapse opacity to an identity range
 * (min = max = 1) — matching the pre-0a behavior where `dynamicOpacity: false`
 * made the stored range inert.
 */
export const DEFAULT_BRUSH_PRESETS: BrushPreset[] = [
    {
        id: "builtin:charcoal",
        name: "Charcoal",
        category: "Dry Media",
        isBuiltIn: true,
        isPublic: true,
        source: "builtin",
        sortOrder: 0,
        definition: {
            ...createDefaultBrushDefinition(),
            shapeAssetPath: "assets/brush-shapes/charcoal.jpg",
            spacing: 0.15,
            rotationMode: "followStroke",
            jitterLateral: 0.15,
            smoothing: 0.3,
            opacityMin: 1,
            opacityMax: 1,
        },
    },
    {
        id: "builtin:acrylic",
        name: "Acrylic",
        category: "Paint",
        isBuiltIn: true,
        isPublic: true,
        source: "builtin",
        sortOrder: 1,
        definition: {
            ...createDefaultBrushDefinition(),
            // Same first-party tip + grain as the Simple-mode Paint category
            // (paint_spray.png / paint_cloud.png).
            shapeAssetPath: "assets/brush-shapes/paint_spray.png",
            grainAssetPath: "assets/brush-grains/paint_cloud.png",
            grainApply: "multiply",
            grainMode: "texturized",
            grainDepth: 0.45,
            grainScale: 0.25,   // 25% == 1x native (a 1024 grain tiles once per 1024 px)
            spacing: 0.2,
            opacityMin: 1,
            opacityMax: 1,
        },
    },
    {
        id: "builtin:ink",
        name: "Ink",
        category: "Ink",
        isBuiltIn: true,
        isPublic: true,
        source: "builtin",
        sortOrder: 2,
        definition: {
            ...createDefaultBrushDefinition(),
            shapeAssetPath: "assets/brush-shapes/ink.jpg",
            spacing: 0.12,
            rotationMode: "followStroke",
            opacityMin: 1,
            opacityMax: 1,
        },
    },
]

/** Create a new empty custom brush with sensible defaults. */
export function createDefaultPreset(id: string): BrushPreset {
    return {
        id,
        name: "New Brush",
        category: "Custom",
        isBuiltIn: false,
        isPublic: false,
        source: "custom",
        sortOrder: 0,
        definition: {
            ...createDefaultBrushDefinition(),
            // Legacy "New Brush" defaults: fixed rotation, opacity dynamics off.
            rotationMode: "fixed",
            opacityMin: 1,
            opacityMax: 1,
        },
    }
}
