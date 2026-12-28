// Frame-by-frame hand-drawn animation: an ordered list of paintable frames
// (one native Canvas each, managed UI-side by the flipbook session store),
// flip, onion skin, holds, in-node preview, and a video out.
//
// The executor is pure + instant, like Timelapse: useFlipbookBake writes the
// frames into an in-doc H.264 asset and the executor builds a single-clip
// descriptor over it. Un-baked (no assetRef), the video out has nothing to
// play and names the Flipbook (pending), so a Monitor offers its Render.
// Either way it carries the selected frame (still): a filter fed it previews
// that frame live, with no render (#1060).
//
// `Background` is an edit-time aid (drawn under the frames for rotoscoping),
// NOT composited into the bake, so the executor never reads it.

import type { NodeDefinition } from "../../types"
import { keyTable } from "./keys"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FlipbookParams, VideoStill } from "../../../video"
import type { ImageArrayDesc } from "../../../image-array"
import { makeSingleClipDescriptor, bakeRaster, pendingVideo } from "../../../video"
import { getFlipbookFrameSource } from "../../../image-array"
import { ensureAssetExtracted } from "../proxyExtract"
import { createDefaultFlipbookParams } from "./frames"

export const flipbookNode: NodeDefinition<"flipbook"> = {
    type: "flipbook",
    displayName: "Flipbook",
    description: "Frame-by-frame animation: paint each frame, with onion skinning",
    category: "INPUT",
    keyTable,
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        // The canvas area letterboxes to the frame aspect; the strip + transport
        // rows are fixed-height chrome.
        userSized: true,
        hasOwnPreview: true,
        suppressAutoHeader: true,
    },
    // Square canvas area + transport row + frame strip
    // (FLIPBOOK_TRANSPORT_HEIGHT + FLIPBOOK_STRIP_HEIGHT = 88; see
    // node-graph/flipbook/FlipbookNode.tsx and calculateNodeMinSize).
    width: 280,
    height: 368,
    minWidth: 220,
    minHeight: 308,

    ports: {
        inputs: [
            { id: "in-background", name: "Background", type: "image" },
            // Read ONLY by the "Import Frames" button (useFlipbookImport), never by this
            // executor: wiring alone must not replace frames.
            { id: "in-frames", name: "Frames", type: "imageArray" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
            { id: "out-frames", name: "Frames", type: "imageArray" },
        ],
    },

    // Fully custom body (FlipbookNode.tsx).
    parameters: {},

    agentSurface: {
        params: {
            fps: { type: "number", label: "FPS", description: "Playback frame rate (holds multiply per-frame duration).", default: 12 },
            loop: { type: "boolean", label: "Loop", description: "Loop preview playback.", default: true },
            onionEnabled: { type: "boolean", label: "Onion skin", description: "Ghost neighboring frames while editing (red = previous, green = next). Never part of the output.", default: true },
            backgroundOpacity: { type: "number", label: "Background opacity", description: "Display opacity of the Background input under the frames (0-1). Edit-time aid only, never in the output.", default: 1 },
            backgroundColor: { type: "string", label: "Background color", description: "Paper color (hex). Fills the empty pixels of the rendered video; a wired Background input renders over it in the editor only.", default: "#ffffff" },
            paperOpacity: { type: "number", label: "Paper opacity", description: "Paper opacity 0-1. Below 1, Render Video bakes a transparent video (color + luma-matte pair) that composites over other clips in a Timeline.", default: 1 },
            newFrameDuplicates: { type: "boolean", label: "New frame duplicates", description: "For the user's + button and N shortcut: when true they duplicate the current frame instead of adding a blank one. The paint tool's frame: \"new\" always adds a blank frame.", default: false },
            activeFrame: { type: "number", label: "Active frame", description: "Index (0-based) of the frame paint strokes land on. To draw frame by frame, use the paint tool's frame option: \"new\" adds a blank frame after this one and paints it, a number switches to that frame. read_output on port out-frames shows every frame.", default: 0 },
        },
        buttons: [
            {
                key: "renderButton",
                label: "Render",
                description: "Bake the frames (times holds, at fps, over the paper) into an in-document H.264 video; a translucent paper bakes a transparent video (color + luma-matte pair). Asynchronous: params assetRef/bakeFrameCount/bakeMatteRef/lastBakeAt update on finish.",
                completion: { kind: "param-change", paramKey: "lastBakeAt" },
            },
            {
                key: "importFramesButton",
                label: "Import Frames",
                description: "REPLACE this flipbook's frames with the image array wired into the Frames input (one paintable frame per entry, holds carried). Undoable. Asynchronous: params.frames updates on finish.",
                completion: { kind: "param-change", paramKey: "frames" },
            },
        ],
    },

    getDefaultParams(): FlipbookParams {
        return createDefaultFlipbookParams()
    },

    async execute(
        params: FlipbookParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        // Live (no bake): a pure-JSON descriptor over the frame canvases. Paint
        // commits re-key it via the paintVersion paramChange, and the store's
        // contentRevision lands in the JSON so identical frame lists still differ
        // across content changes.
        const framesOutput = buildFramesOutput(params, context.nodeId)
        const still = flipbookStill(params, context.nodeId)
        // Un-baked: nothing to play until the first Render writes assetRef.
        if (!params.assetRef || !params.bakeFrameCount || params.bakeDurationSec <= 0) {
            if (!still) return [framesOutput, { portId: "out-video", output: { type: "empty" } }]
            const pending = pendingVideo(context.nodeId, "flipbook", params.fps || 12, still, still)
            return [framesOutput, { portId: "out-video", output: { type: "video", descriptor: pending } }]
        }
        const path = ensureAssetExtracted(context.readAsset, params.assetRef, ".mp4")
        if (!path) {
            return [framesOutput, { portId: "out-video", output: { type: "empty" } }]
        }
        // Two-stream alpha: when the bake wrote a luma-matte companion (translucent
        // paper), carry matteRef/mattePath so our compositors rebuild transparency.
        // Absent = opaque.
        const mattePath = params.bakeMatteRef
            ? ensureAssetExtracted(context.readAsset, params.bakeMatteRef, ".mp4") || undefined
            : undefined
        // Always the ACTUALLY-baked duration/fps; the raster recomputes the
        // bake's from the canvas dims, padded when it wrote a matte.
        const raster = bakeRaster(params.width || 1024, params.height || 1024, !!params.bakeMatteRef)
        const descriptor = makeSingleClipDescriptor(
            { path, guid: params.sourceGuid, matteRef: params.bakeMatteRef || undefined, mattePath },
            {
                duration: params.bakeDurationSec,
                fps: params.bakeFps || 12,
                width: raster.w,
                height: raster.h,
                rotation: 0,
                hasAudio: false,
                codec: "avc1",
            },
        )
        return [framesOutput, { portId: "out-video", output: { type: "video", descriptor: still ? { ...descriptor, still } : descriptor } }]
    },
}

/** The selected frame over the paper, as the Render draws it. Undefined with
 *  no frames. */
function flipbookStill(params: FlipbookParams, nodeId: string): VideoStill | undefined {
    const frames = params.frames ?? []
    if (frames.length === 0) return undefined
    const active = Math.max(0, Math.min(frames.length - 1, Math.floor(params.activeFrame ?? 0)))
    return {
        nodeId,
        frameId: frames[active].id,
        width: Math.max(1, params.width || 1024),
        height: Math.max(1, params.height || 1024),
        paper: params.backgroundColor || "#ffffff",
        paperOpacity: Math.max(0, Math.min(1, params.paperOpacity ?? 1)),
        revision: getFlipbookFrameSource()?.contentRevision(nodeId) ?? params.bakeRevision ?? 0,
    }
}

/** One live-canvas entry per frame; the materializer falls back to the
 *  frame's persisted asset when no session exists yet (before doc-load
 *  hydration). */
function buildFramesOutput(params: FlipbookParams, nodeId: string): PortOutput {
    const frames = params.frames ?? []
    if (frames.length === 0) {
        return { portId: "out-frames", output: { type: "empty" } }
    }
    const liveRevision = getFlipbookFrameSource()?.contentRevision(nodeId)
    const descriptor: ImageArrayDesc = {
        width: Math.max(1, params.width || 1024),
        height: Math.max(1, params.height || 1024),
        revision: liveRevision ?? params.bakeRevision ?? 0,
        frames: frames.map(f => ({
            canvas: { nodeId, frameId: f.id },
            ...(f.hold > 1 ? { hold: f.hold } : {}),
        })),
    }
    return { portId: "out-frames", output: { type: "imageArray", descriptor } }
}
