// The view's name under the view cube (docs/design/3d-mesh.md 9.3): "Front",
// "Top" or "Orthographic" for a moment after the cube turns the camera or
// switches its projection, then it fades. The viewport says the name and
// where the cube's bottom is; the cube itself is native.

import React, { useEffect, useState } from "react"
import { Text, View } from "../components"
import { useColors, useTypography } from "../theme"

/** One showing of a name: `seq` changes on each, so the same name again restarts it. */
export interface MeshViewNameFlash {
    name: string
    x: number
    y: number
    seq: number
}

const SHOW_MS = 900
const FADE_MS = 300
const WIDTH = 140
// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under text over the 3D view (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.6)" }

export function MeshViewName({ flash }: { flash: MeshViewNameFlash | null }) {
    const colors = useColors()
    const typography = useTypography()
    const [phase, setPhase] = useState<"shown" | "fading" | "gone">("gone")
    useEffect(() => {
        if (!flash) return
        setPhase("shown")
        const fade = setTimeout(() => setPhase("fading"), SHOW_MS)
        const gone = setTimeout(() => setPhase("gone"), SHOW_MS + FADE_MS)
        return () => {
            clearTimeout(fade)
            clearTimeout(gone)
        }
    }, [flash])
    if (!flash || phase === "gone") return null
    return (
        <View style={{
            position: "absolute", left: flash.x - WIDTH / 2, top: flash.y + 2, width: WIDTH, alignItems: "center", pointerEvents: "none",
            opacity: phase === "shown" ? 1 : 0, transition: `opacity ${FADE_MS}ms ease-out`,
        }}>
            <Text
                testID="mesh-editor-view-name"
                style={{
                    fontSize: typography.fontSizeSm, fontWeight: typography.fontWeightMedium, color: colors.text, textShadow: SHADOW,
                }}
            >
                {flash.name}
            </Text>
        </View>
    )
}
