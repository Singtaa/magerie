// Settings always render as a full-screen overlay: type shifted one step up
// (useFullScreenTypography), FULL_SCREEN_ROW_HEIGHT rows. Consumers don't
// pick sizes.

import type React from "react"

export interface SettingsNavSection {
    id: string
    label: string
}

/** Omit `label` for a flat list with no group header (one group only). */
export interface SettingsNavGroup {
    label?: string
    sections: SettingsNavSection[]
}

export interface SettingsSegmentedOption<T extends string = string> {
    value: T
    label: string
}

export interface SettingsModalProps {
    /** Default "Settings". */
    title?: string
    navGroups: SettingsNavGroup[]
    activeSection: string
    onSectionChange: (id: string) => void
    /** Escape or a backdrop click. */
    onClose?: () => void
    /** Usually SettingsSections. */
    children: React.ReactNode
}

export interface SettingsSectionProps {
    title: string
    description?: string
    /** Adds a Reset button to the header. */
    onReset?: () => void
    /** Defaults from the title. */
    resetTestID?: string
    /** On the section; its title is `<testID>-title`. */
    testID?: string
    children: React.ReactNode
}

/** For custom controls; prefer the specific Settings* rows. */
export interface SettingsRowProps {
    label: string
    description?: string
    /** Makes the whole row pressable. */
    onPress?: () => void
    testID?: string
    /** The width the control can't go below. When half the row is narrower
     *  (a large OS Text size), the control wraps under the label and takes
     *  the full width (#889). */
    controlMinWidth?: number
    children: React.ReactNode
}

export interface SettingsToggleProps {
    label: string
    description?: string
    value: boolean
    onChange: (value: boolean) => void
    testID?: string
}

export interface SettingsSegmentedProps<T extends string = string> {
    label: string
    description?: string
    value: T
    options: SettingsSegmentedOption<T>[]
    onChange: (value: T) => void
    testID?: string
}

export interface SettingsSliderProps {
    label: string
    description?: string
    value: number
    min: number
    max: number
    step?: number
    onChange: (value: number) => void
    formatValue?: (value: number) => string
    /** Default 200; "fill" takes the remaining space. */
    width?: number | "fill"
    testID?: string
}

export interface SettingsTextFieldProps {
    label: string
    description?: string
    value: string
    onChangeText: (value: string) => void
    placeholder?: string
    /** Default 200. */
    width?: number
    /** For ports, paths, identifiers. */
    monospace?: boolean
    /** Bullets, for secrets. */
    secure?: boolean
    /** Right of the input (a "Test" button). */
    trailing?: React.ReactNode
    /** Its own line under the input (a test result). */
    footer?: React.ReactNode
    testID?: string
}
