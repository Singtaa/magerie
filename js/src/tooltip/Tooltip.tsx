// Tooltip wrapper component.
//
// Two accepted shapes:
//   <Tooltip id="toolbar.brush">                — registry lookup (static)
//   <Tooltip title="..." description="...">     — inline content (dynamic)
//
// `delay` overrides the default dwell. `disabled` suppresses the tooltip.

import React, { useMemo, useRef } from "react"
import { View } from "../primitives"
import type { ViewStyle, StyleProp } from "../styles"
import { useTooltip } from "./useTooltip"
import type { TooltipContent, TooltipKey } from "./types"

export interface TooltipProps {
    /** Children to render inside the wrapper View. */
    children: React.ReactNode
    /** Wrapper style. */
    style?: StyleProp<ViewStyle>
    /** Test ID for the wrapper (auto-generated if omitted). */
    testID?: string
    /** Dwell delay before show (ms). When unset, uses the `tooltipDwellMs`
        user setting, falling back to 600. */
    delay?: number
    /** Suppress the tooltip entirely. */
    disabled?: boolean

    /**
     * Registry key (e.g. "toolbar.brush"). Wins over inline fields. The
     * `(string & {})` keeps inline strings working without losing
     * autocomplete narrowing for known registry keys.
     */
    id?: TooltipKey | (string & {})
    /** Inline title. Combine with description/details for dynamic tooltips. */
    title?: string
    /** Inline description. String for plain text, ReactNode for rich content. */
    description?: TooltipContent["description"]
    /** Inline details (Alt-revealed). */
    details?: TooltipContent["details"]
    /** Inline command (resolves shortcut). */
    command?: string
    /** Inline shortcut override (raw, e.g. "Cmd+S"). */
    shortcut?: string
}

/**
 * Tooltip wraps an element and routes its hover events to the global
 * tooltip HUD. Must be inside a TooltipProvider.
 */
export function Tooltip({
    children,
    style,
    testID,
    delay,
    disabled,
    id,
    title,
    description,
    details,
    command,
    shortcut,
}: TooltipProps) {
    const wrapperIdRef = useRef(testID ?? `tooltip-trigger-${Math.random().toString(36).slice(2, 9)}`)
    const wrapperId = wrapperIdRef.current

    // Build the inline content object only when `id` isn't set. Empty case
    // (no fields) means "no tooltip" — we still render the wrapper so
    // children show, but disable the handlers so no enter/leave plumbing
    // fires.
    const inlineContent = useMemo<TooltipContent | null>(() => {
        if (id) return null
        if (!title && !description && !details && !command && !shortcut) return null
        return { title, description, details, command, shortcut }
    }, [id, title, description, details, command, shortcut])

    const isEffectivelyDisabled = disabled || (!id && !inlineContent)

    // Single hook call for stable order. id wins; otherwise inline content;
    // otherwise an empty stub (with disabled=true so it never fires).
    const source: string | TooltipContent = id ?? inlineContent ?? { title: "" }
    const handlers = useTooltip(source, { delay, disabled: isEffectivelyDisabled })

    // Default the wrapper to `flexShrink: 0` so it acts as a transparent
    // passthrough in flex contexts. Without this, a Tooltip inside a flex
    // parent with constrained width (e.g. an animating expand pill) would
    // collapse to 0 and take its child with it — we hit this with the
    // playback Stop button in TitleBar.tsx. Caller-provided `style` still
    // wins via the spread order below, so explicit `flexShrink: 1` works.
    return (
        <View testID={wrapperId} style={[{ flexShrink: 0 }, style]} {...handlers}>
            {children}
        </View>
    )
}

export default Tooltip
