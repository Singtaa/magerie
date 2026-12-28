import type { ViewStyle, StyleProp, PointerEvent } from "../../styles"

/** Spread onto the handle View. */
export interface DragHandleProps {
    onPointerDown: (e: PointerEvent) => void
    testID?: string
}

export interface ReorderableRenderItemInfo<T> {
    item: T
    index: number
    isDragging: boolean
    isAnyDragging: boolean
    /** Only with dragHandle; spread onto the handle. */
    dragHandleProps?: DragHandleProps
}

export interface ReorderableListProps<T> {
    data: ReadonlyArray<T>
    renderItem: (info: ReorderableRenderItemInfo<T>) => React.ReactElement
    /** Falls back to the index. */
    keyExtractor?: (item: T, index: number) => string
    /** Every item's height: slot math depends on it. */
    itemHeight: number
    /** Only when the position changed. */
    onReorder: (fromIndex: number, toIndex: number) => void
    /** Only the handle starts a drag. */
    dragHandle?: boolean
    style?: StyleProp<ViewStyle>
    testID?: string
}

export interface ScrollableReorderableListProps<T> extends ReorderableListProps<T> {
    viewportHeight: number
}

export type DragPhase = "idle" | "pending" | "dragging" | "settling"

export interface ReorderDragState {
    phase: DragPhase
    /** Set from pending through settling. */
    sourceIndex: number | null
    targetSlot: number | null
    dragOffsetY: number
}

export interface UseReorderDragOptions {
    itemCount: number
    itemHeight: number
    dragHandle: boolean
    onReorder: (fromIndex: number, toIndex: number) => void
    /** For auto-scroll. */
    onDragMove?: (containerY: number) => void
    /** Scroll position is read natively from this element. */
    scrollElementTestId?: string
}

export interface UseReorderDragResult {
    state: ReorderDragState
    /** Spread onto the container; its onPointerDown captures. */
    containerProps: {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
    }
    getItemPointerDown: (index: number) => (e: PointerEvent) => void
    getHandlePointerDown: (index: number) => (e: PointerEvent) => void
    /** translateY of a non-dragged item. */
    getDisplacement: (index: number) => number
    /** For overlay positioning. */
    scrollOffsetAtStart: number
    /** Call from auto-scroll ticks. */
    recalculateTarget: () => void
}

export interface UseAutoScrollOptions {
    scrollElementTestId: string
    viewportHeight: number
    contentHeight: number
    /** Default 40. */
    edgeZone?: number
    /** px per tick. Default 8. */
    maxSpeed?: number
    /** After each tick that scrolled; recalculate the drag target here. */
    onTick?: () => void
}

export interface UseAutoScrollResult {
    start: () => void
    stop: () => void
    /** On every pointer move. */
    updateCursorY: (containerY: number) => void
}
