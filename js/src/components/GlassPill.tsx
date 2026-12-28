// The frosted chrome of the floating toolbar pills, plus the pointer-down
// stop that keeps board strokes from leaking through. Layout and buttons stay
// with the call site (docs/ui-toolbar.md). TextFormatToolbar uses other
// values and is deliberately not built on this.

import React from "react"
import { View } from "../primitives"
import { useOverlay, useShadows } from "../theme"
import type { ViewStyle, StyleProp, PointerEvent } from "../styles"

export interface GlassPillProps {
    children?: React.ReactNode
    testID?: string
    /** Which frosted chrome: "toolbar" (default, the floating toolbars'
     *  `toolbarGlass*`) or "top" (the title bar's pills, `titlebarGlass*`
     *  over `titlebarBackground`). The props below override either. */
    material?: "toolbar" | "top"
    /** Default the material's radius. */
    borderRadius?: number
    /** Default the material's background. */
    backgroundColor?: string
    /** Default the material's blur. */
    blur?: number
    /** Default the material's shadow (`shadows.md` for "toolbar"). */
    boxShadow?: string
    /** Layout stays with the call site. */
    style?: StyleProp<ViewStyle>
    /** Hover is path-based: moving onto a child does NOT fire leave. */
    onPointerEnter?: () => void
    onPointerLeave?: () => void
}

export function GlassPill({
    children,
    testID,
    material = "toolbar",
    borderRadius,
    backgroundColor,
    blur,
    boxShadow,
    style,
    onPointerEnter,
    onPointerLeave,
}: GlassPillProps) {
    const overlay = useOverlay()
    const shadows = useShadows()
    const top = material === "top"

    return (
        <View
            testID={testID}
            style={[
                {
                    backgroundColor: backgroundColor ?? (top ? overlay.titlebarBackground : overlay.toolbarGlassBackground),
                    borderWidth: 1,
                    borderColor: top ? overlay.titlebarGlassBorder : overlay.omniBorder,
                    borderRadius: borderRadius ?? (top ? overlay.titlebarGlassRadius : overlay.toolbarGlassRadius),
                    backdropBlur: blur ?? (top ? overlay.titlebarGlassBlur : overlay.toolbarGlassBlur),
                    boxShadow: boxShadow ?? (top ? overlay.titlebarGlassShadow : shadows.md),
                },
                style,
            ]}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
        >
            {children}
        </View>
    )
}

export default GlassPill
