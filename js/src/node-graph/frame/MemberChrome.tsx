// Frame member selection chrome, Figma's look: a 1 pt solid box tight on the
// bounds, the same on screen at every zoom. Members draw in world space, so
// the border is screen-space (#1014): native keeps it 1 pt from the world
// transform, with no render on zoom.

import React from "react"
import { View } from "../../components"
import { useColors } from "../../theme"

export function MemberBox({ testID, rect, color }: {
    testID?: string
    /** World rect; absent fills the parent. */
    rect?: { left: number; top: number; width: number; height: number }
    color?: string
}) {
    const colors = useColors()
    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                ...(rect ?? { left: 0, top: 0, right: 0, bottom: 0 }),
                borderWidth: 1,
                borderScreenSpace: true,
                borderColor: color ?? colors.accent,
                pointerEvents: "none",
            }}
        />
    )
}
