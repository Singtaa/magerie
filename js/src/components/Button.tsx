import React from "react"
import { Pressable } from "./Pressable"
import { Text } from "../primitives"
import { View } from "../primitives"
import { Icon } from "./Icon"
import { useButtonColors, useColors, useSpacing, useTypography, useSizing, useEffects } from "../theme"

export interface ButtonProps {
    label: string
    icon?: string
    variant?: "solid" | "outline" | "ghost"
    intent?: "default" | "primary" | "destructive"
    size?: "sm" | "md" | "lg"
    /** Replaces the preset's vertical padding, which gives ~17px at "sm" on
     *  CoreText and ~25px on DirectWrite. Pass a `useSizing()` control height
     *  on compact surfaces. */
    height?: number
    color?: string
    disabled?: boolean
    /** flex: 1, for equal-width button pairs. */
    fullWidth?: boolean
    onPress: () => void
    testID?: string
}

function Button({
    label,
    icon,
    variant = "solid",
    intent = "default",
    size = "md",
    height,
    color,
    disabled = false,
    fullWidth = false,
    onPress,
    testID,
}: ButtonProps) {
    const buttonColors = useButtonColors()
    const colors = useColors()
    const sp = useSpacing()
    const typo = useTypography()
    const sz = useSizing()
    const fx = useEffects()

    const sizeConfig = {
        sm: { pv: sp.xs, ph: sp.sm, fontSize: typo.fontSizeSm, radius: sz.radiusSm },
        md: { pv: sp.sm, ph: sp.md, fontSize: typo.fontSizeMd, radius: sz.radiusMd },
        lg: { pv: sp.md, ph: sp.lg, fontSize: typo.fontSizeLg, radius: sz.radiusLg },
    }[size]

    const accentColor = color || colors.accent

    let textColor: string
    if (disabled) {
        textColor = buttonColors.textDisabled
    } else if (variant === "solid") {
        textColor = intent === "default" ? buttonColors.text : buttonColors.destructiveText
    } else if (variant === "outline") {
        textColor = accentColor
    } else {
        textColor = buttonColors.text
    }

    return (
        <Pressable
            testID={testID}
            disabled={disabled}
            onPress={onPress}
            style={(state) => {
                const { hovered, pressed } = state
                let bg: string
                let borderColor: string | undefined
                let borderWidth: number | undefined

                if (disabled) {
                    if (variant === "solid") {
                        bg = buttonColors.backgroundDisabled
                    } else {
                        bg = "transparent"
                    }
                    if (variant === "outline") {
                        borderColor = buttonColors.textDisabled
                        borderWidth = 1
                    }
                } else if (variant === "solid") {
                    if (intent === "primary") {
                        // accentFill: white on `accent` is 1.98:1.
                        bg = pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill
                    } else if (intent === "destructive") {
                        bg = pressed ? buttonColors.destructiveBackgroundPressed : hovered ? buttonColors.destructiveBackgroundHover : buttonColors.destructiveBackground
                    } else {
                        bg = pressed ? buttonColors.backgroundPressed : hovered ? buttonColors.backgroundHover : buttonColors.background
                    }
                    borderColor = intent === "default" ? colors.border : undefined
                    borderWidth = intent === "default" ? 1 : undefined
                } else if (variant === "outline") {
                    bg = pressed ? buttonColors.outlineBackgroundPressed : hovered ? buttonColors.outlineBackgroundHover : "transparent"
                    borderColor = accentColor
                    borderWidth = 1
                } else {
                    bg = pressed ? buttonColors.ghostBackgroundPressed : hovered ? buttonColors.ghostBackgroundHover : "transparent"
                }

                return {
                    backgroundColor: bg,
                    borderRadius: sizeConfig.radius,
                    ...(height !== undefined
                        ? { height, justifyContent: "center" as const }
                        : { paddingTop: sizeConfig.pv, paddingBottom: sizeConfig.pv }),
                    paddingLeft: sizeConfig.ph,
                    paddingRight: sizeConfig.ph,
                    borderColor,
                    borderWidth,
                    flexDirection: "row" as const,
                    alignItems: "center" as const,
                    ...(fullWidth ? { flex: 1, justifyContent: "center" as const } : null),
                    gap: sp.xs,
                    opacity: disabled ? 0.6 : 1,
                }
            }}
        >
            {icon && <Icon name={icon} size={sizeConfig.fontSize} color={textColor} />}
            {/* Lets auditLayout's contrast rule reach the label. */}
            <Text testID={testID ? `${testID}-label` : undefined} style={{
                color: textColor,
                fontSize: sizeConfig.fontSize,
                fontWeight: typo.fontWeightMedium,
                // Only on the accent fill.
                ...(variant === "solid" && intent === "primary" ? fx.onAccentTextShadow : null),
            }}>
                {label}
            </Text>
        </Pressable>
    )
}

export { Button }
