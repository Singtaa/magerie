// A node body's transport button (play, step, loop): a 22 px icon press with
// its tooltip, accent when on. The Flipbook's and the Effect node's.

import React from "react"
import { Pressable, Icon } from "../components"
import { Tooltip } from "../tooltip"
import { useColors } from "../theme"

export function TransportButton({ testID, icon, tip, active, onPress, disabled }: {
    testID: string
    icon: string
    tip: string
    active?: boolean
    onPress: () => void
    disabled?: boolean
}) {
    const colors = useColors()
    return (
        <Tooltip id={tip} testID={`${testID}-tip`}>
        <Pressable
            testID={testID}
            onPress={disabled ? undefined : onPress}
            onPointerDown={(e) => e.stopPropagation()}
            style={({ hovered, pressed }) => ({
                width: 22, height: 22,
                alignItems: "center", justifyContent: "center",
                borderRadius: 4,
                backgroundColor: pressed ? colors.surfacePressed : hovered ? colors.surfaceHover : "transparent",
                opacity: disabled ? 0.4 : 1,
            })}
        >
            <Icon name={icon} size={13} color={active ? colors.accent : colors.text} />
        </Pressable>
        </Tooltip>
    )
}
