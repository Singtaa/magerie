// node-graph's brush domain (#926 A10): the Brush node's body (preview pad,
// Simple chips, Advanced sections), its sizing, its thumbnail capture and
// regen queue, and the preview stroke menu. The rest of node-graph reaches it
// through this file only; the layers gate counts those imports
// (CORE_TO_DOMAIN). The paint cursor and the shared auto-preview and picker
// thumbnails are core's: the paint tool and the Omni and toolbar pickers use
// them too.

import { registerNodeBody } from "../nodeBodyRegistry"
import { BrushBody } from "./BrushNode"
import { brushNodeSize } from "./brushSize"

/** The Brush body with its size (sizing kind "body"). */
export function registerBrushNodeBody(): void {
    registerNodeBody("brush", { body: BrushBody, size: brushNodeSize })
}

export { BrushNode } from "./BrushNode"
export type { BrushNodeProps } from "./BrushNode"
export { useBrushPreviewMenu } from "./useBrushPreviewMenu"
export { brushPreviewMenuItems } from "./brushPreviewMenu"
export type { PreviewStrokeValue } from "./types"
