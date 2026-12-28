import type { ChannelConnection, ChannelNaming, MaterialChannel } from "./types"
// A material exports as a file per channel, and the suffix is the receiving
// tool's choice: a wrong one is a silently unlit import, not an error. Pure
// (no GPU, no fs) so the naming is unit-testable.

/** The write order: an export that fails part-way still leaves the channels
 *  a renderer needs most. */
export const MATERIAL_CHANNELS = [
    "albedo", "normal", "roughness", "metallic", "height", "ao", "emissive", "opacity",
] as const

/**
 *   substance  Substance Designer / Painter's default output names.
 *   unreal     Unreal's import auto-detection (`_BC`, `_N`); singles, not the
 *              packed ORM texture.
 *   plain      The channel key verbatim.
 */
const SUFFIXES: Record<ChannelNaming, Record<MaterialChannel, string>> = {
    substance: {
        albedo: "basecolor",
        normal: "normal",
        roughness: "roughness",
        metallic: "metallic",
        height: "height",
        ao: "ambientocclusion",
        emissive: "emissive",
        opacity: "opacity",
    },
    unreal: {
        albedo: "BC",
        normal: "N",
        roughness: "R",
        metallic: "M",
        height: "H",
        ao: "AO",
        emissive: "E",
        opacity: "O",
    },
    plain: {
        albedo: "albedo",
        normal: "normal",
        roughness: "roughness",
        metallic: "metallic",
        height: "height",
        ao: "ao",
        emissive: "emissive",
        opacity: "opacity",
    },
}

export const CHANNEL_NAMING_OPTIONS: ReadonlyArray<{ value: ChannelNaming; label: string }> = [
    // The select is ~110 px wide: suffix examples live in the description.
    { value: "substance", label: "Substance" },
    { value: "unreal", label: "Unreal" },
    { value: "plain", label: "Plain" },
]

export function channelSuffix(channel: MaterialChannel, naming: ChannelNaming): string {
    return SUFFIXES[naming][channel]
}

/** Both separators, so a Windows path survives; only the last dot splits. */
export function splitPath(path: string): { dir: string; stem: string; ext: string } {
    const sep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
    const dir = sep >= 0 ? path.slice(0, sep + 1) : ""
    const file = sep >= 0 ? path.slice(sep + 1) : path
    const dot = file.lastIndexOf(".")
    // A leading dot is part of the name (".gitignore"), not an extension.
    if (dot <= 0) return { dir, stem: file, ext: "" }
    return { dir, stem: file.slice(0, dot), ext: file.slice(dot + 1) }
}

/** A stem already ending in a known suffix is stripped first, so re-exporting
 *  to `brass_basecolor.png` does not make `brass_basecolor_basecolor.png`. */
export function channelPath(
    basePath: string,
    channel: MaterialChannel,
    naming: ChannelNaming,
    ext: string,
): string {
    const { dir, stem } = splitPath(basePath)
    return `${dir}${stripKnownSuffix(stem)}_${channelSuffix(channel, naming)}.${ext}`
}

/** ANY convention's suffix: the naming may have changed between exports.
 *  Case-insensitive: Unreal's are upper-case and file systems vary. */
export function stripKnownSuffix(stem: string): string {
    const lower = stem.toLowerCase()
    for (const naming of Object.keys(SUFFIXES) as ChannelNaming[]) {
        for (const channel of MATERIAL_CHANNELS) {
            const suffix = `_${SUFFIXES[naming][channel].toLowerCase()}`
            if (lower.endsWith(suffix) && lower.length > suffix.length) {
                return stem.slice(0, stem.length - suffix.length)
            }
        }
    }
    return stem
}

/** In write order, from the parsed `nodeMaterialChannels` payload. */
export function presentChannels(ids: Partial<Record<MaterialChannel, string>>): MaterialChannel[] {
    return MATERIAL_CHANNELS.filter(c => {
        const id = ids[c]
        return typeof id === "string" && id.length > 0
    })
}

/** Normal and height are data, so a lossy pick (JPEG, WebP) is steered to
 *  PNG. Every file holds 8 bits per channel today, PNG and TIFF included, so
 *  a 16F height still lands on disk at 8 bits; 16-bit export is its own
 *  feature (docs/design/game-textures.md section 2.5). A float texture is
 *  divided by its alpha in float before that rounding (StraightAlpha.h). */
export function formatForChannel(channel: MaterialChannel, requested: string): string {
    const isDataChannel = channel === "normal" || channel === "height"
    const isLossy = requested === "jpeg" || requested === "webp"
    return isDataChannel && isLossy ? "png" : requested
}

/**
 * The bundle belongs to the UPSTREAM node, not the Export sink: looked up on
 * Export it is silently empty and the export falls back to a single image,
 * which looks like it works. `channelJsonFor` is the injected store lookup.
 */
export function resolveMaterialChannels(
    connections: readonly ChannelConnection[],
    nodeId: string,
    channelJsonFor: (nodeId: string) => string | undefined,
): Partial<Record<MaterialChannel, string>> | null {
    // Stored ids are prefixed: `<nodeId>-in-material`.
    const conn = connections.find(c => c.toNodeId === nodeId && c.toPortId.endsWith("in-material"))
    if (!conn) return null
    const json = channelJsonFor(conn.fromNodeId)
    if (!json) return null
    try {
        const parsed = JSON.parse(json) as Partial<Record<MaterialChannel, string>>
        return presentChannels(parsed).length > 0 ? parsed : null
    } catch {
        return null
    }
}
