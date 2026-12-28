// Compose all Settings UI from these shells, never raw controls: they carry
// the full-screen type scale, row height and spacing. Contract:
// docs/ui-settings.md; example: js/src/examples/recipes/settings-panel.tsx.

export { SettingsModal } from "./SettingsModal"
export { SettingsSection } from "./SettingsSection"
export { SettingsRow } from "./SettingsRow"
export { SettingsToggle } from "./SettingsToggle"
export { SettingsSegmented } from "./SettingsSegmented"
export { SettingsSlider } from "./SettingsSlider"
export { SettingsTextField } from "./SettingsTextField"

export type {
    SettingsNavGroup,
    SettingsNavSection,
    SettingsSegmentedOption,
    SettingsModalProps,
    SettingsSectionProps,
    SettingsRowProps,
    SettingsToggleProps,
    SettingsSegmentedProps,
    SettingsSliderProps,
    SettingsTextFieldProps,
} from "./types"
