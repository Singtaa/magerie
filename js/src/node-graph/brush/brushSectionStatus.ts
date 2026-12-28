// Collapsed summaries + modified flags for the brush section headers, so a
// folded stack reads as a spec sheet. "Modified" diffs against
// createDefaultBrushDefinition, as NodeParameters does for schema groups.
// Summaries are lowercase fragments with no em dashes.

import { createDefaultBrushDefinition, brushAssetStem, type BrushDefinition, type CurvePoint } from "../../brush"
import type { BrushNodeParams } from "../../document"

export interface BrushSectionStatus {
    /** "off", "spacing 5% · jitter". */
    summary: string
    modified: boolean
}

export interface BrushSectionStatusOpts {
    /** Params alone can't see a wire. */
    hasGrainInput?: boolean
    hasShapeInput?: boolean
}

export const BRUSH_SECTION_ICONS: Record<string, string> = {
    stroke: "ui-section-stroke",
    shape: "ui-shape-ellipse",
    grain: "ui-section-grain",
    taper: "ui-section-taper",
    rendering: "ui-layers",
    "wet-mix": "ui-droplet",
    pen: "ui-pen",
}

/** Must track the controls BrushNode renders. */
const SECTION_PARAMS: Record<string, ReadonlyArray<keyof BrushDefinition>> = {
    stroke: ["spacing", "spacingJitter", "jitterLateral", "jitterLinear", "fallOff"],
    shape: ["rotation", "rotationFollowStroke", "rotationScatter", "rotationRandomized", "count", "countJitter", "roundness", "flipX", "flipY", "pixelShape"],
    grain: ["grainMode", "grainApply", "grainDepth", "grainScale", "grainDetail", "grainDepthMin", "grainMovement"],
    taper: ["taperStartLength", "taperEndLength", "taperSize", "taperOpacity", "taperPressure", "taperTip"],
    rendering: ["renderingMode", "buildup", "wetEdges", "burntEdges", "burntEdgesBlendMode", "wetBlur"],
    "wet-mix": ["dilution", "charge", "wetnessJitter", "pull", "grade", "wetMixBlur", "wetMixBlurJitter"],
    pen: ["pressureCurve", "tiltAngle", "tiltSize", "tiltOpacity", "tiltGradation", "tiltRoundness", "rotationFollowTilt"],
}

const RENDERING_MODE_LABELS: Record<string, string> = {
    lightGlaze: "light glaze",
    uniformGlaze: "uniform glaze",
    intenseGlaze: "intense glaze",
    heavyGlaze: "heavy glaze",
    uniformBlending: "uniform blend",
    intenseBlending: "intense blend",
}

const DEFAULTS = createDefaultBrushDefinition() as unknown as Record<string, unknown>

const pct = (v: number | undefined): string => `${Math.round((v ?? 0) * 100)}%`

function differs(value: unknown, def: unknown): boolean {
    if (value === undefined || value === def) return false
    if (typeof value === "object" || typeof def === "object") {
        return JSON.stringify(value) !== JSON.stringify(def)
    }
    return true
}

/** Absent, empty, or the linear [{0,0},{1,1}] ramp. */
function isIdentityCurve(curve: CurvePoint[] | undefined): boolean {
    if (!curve || curve.length === 0) return true
    if (curve.length !== 2) return false
    const [a, b] = curve
    return a.x === 0 && a.y === 0 && b.x === 1 && b.y === 1
}

export function getBrushSectionStatus(
    section: string,
    p: BrushNodeParams,
    opts?: BrushSectionStatusOpts,
): BrushSectionStatus {
    const keys = SECTION_PARAMS[section] ?? []
    const record = p as unknown as Record<string, unknown>
    let modified = keys.some(k => differs(record[k], DEFAULTS[k]))
    let summary = ""

    switch (section) {
        case "stroke": {
            const parts = [`spacing ${pct(p.spacing)}`]
            if ((p.spacingJitter ?? 0) > 0 || (p.jitterLateral ?? 0) > 0 || (p.jitterLinear ?? 0) > 0) parts.push("jitter")
            if ((p.fallOff ?? 0) > 0) parts.push("fade")
            summary = parts.join(" · ")
            break
        }
        case "shape": {
            const parts: string[] = []
            // The wire overrides the asset at paint time.
            const shapeSource = opts?.hasShapeInput ? "input" : brushAssetStem(p.shapeAssetPath)
            if (shapeSource) parts.push(shapeSource)
            if (p.pixelShape === "round" || p.pixelShape === "square") parts.push(`pixel ${p.pixelShape}`)
            const scatter = p.rotationScatter ?? 1
            if (p.rotationFollowStroke) parts.push("follow")
            else if (scatter >= 0.99) parts.push("random")
            else if (scatter <= 0.01) parts.push(`${Math.round(p.rotation ?? 0)}°`)
            else parts.push("scatter")
            if ((p.count ?? 1) > 1) parts.push(`x${p.count}`)
            if ((p.roundness ?? 1) < 0.99) parts.push("oval")
            summary = parts.join(" · ")
            break
        }
        case "grain": {
            // Named, so a recipe's bundled grain (the pencil's "paper") isn't
            // spooky; a wire overrides it at paint time.
            const source = opts?.hasGrainInput ? "input" : brushAssetStem(p.grainAssetPath)
            summary = source ? `${source} · ${pct(p.grainDepth ?? 0.5)}` : "none"
            // Inert on a grainless brush.
            if (!source) modified = false
            break
        }
        case "taper": {
            const start = (p.taperStartLength ?? 0) > 0
            const end = (p.taperEndLength ?? 0) > 0
            summary = start && end ? "both ends" : start ? "start" : end ? "end" : "off"
            break
        }
        case "rendering": {
            const parts = [RENDERING_MODE_LABELS[p.renderingMode ?? "lightGlaze"] ?? String(p.renderingMode)]
            if ((p.buildup ?? 0) > 0) parts.push("buildup")
            if ((p.wetEdges ?? 0) > 0 || (p.burntEdges ?? 0) > 0) parts.push("edges")
            if ((p.wetBlur ?? 0) > 0) parts.push("blur")
            summary = parts.join(" · ")
            break
        }
        case "wet-mix": {
            const parts: string[] = []
            if ((p.pull ?? 0) > 0) parts.push("pull")
            if ((p.dilution ?? 0) > 0) parts.push("diluted")
            if ((p.charge ?? 1) < 1) parts.push("runs dry")
            if ((p.wetMixBlur ?? 0) > 0) parts.push("blur")
            if ((p.grade ?? 0) > 0) parts.push("grade")
            if (parts.length === 0 && (p.wetnessJitter ?? 0) > 0) parts.push("jitter")
            summary = parts.length > 0 ? parts.slice(0, 2).join(" · ") : "dry"
            // Blur Jitter alone is inert.
            if (parts.length === 0) modified = false
            break
        }
        case "pen": {
            const parts: string[] = []
            if (!isIdentityCurve(p.pressureCurve)) parts.push("curve")
            const tilted = (p.tiltSize ?? 0) > 0 || (p.tiltOpacity ?? 0) > 0
                || (p.tiltGradation ?? 0) > 0 || (p.tiltRoundness ?? 0) > 0 || !!p.rotationFollowTilt
            if (tilted) parts.push("tilt")
            summary = parts.length > 0 ? parts.join(" · ") : "default"
            // tiltAngle alone is inert without a tilt effect.
            modified = parts.length > 0
            break
        }
    }

    return { summary, modified }
}
