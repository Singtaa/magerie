export { exportNode } from "./definition"
export {
    EXPORT_FORMATS,
    LOSSY_EXPORT_FORMATS,
    exportFormatUnavailableReason,
    exportFormatOptionsFor,
    isLossyExportFormat,
    extensionForFormat,
    rewriteExtension,
} from "./formats"
export type { ExportFormat } from "./formats"

// Material channel naming. Pure module: no GPU, no fs.
export {
    MATERIAL_CHANNELS,
    CHANNEL_NAMING_OPTIONS,
    channelSuffix,
    channelPath,
    stripKnownSuffix,
    splitPath,
    presentChannels,
    formatForChannel,
    resolveMaterialChannels,
} from "./channels"
// The Alpha input: packed into the file's alpha at export.
export { EXPORT_ALPHA_PORT, MATERIAL_ALPHA_REFUSAL, EXPORT_ALPHA_PACK_KERNEL, alphaExportNote, exportImageWithAlpha } from "./alphaPack"
export type {
    ExportFormatOption, MaterialChannel, ChannelNaming, ChannelConnection,
    ExportTextureRef, AlphaExportGpu, AlphaExportResult,
} from "./types"
