// Frame Debugger - Shape File
// All public types for the frame debugger module

export interface RenderStats {
    drawCalls: number
    drawCallsByType: { regular: number; sdf: number; gradient: number; textured: number }
    vertices: { total: number; regular: number; sdf: number; gradient: number; textured: number }
    indices: { total: number }
    primitiveCount: number
    clipOperations: number
    maxClipDepth: number
}

export interface ElementSnapshot {
    type: string
    testId: string | null
    rect: { x: number; y: number; w: number; h: number }
    opacity: number
    visible: boolean
    /** True when this element clips its children (`overflow: "hidden"`).
     *  Consumers must not assume a non-containing ancestor clips: `visible` is
     *  the default, and below-node chrome legitimately hangs outside its
     *  positioned parent (#582). */
    clipsChildren?: boolean
    /** A scroller's state (#922 M19): present when the element scrolls (user
     *  scrolling on, a scroll offset, or a content size). The offset is the
     *  scroll position; content 0 on an axis means the viewport's own size. */
    scroll?: { enabled: boolean; x: number; y: number; contentW: number; contentH: number }
    /** The pointer is over it (#922 M20). */
    hovered?: boolean
    /** A press is down on it (#922 M20). */
    pressed?: boolean
    /** What it paints (#922 M20). */
    style?: ElementStyle
    /** Its place in the order the renderer draws (#922 M20): depth first, a
     *  parent before its children, siblings by zIndex then document order. */
    paintIndex?: number
    transform: { tx: number; ty: number; sx: number; sy: number; rot: number } | null
    text: string | null
    /** Text only, under snapshotElementTree({ colors: true }) (#922 H8). */
    colors?: TextColors
    children: ElementSnapshot[]
}

/** An element's own paint (#922 M20); colours are "#rrggbbaa". A box (View,
 *  Pressable, ScrollView) has bg, border and radius; a Text or TextInput has
 *  fg; an Image, Path or Icon has none. */
export interface ElementStyle {
    bg?: string
    fg?: string
    /** Null when the border width is 0. */
    border?: { width: number; color: string } | null
    /** The largest corner radius. */
    radius?: number
}

/** What a Text reads as on screen: composited in paint order, every opacity
 *  on the way down included (src/core/scripting/bindings/TextGround.h). */
export interface TextColors {
    /** Nothing of it reaches the screen: zero opacity above it, or clipped away. */
    invisible: boolean
    /** Inside an inactive control (a disabled Pressable): WCAG exempts it. */
    inactive: boolean
    /** The element's own size and weight (segment overrides aside): WCAG's large-text test. */
    fontSize: number
    fontWeight: number
    /** One per distinct colour and segment background; one for plain text. */
    runs: TextColorRun[]
}

export interface TextColorRun {
    /** The final text colour, 0-255. */
    ink: { r: number; g: number; b: number }
    /** The final ground under it, 0-255; null when `unknown`. */
    ground: { r: number; g: number; b: number } | null
    /** What the fill model cannot reduce to one colour: "gradient", "image",
     *  "terminal", "blur", "backdrop blur", "mask", "blend mode", "rotation",
     *  or "window" (nothing opaque beneath it). */
    unknown: string | null
}

export interface FrameSnapshot {
    id: number
    timestamp: number
    tree: ElementSnapshot
    timing: { layoutUs: number; renderUs: number; fps: number }
    renderStats: RenderStats
    elementCount: number
    visibleCount: number
    testIdIndex: Record<string, ElementSnapshot>
}

export interface ElementDiffEntry {
    testId: string | null
    type: string
    rect: { x: number; y: number; w: number; h: number }
}

export interface PropertyChange {
    testId: string | null
    type: string
    property: string
    from: unknown
    to: unknown
}

export interface LayoutShift {
    testId: string | null
    type: string
    dx: number
    dy: number
    dw: number
    dh: number
}

export interface FrameDiff {
    fromId: number
    toId: number
    added: ElementDiffEntry[]
    removed: ElementDiffEntry[]
    changed: PropertyChange[]
    layoutShifts: LayoutShift[]
    renderStatsDelta: Partial<RenderStats>
    summary: string
}

export interface Recording {
    frames: FrameSnapshot[]
    startTime: number
    endTime: number
    duration: number
}

export type FormatLevel = "minimal" | "standard" | "full"

export interface CaptureOptions {
    depth?: number
    testIdOnly?: boolean
}
