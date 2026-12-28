import { registerIcons } from "../registry"

// The icon SVG parser ignores opacity, so both paths render opaque.
const FILES_ICON = `<svg viewBox="0 0 16 16" fill="currentColor">
    <path d="M 4 1 L 4 11 L 14 11 L 14 4 L 11 1 Z M 11 1 L 11 4 L 14 4"/>
    <path d="M 2 5 L 2 15 L 12 15 L 12 13 L 4 13 L 4 5 Z"/>
</svg>`

// Lucide settings
const SETTINGS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915Z"/>
    <circle cx="12" cy="12" r="3"/>
</svg>`

const PANELS_ICON = `<svg viewBox="0 0 16 16" fill="currentColor">
    <rect x="1" y="1" width="6" height="6" rx="1"/>
    <rect x="9" y="1" width="6" height="6" rx="1"/>
    <rect x="1" y="9" width="6" height="6" rx="1"/>
    <rect x="9" y="9" width="6" height="6" rx="1"/>
</svg>`

const KEYBOARD_ICON = `<svg viewBox="0 0 16 16" fill="currentColor">
    <path d="M 1 4 Q 1 3 2 3 L 14 3 Q 15 3 15 4 L 15 12 Q 15 13 14 13 L 2 13 Q 1 13 1 12 Z M 2 4 L 2 12 L 14 12 L 14 4 Z"/>
    <rect x="3" y="5.5" width="1.5" height="1.5"/>
    <rect x="5.5" y="5.5" width="1.5" height="1.5"/>
    <rect x="8" y="5.5" width="1.5" height="1.5"/>
    <rect x="10.5" y="5.5" width="1.5" height="1.5"/>
    <rect x="3" y="8" width="1.5" height="1.5"/>
    <rect x="5.5" y="8" width="1.5" height="1.5"/>
    <rect x="8" y="8" width="1.5" height="1.5"/>
    <rect x="10.5" y="8" width="1.5" height="1.5"/>
    <rect x="5" y="10.5" width="6" height="1"/>
</svg>`

const STAR_ICON = `<svg viewBox="0 0 512 512" fill="currentColor">
    <path d="M256 38.013c-22.458 0-66.472 110.3-84.64 123.502-18.17 13.2-136.674 20.975-143.614 42.334-6.94 21.358 84.362 97.303 91.302 118.662 6.94 21.36-22.286 136.465-4.116 149.665 18.17 13.2 118.61-50.164 141.068-50.164 22.458 0 122.9 63.365 141.068 50.164 18.17-13.2-11.056-128.306-4.116-149.665 6.94-21.36 98.242-97.304 91.302-118.663-6.94-21.36-125.444-29.134-143.613-42.335-18.168-13.2-62.182-123.502-84.64-123.502z"/>
</svg>`

/**
 * Register all app activity bar icons.
 * Call this at app startup before rendering the activity bar.
 */
export function registerAppIcons(): void {
    registerIcons({
        "app-files": FILES_ICON,
        "app-settings": SETTINGS_ICON,
        "app-keyboard": KEYBOARD_ICON,
        "app-panels": PANELS_ICON,
        "app-star": STAR_ICON,
    })
}
