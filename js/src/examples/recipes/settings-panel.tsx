// Settings Panel Recipe
//
// A complete, copy-pasteable Settings UI built from the Settings surface
// shells in `js/src/components/settings/`. Every control variant appears at
// least once. Fork this file when adding a new Settings page rather than
// composing from raw View/Pressable.
//
// Run: ./run.sh settings-panel
// Paired test: js/tests/recipe-settings.test.tsx

import React, { useState } from "react"
import { createApp, View, Button } from "magerie-react"
import {
    SettingsModal,
    SettingsSection,
    SettingsRow,
    SettingsToggle,
    SettingsSegmented,
    SettingsSlider,
    SettingsTextField,
} from "../../components"
import type { SettingsNavGroup, SettingsSegmentedOption } from "../../components"
import { ThemeProvider, carbonTheme, useColors } from "../../theme"

// Nav structure. Sidebar groups are purely cosmetic; section ids are the keys
// you switch on in the content area.

type SectionId = "appearance" | "behavior" | "performance" | "advanced"

const NAV_GROUPS: SettingsNavGroup[] = [
    {
        label: "General",
        sections: [
            { id: "appearance", label: "Appearance" },
            { id: "behavior", label: "Behavior" },
        ],
    },
    {
        label: "System",
        sections: [
            { id: "performance", label: "Performance" },
            { id: "advanced", label: "Advanced" },
        ],
    },
]

const THEME_OPTIONS: SettingsSegmentedOption<"carbon" | "light" | "auto">[] = [
    { value: "carbon", label: "Carbon" },
    { value: "light", label: "Light" },
    { value: "auto", label: "Auto" },
]

const QUALITY_OPTIONS: SettingsSegmentedOption<"low" | "medium" | "high">[] = [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
]

// The recipe. State lives at this level; each shell is fully controlled.

function SettingsPanelRecipe() {
    const [activeSection, setActiveSection] = useState<SectionId>("appearance")

    const [theme, setTheme] = useState<"carbon" | "light" | "auto">("carbon")
    const [accentFollowsSystem, setAccentFollowsSystem] = useState(false)

    const [autosaveEnabled, setAutosaveEnabled] = useState(true)
    const [autosaveInterval, setAutosaveInterval] = useState(30)
    const [confirmOnClose, setConfirmOnClose] = useState(true)

    const [quality, setQuality] = useState<"low" | "medium" | "high">("medium")
    const [maxCacheMb, setMaxCacheMb] = useState(512)

    const [endpoint, setEndpoint] = useState("http://localhost:7896")
    const [diagnosticsOptIn, setDiagnosticsOptIn] = useState(false)

    return (
        <SettingsModal
            title="Settings"
            navGroups={NAV_GROUPS}
            activeSection={activeSection}
            onSectionChange={(id) => setActiveSection(id as SectionId)}
            onClose={() => {
                // In a real app: dismiss the overlay. For the demo we just log.
                console.log("Settings closed")
            }}
        >
            {/* ============================================================== */}
            {/* Each `activeSection === "..."` branch renders one or more       */}
            {/* SettingsSection blocks. Conditional rendering is the consumer's */}
            {/* job; the shell only owns the modal frame and sidebar.          */}
            {/* ============================================================== */}

            {activeSection === "appearance" && (
                <SettingsSection
                    title="Appearance"
                    description="Theme and accent color"
                    onReset={() => {
                        setTheme("carbon")
                        setAccentFollowsSystem(false)
                    }}
                >
                    <SettingsSegmented
                        testID="recipe-theme"
                        label="Theme"
                        value={theme}
                        options={THEME_OPTIONS}
                        onChange={setTheme}
                    />
                    <SettingsToggle
                        testID="recipe-accent-follows-system"
                        label="Accent follows system"
                        description="Match macOS accent color when the app is in Auto theme"
                        value={accentFollowsSystem}
                        onChange={setAccentFollowsSystem}
                    />
                </SettingsSection>
            )}

            {activeSection === "behavior" && (
                <SettingsSection
                    title="Behavior"
                    description="How the app handles unsaved work and shutdown"
                >
                    <SettingsToggle
                        testID="recipe-autosave"
                        label="Autosave"
                        value={autosaveEnabled}
                        onChange={setAutosaveEnabled}
                    />
                    {autosaveEnabled && (
                        <SettingsSlider
                            testID="recipe-autosave-interval"
                            label="Save Interval"
                            value={autosaveInterval}
                            min={5}
                            max={300}
                            step={5}
                            width={160}
                            onChange={setAutosaveInterval}
                            formatValue={(v) => `${Math.round(v)}s`}
                        />
                    )}
                    <SettingsToggle
                        testID="recipe-confirm-on-close"
                        label="Confirm on close"
                        description="Prompt before closing a document with unsaved changes"
                        value={confirmOnClose}
                        onChange={setConfirmOnClose}
                    />
                </SettingsSection>
            )}

            {activeSection === "performance" && (
                <SettingsSection
                    title="Performance"
                    description="Pipeline quality and resource limits"
                    onReset={() => {
                        setQuality("medium")
                        setMaxCacheMb(512)
                    }}
                >
                    <SettingsSegmented
                        testID="recipe-quality"
                        label="Render Quality"
                        value={quality}
                        options={QUALITY_OPTIONS}
                        onChange={setQuality}
                    />
                    <SettingsSlider
                        testID="recipe-cache"
                        label="Max Cache"
                        value={maxCacheMb}
                        min={128}
                        max={2048}
                        step={128}
                        width={200}
                        onChange={setMaxCacheMb}
                        formatValue={(v) => `${Math.round(v)} MB`}
                    />
                </SettingsSection>
            )}

            {activeSection === "advanced" && (
                <SettingsSection
                    title="Advanced"
                    description="Endpoints, diagnostics, and one-off actions"
                >
                    <SettingsTextField
                        testID="recipe-endpoint"
                        label="API Endpoint"
                        value={endpoint}
                        onChangeText={setEndpoint}
                        placeholder="http://localhost:7896"
                        monospace
                    />
                    <SettingsToggle
                        testID="recipe-diagnostics"
                        label="Send diagnostics"
                        description="Anonymous crash reports help us prioritize fixes"
                        value={diagnosticsOptIn}
                        onChange={setDiagnosticsOptIn}
                    />
                    {/* SettingsRow is the escape hatch — use it when no typed */}
                    {/* control variant fits. Here, a destructive Button.      */}
                    <SettingsRow
                        testID="recipe-reset-all"
                        label="Reset all settings"
                        description="Restores every preference to its default value"
                    >
                        <Button
                            label="Reset to Defaults"
                            variant="outline"
                            intent="destructive"
                            size="md"
                            onPress={() => console.log("would reset")}
                        />
                    </SettingsRow>
                </SettingsSection>
            )}
        </SettingsModal>
    )
}

// Standalone-app wrapper so `./run.sh settings-panel` works.
function App() {
    const colors = useColors()
    return (
        <View style={{ flex: 1, backgroundColor: colors.backgroundSecondary }}>
            <SettingsPanelRecipe />
        </View>
    )
}

createApp(
    <ThemeProvider theme={carbonTheme}>
        <App />
    </ThemeProvider>,
    { nativeTitlebar: true }
)
