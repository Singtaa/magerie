/**
 * Reconciler shape file. The module bridges React and the native elements:
 * the host config, style application, and CSS-like transitions (README.md).
 */

// App Configuration

/**
 * Options for `createApp()`, the main entry point for a Magerie application.
 *
 * @example
 * ```tsx
 * // Default: custom titlebar
 * createApp(<App />)
 *
 * // Native OS titlebar (applies automatic padding)
 * createApp(<App />, { nativeTitlebar: true })
 * ```
 */
export interface CreateAppOptions {
    /**
     * Use the native OS titlebar instead of a custom titlebar.
     * When true, automatically adds top padding so content isn't
     * hidden behind the native titlebar.
     * @default false
     */
    nativeTitlebar?: boolean
}

// Transition System

/**
 * Parsed transition configuration for a single animatable property.
 *
 * Created by `parseTransition()` from CSS-like transition strings,
 * duration numbers, or detailed configuration objects.
 *
 * Supports two animation backends:
 * - `"spring"`: Physics-based spring animation (uses stiffness/damping)
 * - `"timing"`: Duration-based animation (uses duration/easing/delay)
 *
 * @example
 * ```tsx
 * // Transitions are parsed from the style.transition property:
 * // "opacity 200ms ease-out" -> { type: "timing", duration: 200, easing: "easeOut", delay: 0 }
 * // "spring" -> { type: "spring", stiffness: 180, damping: 12, ... }
 * ```
 */
export interface ParsedTransition {
    /** Duration in milliseconds (used for timing animations). */
    duration: number
    /** Easing function name (e.g., "easeOut", "linear"). Used for timing animations. */
    easing: string
    /** Delay before animation starts, in milliseconds. */
    delay: number
    /** Animation backend type. */
    type: "spring" | "timing"
    /** Spring stiffness (higher = faster). Only used when type is "spring". */
    stiffness?: number
    /** Spring damping (higher = less bounce). Only used when type is "spring". */
    damping?: number
}
