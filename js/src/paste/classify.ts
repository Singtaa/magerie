// classifyPaste: what a paste could become, ranked (#1090). Pure: it reads a
// snapshot, never the clipboard, so a table test pins every rule. The board
// acts on the first intent it has a handler for (usePasteNodes); the rest are
// the alternatives. docs/proposals/smart-paste.md section 2.2 is the rule list.

import type { ClassifyOptions, ClipboardSnapshot, MediaKind, PasteIntent } from "./types"
import { tableFromHtmlFlavor, tableFromText, tableFromTsvFlavor } from "./table"
import { videoLinkOf } from "../webvideo"
import { isLottieJson } from "../lottie"

/** More lines than this is a list of links, not pages to open. */
const MAX_URLS = 20
/** Longer text is not a list of URLs (and is never split into lines here). */
const MAX_URL_TEXT = 64 * 1024

const MEDIA_EXTENSIONS: Record<MediaKind, string[]> = {
    image: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "avif", "heic", "svg"],
    video: ["mp4", "mov", "m4v", "webm", "mkv", "avi"],
    audio: ["mp3", "wav", "m4a", "aac", "flac", "ogg"],
}

/** A web URL a person would open: http(s), or a bare www. host (https
 *  added). No credentials in the authority, no whitespace. null otherwise. */
export function webUrlOf(candidate: string): string | null {
    const s = candidate.trim()
    if (!s || /\s/.test(s)) return null
    const url = /^https?:\/\//i.test(s) ? s : /^www\.[^/]+\.[^/]+/i.test(s) ? `https://${s}` : null
    if (!url) return null
    const authority = url.replace(/^https?:\/\//i, "").split(/[/?#]/)[0]
    if (!authority || authority.includes("@")) return null
    const host = authority.replace(/:\d+$/, "")
    if (!host || !/^[a-z0-9.-]+$/i.test(host.replace(/^\[.*\]$/, "ipv6"))) return null
    return url
}

/** What the URL's path names by extension, ignoring its query and fragment. */
export function mediaKindOf(url: string): MediaKind | null {
    const path = url.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0]
    const dot = path.lastIndexOf(".")
    if (dot < 0 || dot < path.lastIndexOf("/")) return null
    const ext = path.slice(dot + 1).toLowerCase()
    for (const kind of Object.keys(MEDIA_EXTENSIONS) as MediaKind[]) {
        if (MEDIA_EXTENSIONS[kind].includes(ext)) return kind
    }
    return null
}

/** The URLs the paste names: the text when every non-blank line is one, else
 *  the URL flavour when there is no other text. */
function pastedUrls(snapshot: ClipboardSnapshot): string[] {
    if (snapshot.text.length > MAX_URL_TEXT) return []
    const lines = snapshot.text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== "")
    if (lines.length > 0) {
        if (lines.length > MAX_URLS) return []
        const urls = lines.map(webUrlOf)
        return urls.every(u => u !== null) ? urls as string[] : []
    }
    return snapshot.urls.map(webUrlOf).filter((u): u is string => u !== null).slice(0, MAX_URLS)
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const FUNC = /^(rgba?|hsla?)\(\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*([,/]\s*[\d.]+%?\s*)?\)$/i

function clamp255(v: number): number { return Math.max(0, Math.min(255, Math.round(v))) }
function hex2(v: number): string { return clamp255(v).toString(16).padStart(2, "0") }

/** One colour, as #rrggbb (or #rrggbbaa); null when the text is not one. */
export function colorOf(text: string): string | null {
    const s = text.trim()
    if (HEX.test(s)) {
        const h = s.slice(1).toLowerCase()
        return h.length <= 4 ? `#${h.split("").map(c => c + c).join("")}` : `#${h}`
    }
    const m = FUNC.exec(s)
    if (!m) return null
    const num = (v: string, scale: number) => v.endsWith("%") ? parseFloat(v) / 100 * scale : parseFloat(v)
    const alpha = m[5] ? m[5].replace(/^[,/]\s*/, "").trim() : null
    const a = alpha === null ? null : num(alpha, 1)
    let r: number, g: number, b: number
    if (m[1].toLowerCase().startsWith("rgb")) {
        r = num(m[2], 255); g = num(m[3], 255); b = num(m[4], 255)
    } else {
        const hue = (((parseFloat(m[2]) % 360) + 360) % 360) / 360
        const sat = num(m[3], 1), light = num(m[4], 1)
        const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat
        const p = 2 * light - q
        const ch = (t: number) => {
            const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t
            if (x < 1 / 6) return p + (q - p) * 6 * x
            if (x < 1 / 2) return q
            if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
            return p
        }
        r = ch(hue + 1 / 3) * 255; g = ch(hue) * 255; b = ch(hue - 1 / 3) * 255
    }
    if ([r, g, b].some(v => !Number.isFinite(v))) return null
    return `#${hex2(r)}${hex2(g)}${hex2(b)}${a === null || a >= 1 ? "" : hex2(a * 255)}`
}

/** SVG markup: <svg first, after an optional XML declaration, doctype and
 *  comments. Parsed for real by the handler (svgImport). */
export function isSvgMarkup(text: string): boolean {
    const head = text.trimStart().slice(0, 4096)
        .replace(/^<\?xml[\s\S]*?\?>\s*/i, "")
        .replace(/^(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*/i, "")
    return /^<svg[\s>]/i.test(head) && /<\/svg>\s*$/i.test(text.trimEnd())
}

/** Every intent the paste matches, best first (smart-paste.md 2.2). */
export function classifyPaste(snapshot: ClipboardSnapshot, options: ClassifyOptions = {}): PasteIntent[] {
    const out: PasteIntent[] = []
    const text = snapshot.text
    const trimmed = text.trim()

    // 1. A node package keeps precedence over everything.
    if (trimmed.startsWith("{") && options.isPackage?.(text)) out.push({ kind: "package", confidence: 1, text })
    // 2. Files become what dropping them makes.
    if (snapshot.filePaths.length > 0) out.push({ kind: "files", confidence: 1, paths: [...snapshot.filePaths] })
    // 3. A table flavour (Excel, Numbers, Sheets) beats the picture of its cells.
    const flavorTable = tableFromTsvFlavor(snapshot.tsv, snapshot.html) ?? tableFromHtmlFlavor(snapshot.html, text)
    if (flavorTable) out.push(flavorTable)
    // 4. The image (a browser's Copy Image also carries HTML and a URL).
    if (snapshot.hasImage) out.push({ kind: "image", confidence: 1 })
    // 5. URLs: a page, or media by its extension.
    const urls = pastedUrls(snapshot)
    if (urls.length > 0) {
        const media = urls.length === 1 ? mediaKindOf(urls[0]) : null
        if (media) out.push({ kind: "mediaUrl", confidence: 0.9, url: urls[0], media })
        // A video page: a Webpage node in video mode (its live player).
        const video = urls.length === 1 && !media ? videoLinkOf(urls[0]) : null
        if (video) out.push({ kind: "videoLink", confidence: 0.97, url: urls[0], link: video })
        out.push({ kind: "webpage", confidence: media ? 0.5 : 0.95, urls })
    }
    if (trimmed) {
        // 6. A table in the text, unless the text was URLs.
        if (urls.length === 0 && !flavorTable) {
            const table = tableFromText(text)
            if (table) out.push(table)
        }
        // 7. SVG markup or Lottie JSON, 8. one colour.
        if (isSvgMarkup(text)) out.push({ kind: "svg", confidence: 0.9, markup: text })
        if (trimmed.startsWith("{") && isLottieJson(text)) out.push({ kind: "lottie", confidence: 0.9, text })
        const hex = colorOf(trimmed)
        if (hex) out.push({ kind: "color", confidence: 0.9, hex })
        // 9. Text, always possible when there is any.
        out.push({ kind: "text", confidence: 0.1, text })
    }
    return out
}

/** What the intent makes, for the board's "Paste as" menu. A video or
 *  audio address opens as a page, so it reads as one. */
export function pasteIntentLabel(intent: PasteIntent): string {
    switch (intent.kind) {
        case "package": return "Nodes"
        case "files": return intent.paths.length === 1 ? "File" : "Files"
        case "spreadsheet": return "Spreadsheet"
        case "image": return "Image"
        case "mediaUrl": return intent.media === "image" ? "Image from Address" : "Webpage"
        case "videoLink": return "Video"
        case "webpage": return intent.urls.length === 1 ? "Webpage" : "Webpages"
        case "svg": return "Vector Shapes"
        case "lottie": return "Animation"
        case "color": return "Solid Color"
        case "text": return "Text"
    }
}

/** One line for the log: what was on the clipboard and what it became. */
export function describePaste(snapshot: ClipboardSnapshot, intents: readonly PasteIntent[], chosen: PasteIntent | null): string {
    const kinds = intents.map(i => i.kind).join(",") || "(none)"
    const pick = chosen ? `${chosen.kind} (conf ${chosen.confidence})` : "nothing"
    return `[Paste] types=${snapshot.types.length} text=${snapshot.text.length} html=${snapshot.html.length} ` +
        `tsv=${snapshot.tsv.length} urls=${snapshot.urls.length} files=${snapshot.filePaths.length} ` +
        `image=${snapshot.hasImage ? "y" : "n"}${snapshot.truncated ? " truncated" : ""} -> ${pick} intents=${kinds}`
}
