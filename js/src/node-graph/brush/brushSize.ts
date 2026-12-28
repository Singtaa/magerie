// The Brush node's floor (its sizing kind is "body", #926 A10): the core's
// header, ports and floors around the body's own stack.

import type { NodeDefinition } from "../../nodes"
import { BRUSH_PREVIEW_HEIGHT } from "../types"
import { bodyContentSize, getCachedFontMetrics, getControlRowHeight } from "../nodeSizing"
import {
    nodeSectionHeaderHeight,
    NODE_SECTION_HEADER_ICON_SIZE,
    NODE_SECTION_HEADER_TEXT_MARGIN_TOP,
    NODE_SECTION_HEADER_FONT_SIZE,
    SLIDER_ENDPOINT_ROW_HEIGHT,
} from "../../components"
import { BRUSH_CATEGORIES, getBrushCategory } from "../../brush-simple"
import {
    brushChipsGridHeight,
    BRUSH_MACROS_MARGIN_TOP,
    BRUSH_SIMPLE_HINT_HEIGHT,
    BRUSH_SIMPLE_HINT_MARGIN_TOP,
    BRUSH_MODE_TOGGLE_HEIGHT,
    BRUSH_MODE_TOGGLE_MARGIN_BOTTOM,
} from "./brushSimpleLayout"

export function brushNodeSize(definition: NodeDefinition, params: Record<string, unknown> | undefined): { width: number; height: number } {
    return bodyContentSize(definition, params, brushBodyHeight(params))
}

function brushBodyHeight(params: Record<string, unknown> | undefined): number {
    // A freshly spawned brush is centred on the cursor from this height
    // (sections then flex as they expand). The name lives on the title
    // pill, outside the body.
    //
    //   preview              : BRUSH_PREVIEW_HEIGHT + 10
    //   2 range sliders      : 36 * 2  (Size, Opacity)
    //   1 single slider      : 45      (Flow: label above the track +
    //                                   8px marginBottom)
    //   7 collapsed sections : iconRow (14) + paddingVertical (16) on
    //                          Mac; on Windows the label (fontSize 13)
    //                          outgrows the icon, so capHeight drives it
    //   slider tax           : ~6 slider label rows grow the same way,
    //                          each by `textOverIcon`
    //   padding              : 12
    //   Simple/Advanced toggle between ports and controls, both modes.
    const modeToggleHeight = BRUSH_MODE_TOGGLE_HEIGHT + BRUSH_MODE_TOGGLE_MARGIN_BOTTOM

    if ((params as { uiMode?: string } | undefined)?.uiMode === "simple") {
        // Chip grid + either the "pick a style" hint or one macro slider per
        // macro. Heights from brushSimpleLayout.ts; the macro slider is the
        // getControlRowHeight formula plus the endpoint-words row.
        const category = getBrushCategory(
            (params as { simpleCategory?: string } | undefined)?.simpleCategory
        )
        const chipsHeight = brushChipsGridHeight(BRUSH_CATEGORIES.length)
        const macroRowHeight = getControlRowHeight({ type: "slider" }) + SLIDER_ENDPOINT_ROW_HEIGHT
        const bodyHeight = category
            ? BRUSH_MACROS_MARGIN_TOP + category.macros.length * macroRowHeight
            : BRUSH_SIMPLE_HINT_MARGIN_TOP + BRUSH_SIMPLE_HINT_HEIGHT
        const simpleParamHeight = chipsHeight + bodyHeight + modeToggleHeight + 12
        return BRUSH_PREVIEW_HEIGHT + 10 + simpleParamHeight
    }
    const sectionFm = getCachedFontMetrics(NODE_SECTION_HEADER_FONT_SIZE)
    const sectionTextRowHeight = Math.round(sectionFm.capHeight) + NODE_SECTION_HEADER_TEXT_MARGIN_TOP
    const collapsedSectionHeight = nodeSectionHeaderHeight(sectionFm.capHeight)
    const textOverIcon = Math.max(0, sectionTextRowHeight - NODE_SECTION_HEADER_ICON_SIZE)
    const sliderTextTax = textOverIcon * 6
    const customParamHeight = 36 * 2 + 45 + collapsedSectionHeight * 7 + 12 + sliderTextTax + modeToggleHeight
    return BRUSH_PREVIEW_HEIGHT + 10 + customParamHeight
}
