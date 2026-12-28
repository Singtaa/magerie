import React, { useState, useEffect } from "react"
import { View, Text, Pressable } from "../../components"
import { useColors, useTypography, useEffects } from "../../theme"
import type { PointerEvent } from "../../styles"

export interface ButtonControlProps {
    label: string
    buttonLabel: string
    onPress: () => void
    /**
     * Linked status-param value:
     *  - "generating"       -> busy sub-line (animated dots); the button reads
     *                          "Cancel" and STAYS ENABLED (a press cancels)
     *  - "generating:<n>"   -> "Generating... <n>s" (elapsed); same Cancel
     *  - "error:<message>"  -> <message> below in the error colour until the
     *                          next press; the button stays enabled to retry
     * Anything else (empty / "idle") is the plain button.
     */
    status?: string
    /** On the label text. */
    testID?: string
    errorTestID?: string
    busyTestID?: string
}

const ERROR_PREFIX = "error:"

/** Null for plain "generating" or any other status. */
function parseElapsedSeconds(status: string | undefined): number | null {
    if (!status) return null
    const m = status.match(/^generating:(\d+)$/)
    return m ? Number(m[1]) : null
}

export function ButtonControl({
    label,
    buttonLabel,
    onPress,
    status,
    testID,
    errorTestID,
    busyTestID,
}: ButtonControlProps) {
    const colors = useColors()
    const typo = useTypography()
    const effects = useEffects()
    const isGenerating = !!status && status.startsWith("generating")
    const elapsedSeconds = parseElapsedSeconds(status)
    const errorMessage = status && status.startsWith("error")
        ? (status.slice(ERROR_PREFIX.length) || "Generation failed")
        : ""
    const [pulsePhase, setPulsePhase] = useState(0)

    useEffect(() => {
        if (!isGenerating) {
            setPulsePhase(0)
            return
        }
        const interval = setInterval(() => {
            setPulsePhase(p => (p + 1) % 3)
        }, 400)
        return () => clearInterval(interval)
    }, [isGenerating])

    const dots = isGenerating ? ".".repeat(pulsePhase + 1) : ""
    const busyText = elapsedSeconds != null ? `Generating... ${elapsedSeconds}s` : `Generating${dots}`
    const displayLabel = isGenerating ? "Cancel" : buttonLabel

    return (
        <View style={{ marginBottom: 8 }}>
            <Pressable
                onPress={onPress}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                style={({ hovered, pressed }) => ({
                    height: 32,
                    backgroundColor: pressed
                        ? colors.accentFillPressed
                        : hovered
                            ? colors.accentFill
                            : colors.backgroundTertiary,
                    borderRadius: 4,
                    justifyContent: "center",
                    alignItems: "center",
                    transition: `backgroundColor ${effects.transitionFast}ms`,
                })}
            >
                <Text testID={testID} style={{
                    color: colors.text,
                    fontSize: typo.fontSizeLg,
                    fontWeight: 600,
                }}>
                    {displayLabel}
                </Text>
            </Pressable>
            {isGenerating ? (
                <Text
                    testID={busyTestID}
                    style={{
                        color: colors.textSecondary,
                        fontSize: typo.fontSizeSm,
                        marginTop: 6,
                    }}
                >
                    {busyText}
                </Text>
            ) : null}
            {errorMessage ? (
                <Text
                    testID={errorTestID}
                    style={{
                        color: colors.errorText,
                        fontSize: typo.fontSizeSm,
                        marginTop: 6,
                        // Wrapping prose: reserve descenders so the last line
                        // isn't clipped.
                        textBoxTrim: "none",
                    }}
                >
                    {errorMessage}
                </Text>
            ) : null}
        </View>
    )
}
