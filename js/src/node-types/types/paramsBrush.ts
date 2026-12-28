// Brush node params (BrushDefinition, the persisted brush). Type-only; its
// one import is from the native contract (the stroke shapes,
// magerie-stroke.d.ts). The defaults and the persistence-only diff are
// ../brushDefaults.ts.

import type { BrushBlendMode, BrushPreviewBackdrop, BrushRenderingMode, RotationMode, CurvePoint } from "../../magerie"

/** Re-exported for the node-types entry, which takes this file whole. */
export type { BrushRenderingMode }

/**
 * What a brush is, as persisted in the Brush node's params; MAL and library
 * presets are derived from it. Tool state (size in px, colour, stroke
 * opacity) and resolved texture ids live on {@link BrushSettings}.
 *
 * An OPTIONAL new field needs no migration; reshaping an existing one does.
 * Versions live on the surfaces that carry a definition (the node's
 * `paramsVersion`, the MAL blob), not on the definition.
 */
export interface BrushDefinition {
    // Shape
    /** Undefined = procedural circle, or the Brush node's `in-shape` input. */
    shapeAssetPath?: string
    /** Superseded by rotationScatter / rotationFollowStroke; still the
     *  fallback those derive from when absent. */
    rotationMode: RotationMode
    /** DEGREES, like every other angle param; converted to radians in
     *  `brushDefinitionToSettings`. */
    rotation: number

    // Shape rotation / multi-stamp
    // All optional; absent reproduces rotationMode exactly, rng draws
    // included, so existing brushes are unchanged.
    /** Per-dab random rotation, 0-1 of 2π. Procreate's "Scatter". */
    rotationScatter?: number
    rotationFollowStroke?: boolean
    /** Per-stroke random base angle, 0-1 of 2π. Procreate's "Randomized". */
    rotationRandomized?: number
    /** Stamps per spacing step, 1-16. */
    count?: number
    /** 0-1: how far the random count may drop from `count` toward 1. */
    countJitter?: number
    /** 0-1; 1 = circle, lower squashes the minor axis into an ellipse. */
    roundness?: number
    /** Mirror the shape texture on its local X axis. */
    flipX?: boolean
    flipY?: boolean
    /** The Pixel brush (docs/brush-pixel.md): hard whole-pixel marks with
     *  this tip. Absent or "off" = the antialiased stamp. */
    pixelShape?: "off" | "round" | "square"
    /** What the brush's thumbnail and preview stroke onto. Absent = the
     *  default for its effect (`previewBackdropFor`). */
    previewBackdrop?: BrushPreviewBackdrop

    // Stroke path
    /** Fraction of the diameter, 0.01-1. */
    spacing: number
    /** 0-1. */
    spacingJitter: number
    /** Perpendicular offset, fraction of size, 0-1. */
    jitterLateral: number
    /** Along-stroke offset, fraction of size, 0-1. */
    jitterLinear: number
    /** Opacity fade over stroke distance, 0-1. */
    fallOff: number
    /** Flow that rises with the brush's size, for a brush whose one pass
     *  darkens as it grows (Procreate's Soft Airbrush: 0.80 at 24.5 px, 0.866
     *  at Max). Diameters in px: below `flowSizeFrom` flow is as set; at
     *  `flowSizeTo` and above it is flow x (1 + `flowSizeGain`), capped at 1;
     *  straight between. The brush's size, not the pressed dab's. Recipe
     *  only, no control; absent = off. */
    flowSizeFrom?: number
    flowSizeTo?: number
    flowSizeGain?: number
    /** 1-Euro stabilizer, 0-1. */
    smoothing: number
    /** 0-1, 0 = off. Smooths FALLING pressure only, to de-jitter a noisy lift;
     *  smoothing rising pressure flattens the lift-off ramp and kills the
     *  taper. */
    pressureSmoothing?: number

    // Per-dab
    /** 0-1. */
    flow: number
    blendMode: BrushBlendMode

    // Pressure dynamics
    sizeMin: number
    sizeMax: number
    sizeCurve: number
    opacityMin: number
    opacityMax: number
    opacityCurve: number

    // Rendering
    renderingMode: BrushRenderingMode

    // Wet Mix
    dilution: number
    /** Paint loaded at pen-down: 1 never runs dry, 0 runs dry within a few
     *  brush widths. Before params v18 it was a depletion amount (1 - this). */
    charge: number
    wetnessJitter: number
    pull: number
    grade: number
    /** 0-1, absent = 0. Takes the native wet path, as `pull` does. */
    wetMixBlur?: number
    /** 0-1, absent = 0. */
    wetMixBlurJitter?: number

    // Grain
    /** Undefined = no grain, or the Brush node's `in-grain` input. Presets
     *  bake it, since an `in-grain` connection only resolves while the brush
     *  is a node in the open graph. */
    grainAssetPath?: string
    grainMode: "moving" | "texturized"
    grainDepth: number
    grainScale: number
    /** `"multiply"` (default): soft alpha modulation, so overlapping strokes
     *  deepen (wet media). `"height"`: the grain is a height field, pressure
     *  is how deep the lead cuts, and paint that lands is full strength, so
     *  crossing pencil strokes don't darken each other. */
    grainApply?: "multiply" | "height"
    /** 0-1: mip bias, 0 = exact band (soft), 1 = two mips sharper. Default
     *  0.5. */
    grainDetail?: number
    /** Height mode only, 0-1: hard pressure (top ~30%) slides the depth from
     *  grainDepth down to this, so a full press reaches solid. Unset = no
     *  crush. Procreate's "Depth Minimum". */
    grainDepthMin?: number
    /** Moving mode only, 0-1: how far the grain travels with the dab. 0 =
     *  pinned to the canvas (a per-stroke offset only), 1 = pinned to the
     *  dab. Between, the tooth smears along the stroke. Default 0. */
    grainMovement?: number
    /** 0-1; 0 = flat Glaze. Above 0, passes over one spot without lifting
     *  fill grain holes, capped at the dab's un-grained envelope. */
    buildup?: number

    // Edge effects (applied at lift)
    wetEdges: number
    burntEdges: number
    burntEdgesBlendMode: "multiply" | "colorBurn" | "linearBurn"
    wetBlur: number

    // Taper
    // Off by default (lengths 0). Lengths scale the diameter; the start taper
    // resolves live, the end at lift. See StrokeCoordinator.taperEnvelope.
    /** 0-1; 0 = off. */
    taperStartLength?: number
    /** 0-1; 0 = off. */
    taperEndLength?: number
    /** 0-1: how much of the ramp applies to size. */
    taperSize?: number
    /** 0-1: how much of the ramp applies to opacity. */
    taperOpacity?: number
    /** 0-1; 0 = linear, higher = pointier. */
    taperPressure?: number
    /** 0-1: multiplier at the very tip; 0 = a point. */
    taperTip?: number

    // Pen
    // All optional; absent = identity / off. A mouse reports no tilt.
    /** Raw pressure (x) to effective pressure (y), before the per-attribute
     *  mappings. Undefined or linear = identity. */
    pressureCurve?: CurvePoint[]
    /** DEGREES, 0-90: tilt effects ramp from this far off vertical to flat. */
    tiltAngle?: number
    /** 0-1: widens the dab as the pen tilts. */
    tiltSize?: number
    /** 0-1: at full tilt the dab opacity is multiplied by 1 - this. */
    tiltOpacity?: number
    /** 0-1: exposes more grain as the pen tilts. Per stroke, since native
     *  grain is per stroke. */
    tiltGradation?: number
    /** 0-1: at full tilt the dab is an oval along the lean, its short axis
     *  1 - this; the dab turns from its own rotation to the azimuth. Per dab. */
    tiltRoundness?: number
    /** Rotate each dab to the pen's tilt azimuth. */
    rotationFollowTilt?: boolean
}

/**
 * {@link BrushDefinition} plus node-only preview-cache fields.
 *
 * The display name lives on `node.label`, not in params: the title pill is
 * the one source for MAL listings, the Omni Asset tab, the PaintToolbar,
 * `.mage` serialization and subgraph port-slot seeding.
 */
export interface BrushNodeParams extends BrushDefinition {
    /** Recorded preview stroke, points normalized to 0-1. `strokeId` is the
     *  live StrokeCoordinator's seed: replays reuse it so scatter, jitter and
     *  random rotation match the live composite pixel for pixel. Older docs
     *  without it fall back to a deterministic hash of the path. */
    previewStroke?: {
        // `t` (capture ms) lets the replay reproduce live per-dab velocity
        // (#248); strokes without it replay on synthetic timing.
        points: Array<{ x: number; y: number; pressure: number; t?: number }>
        sizeRatio: number
        aspect: number
        opacity: number
        strokeId?: string
    }
    /**
     * `assets/<id>.png`: a cached PNG of the current preview, refreshed after
     * each preview stroke, so BrushPicker and the Omni Assets grid show it
     * without running the preview pipeline (cheap cross-doc previews).
     * Undefined until the brush is stroked.
     */
    previewThumbnail?: string
    /**
     * "simple" (category chips + macro sliders) or "advanced" (every param
     * section). Absent = advanced, so older documents keep the view they were
     * authored in; new nodes get "simple" from getDefaultParams. See
     * js/src/brush-simple.
     */
    uiMode?: "simple" | "advanced"
    /** Simple-mode category id ("charcoal"). Absent = an older document, or
     *  a category this build doesn't know. */
    simpleCategory?: string
    /** Macro key -> 0-1 for the selected category. Bookkeeping only: the
     *  macro's output params are written in the same commit; this restores
     *  the sliders on re-entering Simple mode. */
    simpleMacros?: Record<string, number>
}
