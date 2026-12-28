// Addons — macOS quarantine strip.
//
// After an addon installs, CoreML refuses to load a model carrying the
// `com.apple.quarantine` xattr (Apple enforces this since 2026-02-18). The
// manager calls this on each installed file via the `quarantineStrip` seam.
// Backed by the native `magerie.fs.clearQuarantine` (recursive; no-op on
// non-Apple). Best-effort: a failure warns rather than failing the install,
// since the file is already verified + in place.

declare const magerie: { fs?: { clearQuarantine?: (path: string) => boolean } } | undefined

export function hasNativeQuarantineStrip(): boolean {
    return typeof magerie !== "undefined" && !!magerie.fs && typeof magerie.fs.clearQuarantine === "function"
}

export async function nativeQuarantineStrip(path: string): Promise<void> {
    if (!hasNativeQuarantineStrip()) return
    const ok = magerie!.fs!.clearQuarantine!(path)
    if (!ok) console.warn(`[addons] clearQuarantine failed for ${path}`)
}
