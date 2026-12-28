// View component - wrapper around magerie-box with style prop support

import React from 'react'
import type { ViewStyle, StyleProp, PointerEvent, KeyboardEvent, ScrollEvent, MagnifyEvent, LayoutEvent, SharedTransform } from '../styles'
import type { BoxElement } from '../magerie'

export interface ViewProps {
    style?: StyleProp<ViewStyle>
    children?: React.ReactNode

    // Pointer events
    onPointerDown?: (event: PointerEvent) => void
    onPointerMove?: (event: PointerEvent) => void
    /** A move's capture phase: this element sees every move over it and its
     *  subtree, root first, before a descendant can stop it (#912). */
    onPointerMoveCapture?: (event: PointerEvent) => void
    /** A press's capture phase, the same way: this element can take a press
     *  (stopPropagation) before anything in its subtree sees it. */
    onPointerDownCapture?: (event: PointerEvent) => void
    onPointerUp?: (event: PointerEvent) => void
    onPointerEnter?: (event: PointerEvent) => void
    onPointerLeave?: (event: PointerEvent) => void
    /** Fired when the element loses pointer capture (OS focus loss, alt+tab, modal, etc.) */
    onLostPointerCapture?: (event: PointerEvent) => void

    // Keyboard events (requires focusable={true})
    onKeyDown?: (event: KeyboardEvent) => void
    onKeyUp?: (event: KeyboardEvent) => void

    // Scroll events. Return exactly `false` to decline: the event bubbles on,
    // and an unconsumed wheel zooms on Windows (see ScrollEvent docs).
    onScroll?: (event: ScrollEvent) => void | boolean

    // Magnify (pinch zoom) events - macOS trackpad pinch gesture
    onMagnify?: (event: MagnifyEvent) => void

    // Layout events (fired on mount and when layout changes)
    onLayout?: (event: LayoutEvent) => void

    /** The native element, for a writer that sets it directly during a
     *  gesture (js/src/live/, #1321). A plain prop: View is no forwardRef. */
    nativeRef?: React.Ref<BoxElement>

    // Focus management
    focusable?: boolean

    // Custom titlebar support - marks this view as a window drag region
    // When windowDraggable is true, clicking and dragging this view will move the window
    // Double-clicking will maximize/restore the window
    windowDraggable?: boolean

    // TestID for element lookup (used in automated testing)
    testID?: string

    // Native scroll support - when enabled, scroll events update internal offset
    // and the native layer applies transform to children (no JS re-render needed)
    scrollEnabled?: boolean
    contentSize?: { width: number; height: number }

    // SharedValue transform binding - bypasses React for transform updates
    // during continuous gestures (pan/zoom) for smooth 60fps performance
    // Values should be SharedValue IDs from useSharedValue().id
    sharedTransform?: SharedTransform

    /** Enable native viewport culling — children outside the visible area
     *  (determined by sharedTransform) are skipped during render.
     *  Value is the margin in world-space pixels (default 100). */
    viewportCull?: number

    /** Adopt the enclosing viewportCull container's cull bounds for THIS
     *  view's children. For zero-size pass-through grouping wrappers (e.g.
     *  node-graph slot wrappers carrying a zIndex) that would otherwise
     *  defeat per-child culling. */
    inheritViewportCull?: boolean

    /** Text in this subtree keeps its authored size whatever the OS text-size
     *  preference (#889). The board sets it on node-graph-world: board text
     *  follows the board's zoom, not the OS; app chrome follows the OS. */
    osTextScaleExempt?: boolean

    /** Keep a picture of this subtree and draw it while nothing under it
     *  changed (#1116): a frame that changes only other parts of the window
     *  (a clock, a menu) then costs one quad here, not the whole subtree.
     *  Engages only on an opaque, clipping (overflow hidden), square-cornered,
     *  untransformed View at whole device pixels; otherwise it draws as usual.
     *  The board's node-graph View sets it. */
    retainLayer?: boolean

    /**
     * @deprecated Use Pressable component instead of View with onPress.
     * View is for layout, Pressable is for interactive elements.
     */
    onPress?: () => void
}

/**
 * View component - the fundamental building block for UI layout.
 * Similar to React Native's View component.
 */
// Track if we've warned about onPress deprecation to avoid spam
let hasWarnedOnPress = false

export function View({
    style,
    children,
    onPointerDown,
    onPointerMove,
    onPointerMoveCapture,
    onPointerDownCapture,
    onPointerUp,
    onPointerEnter,
    onPointerLeave,
    onLostPointerCapture,
    onKeyDown,
    onKeyUp,
    onScroll,
    onMagnify,
    onLayout,
    focusable,
    windowDraggable,
    testID,
    scrollEnabled,
    contentSize,
    sharedTransform,
    viewportCull,
    inheritViewportCull,
    osTextScaleExempt,
    retainLayer,
    nativeRef,
    onPress,
}: ViewProps) {
    // Warn about deprecated onPress usage
    if (onPress && !hasWarnedOnPress) {
        console.warn(
            "[Magerie] View.onPress is deprecated. Use Pressable component instead. " +
            "View is for layout, Pressable is for interactive elements."
        )
        hasWarnedOnPress = true
    }

    return (
        <magerie-box
            ref={nativeRef}
            style={style}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerMoveCapture={onPointerMoveCapture}
            onPointerDownCapture={onPointerDownCapture}
            onPointerUp={onPointerUp}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
            onLostPointerCapture={onLostPointerCapture}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onScroll={onScroll}
            onMagnify={onMagnify}
            onLayout={onLayout}
            focusable={focusable}
            windowDraggable={windowDraggable}
            testID={testID}
            scrollEnabled={scrollEnabled}
            contentSize={contentSize}
            sharedTransform={sharedTransform}
            viewportCull={viewportCull}
            inheritViewportCull={inheritViewportCull}
            osTextScaleExempt={osTextScaleExempt}
            retainLayer={retainLayer}
            onPress={onPress}
        >
            {children}
        </magerie-box>
    )
}

export default View
