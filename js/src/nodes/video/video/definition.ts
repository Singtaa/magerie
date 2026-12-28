// Video Node Definition
// Source node for a video held inside the document. The bytes are one
// asset (params.assetRef), copied in by a worker a chunk at a time; Video
// Proxy stays the node that links to a file on disk.
//
// The engines play only paths, so the executor plays the bytes from the OS
// video cache, written out of the .mage on a worker the first time this
// machine plays them (js/src/video/embeddedMedia.ts). JS never holds them.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VideoParams } from "../../../video"
import { makeSingleClipDescriptor, findCachedProxy, embeddedMediaPath } from "../../../video"

export const videoNode: NodeDefinition<"video"> = {
    type: "video",
    displayName: "Video",
    searchAliases: ["clip", "footage", "movie", "mp4", "embedded video"],
    description: "A video held inside the document",
    category: "INPUT",
    family: "video",
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },
    width: 240,
    height: 135,
    minWidth: 96,
    minHeight: 54,

    ports: {
        inputs: [],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Fully custom body (node-graph/video/VideoNode.tsx); no generated controls.
    parameters: {},

    getDefaultParams(): VideoParams {
        return {
            assetRef: "",
            sourceGuid: "",
            duration: 0,
            fps: 0,
            width: 0,
            height: 0,
            rotation: 0,
            hasAudio: false,
            codec: "",
            proxyKey: "",
            proxyEnabled: true,
            proxyHeight: 540,
        }
    },

    async execute(
        params: VideoParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (!params.assetRef || params.duration <= 0 || params.width <= 0) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }
        const at = context.locateAsset?.(params.assetRef) ?? null
        const path = at ? await embeddedMediaPath(at) : ""
        // Not in the document (a broken file), or no room to write it out:
        // empty, asked again on the retry waits (the disk may free up).
        if (!path) return [{ portId: "out-video", output: { type: "empty" }, transient: true }]

        // The Optimize proxy, keyed from the cached file when it was made: its
        // key is looked up with no source to check against, since the cached
        // file's time moves each time it is used.
        const proxyPath = params.proxyEnabled ? (findCachedProxy(params.proxyKey ?? "", "") || undefined) : undefined
        const descriptor = makeSingleClipDescriptor(
            { path, guid: params.sourceGuid, proxyPath },
            {
                duration: params.duration,
                fps: params.fps,
                width: params.width,
                height: params.height,
                rotation: params.rotation,
                hasAudio: params.hasAudio,
                codec: params.codec,
            },
        )
        return [{ portId: "out-video", output: { type: "video", descriptor } }]
    },
}
