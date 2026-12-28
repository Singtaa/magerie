// TooltipProvider — owns the active tooltip state, dwell timing, and Alt
// subscription, then renders the HUD as the last child of the tree.
//
// Three actions on the context:
//   show(binding, opts?)  — pointer entered a tooltip-bound element
//   hide(opts?)           — pointer left (debounced), or immediate dismiss
//   reportAlt(altKey)     — forward modifier from a pointer event
//
// Timing:
//   - DWELL (open delay): the pointer must rest on a trigger this long before
//     the HUD first appears. Resolved per hover as: per-binding `delay`
//     override → the provider's `dwellMs` (App passes the `tooltipDwellMs`
//     user setting) → DWELL_DEFAULT_MS (600).
//     The FIRST tooltip pays the full dwell, so a tooltip shows only on a
//     deliberate hover, never on a quick sweep across cold UI. But once the
//     HUD is already up, sliding onto a DIFFERENT trigger swaps to it
//     INSTANTLY (warm-swap) — intent is established, so siblings skip the
//     dwell. The warm window lasts as long as the HUD is up, including its
//     close-grace; once it fully closes, the next hover pays the dwell again.
//   - CLOSE_DELAY (hide debounce): after pointer-leave the HUD lingers this
//     long before clearing. Re-resting on the same trigger within the window
//     cancels the hide (so a brief edge-clip doesn't flicker it off); landing
//     on a different trigger lets it hide and pays that trigger's fresh dwell.
//     hide({ immediate: true }) bypasses the grace — gesture dismiss and
//     unmount cleanup snap the HUD away with no delay.

import React, { createContext, isValidElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { AppLayer } from "../primitives"
import { TooltipHUD, TOOLTIP_FADE_MS } from "./TooltipHUD"
import { getRegisteredTooltip } from "./registry"
import { subscribeModifiers } from "../keybindings"
import type { TooltipBinding, TooltipContent } from "./types"

// Fallback open dwell when the provider gets no `dwellMs` (e.g. tests). The
// live default is the settings value App passes. Exported so
// tests derive their timing from one source instead of duplicating literals.
export const DWELL_DEFAULT_MS = 600
// Grace period before a shown tooltip clears after pointer-leave.
export const CLOSE_DELAY_MS = 120
// How long a triggered tooltip stays fully shown before it fades away. Used by
// `trigger()` (e.g. the HUD that flashes when a tool is activated by keyboard).
export const TRIGGER_HOLD_MS = 1500

interface TooltipContextValue {
    /** `owner`: the binding's own token, so its unmount can take back its
     *  own tip and only that (hide's `owner`). */
    show: (binding: TooltipBinding, opts?: { delay?: number; owner?: object }) => void
    /** With `owner`, a no-op unless that owner's tip is the one shown or
     *  waiting on its dwell: an unmount elsewhere (the title bar's agent sign
     *  going) leaves the tip the person is reading alone. */
    hide: (opts?: { immediate?: boolean; owner?: object }) => void
    /**
     * Programmatically flash the HUD: show `binding` immediately (no dwell),
     * hold it for `holdMs` (default TRIGGER_HOLD_MS), then fade it away. Used
     * for non-hover feedback such as activating a tool via keyboard. A hover
     * (show) or dismiss (hide) during the hold takes over normally.
     */
    trigger: (binding: TooltipBinding, opts?: { holdMs?: number }) => void
    reportAlt: (alt: boolean) => void
}

const TooltipContext = createContext<TooltipContextValue | null>(null)

export function useTooltipController(): TooltipContextValue | null {
    return useContext(TooltipContext)
}

function resolveContent(binding: TooltipBinding): TooltipContent | null {
    if (typeof binding === "function") {
        try {
            return binding()
        } catch (err) {
            console.error("Tooltip lazy binding threw:", err)
            return null
        }
    }
    if (binding && typeof binding === "object" && "id" in binding && typeof binding.id === "string") {
        return getRegisteredTooltip(binding.id) ?? null
    }
    return binding as TooltipContent
}

function isRenderable(content: TooltipContent): boolean {
    if (content.title) return true
    if (content.details) return true
    // String description: any non-empty string counts.
    if (typeof content.description === "string") return content.description.length > 0
    // Element description: an empty `<View />` is truthy as an object but
    // contributes no visible content. Require some other field (title or
    // details) to anchor the HUD when the description is element-form.
    if (isValidElement(content.description)) return false
    // Other truthy non-element values (numbers, etc.) — be permissive.
    return content.description !== undefined && content.description !== null
}

export interface TooltipProviderProps {
    children: React.ReactNode
    /** Open dwell (ms) for a binding with no `delay` of its own. App passes
     *  the user's Tooltip Delay setting; absent, DWELL_DEFAULT_MS. */
    dwellMs?: number
}

export function TooltipProvider({ children, dwellMs }: TooltipProviderProps) {
    const [content, setContent] = useState<TooltipContent | null>(null)
    // Opacity target driving the HUD's fade. True while shown; flipped to false
    // to fade out, after which `content` is cleared (unmounting the HUD).
    const [opaque, setOpaque] = useState(false)

    // Mirror "content is present" in a ref so closures (timers, repeated show
    // calls) can read it without triggering re-renders. Stays true through the
    // fade-out, so a re-hover during the fade warm-swaps instantly.
    const visibleRef = useRef(false)

    // Pending-show timer (cleared on hide and on subsequent show).
    const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    // Teardown is two timers scheduled together so a single fake-timer advance
    // in tests fires both (a nested timer scheduled mid-advance would not run):
    //   graceTimerRef — fires at the grace/hold end → flip opacity to 0 (fade).
    //   clearTimerRef — fires grace + fade later → clear content (unmount).
    // While either is pending the HUD is still on screen (visibleRef stays true
    // until clearTimer fires).
    const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    // The binding currently displayed. Lets a re-hover of the SAME trigger
    // during the close grace cancel the pending hide instead of blinking the
    // HUD off and re-dwelling (pointer jitter across a trigger's own edge).
    const shownBindingRef = useRef<TooltipBinding | null>(null)
    // Whose tip is shown or waiting on its dwell: the last show()'s owner.
    const ownerRef = useRef<object | null>(null)

    // Read at hover time (per fire, via a ref), so a new dwell needs no
    // re-render of the Tooltips.
    const dwellMsRef = useRef(dwellMs)
    dwellMsRef.current = dwellMs

    // Alt observer set — separate from content state so toggling Alt doesn't
    // re-render the whole tree, only HUD subscribers.
    const altRef = useRef(false)
    const altSubscribersRef = useRef<Set<(alt: boolean) => void>>(new Set())

    const subscribeAlt = useCallback((cb: (alt: boolean) => void) => {
        altSubscribersRef.current.add(cb)
        cb(altRef.current)
        return () => {
            altSubscribersRef.current.delete(cb)
        }
    }, [])

    const reportAlt = useCallback((alt: boolean) => {
        if (altRef.current === alt) return
        altRef.current = alt
        for (const cb of altSubscribersRef.current) cb(alt)
    }, [])

    const clearDwell = () => {
        if (dwellTimerRef.current) {
            clearTimeout(dwellTimerRef.current)
            dwellTimerRef.current = null
        }
    }

    const clearHideTimers = () => {
        if (graceTimerRef.current) {
            clearTimeout(graceTimerRef.current)
            graceTimerRef.current = null
        }
        if (clearTimerRef.current) {
            clearTimeout(clearTimerRef.current)
            clearTimerRef.current = null
        }
    }

    // Commit content and show at full opacity. Cancels any pending teardown so
    // it can't clobber what we're showing. A re-show during a fade-out flips
    // opacity back to 1 (fades back in).
    const reveal = (binding: TooltipBinding, resolved: TooltipContent) => {
        clearHideTimers()
        visibleRef.current = true
        shownBindingRef.current = binding
        setContent(resolved)
        setOpaque(true)
    }

    // Schedule the two-stage teardown after `graceMs`: flip opacity to 0 at
    // grace end, then clear content `TOOLTIP_FADE_MS` after that. Both timers
    // are armed now (not nested) so one fake-timer advance fires both in tests.
    const scheduleHide = (graceMs: number) => {
        clearHideTimers()
        graceTimerRef.current = setTimeout(() => {
            graceTimerRef.current = null
            setOpaque(false)
        }, graceMs)
        clearTimerRef.current = setTimeout(() => {
            clearTimerRef.current = null
            visibleRef.current = false
            shownBindingRef.current = null
            setContent(null)
            setOpaque(false)
        }, graceMs + TOOLTIP_FADE_MS)
    }

    const show = useCallback((binding: TooltipBinding, opts?: { delay?: number; owner?: object }) => {
        const isLazy = typeof binding === "function"
        const dwell = opts?.delay ?? dwellMsRef.current ?? DWELL_DEFAULT_MS

        // Re-resting on the SAME trigger while its close grace is counting
        // down (before the fade starts): cancel the pending hide and keep the
        // HUD up. Without this the grace fires and blinks the (still-hovered)
        // tooltip off, defeating the close delay. Once the fade has started
        // (graceTimer fired), fall through to a reveal so opacity returns to 1.
        if (visibleRef.current && graceTimerRef.current && binding === shownBindingRef.current) {
            clearHideTimers()
            return
        }

        // Hover-intent gate with a warm-swap fast path. clearDwell() drops any
        // pending open-timer for the trigger we just left.
        clearDwell()
        ownerRef.current = opts?.owner ?? null

        // The first tooltip pays the full dwell — moving onto a cold trigger
        // reveals nothing until the timer elapses, so a quick sweep across the
        // UI stays silent. But if the HUD is already up (visibleRef stays true
        // right through the close-grace AND the fade-out), sliding onto a
        // DIFFERENT trigger swaps to it instantly: the user has shown intent,
        // so siblings skip the dwell.
        const instant = dwell <= 0 || visibleRef.current

        if (!isLazy) {
            // Non-lazy (registry id / inline content): resolve eagerly so we
            // fail-fast on non-renderable content without arming a timer.
            const eager = resolveContent(binding)
            if (!eager || !isRenderable(eager)) return
            if (instant) {
                reveal(binding, eager)
                return
            }
            dwellTimerRef.current = setTimeout(() => {
                dwellTimerRef.current = null
                reveal(binding, eager)
            }, dwell)
            return
        }

        // Lazy: defer the function call (and JSX construction) to dwell-fire —
        // grazing hovers shouldn't pay the build cost.
        const fire = () => {
            const resolved = resolveContent(binding)
            if (!resolved || !isRenderable(resolved)) return
            reveal(binding, resolved)
        }
        if (instant) {
            fire()
            return
        }
        dwellTimerRef.current = setTimeout(() => {
            dwellTimerRef.current = null
            fire()
        }, dwell)
    }, [])

    const trigger = useCallback((binding: TooltipBinding, opts?: { holdMs?: number }) => {
        const resolved = resolveContent(binding)
        if (!resolved || !isRenderable(resolved)) return
        // Cancel any pending hover-dwell so a grazing hover can't pop after the
        // flash. Show now, then auto-tear-down after the hold (same two-stage
        // fade as a normal hide, just a longer grace).
        clearDwell()
        ownerRef.current = null
        reveal(binding, resolved)
        scheduleHide(opts?.holdMs ?? TRIGGER_HOLD_MS)
    }, [])

    const hide = useCallback((opts?: { immediate?: boolean; owner?: object }) => {
        if (opts?.owner && opts.owner !== ownerRef.current) return
        // Cancel any pending show — leaving before the dwell elapses means the
        // tooltip never appears at all.
        clearDwell()

        // Nothing on screen (cold dwell we just cancelled, or already hidden).
        // Drop any stray teardown timers and stop.
        if (!visibleRef.current) {
            clearHideTimers()
            return
        }

        // Gesture dismiss / unmount cleanup snap away with no grace or fade.
        if (opts?.immediate) {
            clearHideTimers()
            visibleRef.current = false
            shownBindingRef.current = null
            setContent(null)
            setOpaque(false)
            return
        }

        // Debounced close: a shown tooltip lingers briefly (so a brief edge-clip
        // doesn't flicker it off), then fades out. Don't re-arm if a teardown
        // (close grace, fade, or a trigger hold) is already counting.
        if (graceTimerRef.current || clearTimerRef.current) return
        scheduleHide(CLOSE_DELAY_MS)
    }, [])

    useEffect(() => {
        return () => {
            clearDwell()
            clearHideTimers()
        }
    }, [])

    // Subscribe to native modifier transitions so Alt detail mode toggles
    // even when the pointer is stationary. The pointer-event fallback in
    // useTooltip catches the initial-state-on-enter case (which the native
    // observer can't, since it only fires on transitions).
    useEffect(() => subscribeModifiers((state) => reportAlt(Boolean(state.altKey))), [reportAlt])

    const value = useMemo<TooltipContextValue>(() => ({ show, hide, trigger, reportAlt }), [show, hide, trigger, reportAlt])

    return (
        <TooltipContext.Provider value={value}>
            {children}
            <AppLayer name="tooltip">
                <TooltipHUD content={content} visible={opaque} subscribeAlt={subscribeAlt} />
            </AppLayer>
        </TooltipContext.Provider>
    )
}
