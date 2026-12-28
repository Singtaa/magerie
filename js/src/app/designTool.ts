// One place, so every host derives it the same way: a copy that mapped
// Pointer to null left vector members non-interactive.

import { isBrushToolMode } from "../document"
import type { ActiveTool } from "../document"
import type { DesignTool } from "../components"

/** Anything not a design tool (paint tools included) selects "pointer". */
export function selectedDesignToolFor(activeTool: ActiveTool): DesignTool {
    return activeTool === "pen" ? "pen"
        : activeTool === "laser" ? "laser-pointer"
        : activeTool === "lasso" ? "lasso"
        : (activeTool === "path" || activeTool === "rect" || activeTool === "ellipse" || activeTool === "polygon" || activeTool === "star" || activeTool === "line" || activeTool === "arrow" || activeTool === "pen-path" || activeTool === "text") ? activeTool
        : "pointer"
}

/** null while any paint tool owns the pointer: the overlays would fight the
 *  stroke, and a Frame's members would take its press (under Heal, Clone
 *  and Spot they did: the move cursor over the art, and a drag moved it, #912). */
export function effectiveDesignToolFor(toolMode: string, selected: DesignTool): DesignTool | null {
    return isBrushToolMode(toolMode) ? null : selected
}
