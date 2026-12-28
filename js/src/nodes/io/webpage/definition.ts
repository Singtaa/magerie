// Webpage (#1089): a read-only render of a URL at the node's size. The page's
// layout width is the node's width (a narrow node gets the phone layout).
// The body renders it (magerie.webpage, src/core/webpage) when the URL
// changes, a resize settles or Refresh is pressed, and embeds the PNG in
// `render`; this executor only shows that render. Opening a document
// never fetches: the saved render is what shows.
// A YouTube or Vimeo link plays in the official player instead, and outputs
// nothing: passing a frame on would capture the player, which YouTube's
// terms forbid (docs/proposals/webpage-video.md section 4).
// docs/proposals/webpage-node.md is the design.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { WebpageNodeParams } from "../../../node-types"
import { createGPUImageHandle, createCPUImageHandle } from "../../imageHandles"
import { loadAssetImage } from "../../assetImage"
import { keyTable } from "./keys"
import { isEmbeddedAssetRef } from "../../../graph-model"
import { videoLinkOf } from "../../../webvideo"

/** Why a video's out port carries nothing: passing a frame on would capture
 *  the player, which YouTube's terms forbid. */
const WEBPAGE_VIDEO_PORT_NOTE = "Plays here only. YouTube and Vimeo videos can't be used in filters, the Timeline or exports."

export const webpageNode: NodeDefinition<"webpage"> = {
    type: "webpage",
    displayName: "Webpage",
    searchAliases: ["web page", "website", "url", "link", "browser", "html", "reference"],
    description: "Shows a web page, laid out at the node's size",
    // A video's out port is empty; its hover says why.
    portNote: (params, portId) => portId === "out-image" && videoLinkOf(typeof params.url === "string" ? params.url : "")
        ? WEBPAGE_VIDEO_PORT_NOTE : null,
    category: "INPUT",
    width: 640,
    height: 480,
    minWidth: 160,
    minHeight: 120,
    keyTable,
    capabilities: {
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
        hasOwnPreview: true,
    },

    ports: {
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    // The URL field lives on the body; the rest is the render's record.
    parameters: {},

    getDefaultParams(): WebpageNodeParams {
        return { url: "", render: null }
    },

    async execute(params: WebpageNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        // The port stays (wires survive a switch back to a page) and a node
        // wired to it sees an empty input.
        if (videoLinkOf(params.url)) return []
        const render = params.render
        if (render?.asset && context.gpu) {
            // Embedded in the document, or (no document) the file itself.
            const loaded = isEmbeddedAssetRef(render.asset)
                ? await loadAssetImage(context.gpu, context, render.asset)
                : context.gpu.loadImageFromFile(context.resolveAssetPath?.(render.asset) ?? render.asset)
            if (loaded) {
                const handle = createGPUImageHandle("webpage", loaded.textureId, loaded.width, loaded.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }
        // No render yet (or no GPU): a transparent picture at the node's size.
        const w = Math.max(1, Math.round(render?.width || 640))
        const h = Math.max(1, Math.round(render?.height || 480))
        if (context.gpu) {
            const texId = context.gpu.createBlankTexture(w, h, 0, 0, 0, 0)
            if (texId) return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle("webpage", texId, w, h) } }]
        }
        return [{ portId: "out-image", output: { type: "image", handle: createCPUImageHandle("webpage", w, h) } }]
    },
}
