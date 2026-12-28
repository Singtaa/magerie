// Public types for the tooltip system.
//
// Static entries live in `registry.ts`; everything here is independent of the
// concrete registry so types can be imported without pulling in entry data.

import type { ReactNode } from "react"
import type { tooltipRegistry } from "./registry"

/** What goes in the Alt-revealed body of a tooltip. */
export type TooltipDetails = string | readonly string[] | ReactNode

/**
 * Content shape used by both static registry entries and dynamic call sites.
 * All fields optional — a tooltip with only `title` is fine; a tooltip with
 * only `description` is fine. If everything is missing, the HUD doesn't show.
 */
export interface TooltipContent {
    /** Headline. Bold, single line. */
    title?: string
    /**
     * Always-visible body under the title. String renders as a one-liner;
     * ReactNode renders as a custom block (used by chat node-pill previews
     * to embed image/multi-node/info content directly in the HUD body).
     */
    description?: string | ReactNode
    /**
     * Body shown when Alt is held. String renders as a paragraph; string[] as
     * bullets; ReactNode as a custom block.
     */
    details?: TooltipDetails
    /**
     * Command type to look up the user's shortcut. Resolved at render time
     * via the keybindings registry, so user remaps update tooltips
     * automatically. Ignored if `shortcut` is also set.
     */
    command?: string
    /**
     * Manual shortcut override, raw form (e.g. "B" or "Cmd+Shift+Z"). The
     * HUD formats this for the platform (⌘⇧Z on Mac, Ctrl+Shift+Z on
     * Windows). Use this when the action isn't a registered command.
     */
    shortcut?: string
}

/**
 * What a call site hands to the provider when the pointer enters. Three
 * accepted forms:
 *   { id: "..." }       — registry lookup (static)
 *   TooltipContent      — inline content (dynamic)
 *   () => TooltipContent — lazy (deferred for expensive previews)
 */
export type TooltipBinding =
    | { id: string }
    | TooltipContent
    | (() => TooltipContent)

export type PointerEventLike = { altKey?: boolean }

export interface TooltipHandlers {
    onPointerEnter: (e: PointerEventLike) => void
    onPointerMove: (e: PointerEventLike) => void
    onPointerLeave: () => void
    /**
     * Imperatively hide the tooltip, immediately (no close-delay grace).
     * Useful when the bound element starts a gesture (drag, long-press) where
     * the HUD shouldn't follow — pointer events alone won't dismiss because
     * the cursor stays over the pill.
     */
    hide: () => void
}

export type TooltipKey = keyof typeof tooltipRegistry
