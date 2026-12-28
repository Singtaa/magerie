// Registers the video domain. Kept separable so it can become a lazy
// import() without import-shape churn.

import { nodeRegistry } from "../registry"
import { videoProxyNode } from "./videoProxy/definition"
import { videoNode } from "./video/definition"
import { audioSourceNode } from "./audioSource/definition"
import { videoMonitorNode } from "./videoMonitor/definition"
import { videoTimelineNode } from "./videoTimeline/definition"
import { videoExporterNode } from "./videoExporter/definition"
import { videoRenderNode } from "./videoRender/definition"
import { videoTimelapseNode } from "./videoTimelapse/definition"
import { flipbookNode } from "./flipbook/definition"
import { framesToVideoNode } from "./framesToVideo/definition"

nodeRegistry.register(videoProxyNode)
nodeRegistry.register(videoNode)
nodeRegistry.register(audioSourceNode)
nodeRegistry.register(videoMonitorNode)
nodeRegistry.register(videoTimelineNode)
nodeRegistry.register(videoExporterNode)
nodeRegistry.register(videoRenderNode)
nodeRegistry.register(videoTimelapseNode)
nodeRegistry.register(flipbookNode)
nodeRegistry.register(framesToVideoNode)

export { videoExporterContainerOptions, videoExporterCodecOptions, videoExporterPresetFills, videoExporterUnavailableReason } from "./videoExporter/definition"
export { ensureAssetExtracted, ensureProxyExtracted } from "./proxyExtract"
export { framesToVideoNode } from "./framesToVideo/definition"
export {
    generateFrameId,
    createDefaultFrame,
    createDefaultFlipbookParams,
    FLIPBOOK_MAX_HOLD,
} from "./flipbook"
export { videoProxyNode, videoNode, audioSourceNode, videoMonitorNode, videoTimelineNode, videoExporterNode, videoRenderNode, videoTimelapseNode, flipbookNode }
