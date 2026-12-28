// Bottom-right HUD that renders the active tooltip.
//
// Pure renderer — TooltipProvider owns state and passes resolved content +
// the Alt subscription. HUD subscribes only itself to Alt changes so toggling
// Alt doesn't re-render every Tooltip wrapper in the tree.

import React, { isValidElement, useMemo } from "react"
import { View, Text, BodyText } from "../primitives"
import { Keycap } from "../keycap"
import { useColors, useOverlay, useTypography } from "../theme"
import { formatShortcutForDisplay, formatModifierGlyphs, useCommandShadow, useShortcutResolver } from "../keybindings"
import { useAltMode } from "./useAltMode"
import type { TooltipContent, TooltipDetails } from "./types"

const HUD_OFFSET = 16

/** "{key:<command>}" in a tooltip's text names that command's live chord, so
 *  a remap shows there too; a key with none reads "no key". */
const KEY_TOKEN = /\{key:([\w.]+)\}/g

function fillKeys(text: string, resolve: ((type: string) => string | undefined) | null): string {
    return text.replace(KEY_TOKEN, (_m: string, type: string) => {
        const chord = resolve?.(type)
        return chord ? formatShortcutForDisplay(chord) : "no key"
    })
}
const HUD_MAX_WIDTH = 360
// Opacity fade applied on every show/hide and to the auto-fading trigger. The
// HUD mounts at opacity 1 (instant appear after the dwell), and fades to 0 on
// hide; the provider keeps it mounted for this long before clearing content.
export const TOOLTIP_FADE_MS = 200

interface TooltipHUDProps {
    content: TooltipContent | null
    /** Opacity target: true = fully shown, false = fading out. */
    visible: boolean
    subscribeAlt: (cb: (alt: boolean) => void) => () => void
}

export function TooltipHUD({ content, visible, subscribeAlt }: TooltipHUDProps) {
    const overlay = useOverlay()
    const typo = useTypography()
    const alt = useAltMode(subscribeAlt)

    // Full-screen-overlay typography per ui-guidelines.md: section titles
    // bumped one step from the compact panel scale.
    const FONT_TITLE = typo.fontSize2xl  // 19
    const FONT_BODY = typo.fontSizeXl    // 17
    const LINE_HEIGHT_BODY = Math.round(FONT_BODY * 1.5)

    // Resolve `command` and the text's {key:...} tokens to live chords, a
    // node key's included. Null without a KeybindingsProvider (a harness):
    // the HUD still renders. Hook order stays stable: always called.
    const resolve = useShortcutResolver()
    const resolvedShortcut = useMemo(() => {
        const cmd = content?.command
        return cmd && resolve ? resolve(cmd) : undefined
    }, [content?.command, resolve])
    // A node that takes this key while selected (N on a Flipbook) says so.
    const shadow = useCommandShadow(content?.command)

    if (!content) return null

    const title = content.title
    const description = content.description
    const details = typeof content.details === "string" ? fillKeys(content.details, resolve)
        : Array.isArray(content.details) ? (content.details as readonly string[]).map((line) => fillKeys(line, resolve))
        : content.details
    const hasDetails = details !== undefined && details !== null && details !== ""

    // shortcut wins over command
    const rawShortcut = content.shortcut ?? resolvedShortcut
    const shortcutDisplay = rawShortcut ? formatShortcutForDisplay(rawShortcut) : undefined

    return (
        <View
            testID="tooltip"
            style={{
                position: "absolute",
                bottom: HUD_OFFSET,
                right: HUD_OFFSET,
                maxWidth: HUD_MAX_WIDTH,
                backgroundColor: overlay.tooltipBackground,
                borderRadius: 6,
                paddingHorizontal: 14,
                paddingVertical: 12,
                opacity: visible ? 1 : 0,
                transition: `opacity ${TOOLTIP_FADE_MS}ms ease-out`,
            }}
        >
            {(title || shortcutDisplay) && (
                <View
                    testID="tooltip-title-row"
                    style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                    }}
                >
                    {title ? (
                        <Text
                            testID="tooltip-title"
                            style={{
                                fontSize: FONT_TITLE,
                                fontWeight: 600 as const,
                                color: overlay.tooltipText,
                                flexShrink: 1,
                            }}
                        >
                            {title}
                        </Text>
                    ) : <View />}
                    {shortcutDisplay && (
                        <ShortcutChip text={shortcutDisplay} />
                    )}
                </View>
            )}

            {description !== undefined && description !== null && description !== "" && (
                typeof description === "string" ? (
                    <BodyText
                        testID="tooltip-description"
                        style={{
                            fontSize: FONT_BODY,
                            // Explicit lineHeight centers the ink in an even box
                            // (BodyText's natural single-line box is descender-
                            // heavy, so a title-less description read as bottom-
                            // tight and an odd total height stole a bottom pixel
                            // to boot). Symmetric top/bottom now. (#410 round 7)
                            lineHeight: LINE_HEIGHT_BODY,
                            color: overlay.tooltipText,
                            marginTop: title ? 12 : 0,
                        }}
                    >
                        {formatModifierGlyphs(fillKeys(description, resolve))}
                    </BodyText>
                ) : (
                    <View
                        testID="tooltip-description"
                        style={{ marginTop: title ? 12 : 0 }}
                    >
                        {description}
                    </View>
                )
            )}

            {shadow && (
                <BodyText
                    testID="tooltip-shadow"
                    style={{
                        fontSize: FONT_BODY,
                        lineHeight: LINE_HEIGHT_BODY,
                        color: overlay.tooltipText,
                        marginTop: 6,
                    }}
                >
                    {`${shadow.category ?? "Other"}: ${shadow.label}`}
                </BodyText>
            )}

            {alt && hasDetails && (
                <>
                    <View
                        style={{
                            height: 1,
                            backgroundColor: overlay.tooltipBorder,
                            marginVertical: 6,
                        }}
                    />
                    <DetailsBlock details={details!} color={overlay.tooltipText} fontSize={FONT_BODY} lineHeight={LINE_HEIGHT_BODY} />
                </>
            )}
        </View>
    )
}

function ShortcutChip({ text }: { text: string }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <Keycap
            testID="tooltip-shortcut-chip"
            textTestID="tooltip-shortcut"
            label={text}
            size="sm"
            backgroundColor={colors.glassFill}
            borderColor={overlay.tooltipBorder}
            color={overlay.tooltipText}
            fontWeight={600}
        />
    )
}

function DetailsBlock({ details, color, fontSize, lineHeight }: {
    details: TooltipDetails
    color: string
    fontSize: number
    lineHeight: number
}) {
    if (typeof details === "string") {
        return (
            <Text testID="tooltip-details" style={{ fontSize, color }}>
                {formatModifierGlyphs(details)}
            </Text>
        )
    }
    if (Array.isArray(details)) {
        return (
            <View testID="tooltip-details" style={{ gap: 4 }}>
                {details.map((line, i) => (
                    <Text key={i} style={{ fontSize, color, lineHeight }}>
                        {"•  " + formatModifierGlyphs(line)}
                    </Text>
                ))}
            </View>
        )
    }
    if (isValidElement(details)) {
        return <View testID="tooltip-details">{details}</View>
    }
    return null
}
