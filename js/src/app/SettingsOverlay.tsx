// In app/: it imports license/, which components/ must stay below.

import React, { useState } from "react"
import { SettingsRow, Button } from "../components"
import { SettingsPage } from "../settings"
import { AccountSection, accountHasPurpose } from "../license"
import type { AuthState } from "../auth"
import { useSettings } from "../settings"
import { MCPServerStatusRows } from "./MCPServerStatusRows"
import { PenCalibrationWizard } from "./PenCalibrationWizard"
import { VoiceNotesSettingsRow } from "./VoiceNotesSettingsRow"

interface SettingsOverlayProps {
    onClose: () => void
    auth: {
        authState: AuthState
        onSignedIn: (token: string, username: string | null, email: string) => void
        onSignOut: () => void
    }
    initialSection?: "account"
}

export function SettingsOverlay({ onClose, auth, initialSection }: SettingsOverlayProps) {
    const { settings, updateSettings } = useSettings()
    // Owned here, rendered ON TOP of the card: closing it restores Settings
    // with no overlay handoff.
    const [calibrating, setCalibrating] = useState(false)
    const calibrated = (settings.penPressureCalibration?.length ?? 0) >= 2

    return (
        <>
            <SettingsPage
                settings={settings}
                onSettingsChange={updateSettings}
                onClose={onClose}
                initialSection={initialSection}
                mcpStatusRows={
                    <>
                        <MCPServerStatusRows serverEnabled={settings.agentServerEnabled ?? true} registerEnabled={settings.registerWithClaudeCode ?? false} />
                        <VoiceNotesSettingsRow />
                    </>
                }
                penPressureRow={
                    <SettingsRow
                        testID="settings-pen-pressure"
                        label="Pen pressure"
                        description={calibrated ? "Natural (calibrated)" : "Default"}
                    >
                        <Button
                            testID="settings-pen-pressure-calibrate"
                            label={calibrated ? "Recalibrate..." : "Calibrate..."}
                            variant="outline"
                            onPress={() => setCalibrating(true)}
                        />
                    </SettingsRow>
                }
                // None on a build whose account has no purpose: Settings then
                // has no Account item, and its deep link opens General.
                accountSection={accountHasPurpose() ? (
                    <AccountSection
                        authState={auth.authState}
                        onSignedIn={auth.onSignedIn}
                        onSignOut={auth.onSignOut}
                        bleedingEdge={settings.bleedingEdgeBuilds ?? false}
                        onBleedingEdgeChange={(on) => {
                            // immediate: the updater reads the file's value.
                            updateSettings({ bleedingEdgeBuilds: on }, { immediate: true })
                            if (on) magerie.updater?.checkForUpdates()
                        }}
                    />
                ) : undefined}
            />
            {calibrating && (
                <PenCalibrationWizard
                    // immediate: a quick quit must not drop a calibration.
                    onSave={(curve) => updateSettings({ penPressureCalibration: curve }, { immediate: true })}
                    onClose={() => setCalibrating(false)}
                />
            )}
        </>
    )
}
