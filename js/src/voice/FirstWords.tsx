// What a person is told the first time the panel opens: that the board is
// recorded, what is in a recording and what is not, where it is and how long it
// stays. In the panel, under the line that is held to talk, which works all the
// while. Where nothing records (record/hidden.ts) it says only where
// the words go, that the sound is not kept, and when the mic is on. Once per person (settings, `voiceNotesTold`).

import React from "react"
import { View, BodyText, Button } from "../components"
import { useColors, useSpacing, useTypography } from "../theme"
import { recordModeRuns, TALK_DAYS, TALKS_GB } from "../record"
import { firstWordsRead, MIC_STAYS } from "./session"

const AGENT = "What you say while you hold the key goes to your agent, with what you point at."
/** The engine hears on this computer and writes no sound to disk. */
const HERE = "Your speech becomes words on this computer; the sound is not kept."
const MIC = `The mic is on while you hold the key and for about ${MIC_STAYS / 1000} seconds after.`

export function FirstWords() {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const records = recordModeRuns()
    const words = { fontSize: typography.fontSizeBase, color: colors.text }
    return (
        <View testID="voice-notes-first" style={{ gap: spacing.sm }}>
            <BodyText testID="voice-notes-first-what" style={words}>
                {records
                    ? `While this is on the screen, your board is recorded: what you do on it, the text you type there and what you say, as words, not sound. Not what a Terminal shows, nor what is in a file you paste. ${MIC}`
                    : `${AGENT} ${HERE} ${MIC}`}
            </BodyText>
            {records && (
                <BodyText testID="voice-notes-first-where" style={words}>
                    {`Recordings stay on this computer, in ~/.magerie/recordings, for ${TALK_DAYS} days and ${TALKS_GB} GB at most. ${AGENT}`}
                </BodyText>
            )}
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                <Button testID="voice-notes-first-ok" label="OK" variant="outline" onPress={firstWordsRead} />
            </View>
        </View>
    )
}
