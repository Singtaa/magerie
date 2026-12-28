// Bakes the connected Image node's PAINT HISTORY into an IN-DOC video asset
// (one frame per history state, via the native `renderHistoryFrame`), then
// acts as a video SOURCE: a single-clip descriptor over the asset, like
// Image to Video.
//
// The bake is App-side (useTimelapseBake); the executor is pure + instant.
// Un-baked (no assetRef) = empty output + a "Render to create video" state.
// Coverage is bounded by the source canvas's undo stack.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VideoTimelapseParams } from "../../../video"
import { makeSingleClipDescriptor, pendingVideo } from "../../../video"
import { ensureAssetExtracted } from "../proxyExtract"

export const videoTimelapseNode: NodeDefinition<"videoTimelapse"> = {
    type: "videoTimelapse",
    displayName: "Timelapse",
    description: "Turns a canvas's paint history into a timelapse video",
    category: "INPUT",
    family: "video",
    capabilities: {
        sizing: { kind: "fixed" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        // Fixed-size stack: nothing to scale on resize.
    },
    // Height = square preview (width - 24) + the measured 180px non-preview
    // stack (VideoTimelapseNode's previewSize, timelapse-node-layout.test.tsx).
    width: 220,
    height: 376,
    minWidth: 200,
    minHeight: 356,

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Fully custom body (VideoTimelapseNode.tsx).
    parameters: {},

    agentSurface: {
        params: {
            targetDurationSec: { type: "number", label: "Duration", description: "Exact video length in seconds (frame-rounded at 30 fps); history states are resampled onto the frame clock. Fit pacing only - As drawn derives its duration.", default: 30 },
            holdLastSec: { type: "number", label: "Hold last", description: "Seconds holding the finished piece at the end. Fit: carved out of the duration (capped at 25%). As drawn: added on top.", default: 2 },
            pacing: { type: "string", label: "Pacing", description: "\"fit\" resamples history onto the picked duration; \"asDrawn\" replays the recording at the speed it was drawn (realtime, duration derived). asDrawn needs the recording log with timing data - bakes as fit otherwise (see bakePacing).", default: "fit" },
            maxGapSec: { type: "number", label: "Trim pauses over", description: "As drawn only: pauses between events longer than this many seconds are shortened to it (floor 0.1).", default: 3 },
        },
        buttons: [
            {
                key: "renderButton",
                label: "Render",
                description: "Bake the connected Image node's paint history into an in-document timelapse video. Asynchronous: params assetRef/bakeFrameCount/lastBakeAt update on finish.",
                completion: { kind: "param-change", paramKey: "lastBakeAt" },
            },
        ],
    },

    getDefaultParams(): VideoTimelapseParams {
        return {
            targetDurationSec: 30,
            holdLastSec: 2,
            pacing: "fit",
            maxGapSec: 3,
            assetRef: "",
            sourceGuid: "",
            width: 0,
            height: 0,
            bakeDurationSec: 0,
            bakeFps: 0,
            bakeFrameCount: 0,
            bakePacing: "fit",
            bakeMaxGapSec: 0,
            bakeUpstreamId: "",
            bakeHistoryHash: "",
            lastBakeAt: 0,
        }
    },

    async execute(
        params: VideoTimelapseParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // Un-baked: nothing to play until the first Render writes assetRef, so
        // a Monitor offers that Render (#1060).
        if (!params.assetRef || params.width <= 0 || params.height <= 0 || params.bakeDurationSec <= 0) {
            return [{ portId: "out-video", output: { type: "video", descriptor: pendingVideo(context.nodeId, "videoTimelapse", 30) } }]
        }
        const path = ensureAssetExtracted(context.readAsset, params.assetRef, ".mp4")
        if (!path) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }
        // The ACTUALLY-baked duration/fps, so editing the target before re-baking
        // never misrepresents the asset.
        const descriptor = makeSingleClipDescriptor(
            { path, guid: params.sourceGuid },
            {
                duration: params.bakeDurationSec,
                fps: params.bakeFps || 30,
                width: params.width,
                height: params.height,
                rotation: 0,
                hasAudio: false,
                codec: "avc1",
            },
        )
        return [{ portId: "out-video", output: { type: "video", descriptor } }]
    },
}
