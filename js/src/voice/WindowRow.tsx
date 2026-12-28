// The panel's line for talking over another app's window (window.ts): how to
// pick one, or the one picked, with Change and Forget. Nothing while its
// switch in Settings is off.

import React, { useSyncExternalStore } from "react"
import { BodyText, Button, Keycap, View } from "../components"
import { useColors, useOverlay, useSpacing, useTypography } from "../theme"
import { forgetVoiceWindow, pickVoiceWindow, subscribeVoiceWindow, voiceWindowState } from "./window"

export function WindowRow() {
    const colors = useColors()
    const overlay = useOverlay()
    const spacing = useSpacing()
    const typography = useTypography()
    const win = useSyncExternalStore(subscribeVoiceWindow, voiceWindowState)
    if (!win.on) return null
    const small = { fontSize: typography.fontSizeBase, color: overlay.titlebarText }
    const picked = win.picked
    const name = !picked ? "" : picked.title ? `${picked.app} "${picked.title}"` : picked.app
    const line = win.talking ? `Over ${name}.${win.toolbar ? " Laser in its toolbar draws, or hold Option." : ""}`
        : picked ? `Talks over ${name}.` : "Talk over another app's window."
    return (
        <View testID="voice-notes-window-row" style={{ gap: spacing.xs }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                <BodyText testID="voice-notes-window" style={{ ...small, flex: 1 }}>{line}</BodyText>
                <Keycap testID="voice-notes-window-key" label="⌃⌥V" />
            </View>
            {!win.talking && (
                <View style={{ flexDirection: "row", gap: spacing.sm }}>
                    <Button testID="voice-notes-pick-window" label={picked ? "Change window" : "Pick window"} variant="ghost" onPress={() => { pickVoiceWindow() }} />
                    {picked && <Button testID="voice-notes-forget-window" label="Forget" variant="ghost" onPress={forgetVoiceWindow} />}
                </View>
            )}
            {win.error !== "" && <BodyText testID="voice-notes-window-error" style={{ ...small, color: colors.text }}>{win.error}</BodyText>}
        </View>
    )
}
