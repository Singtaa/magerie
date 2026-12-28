// The side pills swap by platform: the tools pill sits right on the Mac and
// left on Windows (its caption buttons take the right, with the meta pill).
// TitleBar places the pills by toolsPillSide, and a menu opened from a
// tools-pill button reads the same fact to open toward the window's middle.

import { isWindowsPlatform } from "../utils"
import type { PillSide } from "./types"

/** The window side the title bar's tools pill sits on. */
export function toolsPillSide(): PillSide {
    return isWindowsPlatform() ? "left" : "right"
}

/** The left edge (window points) of a menu `width` wide under `button`:
 *  flush with the button's outer edge on its pill's side, so the menu opens
 *  toward the window's middle (right-aligned on the Mac's right-hand tools
 *  pill, left-aligned on Windows' left-hand one). */
export function menuLeftUnder(button: { x: number; width: number }, width: number, side: PillSide = toolsPillSide()): number {
    return side === "right" ? button.x + button.width - width : button.x
}

/** The left edge of a flyout `width` wide under `button`: centred on it, or
 *  by the tools pill's side (menuLeftUnder), kept 8 inside a bar `barWidth`
 *  wide (0 while unmeasured: no right-hand clamp). Every title bar flyout and
 *  popover opens through this, so the side and the clamp live here. */
export function flyoutLeftUnder(button: { x: number; width: number }, width: number, align: "centre" | "pill", barWidth: number): number {
    const left = align === "pill" ? menuLeftUnder(button, width) : button.x + button.width / 2 - width / 2
    return Math.max(8, barWidth > 0 ? Math.min(left, barWidth - width - 8) : left)
}

/** A title bar element's rect in window points, or null before it is laid
 *  out: a flyout opens under the button as it is now, not as slot counts and
 *  pill paddings say it should be. */
export function titlebarRect(testID: string): { x: number; y: number; width: number; height: number } | null {
    const r = magerie.findElementByTestId(testID)?.getScreenRect()
    return r && r.width > 0 ? r : null
}
