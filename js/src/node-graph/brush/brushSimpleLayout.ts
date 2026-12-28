// Shared by BrushNodeSimple.tsx and calculateNodeMinSize so spawn height and
// body cannot drift. All EXPLICIT heights, no font-driven rows, so the formula
// is exact on both platforms.

/** Icon over label. */
export const BRUSH_CHIP_HEIGHT = 44
/** spacing.sm */
export const BRUSH_CHIP_GAP = 8
export const BRUSH_CHIPS_PER_ROW = 3
/** spacing.sm: the slider row's 6px paddingTop alone read as cramped. */
export const BRUSH_MACROS_MARGIN_TOP = 8
/** The "pick a style" hint's explicit lineHeight. */
export const BRUSH_SIMPLE_HINT_HEIGHT = 18
/** spacing.sm */
export const BRUSH_SIMPLE_HINT_MARGIN_TOP = 8
/** Under the ports, in BOTH modes. */
export const BRUSH_MODE_TOGGLE_HEIGHT = 24
/** Plus the controls' 4px paddingTop, matches the 8 above. */
export const BRUSH_MODE_TOGGLE_MARGIN_BOTTOM = 4

export function brushChipsGridHeight(count: number): number {
    const rows = Math.max(1, Math.ceil(count / BRUSH_CHIPS_PER_ROW))
    return rows * BRUSH_CHIP_HEIGHT + (rows - 1) * BRUSH_CHIP_GAP
}
