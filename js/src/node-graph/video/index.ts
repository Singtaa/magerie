// node-graph's video domain (#926 A10): the video and audio node bodies, the
// Timeline's chrome and inspector, the Monitor gizmo and the playback session
// hook. The rest of node-graph reaches it through this file only, to register
// it (nodeBodies.ts) and for the few names below; the layers gate counts those
// imports (CORE_TO_DOMAIN). The timeline model these draw on is the video
// engine's (js/src/video).

import { registerNodeBody } from "../nodeBodyRegistry"
import { videoTimelineHeight } from "../videoNodeShared"
import { MIN_NODE_WIDTH, NODE_WIDTH } from "../../graph-model"
import { VideoProxyBody } from "./VideoProxyNode"
import { VideoBody } from "./VideoNode"
import { AudioSourceBody } from "./AudioSourceNode"
import { VideoRenderBody } from "./VideoRenderNode"
import { VideoTimelapseBody } from "./VideoTimelapseNode"
import { VideoMonitorBody } from "./VideoMonitorNode"
import { VideoTimelineBody } from "./VideoTimelineNode"

/** Each body with its size where the definition's sizing is "body". */
export function registerVideoNodeBodies(): void {
    registerNodeBody("videoProxy", VideoProxyBody)
    registerNodeBody("video", VideoBody)
    registerNodeBody("audioSource", AudioSourceBody)
    registerNodeBody("videoRender", VideoRenderBody)
    registerNodeBody("videoTimelapse", VideoTimelapseBody)
    registerNodeBody("videoMonitor", VideoMonitorBody)
    registerNodeBody("videoTimeline", {
        body: VideoTimelineBody,
        // The height is a pure function of the tracks, so the floor IS it.
        size: (definition, params) => {
            const p = (params ?? definition.getDefaultParams()) as { tracks?: Array<{ kind?: "video" | "audio" }> }
            return {
                width: definition.minWidth ?? Math.max(MIN_NODE_WIDTH, definition.width ?? NODE_WIDTH),
                height: videoTimelineHeight(Array.isArray(p.tracks) ? p.tracks : []),
            }
        },
    })
}

export { useVideoPlaybackSession } from "./useVideoPlaybackSession"
