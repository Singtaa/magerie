// useTooltip — bind any element's pointer events to the tooltip HUD.
//
// Returns { onPointerEnter, onPointerLeave, onPointerMove, hide } that you
// spread onto a View / Pressable. Three forms accepted:
//
//   useTooltip("toolbar.brush")              — registry lookup (static)
//   useTooltip({ title, description, ... })  — inline content (dynamic)
//   useTooltip(() => buildContent())         — lazy (deferred for previews)
//
// Pointer move forwards e.altKey to the provider as a fallback for the
// initial-state-on-enter case. Steady-state Alt tracking lives in the
// native modifier observer (see TooltipProvider.tsx).

import { useCallback, useEffect, useMemo, useRef } from "react"
import { useTooltipController } from "./TooltipProvider"
import type { TooltipBinding, TooltipContent, PointerEventLike, TooltipHandlers, TooltipKey } from "./types"

interface UseTooltipOptions {
    /** Override the dwell delay (ms) for this binding. When unset, uses the
        `tooltipDwellMs` user setting, falling back to 600. */
    delay?: number
    /** Suppress show entirely. */
    disabled?: boolean
}

/**
 * Source string accepts a registry key for autocomplete while still allowing
 * arbitrary strings (the `(string & {})` trick keeps inline strings working
 * without losing the union narrowing for known keys).
 */
type TooltipSource = TooltipKey | (string & {}) | TooltipContent | (() => TooltipContent)

/**
 * Bind any element's hover events to the tooltip HUD. Three accepted forms:
 *   useTooltip("toolbar.brush")              — registry lookup (static)
 *   useTooltip({ title, description, ... })  — inline content (dynamic)
 *   useTooltip(() => buildContent())         — lazy (deferred for previews)
 *
 * User shortcut remaps reflect immediately because the registry lookup
 * happens at show time, not when the hook is called.
 */
export function useTooltip(
    source: TooltipSource,
    opts?: UseTooltipOptions,
): TooltipHandlers {
    const ctrl = useTooltipController()
    const disabled = opts?.disabled === true
    const delay = opts?.delay
    // This binding's token: its unmount takes back only its own tip.
    const owner = useRef({}).current

    // Build the binding form once. For inline TooltipContent we wrap into the
    // shape the controller expects (the controller distinguishes by whether
    // `id` is present, so we don't accidentally register a content object as
    // a registry key).
    const binding = useMemo<TooltipBinding>(() => {
        if (typeof source === "string") return { id: source }
        if (typeof source === "function") return source
        return source
    }, [source])

    const onPointerEnter = useCallback((e: PointerEventLike) => {
        if (disabled || !ctrl) return
        if (e?.altKey !== undefined) ctrl.reportAlt(Boolean(e.altKey))
        ctrl.show(binding, delay !== undefined ? { delay, owner } : { owner })
    }, [ctrl, binding, disabled, delay, owner])

    const onPointerMove = useCallback((e: PointerEventLike) => {
        if (disabled || !ctrl) return
        if (e?.altKey !== undefined) ctrl.reportAlt(Boolean(e.altKey))
    }, [ctrl, disabled])

    const onPointerLeave = useCallback(() => {
        if (!ctrl) return
        // Debounced: a shown tooltip lingers a beat so a brief clip off the
        // trigger edge doesn't flicker it off.
        ctrl.hide()
    }, [ctrl])

    const hide = useCallback(() => {
        if (!ctrl) return
        // Immediate: a gesture is starting (drag/long-press) where the HUD
        // shouldn't linger, so skip the grace period and dismiss now.
        ctrl.hide({ immediate: true })
    }, [ctrl])

    // If the bound element unmounts (filtered out, scrolled away, route
    // change…) while the dwell timer is pending OR while the HUD is showing
    // its content, no pointer-leave fires. Without this cleanup the HUD
    // would stay up indefinitely showing content for a non-existent target.
    // Only its own tip: another trigger's goes on (the agent sign leaving
    // took a node pill's tip with it).
    useEffect(() => {
        return () => {
            ctrl?.hide({ immediate: true, owner })
        }
    }, [ctrl, owner])

    return { onPointerEnter, onPointerMove, onPointerLeave, hide }
}
