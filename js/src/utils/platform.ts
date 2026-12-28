// Platform detection. `magerie.platform` is set by the native runner; in
// unit-test contexts `magerie` may be absent altogether, so the helpers
// short-circuit to `false` when the global is missing.

export function isWindowsPlatform(): boolean {
    return typeof magerie !== "undefined" && magerie.platform === "windows"
}

export function isMacOSPlatform(): boolean {
    return typeof magerie !== "undefined" && magerie.platform === "macos"
}

/** The platform's command key is held: Cmd on macOS (Control counts too,
 *  as it always has there), Ctrl on Windows. The Windows key is the OS's,
 *  never the app's Cmd (#1030). */
export function commandKeyHeld(e: { metaKey?: boolean; ctrlKey?: boolean }): boolean {
    return isWindowsPlatform() ? !!e.ctrlKey : !!(e.metaKey || e.ctrlKey)
}

function getDevicePixelRatio(): number {
    return typeof magerie !== "undefined" ? magerie.getDevicePixelRatio() : 1
}
