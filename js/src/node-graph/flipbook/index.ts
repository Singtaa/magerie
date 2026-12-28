// node-graph's flipbook domain (#926 A10): the Flipbook body and its frame
// strip, the frame ops (useFlipbookFrames, which NodeGraph mounts: it hands
// the active frame to the paint tools and keeps frame ops in the ActionLog),
// the onion skin, and the conversions that make a Flipbook from a GIF or a
// sheet (with the split dialog). The rest of node-graph reaches it through
// this file only; the layers gate counts those imports (CORE_TO_DOMAIN).
// Core keeps what paint and framing share: flipbookLayout.ts, the
// FlipbookAction union (types.ts) and canvas/'s frame sessions.

import { registerNodeBody } from "../nodeBodyRegistry"
import { FlipbookBody } from "./FlipbookNode"

export function registerFlipbookNodeBody(): void {
    registerNodeBody("flipbook", FlipbookBody)
}

export { useFlipbookFrames } from "./useFlipbookFrames"
export { invalidateOnionGhosts } from "./flipbookOnion"
export { SplitSheetDialog } from "./SplitSheetDialog"
export { tryCreateFlipbookFromAnimatedImage } from "./animatedImageToFlipbook"
export { createFlipbookFromSheetTexture } from "./sheetImageToFlipbook"
