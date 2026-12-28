// One notification card. Frosted glass so it reads as part of the same
// floating-chrome family as the tool pill it hangs under (GlassPill, radius
// 10 to match), with a tone stripe down the left edge and an optional action
// button.
//
// Enter and exit are the same 200 ms opacity+transform transition, driven by
// `entry.shown`. The card must stay mounted through the exit, which is why
// the provider holds the slot for NOTIFICATION_EXIT_MS instead of dropping
// the entry on dismiss — an unmounted element cannot fade.

import React, { useCallback, useEffect, useRef, useState } from "react"

import { BodyText, Button, GlassPill, Path, Pressable, View } from "../components"
import { useColors, useSizing, useTypography } from "../theme"

import { NOTIFICATION_EXIT_MS } from "./NotificationProvider"
import type { NotificationEntry, NotificationTone } from "./types"

/** Fixed so a stack of cards reads as one column instead of a ragged edge. */
const NOTIFICATION_CARD_WIDTH = 300

/** Matches the tool pill's radius so the stack looks anchored to it. */
const CARD_RADIUS = 10

/** Enter slides down from -8, exit slides out to the right by 12. */
const ENTER_OFFSET_Y = -8
const EXIT_OFFSET_X = 12

const DISMISS_SIZE = 22
const DISMISS_INSET = 8

interface NotificationCardProps {
    entry: NotificationEntry
    onDismiss: (id: string) => void
}

export function NotificationCard({ entry, onDismiss }: NotificationCardProps) {
    const colors = useColors()
    const typo = useTypography()
    const sz = useSizing()

    const toneColor = useToneColor(entry.tone ?? "neutral")
    const dismissible = entry.dismissible !== false
    const testID = `notification-${entry.id}`

    const handleDismiss = useCallback(() => onDismiss(entry.id), [onDismiss, entry.id])

    const handleAction = useCallback(() => {
        const action = entry.action
        if (!action) return
        action.onPress()
        if (action.dismissOnPress !== false) onDismiss(entry.id)
    }, [entry.action, entry.id, onDismiss])

    const { onPointerEnter, onPointerLeave } = useAutoDismiss(entry, onDismiss)

    return (
        <GlassCard
            testID={testID}
            entry={entry}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
        >
            {/* Tone stripe. A straight full-height bar against a radius-10
                card pokes out past the rounded corners into transparent
                space, so it has to be clipped to the card silhouette — hence
                overflow:hidden on the pill. Neutral renders no stripe at all:
                "nothing to flag" should look like nothing. */}
            {toneColor ? (
                <View
                    testID={`${testID}-tone`}
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: 3,
                        backgroundColor: toneColor,
                    }}
                />
            ) : null}

            {/* Asymmetric vertical padding on purpose: BodyText's trim-none box
                carries its slack ABOVE the caps and none below the descender
                (#485), so equal padding reads top-heavy. 8/10 lands optically
                even on both text engines. */}
            <View style={{ paddingLeft: 14, paddingRight: 12, paddingTop: 8, paddingBottom: 10 }}>
                {/* marginRight reserves the dismiss column for the title line
                    only — body and action still use the full width. */}
                <View style={{ marginRight: dismissible ? DISMISS_SIZE + 2 : 0 }}>
                    <BodyText
                        testID={`${testID}-title`}
                        style={{
                            color: colors.text,
                            fontSize: typo.fontSizeBase,
                            fontWeight: typo.fontWeightSemibold,
                        }}
                    >
                        {entry.title}
                    </BodyText>
                </View>

                {entry.body ? (
                    <BodyText
                        testID={`${testID}-body`}
                        style={{
                            color: colors.textSecondary,
                            fontSize: typo.fontSizeSm,
                            lineHeight: Math.round(typo.fontSizeSm * 1.4),
                            marginTop: 2,
                        }}
                    >
                        {entry.body}
                    </BodyText>
                ) : null}

                {entry.action ? (
                    <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: 10 }}>
                        <Button
                            testID={`${testID}-action`}
                            label={entry.action.label}
                            size="sm"
                            // Explicit height: size="sm" alone derives its box
                            // from padding + glyph, which lands at 17px on
                            // CoreText — under the control-height floor.
                            height={sz.controlHeightSm}
                            variant={entry.tone === "accent" ? "solid" : "outline"}
                            intent={entry.tone === "accent" ? "primary" : "default"}
                            onPress={handleAction}
                        />
                    </View>
                ) : null}
            </View>

            {dismissible ? (
                <Pressable
                    testID={`${testID}-dismiss`}
                    onPress={handleDismiss}
                    style={({ hovered, pressed }) => ({
                        position: "absolute" as const,
                        top: DISMISS_INSET,
                        right: DISMISS_INSET,
                        width: DISMISS_SIZE,
                        height: DISMISS_SIZE,
                        borderRadius: sz.radiusSm,
                        justifyContent: "center" as const,
                        alignItems: "center" as const,
                        hitSlop: 4,
                        backgroundColor: pressed
                            ? colors.glassFillPressed
                            : hovered
                                ? colors.glassFillHover
                                : "transparent",
                    })}
                >
                    <Path
                        d="M 0.75 0.75 L 8.25 8.25 M 8.25 0.75 L 0.75 8.25"
                        style={{
                            width: 9,
                            height: 9,
                            stroke: colors.textSecondary,
                            strokeWidth: 1.5,
                            strokeCap: "round",
                            fill: "none",
                        }}
                    />
                </Pressable>
            ) : null}
        </GlassCard>
    )
}

/**
 * The pill chrome + the enter/exit transition. Split out so the transform math
 * stays readable: `shown` is the single driver, and `exiting` only picks which
 * axis the card travels on.
 */
function GlassCard({
    testID,
    entry,
    children,
    onPointerEnter,
    onPointerLeave,
}: {
    testID: string
    entry: NotificationEntry
    children?: React.ReactNode
    onPointerEnter?: () => void
    onPointerLeave?: () => void
}) {
    return (
        <GlassPill
            testID={testID}
            borderRadius={CARD_RADIUS}
            style={{
                width: NOTIFICATION_CARD_WIDTH,
                // Clips the tone stripe to the rounded silhouette. Nothing
                // else in the card overflows, so this costs no layout.
                overflow: "hidden",
                opacity: entry.shown ? 1 : 0,
                transform: [
                    { translateX: !entry.shown && entry.exiting ? EXIT_OFFSET_X : 0 },
                    { translateY: !entry.shown && !entry.exiting ? ENTER_OFFSET_Y : 0 },
                ],
                transition: `opacity ${NOTIFICATION_EXIT_MS}ms ease-out, transform ${NOTIFICATION_EXIT_MS}ms ease-out`,
                // An exiting card is already visually gone; don't let it eat
                // clicks meant for the board or the card below it.
                pointerEvents: entry.exiting ? "none" : "auto",
            }}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
        >
            {children}
        </GlassPill>
    )
}

/**
 * `durationMs` countdown, paused while the pointer is over the card. Pausing
 * matters: a notification that disappears mid-read is worse than one that
 * overstays. Every notify() of the id (a new `revision`) starts it again at
 * the full time: a replaced card does not inherit what was left of the last.
 */
function useAutoDismiss(entry: NotificationEntry, onDismiss: (id: string) => void) {
    const [hovered, setHovered] = useState(false)
    const remainingRef = useRef<number>(entry.durationMs ?? 0)
    const onDismissRef = useRef(onDismiss)
    onDismissRef.current = onDismiss

    useEffect(() => {
        remainingRef.current = entry.durationMs ?? 0
    }, [entry.durationMs, entry.id, entry.revision])

    useEffect(() => {
        if (!entry.durationMs || entry.exiting || hovered) return
        const startedAt = Date.now()
        const wait = remainingRef.current > 0 ? remainingRef.current : entry.durationMs
        const t = setTimeout(() => onDismissRef.current(entry.id), wait)
        return () => {
            clearTimeout(t)
            remainingRef.current = Math.max(0, wait - (Date.now() - startedAt))
        }
    }, [entry.durationMs, entry.exiting, entry.id, entry.revision, hovered])

    const onPointerEnter = useCallback(() => setHovered(true), [])
    const onPointerLeave = useCallback(() => setHovered(false), [])

    if (!entry.durationMs) return {}
    return { onPointerEnter, onPointerLeave }
}

/** Stripe color, or null for tones that shouldn't draw one. */
function useToneColor(tone: NotificationTone): string | null {
    const colors = useColors()
    switch (tone) {
        case "accent": return colors.accent
        case "success": return colors.success
        case "warning": return colors.warning
        case "error": return colors.error
        // No stripe. A grey bar on a near-black card is high-contrast enough
        // to read as chrome damage rather than as "nothing is wrong", and a
        // quiet notification has nothing to flag in the first place.
        default: return null
    }
}
