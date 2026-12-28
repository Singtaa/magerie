import type { ViewStyle, StyleProp, ColorValue } from "../../styles"

export interface IconProps {
    /** Must be registered first. */
    name: string
    /** Width and height. Default 24. */
    size?: number
    /** Replaces currentColor. */
    color?: ColorValue
    shadow?: { offsetX: number; offsetY: number; color: ColorValue }
    accessibilityLabel?: string
    style?: StyleProp<ViewStyle>
    testID?: string
}

export interface IconViewBox {
    x: number
    y: number
    width: number
    height: number
}
