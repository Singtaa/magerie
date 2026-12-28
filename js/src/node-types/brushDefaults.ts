// A fresh brush, and the params whose change never touches the preview's
// pixels: runtime values beside the BrushDefinition type in types/.

import type { BrushDefinition, BrushNodeParams } from "./types"

/**
 * Keys that never change the preview's pixels. BrushNode's auto-preview regen
 * skips when only these differ, so the 600 ms post-stroke capture that writes
 * `previewThumbnail` doesn't regen again. A new persistence-only field goes
 * here; a render-affecting one needs nothing.
 */
export const PERSISTENCE_ONLY_BRUSH_PARAMS: ReadonlySet<string> = new Set<keyof BrushNodeParams>([
    "previewThumbnail",
    // Not render-affecting alone: a macro move's batch also writes real
    // params and still regens; a bare uiMode toggle or macro sync does not.
    "uiMode",
    "simpleCategory",
    "simpleMacros",
])

/**
 * True when the diff is non-empty and every changed key is persistence-only.
 * False on no diff at all: the caller decides what an equal reschedule means.
 */
export function isPersistenceOnlyDiff(
    prev: Record<string, unknown>,
    cur: Record<string, unknown>,
): boolean {
    let anyDiff = false
    const keys = new Set([...Object.keys(prev), ...Object.keys(cur)])
    for (const k of keys) {
        if (prev[k] === cur[k]) continue
        anyDiff = true
        if (!PERSISTENCE_ONLY_BRUSH_PARAMS.has(k)) return false
    }
    return anyDiff
}

/** A fresh brush, for the Brush node's `getDefaultParams` and the library's
 *  `createDefaultPreset`. No shapeAssetPath (procedural circle) and no
 *  pressureCurve (identity). */
export function createDefaultBrushDefinition(): BrushDefinition {
    return {
        rotationMode: "random",
        rotation: 0,
        // rotationScatter 1 reproduces rotationMode "random" exactly.
        rotationScatter: 1,
        rotationFollowStroke: false,
        rotationRandomized: 0,
        count: 1,
        countJitter: 0,
        roundness: 1,
        flipX: false,
        flipY: false,
        spacing: 0.05,
        spacingJitter: 0,
        jitterLateral: 0,
        jitterLinear: 0,
        fallOff: 0,
        // So a fresh brush isn't jittery. Baked, not a UI knob; MAL brushes
        // inherit it unless they set their own.
        smoothing: 0.15,
        // Off: imperceptible on a clean pen (#398 tracks a noisy-device knob).
        pressureSmoothing: 0,
        flow: 1,
        blendMode: "normal",
        sizeMin: 0.2,
        sizeMax: 1.0,
        sizeCurve: 1,
        opacityMin: 0.2,
        opacityMax: 1.0,
        opacityCurve: 1,
        renderingMode: "lightGlaze",
        dilution: 0,
        charge: 1,         // never runs dry
        wetnessJitter: 0,
        pull: 0,
        grade: 0,
        wetMixBlur: 0,
        wetMixBlurJitter: 0,
        grainMode: "texturized",
        grainApply: "multiply",
        grainDetail: 0.5,
        grainDepth: 0.5,
        grainScale: 0.25,  // shown as 25%, which is 1x native
        buildup: 0,
        wetEdges: 0,
        burntEdges: 0,
        burntEdgesBlendMode: "multiply",
        wetBlur: 0,
        taperStartLength: 0,
        taperEndLength: 0,
        taperSize: 0,
        taperOpacity: 0,
        taperPressure: 0,
        taperTip: 0,
        tiltAngle: 0,
        tiltSize: 0,
        tiltOpacity: 0,
        tiltGradation: 0,
        tiltRoundness: 0,
        rotationFollowTilt: false,
        // No pixelShape: absent is the antialiased stamp, so every recipe and
        // shipped brush keeps its params as they were. No previewBackdrop:
        // absent is the default for the brush's effect.
    }
}
