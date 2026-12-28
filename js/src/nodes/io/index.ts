import { nodeRegistry } from "../registry"
import { imageNode } from "./image"
import { vectorFrameNode } from "./vectorFrame"
import { exportNode } from "./export"
import { brushNode } from "./brush"
import { textNode } from "./text"
import { markdownNode } from "./markdown"
import { terminalNode } from "./terminal"
import { spreadsheetNode } from "./spreadsheet"
import { webpageNode } from "./webpage"
import { numberNode } from "./number"
import { colorNode } from "./color"
import { booleanNode } from "./boolean"
import { seedNode } from "./seed"
import { clipMediaNode } from "./clipMedia"
import { signalNode } from "./signal"
import { publishNode } from "./publish"

nodeRegistry.register(imageNode)
nodeRegistry.register(vectorFrameNode)
nodeRegistry.register(exportNode)
nodeRegistry.register(brushNode)
nodeRegistry.register(textNode)
nodeRegistry.register(markdownNode)
nodeRegistry.register(terminalNode)
nodeRegistry.register(spreadsheetNode)
nodeRegistry.register(webpageNode)
nodeRegistry.register(numberNode)
nodeRegistry.register(colorNode)
nodeRegistry.register(booleanNode)
nodeRegistry.register(seedNode)
nodeRegistry.register(clipMediaNode)
nodeRegistry.register(signalNode)
nodeRegistry.register(publishNode)

export { imageNode, vectorFrameNode, exportNode, brushNode, textNode, markdownNode, terminalNode, spreadsheetNode, webpageNode, numberNode, colorNode, booleanNode, seedNode, publishNode, clipMediaNode, signalNode }

// The one format catalog: export node, modal, MCP and doc shape.
export {
    EXPORT_FORMATS,
    LOSSY_EXPORT_FORMATS,
    exportFormatUnavailableReason,
    exportFormatOptionsFor,
    isLossyExportFormat,
    extensionForFormat,
    rewriteExtension,
    MATERIAL_CHANNELS,
    CHANNEL_NAMING_OPTIONS,
    channelSuffix,
    channelPath,
    stripKnownSuffix,
    splitPath,
    presentChannels,
    formatForChannel,
    resolveMaterialChannels,
    EXPORT_ALPHA_PORT,
    MATERIAL_ALPHA_REFUSAL,
    EXPORT_ALPHA_PACK_KERNEL,
    alphaExportNote,
    exportImageWithAlpha,
} from "./export"
export type { MaterialChannel, ChannelNaming, ChannelConnection, ExportTextureRef, AlphaExportGpu, AlphaExportResult } from "./export"
export type { ExportFormat, ExportFormatOption } from "./export"

export type { Layer, LayerBlendMode, LayerAction, CompositingGPU, MergeDownBlocker } from "./image"
export {
    LAYER_BLEND_MODE_MAP,
    composeLayers,
    composeLayerRange,
    mergeDownBlocker,
    MAX_LAYERS,
    generateLayerId,
    setLayerIdSource,
    createDefaultLayer,
    initializeLayers,
    isValidFilterSubgraph,
    seedFedImagePicture,
    adoptSavedLayer,
    savedLayersPhrase,
    unreadMessage,
} from "./image"
