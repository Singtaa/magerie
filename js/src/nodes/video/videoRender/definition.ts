// Video Render Node Definition (#419 V2)
// Bakes its upstream IMAGE input over a duration into an IN-DOC video asset,
// then behaves as a video SOURCE: the executor assembles a single-clip
// VideoCompositionDesc from the embedded baked asset (like videoProxy /
// audioSource), so downstream Monitors/Timelines consume it as any other source.
//
// The bake itself is UI/App-side (useVideoRender drives the frame loop through
// the native frameExport API); the executor is pure + instant. Un-baked (no
// assetRef) -> empty output + a "Render to create video" empty state.
//
// Two-stream alpha (#419 V2b, detected since #1066): when a frame is not
// opaque, the bake writes a COLOR asset (assetRef) AND a LUMA-MATTE asset
// (bakeMatteRef), both ordinary opaque H.264, and the executor carries matteRef/mattePath on the clip sourceRef so OUR
// compositors reconstruct alpha (no codec carries it portably; see
// docs/archive/reviews/alpha-spike-419.md). The in-node preview plays this node's own
// baked descriptor through a playback session, so a matted bake composites REAL
// transparency in the preview on both platforms (Windows' manual compositor,
// Mac's custom AVVideoCompositing compositor).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VideoRenderParams } from "../../../video"
import { makeSingleClipDescriptor, pendingVideo } from "../../../video"
import { ensureAssetExtracted } from "../proxyExtract"

export const videoRenderNode: NodeDefinition<"videoRender"> = {
    type: "videoRender",
    displayName: "Image to Video",
    description: "Records an image graph over time into a video in the document",
    category: "INPUT",
    family: "video",
    capabilities: {
        sizing: { kind: "fixed" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        // NOT userSized: the body is a fixed stack (square preview + controls +
        // button); there is nothing to scale on resize (#419 V2i).
    },
    // A square live preview of the upstream feed on top, then Duration + FPS +
    // frames hint + the Render button (#419 V2e). minHeight is the floor that keeps
    // the square preview + controls unclipped (calculateNodeMinSize reads it).
    // Standard node width (NODE_WIDTH = 220, #458 polish); height = square
    // preview (width - 24) + the 162px non-preview stack (VideoRenderNode's
    // previewSize subtrahend, measured), so nothing clips and nothing is slack.
    width: 220,
    height: 358,
    minWidth: 200,
    minHeight: 324,

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Fully custom body (VideoRenderNode.tsx); no auto-generated controls.
    parameters: {},

    agentSurface: {
        params: {
            durationSec: { type: "number", label: "Duration", description: "Bake length in seconds.", default: 3 },
            fps: { type: "number", label: "FPS", description: "Bake frame rate.", default: 30 },
        },
        buttons: [
            {
                key: "renderButton",
                label: "Render",
                description: "Bake the upstream image graph over Duration seconds into an in-document video. Asynchronous: pass awaitCompletion to block until done (params assetRef/bakeDurationSec/lastBakeAt update on finish).",
                completion: { kind: "param-change", paramKey: "lastBakeAt" },
            },
        ],
    },

    getDefaultParams(): VideoRenderParams {
        return {
            durationSec: 3,
            fps: 30,
            assetRef: "",
            sourceGuid: "",
            width: 0,
            height: 0,
            bakeDurationSec: 0,
            bakeFps: 0,
            bakeUpstreamId: "",
            bakeGraphHash: "",
            bakeMatteRef: "",
            lastBakeAt: 0,
        }
    },

    async execute(
        params: VideoRenderParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // Un-baked (no asset / no raster yet) -> nothing to play. The bake
        // writes assetRef + the raster; until then a Monitor offers it (#1060).
        if (!params.assetRef || params.width <= 0 || params.height <= 0 || params.durationSec <= 0) {
            return [{ portId: "out-video", output: { type: "video", descriptor: pendingVideo(context.nodeId, "videoRender", params.fps) } }]
        }
        // Extract the embedded baked video to a temp file (once per session) and
        // build a single-clip descriptor over it. Opaque H.264, no audio.
        const path = ensureAssetExtracted(context.readAsset, params.assetRef, ".mp4")
        if (!path) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }
        // Two-stream alpha (#419 V2b): when the bake produced a luma-matte companion,
        // extract it too and carry mattePath on the sourceRef so OUR compositors can
        // reconstruct alpha. Absent = opaque (single stream, unchanged).
        const mattePath = params.bakeMatteRef
            ? ensureAssetExtracted(context.readAsset, params.bakeMatteRef, ".mp4") || undefined
            : undefined
        // Use the ACTUALLY-baked duration/fps (not the pending render settings),
        // so editing durationSec/fps before re-baking never misrepresents the
        // still-playable baked video. Fall back for docs baked before V2c.
        const descriptor = makeSingleClipDescriptor(
            { path, guid: params.sourceGuid, matteRef: params.bakeMatteRef || undefined, mattePath },
            {
                duration: params.bakeDurationSec || params.durationSec,
                fps: params.bakeFps || params.fps,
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
