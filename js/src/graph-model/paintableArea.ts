// Paintable-area geometry for canvas-bearing nodes (#474).
//
// An Image node's canvas contain-fits the WHOLE display rect; a Flipbook's
// is the display rect MINUS the transport and frame-strip chrome. Everything
// that maps world/node-local coords to canvas pixels (stamp plans, lasso
// masks and clip polygons, FlipbookNode's paper rect) must agree on that
// box, or strokes and selections land near the pointer, not on it.
//
// In graph-model for the same reason as computeContainTransform (#316): lasso
// must not value-import node-graph.

/** Transport row (flip / play / counter / loop / onion / gear). */
export const FLIPBOOK_TRANSPORT_HEIGHT = 32

/** Frame strip row (thumbnails + add button). */
export const FLIPBOOK_STRIP_HEIGHT = 56

export const FLIPBOOK_CHROME_HEIGHT = FLIPBOOK_TRANSPORT_HEIGHT + FLIPBOOK_STRIP_HEIGHT

/**
 * The node-local box a node's canvas contain-fits into. It starts at
 * node-local (0, 0), so contain-transform offsets computed against it are
 * node-local coords.
 */
export function nodePaintableSize(nodeType: string | undefined, nodeW: number, nodeH: number): { w: number; h: number } {
    if (nodeType === "flipbook") {
        return { w: nodeW, h: Math.max(1, nodeH - FLIPBOOK_CHROME_HEIGHT) }
    }
    return { w: nodeW, h: nodeH }
}
