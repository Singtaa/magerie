export type DividerDirection = "vertical" | "horizontal"

export interface ResizableDividerProps {
    /** "vertical" resizes left/right. */
    direction: DividerDirection
    /** Of the panel being resized. */
    size: number
    onSizeChange: (size: number) => void
    /** Default 100. */
    minSize?: number
    /** Default 800. */
    maxSize?: number
    /** Default 6. */
    thickness?: number
}
