// export_image's format (the one the file's name says, or none) and its
// pixel form. Kept apart from tools.ts so the tool reads as its schema and
// handler.

import { EXPORT_FORMATS } from "../nodes"
import { access } from "./pathPolicy"
import { errorResult, jsonResult } from "./toolResults"
import type { ToolCallResult } from "./types"

export const EXPORT_EXTENSIONS = ".png, .jpg or .jpeg, .webp, .tif or .tiff, .exr"

/** The format an export writes: the file's extension (.jpg and .tif are
 *  their formats' short names), or `format` when it agrees with it. Anything
 *  else is refused, never written as PNG under another name (an artist try's
 *  .tif came back PNG bytes, "format": "png"). */
export function exportFormatFor(filePath: string, given: unknown): { format: string } | { error: string } {
    const lastDot = filePath.lastIndexOf(".")
    const lastSep = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"))
    const raw = lastDot > lastSep && lastDot < filePath.length - 1 ? filePath.slice(lastDot + 1).toLowerCase() : null
    const ext = raw === "jpg" ? "jpeg" : raw === "tif" ? "tiff" : raw
    const known = (f: string | null) => f !== null && (EXPORT_FORMATS as readonly string[]).includes(f)
    if (given !== undefined) {
        if (typeof given !== "string" || !known(given)) return { error: `format must be one of ${EXPORT_FORMATS.join(", ")}, not ${JSON.stringify(given)}. Nothing was written.` }
        if (ext !== given) return { error: `${filePath} ${raw === null ? "has no extension" : `ends in .${raw}`}, but format is ${given}: name the file for the format it holds. Nothing was written.` }
        return { format: given }
    }
    if (!known(ext)) {
        return { error: `${filePath} ${raw === null ? "has no extension" : `ends in .${raw}`}; export_image writes ${EXPORT_EXTENSIONS}. Nothing was written.` }
    }
    return { format: ext! }
}

type PixelFormat = "png" | "jpeg" | "tiff" | "webp"
const PIXEL_FORMATS: readonly string[] = ["png", "jpeg", "tiff", "webp"]

/** A script's exportImage({ width, height, rgba }, file): the straight bytes
 *  (rgba, an ArrayBuffer through the script bridge) encoded as given, never
 *  premultiplied, so a colour under any alpha reads back the same. */
export function exportPixels(args: Record<string, unknown>, filePath: string): ToolCallResult {
    const chosen = exportFormatFor(filePath, args.format)
    if ("error" in chosen) return errorResult(chosen.error)
    const format = chosen.format
    if (!PIXEL_FORMATS.includes(format)) return errorResult(`Pixels export as .png, .jpg, .webp or .tif; ${filePath} is a .${format}. Nothing was written.`)
    const check = access(filePath, "write")
    if (!check.ok) return errorResult(check.error ?? "Path not allowed.")
    const folder = magerie.fs.dirname(filePath)
    if (!magerie.fs.exists(folder)) return errorResult(`The folder ${folder} does not exist. An export makes no folders: pick one that exists, or make it first.`)
    const { width, height, rgba } = args
    if (typeof width !== "number" || typeof height !== "number") return errorResult("width and height are numbers of pixels.")
    if (!(rgba instanceof ArrayBuffer)) return errorResult("rgba is width * height * 4 straight bytes.")
    const imaging = magerie.imaging
    if (!imaging) return errorResult("Exporting pixels is unavailable in this build.")
    const options = {
        ...(format === "jpeg" ? { quality: typeof args.quality === "number" ? args.quality : 90 } : {}),
        ...(args.colorSpace !== undefined ? { colorSpace: args.colorSpace as "srgb" } : {}),
    }
    const encoded = imaging.encodeStraightRGBA8(rgba, width, height, format as PixelFormat, options)
    if ("error" in encoded) return errorResult(`${encoded.error} Nothing was written.`)
    const written = magerie.fs.writeFileBuffer(filePath, encoded.bytes)
    if (!written.ok) return errorResult(`Could not write ${filePath}: ${written.error.message}`)
    return jsonResult({ success: true, filePath, format, width, height })
}
