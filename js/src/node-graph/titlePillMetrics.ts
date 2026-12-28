// The title pill under a node's body (NodeTitlePill in Node.tsx), as numbers:
// a module of its own so placement code can count the pill's room without
// importing the component (hooks/ -> Node.tsx -> hooks/ would be a cycle).

/** Gap from the node body's bottom edge to the title pill's top edge. */
export const PILL_BELOW_GAP = 8
/** Visual height of the title pill content row (excludes PILL_BELOW_GAP). */
export const NODE_TITLE_PILL_HEIGHT = 28
