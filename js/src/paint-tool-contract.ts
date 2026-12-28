// Each paint tool has its own BrushSettings and remembered preset. blendMode is
// forced per tool on every write, so a preset pick can't break the mode. For
// smudge, `opacity` is the Strength slider.

import type { BrushSettings } from "./brush"
import { parseHex, rgbToHex } from "./utils"
import { BRUSH_TOOL_MODES, isBrushToolMode, type BrushToolMode } from "./document"

export type PaintTool = BrushToolMode

// Colour is one app-level value, not per tool: commits `partial.color` through
// `onColorChange` and returns the rest, or null when nothing is left.
export function liftGlobalColor(
    partial: Partial<BrushSettings>,
    onColorChange: (hex: string) => void,
): Partial<BrushSettings> | null {
    if (!partial.color) return partial
    onColorChange(rgbToHex(partial.color.r, partial.color.g, partial.color.b))
    const { color: _color, ...rest } = partial
    return Object.keys(rest).length === 0 ? null : rest
}

/**
 * The sampler answers "#rrggbb", "#rrggbbaa" for a translucent pixel, or ""
 * on cancel. Alpha is dropped (it picks a paint colour, not an opacity). Null
 * for cancel or garbage, so nobody commits a NaN colour.
 */
export function parseEyedropperHex(hex: string | undefined | null): { r: number; g: number; b: number } | null {
    const c = hex ? parseHex(hex) : null
    return c ? { r: c.r, g: c.g, b: c.b } : null
}

/**
 * Every eyedropper entry point goes through here so the pick reaches the global
 * colour (via applyPartial's liftGlobalColor). Writing it into a per-tool slot
 * looks right and does nothing: `effectiveBrushSettings` reads `color` from the
 * global.
 */
export function pickColorWithEyedropper(
    applyPartial: (partial: Partial<BrushSettings>) => void,
): void {
    magerie?.dialog?.showEyedropper?.((result: { color: string }) => {
        const color = parseEyedropperHex(result?.color)
        if (color) applyPartial({ color })
    })
}

export const PAINT_TOOLS: readonly PaintTool[] = [...BRUSH_TOOL_MODES]

export const paintToolFor = (mode: string): PaintTool =>
    isBrushToolMode(mode) ? mode : "brush"

/** A tool's own launch brush, when the library has it: Smudge starts on the
 *  Blender (#962), a soft tip made for moving paint, where the first brush
 *  (the Pencil) smears with a grainy brick. Every other tool starts on the
 *  launch brush. */
export const PAINT_TOOL_LAUNCH_PRESET: Partial<Record<PaintTool, string>> = {
    smudge: "mal:mal-blender-brush",
}

export const PAINT_TOOL_BLEND: Record<PaintTool, Partial<BrushSettings>> = {
    brush: {},
    eraser: { blendMode: "erase" },
    smudge: { blendMode: "smudge" },
    clone: { blendMode: "clone" },
    heal: { blendMode: "heal" },
    spot: { blendMode: "heal" },
}

// Refreshes each slot bound to a brush node (preset id "node:<id>") from the
// node's current params, so a Brush-node edit applies to the next stroke
// without re-picking. Size, colour, opacity and the forced blendMode are tool
// state and stay. Returns `prev` itself when nothing changed.
export function resyncNodeBoundToolSettings(
    prev: Record<PaintTool, BrushSettings>,
    presetIds: Record<PaintTool, string>,
    resolve: (nodeId: string) => BrushSettings | null,
): Record<PaintTool, BrushSettings> {
    let changed = false
    const next = { ...prev }
    for (const tool of PAINT_TOOLS) {
        const presetId = presetIds[tool]
        if (!presetId?.startsWith("node:")) continue
        const settings = resolve(presetId.slice(5))
        if (!settings) continue
        next[tool] = {
            ...settings,
            ...PAINT_TOOL_BLEND[tool],
            size: prev[tool].size,
            color: prev[tool].color,
            opacity: prev[tool].opacity,
        }
        changed = true
    }
    return changed ? next : prev
}

export const makeDefaultPaintToolSettings = (): Record<PaintTool, BrushSettings> => {
    const shared = {
        color: { r: 0, g: 0, b: 0 },
        opacity: 1.0,
        spacing: 0.15,
        dynamics: { size: { min: 0.3, max: 1.0, curve: 1.0 } },
        smoothing: 0.3,
        shapeTexturePath: undefined,
        rotationMode: "followStroke" as const,
        jitterLateral: 0.15,
    }
    return {
        brush: { ...shared, size: 12, blendMode: "normal" },
        eraser: { ...shared, size: 30, blendMode: "erase" },
        smudge: { ...shared, size: 30, opacity: 0.1, blendMode: "smudge" },
        clone: { ...shared, size: 30, blendMode: "clone" },
        heal: { ...shared, size: 30, blendMode: "heal" },
        spot: { ...shared, size: 20, blendMode: "heal" },
    }
}
