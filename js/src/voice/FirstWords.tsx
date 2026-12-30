// What a person is told the first time the panel opens, in a sentence or two:
// that the board is recorded, where and for
// how long. The rest is on the site's Voice Notes page. It sits under the line that is held to talk, which works
// all the while. Where nothing records (record/hidden.ts) it says when the mic is on
// and that the sound is not kept instead. Once per person (settings, `voiceNotesTold`).

import React from "react"
import { View, BodyText, Button } from "../components"
import { useColors, useSpacing, useTypography } from "../theme"
import { recordModeRuns, TALK_DAYS } from "../record"
import { firstWordsRead } from "./session"

export function FirstWords() {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    return (
        <View testID="voice-notes-first" style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
            <BodyText testID="voice-notes-first-what" style={{ flex: 1, fontSize: typography.fontSizeBase, color: colors.text }}>
                {recordModeRuns() ? `This board is recorded, only on this computer, for ${TALK_DAYS} days.` : "The mic is on only while you hold the key. The sound is not kept."}
            </BodyText>
            <Button testID="voice-notes-first-ok" label="OK" variant="outline" onPress={firstWordsRead} />
        </View>
    )
}
