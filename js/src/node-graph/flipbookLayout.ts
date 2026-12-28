// Flipbook node body geometry, shared by FlipbookNode.tsx, usePainting (the
// paintable area is the node MINUS this chrome) and calculateNodeMinSize. The
// chrome constants and paintable-area helper live in
// graph-model/paintableArea.ts so the lasso shares the exact box; re-exported
// here for node-graph.

export {
    FLIPBOOK_TRANSPORT_HEIGHT,
    FLIPBOOK_STRIP_HEIGHT,
    FLIPBOOK_CHROME_HEIGHT,
    nodePaintableSize,
} from "../graph-model"

/** Frame strip thumbnail cell (square, letterboxed content). */
export const FLIPBOOK_THUMB_SIZE = 40
