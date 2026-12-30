// The button under a talk that ended by itself. macOS asks for the mic once,
// ever: after a No, asking again shows the person nothing. So while the mic is
// refused it opens the system's page for it, and once allowed it starts again.

import React, { useEffect, useState } from "react"
import { Button } from "../components"
import { onWindowFocusChange } from "../utils"
import { startVoiceNote } from "./session"

const micPage = () => magerie.platform === "windows" ? "ms-settings:privacy-microphone" : "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
const micRefused = () => magerie.voice.micPermission() === "denied"

export function StartAgain() {
    const [refused, setRefused] = useState(micRefused)
    // The person comes back from the settings.
    useEffect(() => onWindowFocusChange(() => { setRefused(micRefused()) }), [])
    return (
        <Button
            testID="voice-notes-again" label={refused ? "Open Settings" : "Try again"} variant="outline"
            onPress={() => {
                const still = micRefused()
                setRefused(still)
                if (still) magerie.shell.openUrl(micPage())
                else startVoiceNote()
            }}
        />
    )
}
