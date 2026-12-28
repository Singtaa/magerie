// The Frame Baker body's sizes, shared with calculateNodeMinSize: the node
// grows with its filters so no row clips. A leaf module, so nodeSizing never
// imports the body (a nodeFactory <-> FrameBakerNode cycle).
export const FRAME_BAKER_CHROME = {
    padTop: 12,
    padBottom: 14,
    gap: 8,
    filtersLabelHeight: 16,
    filterRowHeight: 24,
    filterRowGap: 4,
    emptyStateHeight: 44,
    buttonHeight: 32,
} as const

export function frameBakerHeight(filterCount: number): number {
    const c = FRAME_BAKER_CHROME
    const listHeight = filterCount > 0
        ? filterCount * c.filterRowHeight + (filterCount - 1) * c.filterRowGap
        : c.emptyStateHeight
    return c.padTop
        + c.filtersLabelHeight + c.filterRowGap + listHeight
        + c.gap + c.buttonHeight
        + c.padBottom
}
