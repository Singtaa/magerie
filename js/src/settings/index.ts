/**
 * Settings Module
 *
 * Provides app settings persistence and React context for reading/writing settings.
 */

// Provider and hooks
export { SettingsProvider, useSettings, useSettingsOptional } from "./SettingsProvider"

// Storage utilities
export { loadSettings, saveSettings, saveSettingsKeys, getDefaultSettings, resolveAutoSaveIntervalMs, CACHE_PRESETS } from "./storage"
export { boardAids } from "./boardAids"
export { takeSettingsSnapshot, setSettingsOverride } from "./takeSettings"

// Path / display helpers (shared by recent-doc consumers)
export { filenameFromPath, directoryFromPath, formatRelativeDate } from "./pathDisplay"

// The Settings page and its Addons section: app pages, out of the kit (#926 A9)
export { SettingsPage } from "./SettingsPage"
export type { SettingsPageProps } from "./SettingsPage"
export { AddonsPanel } from "./AddonsPanel"
export type { AddonsPanelProps } from "./AddonsPanel"
export { AddonRow } from "./AddonRow"
export type { AddonRowProps } from "./AddonRow"

// Types
export type { AppSettings, ExtensionFolderGrant, SettingsContextValue, RecentDocument, BrushOverride, GlideStyle, GlideFit, SkeletonOverlaySize, CachePreset, AddonRowAction, BoardAids } from "./types"
