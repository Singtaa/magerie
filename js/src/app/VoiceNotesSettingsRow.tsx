// Settings > Integrations: Voice Notes' switch where it can run, elsewhere a line
// with the engine's own reason. In app/:
// voice/ reads settings/, so the Settings page cannot import it.

import React, { useEffect, useSyncExternalStore } from "react"
import { BodyText, Button, SettingsRow, SettingsSegmented, SettingsToggle, Text, View } from "../components"
import { useColors, useFullScreenTypography, useSpacing } from "../theme"
import { useSettings } from "../settings"
import { recordModeRuns, TALK_DAYS, talksFolder } from "../record"
import {
    askSpeechAddonName, getVoiceState, SPEECH_OFF, speechAddonName, subscribeVoiceGate, subscribeVoiceState, talkKey, TALK_KEYS, voiceAgentNames,
    useVoiceNotesSwitch, voiceNotesHidden, voiceUnavailable, voiceWindowUnavailable,
} from "../voice"
import { folderUrl } from "./folderUrl"

export function VoiceNotesSettingsRow() {
    const { settings, updateSettings } = useSettings()
    const colors = useColors()
    const typo = useFullScreenTypography()
    const spacing = useSpacing()
    const error = useSyncExternalStore(subscribeVoiceState, () => getVoiceState().skillError)
    const addon = useSyncExternalStore(subscribeVoiceGate, speechAddonName)
    useEffect(askSpeechAddonName, [])
    if (!useVoiceNotesSwitch()) {
        const why = voiceNotesHidden() ? "" : voiceUnavailable()
        // Where the speech comes from an addon (Windows), a customer's build says
        // nothing until that addon is on the public list, and then names it.
        if (!why || (!magerie.isDevBuild && magerie.voice?.needsModel() && !(why === SPEECH_OFF && addon))) return null
        const says = why === SPEECH_OFF && addon ? `Voice Notes lets you talk to your agent about your board. Turn on "${addon}" in Addons to get it.` : why
        return (
            <View testID="settings-voice-unavailable" style={{ paddingVertical: spacing.sm }}>
                <BodyText testID="settings-voice-unavailable-text" style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>{says}</BodyText>
            </View>
        )
    }
    return (
        <>
            <SettingsToggle
                testID="settings-voice-notes"
                label="Voice Notes"
                description={`Adds a "connect to Magerie" skill to ${voiceAgentNames("and")} on this computer. Turning it off removes it.`}
                value={settings.voiceNotes ?? true}
                onChange={(v) => updateSettings({ voiceNotes: v }, { immediate: true })}
            />
            {settings.voiceNotes !== false && (
                <SettingsSegmented
                    testID="settings-voice-talk-key"
                    label="Talk key"
                    description="Hold it to talk to your agent. Esc cancels."
                    value={talkKey(settings.voiceTalkKey)}
                    options={TALK_KEYS.map((k) => ({ value: k.code, label: k.label }))}
                    onChange={(code) => updateSettings({ voiceTalkKey: code }, { immediate: true })}
                />
            )}
            {settings.voiceNotes !== false && voiceWindowUnavailable() === "" && (
                <SettingsToggle
                    testID="settings-voice-any-app"
                    label="Talk over other apps"
                    description="Control-Option-V, in any app, records one window you pick while you talk, and sends it to your agent."
                    value={settings.voiceAnyApp ?? false}
                    onChange={(v) => updateSettings({ voiceAnyApp: v }, { immediate: true })}
                />
            )}
            {settings.voiceNotes !== false && recordModeRuns() && (
                <SettingsRow
                    testID="settings-voice-talks"
                    label="Saved talks"
                    description={`Kept on this computer for ${TALK_DAYS} days: what you say, what happens on the board and the text you type there. Not what a Terminal shows, nor what is in a file you paste.`}
                >
                    <Button testID="settings-voice-talks-open" label="Open folder" onPress={() => { magerie.shell.openUrl(folderUrl(talksFolder())) }} variant="outline" size="md" />
                </SettingsRow>
            )}
            {error !== "" && (
                <SettingsRow label="Voice Notes skill" description={error} testID="settings-voice-notes-error">
                    <Text testID="settings-voice-notes-error-text" style={{ fontSize: typo.fontSizeLg, color: colors.errorText }}>Failed</Text>
                </SettingsRow>
            )}
        </>
    )
}
