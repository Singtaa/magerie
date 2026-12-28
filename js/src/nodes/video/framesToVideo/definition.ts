// Frames to Video Node Definition (imageArray Phase 3)
// Assembles an input image array into an in-document H.264 video and then
// behaves as a video SOURCE (the flipbook executor shape): the
// Render button drives useFramesToVideo (materialize each entry, composite
// over the background color, append times its hold to the native frame-export
// writer, embed); this pure executor serves a single-clip descriptor over the
// baked asset. Un-baked -> empty output.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FramesToVideoParams } from "../../../video"
import { makeSingleClipDescriptor, pendingVideo } from "../../../video"
import { ensureAssetExtracted } from "../proxyExtract"

export const framesToVideoNode: NodeDefinition<"framesToVideo"> = {
    type: "framesToVideo",
    displayName: "Frames to Video",
    description: "Turns a frame sequence into a video in the document",
    category: "FILTERS",
    family: "frames",
    capabilities: {
        sideFloatingPorts: true,
        autoHidePorts: true,
    },
    width: 240,
    height: 200,

    ports: {
        inputs: [
            { id: "in-frames", name: "Frames", type: "imageArray" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    parameters: {
        fps: {
            type: "slider",
            label: "FPS",
            description: "Playback frame rate; per-frame holds multiply duration",
            default: 12,
            min: 1,
            max: 60,
            step: 1,
        },
        backgroundColor: {
            type: "color",
            label: "Paper",
            description: "Composited under each frame (frames are often transparent)",
            default: "#ffffff",
        },
        renderButton: {
            type: "button",
            label: "Render",
            description: "Assemble the wired frames into an in-document video",
            buttonLabel: "Render",
        },
    },

    agentSurface: {
        params: {
            fps: { type: "number", label: "FPS", description: "Playback frame rate (holds multiply per-frame duration).", default: 12 },
            backgroundColor: { type: "string", label: "Paper color", description: "Hex color composited under each frame before encode.", default: "#ffffff" },
        },
        buttons: [
            {
                key: "renderButton",
                label: "Render",
                description: "Assemble the wired image array into an in-document H.264 video (holds honored, frames over the paper color). Asynchronous: params assetRef/bakeFrameCount/lastBakeAt update on finish.",
                completion: { kind: "param-change", paramKey: "lastBakeAt" },
            },
        ],
    },

    getDefaultParams(): FramesToVideoParams {
        return {
            fps: 12,
            backgroundColor: "#ffffff",
            assetRef: "",
            sourceGuid: "",
            width: 0,
            height: 0,
            bakeFps: 0,
            bakeFrameCount: 0,
            bakeDurationSec: 0,
            bakeSourceRevision: 0,
            bakeUpstreamId: "",
            lastBakeAt: 0,
        }
    },

    async execute(
        params: FramesToVideoParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        // Un-baked -> nothing to play yet: a Monitor offers its Render (#1060).
        // The input array is read only by the RENDER loop, never here.
        if (!params.assetRef || !params.bakeFrameCount || params.bakeDurationSec <= 0) {
            return [{ portId: "out-video", output: { type: "video", descriptor: pendingVideo(context.nodeId, "framesToVideo", params.fps) } }]
        }
        const path = ensureAssetExtracted(context.readAsset, params.assetRef, ".mp4")
        if (!path) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }
        const descriptor = makeSingleClipDescriptor(
            { path, guid: params.sourceGuid },
            {
                duration: params.bakeDurationSec,
                fps: params.bakeFps || 12,
                width: Math.max(48, params.width),
                height: Math.max(48, params.height),
                rotation: 0,
                hasAudio: false,
                codec: "avc1",
            },
        )
        return [{ portId: "out-video", output: { type: "video", descriptor } }]
    },
}
