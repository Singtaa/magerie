// Brush preset with shape input and a built-in preview canvas.

import type { NodeDefinition } from "../../types"
import type { PortOutput } from "../../../pipeline"
import type { BrushNodeParams } from "../../../node-types"
import { BRUSH_CATEGORIES, categoryParams } from "../../../brush-simple"
import { createDefaultBrushDefinition } from "../../../node-types"

export const brushNode: NodeDefinition<"brush"> = {
    type: "brush",
    displayName: "Brush",
    description: "A brush you can edit: shape, grain, dynamics and stroke",
    category: "INPUT",
    width: 320,
    capabilities: {
        sizing: { kind: "body", minimalPreview: "landscape" },
    },

    ports: {
        inputs: [
            { id: "in-shape", name: "Shape", type: "image" },
            { id: "in-grain", name: "Grain", type: "image" },
        ],
        outputs: [],
    },

    parameters: {
        // This schema is the DECLARED subset, not the full shape: baked asset refs
        // (shapeAssetPath, grainAssetPath), hidden tuning (smoothing,
        // pressureSmoothing, sizeCurve, opacityCurve, blendMode, rotationMode,
        // previewBackdrop: absent is the default for the brush's effect),
        // pressureCurve (no matching ParameterType; undefined = identity) and the
        // Simple-mode UI state (uiMode, simpleCategory, simpleMacros) are
        // undeclared. The full shape is BrushDefinition (js/src/brush/types.ts) plus
        // the node-only fields on BrushNodeParams.
        sizeMin: {
            type: "slider",
            label: "Size Min",
            default: 0.2,
            min: 0,
            max: 1,
            step: 0.01,
        },
        sizeMax: {
            type: "slider",
            label: "Size Max",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        opacityMin: {
            type: "slider",
            label: "Opacity Min",
            default: 0.2,
            min: 0,
            max: 1,
            step: 0.01,
        },
        opacityMax: {
            type: "slider",
            label: "Opacity Max",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        flow: {
            type: "slider",
            label: "Flow",
            description: "Per-dab alpha multiplier. Lower values give an airbrush feel: overlapping dabs in a single stroke build up density up to the stroke's opacity cap.",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        rotation: {
            type: "slider",
            label: "Rotation",
            description: "Base dab angle in degrees. Only matters with a shape texture; a procedural circle looks the same at any angle.",
            default: 0,
            min: 0,
            max: 360,
            step: 1,
            group: "Shape",
        },
        rotationFollowStroke: {
            type: "toggle",
            label: "Follow Stroke",
            description: "Rotate each dab to align with the stroke direction. Adds on top of the base angle.",
            default: false,
            group: "Shape",
        },
        rotationScatter: {
            type: "slider",
            label: "Scatter",
            description: "Per-dab random rotation. 0 = every dab at the base angle; 1 = fully random (the default brush look).",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Shape",
        },
        rotationRandomized: {
            type: "slider",
            label: "Randomized",
            description: "Random base angle picked once per stroke and shared by every dab in it. 0 = off.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Shape",
        },
        count: {
            type: "slider",
            label: "Count",
            description: "Number of dabs stamped per step. Higher values build denser, more textured strokes.",
            default: 1,
            min: 1,
            max: 16,
            step: 1,
            group: "Shape",
        },
        countJitter: {
            type: "slider",
            label: "Count Jitter",
            description: "Random variation in the stamp count. 0 = always Count; higher drops toward a single stamp at random.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            visibleWhen: { param: "count", values: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] },
            group: "Shape",
        },
        roundness: {
            type: "slider",
            label: "Roundness",
            description: "Squash the dab into an ellipse. 1 = round; lower flattens the minor axis. Only matters with a shape texture.",
            default: 1,
            min: 0.05,
            max: 1,
            step: 0.01,
            group: "Shape",
        },
        flipX: {
            type: "toggle",
            label: "Flip X",
            description: "Mirror the shape texture horizontally. No effect on a procedural circle.",
            default: false,
            group: "Shape",
        },
        flipY: {
            type: "toggle",
            label: "Flip Y",
            description: "Mirror the shape texture vertically. No effect on a procedural circle.",
            default: false,
            group: "Shape",
        },
        pixelShape: {
            type: "select",
            label: "Pixel",
            description: "Hard whole-pixel marks for pixel art: no antialiasing, snapped to the canvas grid, one pixel per step. Size is the width in canvas pixels, at any zoom. Off = the soft round or textured dab.",
            default: "off",
            group: "Shape",
            options: [
                { label: "Off", value: "off" },
                { label: "Round", value: "round" },
                { label: "Square", value: "square" },
            ],
        },
        spacing: {
            type: "slider",
            label: "Spacing",
            // Must match createDefaultBrushDefinition() (node-types/brushDefaults.ts), which
            // getDefaultParams() returns.
            default: 0.05,
            min: 0.01,
            max: 1,
            step: 0.01,
            group: "Stroke",
        },
        spacingJitter: {
            type: "slider",
            label: "Spacing Jitter",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Stroke",
        },
        jitterLateral: {
            type: "slider",
            label: "Jitter Lateral",
            description: "Random per-dab offset perpendicular to the stroke, as a fraction of brush size. 0 = none; 1 = up to a full diameter each side; higher = heavy scatter sprays.",
            default: 0,
            min: 0,
            max: 2,
            step: 0.01,
            group: "Stroke",
        },
        jitterLinear: {
            type: "slider",
            label: "Jitter Linear",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Stroke",
        },
        fallOff: {
            type: "slider",
            label: "Fall Off",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Stroke",
        },
        taperStartLength: {
            type: "slider",
            label: "Taper Start Length",
            description: "Length of the lead-in taper zone (scales brush diameter). 0 = off. Applied live.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Taper",
        },
        taperEndLength: {
            type: "slider",
            label: "Taper End Length",
            description: "Length of the lift-off taper zone (scales brush diameter). 0 = off. Applied on lift.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Taper",
        },
        taperSize: {
            type: "slider",
            label: "Taper Size",
            description: "How far the stroke width falls off toward the tips. 0 = no size taper; higher = pointier ends.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Taper",
        },
        taperOpacity: {
            type: "slider",
            label: "Taper Opacity",
            description: "How much the ends fade. 0 = no fade; higher = ends more transparent.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Taper",
        },
        taperPressure: {
            type: "slider",
            label: "Taper Pressure",
            description: "Ramp non-linearity. 0 = linear; higher = pointier, more dramatic ends.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Taper",
        },
        taperTip: {
            type: "slider",
            label: "Taper Tip",
            description: "Tip fullness. 0 = taper to a point; higher = a fuller, blunter tail.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Taper",
        },
        renderingMode: {
            type: "select",
            label: "Rendering Mode",
            description: "How overlapping dabs composite within a single stroke. Glaze = flat tone, Blending = pigment accumulation (watercolor).",
            default: "lightGlaze",
            group: "Rendering",
            options: [
                { label: "Light Glaze", value: "lightGlaze" },
                { label: "Uniform Glaze", value: "uniformGlaze" },
                { label: "Intense Glaze", value: "intenseGlaze" },
                { label: "Heavy Glaze", value: "heavyGlaze" },
                { label: "Uniform Blending", value: "uniformBlending" },
                { label: "Intense Blending", value: "intenseBlending" },
            ],
        },
        wetEdges: {
            type: "slider",
            label: "Wet Edges",
            description: "The dried-wash outline: pigment settles where the water stops, leaving a thin darker line around the stroke and a slightly paler body. Applied on lift.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Rendering",
        },
        burntEdges: {
            type: "slider",
            label: "Burnt Edges",
            description: "Darken where the stroke overlaps itself (cauliflower bloom). Applied on lift.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Rendering",
        },
        burntEdgesBlendMode: {
            type: "select",
            label: "Burnt Edges Mode",
            description: "Blend mode used to darken stroke-overlap boundaries.",
            default: "multiply",
            group: "Rendering",
            options: [
                { label: "Multiply", value: "multiply" },
                { label: "Color Burn", value: "colorBurn" },
                { label: "Linear Burn", value: "linearBurn" },
            ],
        },
        wetBlur: {
            type: "slider",
            label: "Wet Blur",
            description: "Gaussian blur of the canvas beneath the stroke. Applied on lift.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Rendering",
        },
        pull: {
            type: "slider",
            label: "Pull",
            description: "How strongly the stroke drags paint already on the layer along with it. High values smear like a wet brush; with full Dilution this is a blender.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Wet Mix",
        },
        dilution: {
            type: "slider",
            label: "Dilution",
            description: "Water in the brush. More water thins each stamp; at full dilution the brush lays no paint and only pulls.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Wet Mix",
        },
        charge: {
            type: "slider",
            label: "Charge",
            description: "Paint loaded at pen-down. A full brush lasts the whole stroke; a low charge runs dry within a few brush widths and fades. Lifting the pen reloads. A dry brush keeps pulling.",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Wet Mix",
        },
        wetMixBlur: {
            type: "slider",
            label: "Blur",
            description: "Softens the paint under each stamp as you go, like water spreading. Full blur softens by half the brush width.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Wet Mix",
        },
        wetMixBlurJitter: {
            type: "slider",
            label: "Blur Jitter",
            description: "Varies the blur from stamp to stamp so a wash does not soften evenly.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Wet Mix",
        },
        wetnessJitter: {
            type: "slider",
            label: "Wetness Jitter",
            description: "Varies Dilution and Pull from stamp to stamp for an organic, uneven wetness.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
            group: "Wet Mix",
        },
        grade: {
            type: "slider",
            label: "Grade",
            description: "Grain texture contrast in the wet context. Higher = more pronounced paper grain.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Wet Mix",
        },
        grainMode: {
            type: "select",
            label: "Grain Mode",
            description: "Moving = grain follows the stroke. Texturized = grain pinned in canvas space (paper grain).",
            default: "texturized",
            group: "Grain",
            options: [
                { label: "Moving", value: "moving" },
                { label: "Texturized", value: "texturized" },
            ],
        },
        grainDepth: {
            type: "slider",
            label: "Depth",
            description: "How much the grain texture modulates stamp opacity. 0 = no effect.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Grain",
        },
        grainScale: {
            type: "slider",
            label: "Scale",
            description: "Grain size as a 0-1 fraction shown as a percent, matching Procreate's slider (100% = 16x the texture's native size). Higher = larger/coarser grain.",
            default: 0.25,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Grain",
        },
        tiltAngle: {
            type: "slider",
            label: "Tilt Angle",
            description: "Degrees of pen tilt before tilt effects engage. Raises the calibrated deadzone; 0 = the ergonomic base.",
            default: 0,
            min: 0,
            max: 90,
            step: 1,
            group: "Pen",
        },
        tiltSize: {
            type: "slider",
            label: "Tilt Size",
            description: "How much a committed tilt grows the dab (charcoal side-of-the-lead). 0 = off.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Pen",
        },
        tiltOpacity: {
            type: "slider",
            label: "Tilt Opacity",
            description: "How much a committed tilt fades the stroke lighter. 0 = off.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Pen",
        },
        tiltGradation: {
            type: "slider",
            label: "Tilt Gradation",
            description: "How much a committed tilt boosts grain exposure (softer, shaded texture). 0 = off.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Pen",
        },
        tiltRoundness: {
            type: "slider",
            label: "Tilt Roundness",
            description: "How flat a committed tilt makes the dab: an oval along the lean. 0 = off.",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Pen",
        },
        rotationFollowTilt: {
            type: "toggle",
            label: "Follow Tilt",
            description: "Rotate the dab to the pen's tilt direction (azimuth). Adds on top of the other rotation terms.",
            default: false,
            group: "Pen",
        },
    },

    paramsVersion: 19,

    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        const p = params as Record<string, unknown>
        if (fromVersion < 2) {
            // v1 → v2: dynamicSize/dynamicOpacity booleans became sizeMin/Max + opacityMin/Max.
            Object.assign(p, {
                sizeMin: p.dynamicSize ? ((p.dynamicSizeMin as number) ?? 0.2) : 1.0,
                sizeMax: p.dynamicSize ? ((p.dynamicSizeMax as number) ?? 1.0) : 1.0,
                opacityMin: p.dynamicOpacity ? ((p.dynamicOpacityMin as number) ?? 0.2) : 1.0,
                opacityMax: p.dynamicOpacity ? ((p.dynamicOpacityMax as number) ?? 1.0) : 1.0,
                spacing: (p.spacing as number) ?? 0.25,
                spacingJitter: 0,
                jitterLateral: (p.scatter as number) ?? 0,
                jitterLinear: 0,
                fallOff: 0,
            })
        }
        if (fromVersion < 3) {
            // v2 → v3: Rendering + Wet Mix groups; defaults keep the old behaviour
            // (lightGlaze = max-alpha, no Wet Mix).
            p.renderingMode = p.renderingMode ?? "lightGlaze"
            p.dilution = p.dilution ?? 0
            p.charge = p.charge ?? 0
            p.attack = p.attack ?? 0.5
            p.wetnessJitter = p.wetnessJitter ?? 0
        }
        if (fromVersion < 4) {
            // v3 → v4: Grain group, Pull, Grade.
            p.pull = p.pull ?? 0
            p.grade = p.grade ?? 0
            p.grainMode = p.grainMode ?? "texturized"
            p.grainDepth = p.grainDepth ?? 0.5
            p.grainScale = p.grainScale ?? 1
        }
        if (fromVersion < 5) {
            // v4 → v5: edge effects + wet blur.
            p.wetEdges = p.wetEdges ?? 0
            p.burntEdges = p.burntEdges ?? 0
            p.burntEdgesBlendMode = p.burntEdgesBlendMode ?? "multiply"
            p.wetBlur = p.wetBlur ?? 0
        }
        if (fromVersion < 6) {
            // v5 → v6: Flow (per-dab alpha); 1 keeps the old behaviour.
            p.flow = p.flow ?? 1
        }
        if (fromVersion < 7) {
            // v6 → v7: the name moved to node.label. Params migration cannot see the
            // node, so .mage parsing promotes params.name before this runs; just strip it.
            delete p.name
        }
        if (fromVersion < 8) {
            // v7 → v8: params embed the full BrushDefinition; backfill what v7 lacked.
            // `scatter` is 0, NOT jitterLateral: v7 applied the lateral offset twice.
            // Strokes with non-zero jitterLateral paint differently from v7.
            p.rotationMode = p.rotationMode ?? "random"
            p.rotation = p.rotation ?? 0
            // Force 0 (not ?? 0): a leftover scatter (e.g. the raw v1 field the v1→v2
            // step reads) would re-create the double offset.
            p.scatter = 0
            p.scatterMode = p.scatterMode ?? "lateral"
            p.smoothing = p.smoothing ?? 0
            p.blendMode = p.blendMode ?? "normal"
            p.sizeCurve = p.sizeCurve ?? 1
            p.opacityCurve = p.opacityCurve ?? 1
        }
        if (fromVersion < 9) {
            // v8 → v9: velocity dynamics, 0 = off. Inert at 0: output unchanged.
            p.velSize = p.velSize ?? 0
            p.velOpacity = p.velOpacity ?? 0
        }
        if (fromVersion < 10) {
            // v9 → v10: the 3-param geometric taper becomes the 5-param Pressure Taper
            // (taperStart/End → *Length, plus Size / Opacity / Pressure). The old taper
            // ramped size AND opacity linearly to the tip floor, so migrated brushes get
            // Size 1, Opacity 1, Pressure 0 (unchanged output); new ones default to 0.
            // Drops the vestigial velSize/velOpacity. The preserved taper is
            // byte-identical.
            const hadTaper = ((p.taperStart as number) ?? 0) > 0 || ((p.taperEnd as number) ?? 0) > 0
            p.taperStartLength = p.taperStartLength ?? p.taperStart ?? 0
            p.taperEndLength = p.taperEndLength ?? p.taperEnd ?? 0
            p.taperSize = p.taperSize ?? (hadTaper ? 1 : 0)
            p.taperOpacity = p.taperOpacity ?? (hadTaper ? 1 : 0)
            p.taperPressure = p.taperPressure ?? 0
            p.taperTip = p.taperTip ?? 0
            delete p.taperStart
            delete p.taperEnd
            delete p.velSize
            delete p.velOpacity
        }
        if (fromVersion < 11) {
            // v10 → v11: additive rotation + Count multi-stamp, derived from
            // rotationMode so migrated nodes behave EXACTLY as before (random → Scatter
            // 1, fixed/followStroke → Scatter 0, followStroke → Follow Stroke on). Output
            // unchanged: the derivation reproduces the old rng draws
            // (StrokeCoordinator computeDabRotation) and Count 1 is inert.
            const mode = (p.rotationMode as string) ?? "random"
            p.rotationScatter = p.rotationScatter ?? (mode === "random" ? 1 : 0)
            p.rotationFollowStroke = p.rotationFollowStroke ?? (mode === "followStroke")
            p.rotationRandomized = p.rotationRandomized ?? 0
            p.count = p.count ?? 1
            p.countJitter = p.countJitter ?? 0
            // `rotation` is now degrees, like every other angle param.
            p.rotation = ((p.rotation as number) ?? 0) * 180 / Math.PI
        }
        if (fromVersion < 12) {
            // v11 → v12: roundness (1 = circle) + flip off; visually identical.
            p.roundness = p.roundness ?? 1
            p.flipX = p.flipX ?? false
            p.flipY = p.flipY ?? false
        }
        if (fromVersion < 13) {
            // v12 → v13: Grain Scale means "× texture native size" (higher = coarser),
            // so the shader went `pos * scale` → `pos / scale`; invert stored values to
            // keep the look.
            const old = typeof p.grainScale === "number" ? (p.grainScale as number) : 1
            p.grainScale = Math.min(8, Math.max(0.1, 1 / Math.max(0.01, old)))
        }
        if (fromVersion < 14) {
            // v13 → v14: Grain Scale is a 0-1 fraction shown as a percent. The kernel
            // multiplier is mult = 16·frac² (curve fit from 6B/Bonobo/Gesinski/Nikko), so
            // frac = √mult / 4.
            const mult = typeof p.grainScale === "number" ? (p.grainScale as number) : 1
            p.grainScale = Math.min(1, Math.max(0, Math.sqrt(Math.max(0, mult)) / 4))
        }
        if (fromVersion < 15) {
            // v14 → v15: drop `scatter`, a duplicate of `jitterLateral` (same
            // perpendicular offset); fold any residual into jitterLateral. Node params
            // have held 0 since v8, so this only catches hand-authored values.
            // Output changes: the fold reorders per-dab rng draws.
            const sc = (p.scatter as number) ?? 0
            if (sc) p.jitterLateral = ((p.jitterLateral as number) ?? 0) + sc
            delete p.scatter
            delete p.scatterMode
        }
        if (fromVersion < 16) {
            // v15 → v16: the PEN panel fields join the declared schema with their inert
            // defaults (pressureCurve stays undeclared). Values unchanged.
            p.tiltAngle = p.tiltAngle ?? 0
            p.tiltSize = p.tiltSize ?? 0
            p.tiltOpacity = p.tiltOpacity ?? 0
            p.tiltGradation = p.tiltGradation ?? 0
            p.rotationFollowTilt = p.rotationFollowTilt ?? false
        }
        if (fromVersion < 17) {
            // v16 → v17: Simple/Advanced toggle. Existing brushes stay "advanced": a
            // tuned brush seen through the macro lens would not match its macro
            // positions. Only fresh nodes default to "simple". Pure UI state.
            p.uiMode = p.uiMode ?? "advanced"
        }
        if (fromVersion < 18) {
            // v17 → v18 (docs/archive/design/wet-mix-design.md): Charge means paint
            // LOADED (1 = never runs dry), was a depletion AMOUNT (0 = no fade): map
            // 1 - old so "no fade" stays exact. Attack is gone; Blur / Blur Jitter
            // default 0.
            const oldCharge = typeof p.charge === "number" ? p.charge : 0
            p.charge = Math.max(0, Math.min(1, 1 - oldCharge))
            delete p.attack
            p.wetMixBlur = p.wetMixBlur ?? 0
            p.wetMixBlurJitter = p.wetMixBlurJitter ?? 0
        }
        if (fromVersion < 19) {
            // v18 → v19: Tilt Roundness, off: output unchanged.
            p.tiltRoundness = p.tiltRoundness ?? 0
        }
        return p
    },

    // Neutral fill for keys an older brush lacks: the plain default definition,
    // Advanced. NOT the Pencil recipe getDefaultParams() returns.
    getMigrationDefaults(): Record<string, unknown> {
        return { ...createDefaultBrushDefinition(), uiMode: "advanced" }
    },

    getDefaultParams(): BrushNodeParams {
        // Fresh nodes open in Simple mode with the first category (Pencil) applied,
        // as if its chip were clicked, so the brush you paint with before touching
        // anything IS the selected chip.
        return { ...categoryParams(BRUSH_CATEGORIES[0]), uiMode: "simple" } as BrushNodeParams
    },

    async execute(): Promise<PortOutput[]> {
        // The preview canvas is built into the node UI.
        return []
    },
}
