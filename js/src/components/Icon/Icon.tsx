import React from "react"
import type { IconProps } from "./types"

export type { IconProps }

/** `name` must be registered first (`registerIcon(s)`). */
export function Icon({ name, size = 24, color, shadow, accessibilityLabel, style, testID }: IconProps) {
    return (
        <magerie-icon
            name={name}
            size={size}
            color={color ?? null}
            shadow={shadow}
            accessibilityLabel={accessibilityLabel}
            style={style}
            testID={testID}
        />
    )
}
