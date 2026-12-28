// Encodes its input composition to a self-contained video file. Export
// ALWAYS reads the original media (native useProxies=false), so it is
// full-resolution whatever proxies playback used.
//
// Auto-generated param UI, no custom TSX. The button press goes to
// useVideoExport, which brings this node up to date, reads its composed
// descriptor from the pipeline and calls magerie.video.exportComposition. The composition
// passes through (out-video = in-video), so an exporter can sit inline.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VideoExporterParams } from "../../../video"
import { isWindowsPlatform } from "../../../utils"

/** Windows has no MOV writer (it writes mov bytes in a .mov name), so MOV is
 *  Mac-only; GIF and PNG sequence ship on both. */
export function videoExporterContainerOptions(isWindows: boolean) {
    return isWindows
        ? [
            { label: "MP4", value: "mp4" },
            { label: "GIF", value: "gif" },
            { label: "PNG Sequence", value: "png-seq" },
        ]
        : [
            { label: "MP4", value: "mp4" },
            { label: "MOV", value: "mov" },
            { label: "GIF", value: "gif" },
            { label: "PNG Sequence", value: "png-seq" },
        ]
}

/** HEVC-alpha is AVFoundation-only; Windows' alpha answer is PNG sequence. */
export function videoExporterCodecOptions(isWindows: boolean) {
    return isWindows
        ? [{ label: "H.264", value: "h264" }, { label: "HEVC", value: "hevc" }]
        : [
            { label: "H.264", value: "h264" },
            { label: "HEVC", value: "hevc" },
            { label: "HEVC (Alpha)", value: "hevc-alpha" },
        ]
}

/** Why the exporter cannot write what its params ask for on this platform,
 *  or null. The selects above hide MOV and HEVC (Alpha) on Windows, but a
 *  .mage made on a Mac still carries them; refused with the reason, never
 *  written as MP4 / H.264 under the choice the person made (#887).
 *  Platform-injected so the rule is testable on either platform. HEVC
 *  (Alpha) comes first: it always rides with MOV (its alsoSet). */
export function videoExporterUnavailableReason(
    params: { container?: string; codec?: string },
    platform: { windows: boolean },
): string | null {
    if (!platform.windows) return null
    if (params.codec === "hevc-alpha") {
        return "HEVC (Alpha) and MOV are not available on Windows. Set Codec to H.264 or HEVC and Container to MP4, or Container to PNG Sequence to keep transparency."
    }
    if (params.container === "mov") return "MOV is not available on Windows. Set Container to MP4."
    return null
}

/** {tier, codec, quality} only: the ASPECT always comes from the
 *  composition (the Timeline's settings panel). Applied via the select's
 *  alsoSet, so a pick is ONE history entry. Fills, never locks. */
export const videoExporterPresetFills: Record<string, Record<string, unknown>> = {
    // "Default" restores the stock settings rather than being an inert
    // placeholder.
    "": { resolution: "comp", fps: "comp", codec: "h264", quality: "medium", bitrateKbps: 0 },
    "youtube-2160": { resolution: "2160", codec: "hevc", quality: "high", bitrateKbps: 0 },
    "youtube-1080": { resolution: "1080", codec: "h264", quality: "high", bitrateKbps: 0 },
    "social-1080": { resolution: "1080", codec: "h264", quality: "medium", bitrateKbps: 0 },
    "draft-720": { resolution: "720", codec: "h264", quality: "low", bitrateKbps: 0 },
}

export const videoExporterNode: NodeDefinition<"videoExporter"> = {
    type: "videoExporter",
    displayName: "Video Exporter",
    description: "Saves a video edit to a file",
    category: "OUTPUT",
    paramsVersion: 1,

    ports: {
        inputs: [
            { id: "in-video", name: "Video", type: "video" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    parameters: {
        preset: {
            type: "select",
            label: "Preset",
            description: "Delivery preset: fills resolution / codec / quality below, never locks them. Aspect (vertical, square) comes from the composition.",
            default: "",
            options: [
                { label: "Default", value: "" },
                { label: "YouTube 4K", value: "youtube-2160" },
                { label: "YouTube 1080p", value: "youtube-1080" },
                { label: "Social 1080p", value: "social-1080" },
                { label: "Draft 720p", value: "draft-720" },
            ],
            alsoSet: videoExporterPresetFills,
        },
        resolution: {
            type: "select",
            label: "Resolution",
            description: "Output size. Tiers mean the SHORT side and keep the composition aspect (1080p exports 1920x1080 landscape and 1080x1920 vertical alike).",
            default: "comp",
            options: [
                { label: "Composition", value: "comp" },
                { label: "2160p", value: "2160" },
                { label: "1080p", value: "1080" },
                { label: "720p", value: "720" },
                { label: "Custom", value: "custom" },
            ],
        },
        customWidth: {
            type: "number",
            label: "Width",
            description: "Custom output width (even-clamped)",
            default: 1920,
            min: 16,
            max: 8192,
            step: 2,
            visibleWhen: { param: "resolution", values: ["custom"] },
        },
        customHeight: {
            type: "number",
            label: "Height",
            description: "Custom output height (even-clamped)",
            default: 1080,
            min: 16,
            max: 8192,
            step: 2,
            visibleWhen: { param: "resolution", values: ["custom"] },
        },
        fps: {
            type: "select",
            label: "Frame Rate",
            description: "Output frame rate",
            default: "comp",
            options: [
                { label: "Composition", value: "comp" },
                { label: "24", value: "24" },
                { label: "25", value: "25" },
                { label: "30", value: "30" },
                { label: "50", value: "50" },
                { label: "60", value: "60" },
            ],
        },
        container: {
            type: "select",
            label: "Format",
            description: "Output format. GIF is best small and slow (picking it sets Frame Rate to 15); PNG Sequence writes name_00001.png files with transparency.",
            default: "mp4",
            options: videoExporterContainerOptions(isWindowsPlatform()),
            // Cap the frame rate on pick; fills, never locks.
            alsoSet: { "gif": { fps: "15" } },
        },
        codec: {
            type: "select",
            label: "Codec",
            description: "Video codec. HEVC (Alpha) preserves transparency and exports as MOV.",
            default: "h264",
            options: videoExporterCodecOptions(isWindowsPlatform()),
            visibleWhen: { param: "container", values: ["mp4", "mov"] },
            // Alpha video needs the QuickTime container; fills, never locks.
            alsoSet: { "hevc-alpha": { container: "mov" } },
        },
        quality: {
            type: "select",
            label: "Quality",
            description: "Encode quality (bits-per-pixel ladder). Ignored when an explicit bitrate is set under Advanced.",
            default: "medium",
            options: [
                { label: "Low", value: "low" },
                { label: "Medium", value: "medium" },
                { label: "High", value: "high" },
            ],
            visibleWhen: { param: "container", values: ["mp4", "mov"] },
        },
        bitrateKbps: {
            type: "number",
            label: "Bitrate (kbps)",
            description: "Explicit average video bitrate. 0 = automatic (the Quality ladder).",
            default: 0,
            min: 0,
            max: 200000,
            step: 100,
            group: "Advanced",
            visibleWhen: { param: "container", values: ["mp4", "mov"] },
        },
        filePath: {
            type: "text",
            label: "File",
            hideLabel: true,
            description: "Destination file path. Materialises after the first successful export and writes there directly on subsequent clicks. A path that came with a document you received asks first. Click the row to copy, or × to clear.",
            default: "",
            readOnly: true,
            clearable: true,
            hideWhenEmpty: true,
            copyOnClick: true,
        },
        exportButton: {
            type: "button",
            label: "Export",
            description: "Export the composition to a file",
            buttonLabel: "Export",
        },
    },

    parameterGroups: {
        Advanced: { collapsed: true },
    },

    // An agent cannot answer the save dialog, so its press names the file
    // (app/useVideoExport.ts). Same contract as the Frame's Export Lottie.
    agentSurface: {
        buttons: [
            {
                key: "exportButton",
                label: "Export",
                description: "Export the wired composition to a video file. Pass the destination on the press: triggerButton \"args\": { \"path\": \"<absolute path>\" }, ending in the container's extension (.mp4 by default; .mov, .gif, or .png for a PNG sequence). Hidden folders, system folders and app data are refused, and an existing file is only replaced if it is this exporter's own earlier export. The path is used for this press only; the File row is left alone. Asynchronous: params exportResult updates when done, { at, path } once written (a path other than the one passed when that file could not be replaced, for example while another program had it open: the export is kept beside it as \"<name> (2).<ext>\") or { at, error } when refused or failed; pass awaitCompletion to wait for it.",
                completion: { kind: "param-change", paramKey: "exportResult" },
            },
        ],
    },

    getDefaultParams(): VideoExporterParams {
        return {
            container: "mp4",
            codec: "h264",
            quality: "medium",
            filePath: "",
            preset: "",
            resolution: "comp",
            customWidth: 1920,
            customHeight: 1080,
            fps: "comp",
            bitrateKbps: 0,
        }
    },

    // Pass the composition through so a monitor/exporter can chain. No handles
    // are involved (video output is pure JSON), so this is not isPassThrough.
    async execute(
        _params: VideoExporterParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const upstream = context.getInput("in-video")
        if (upstream && upstream.type === "video") {
            return [{ portId: "out-video", output: upstream }]
        }
        return [{ portId: "out-video", output: { type: "empty" } }]
    },
}
