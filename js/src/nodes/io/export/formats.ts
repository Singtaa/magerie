// Runtime catalog for image export formats. The `ExportFormat` union lives
// in `node-types/types/index.ts` (node param types must not depend on `nodes/`);
// a new format edits both (the satisfies cast below flags a mismatch) and
// needs a native branch: MetalRenderer.mm routes by the format string.

import type { ExportFormat } from "../../../node-types"
import type { ExportFormatOption } from "./types"
export type { ExportFormat } from "../../../node-types"

export const EXPORT_FORMATS = ["png", "jpeg", "webp", "tiff", "exr"] as const satisfies readonly ExportFormat[]

const EXPORT_FORMAT_OPTIONS: readonly ExportFormatOption[] = [
    { value: "png", label: "PNG" },
    { value: "jpeg", label: "JPEG" },
    { value: "webp", label: "WebP" },
    { value: "tiff", label: "TIFF" },
    { value: "exr", label: "EXR" },
]

/** Quality 1-100; other formats ignore it. */
export const LOSSY_EXPORT_FORMATS: readonly ExportFormat[] = ["jpeg", "webp"]

export function isLossyExportFormat(format: string): format is "jpeg" | "webp" {
    return (LOSSY_EXPORT_FORMATS as readonly string[]).includes(format)
}

/**
 * `D2DRenderer::ExportTextureToFile` writes PNG / JPEG / TIFF via WIC and WebP
 * via libwebp; EXR returns false, pending vendored OpenEXR. The one line to
 * delete when it lands.
 */
const WINDOWS_UNSUPPORTED_EXPORT_FORMATS: readonly ExportFormat[] = ["exr"]

/** The formats this platform can write, for every picker (the Export node's
 *  Format select, the Export dialog): an option that cannot be done here is
 *  not offered (#888). A stored one from another platform's document still
 *  gets `exportFormatUnavailableReason`. */
export function exportFormatOptionsFor(platform: { windows: boolean }): readonly ExportFormatOption[] {
    if (!platform.windows) return EXPORT_FORMAT_OPTIONS
    return EXPORT_FORMAT_OPTIONS.filter(o => !WINDOWS_UNSUPPORTED_EXPORT_FORMATS.includes(o.value))
}

/**
 * Null when the format exports on this platform. Platform-injected so the
 * Windows branch is unit-testable from a Mac. Returns the *reason* so the
 * wording sits next to the rule: a bare "export failed" reads like a
 * transient I/O problem, not a known missing encoder.
 */
export function exportFormatUnavailableReason(
    format: string,
    platform: { windows: boolean },
): string | null {
    if (platform.windows && (WINDOWS_UNSUPPORTED_EXPORT_FORMATS as readonly string[]).includes(format)) {
        return "EXR export is not available on Windows yet. Choose PNG, JPEG, TIFF, or WebP."
    }
    return null
}

/** ".jpg" for JPEG; other formats use their own name. */
export function extensionForFormat(format: ExportFormat): string {
    return format === "jpeg" ? "jpg" : format
}

/** Handles trailing-dot and extension-less paths. Keeps the Export node's
 *  stored path in step with the format ("foo.png" → "foo.webp"). */
export function rewriteExtension(path: string, ext: string): string {
    const lastSep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
    const lastDot = path.lastIndexOf(".")
    if (lastDot > lastSep && lastDot < path.length - 1) {
        return path.substring(0, lastDot + 1) + ext
    }
    return path + "." + ext
}
