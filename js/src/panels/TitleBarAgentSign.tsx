// The agent sign beside the document name (docs/design/agent-sign-and-own-undo.md):
// while an agent is changing this board, a small robot and "Agent working";
// nothing otherwise. No panel, no setting: hovering it says what it means.
// When Cmd+Z cannot take the person's step back alone (the agent changed that
// node after it), the refusal shows here for a few seconds instead.
// It never animates, so a long run of agent calls draws no frames of its own.

import React, { useEffect, useState } from "react"
import { View, Text, Icon } from "../components"
import { Tooltip } from "../tooltip"
import { agentWorking, onAgentWorking, ownStepNote, onOwnStepNote } from "../mcp"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"

export function TitleBarAgentSign(): React.ReactElement | null {
    const colors = useColors()
    const overlay = useOverlay()
    const sz = useSizing()
    const sp = useSpacing()
    const typo = useTypography()
    const [on, setOn] = useState(agentWorking)
    const [note, setNote] = useState(ownStepNote)
    useEffect(() => {
        setOn(agentWorking())
        setNote(ownStepNote())
        const offWorking = onAgentWorking(setOn)
        const offNote = onOwnStepNote(setNote)
        return () => { offWorking(); offNote() }
    }, [])
    if (!on && note === null) return null
    return (
        <Tooltip id="titlebar.agentWorking" testID="titlebar-agent-sign-tooltip">
            <View testID="titlebar-agent-sign" style={{ flexDirection: "row", alignItems: "center", gap: sp.xs, marginLeft: sp.sm }}>
                <Icon name="ui-robot" size={sz.iconSizeSm} color={colors.accent} />
                <Text
                    testID="titlebar-agent-sign-label"
                    style={{
                        fontSize: typo.fontSizeBase,
                        color: overlay.titlebarText,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- the same legibility shadow as the document name beside it
                        textShadow: { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" },
                    }}
                >
                    {note ?? "Agent working"}
                </Text>
            </View>
        </Tooltip>
    )
}
