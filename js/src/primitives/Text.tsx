// Text component - wrapper around magerie-label with style prop support

import React, { useCallback } from 'react'
import type { TextStyle, StyleProp, ColorValue, LayoutEvent } from '../styles'
import type { TextElement } from '../magerie'
import { resolveColor } from '../styles'
import { resolveFontWeight, resolveFontStyle } from '../reconciler'
import { commandKeyHeld } from "../utils"
import type { TextSegment } from "./types"

export interface TextProps {
    style?: StyleProp<TextStyle>
    children?: React.ReactNode

    // Styled text segments (per-range color and font overrides)
    // When provided, children are ignored and segments define the text content
    segments?: TextSegment[]

    // Maximum number of lines before truncation (ellipsis)
    numberOfLines?: number

    // Enable text selection (click-drag to select, Cmd+C to copy)
    selectable?: boolean

    // TestID for element lookup (used in automated testing)
    testID?: string

    // Fired on mount and whenever this element's layout rect changes.
    // Useful when an overlay (e.g. a hit-target Pressable) needs to be
    // sized from getSegmentRects(idx) once Yoga has run.
    onLayout?: (event: LayoutEvent) => void

    /** The native label, for a writer that sets its text directly during a
     *  gesture (js/src/live/, #1321). A plain prop: Text is no forwardRef. */
    nativeRef?: React.Ref<TextElement>
}

interface Segment {
    text: string
    r: number
    g: number
    b: number
    a: number
    fontWeight?: number
    fontSize?: number
    fontStyle?: number
    bgR?: number
    bgG?: number
    bgB?: number
    bgA?: number
    bgRadius?: number
    bgPaddingX?: number
    bgPaddingY?: number
    // Native enum value (magerie.BackgroundEdge.Extent / .CapAlphabetic).
    bgEdge?: number
}

/** Resolve a segment's background-related style (`backgroundColor` and the
 *  geometry triplet `backgroundRadius` / `backgroundPaddingX` / `backgroundPaddingY`)
 *  into the native bg* numerics. Mutates `seg` in place. The explicit bg*
 *  numbers, if also supplied on the segment, take precedence (escape hatch). */
function resolveSegmentBackground(seg: Segment, opts: {
    color?: ColorValue
    radius?: number
    paddingX?: number
    paddingY?: number
    edge?: "extent" | "cap-alphabetic"
}) {
    const hasExplicitBg = seg.bgR !== undefined || seg.bgG !== undefined || seg.bgB !== undefined || seg.bgA !== undefined
    if (opts.color !== undefined && !hasExplicitBg) {
        const resolved = resolveColor(opts.color)
        if (resolved) {
            seg.bgR = resolved.r
            seg.bgG = resolved.g
            seg.bgB = resolved.b
            seg.bgA = resolved.a
        }
    }
    if (opts.radius !== undefined && seg.bgRadius === undefined) seg.bgRadius = opts.radius
    if (opts.paddingX !== undefined && seg.bgPaddingX === undefined) seg.bgPaddingX = opts.paddingX
    if (opts.paddingY !== undefined && seg.bgPaddingY === undefined) seg.bgPaddingY = opts.paddingY
    if (opts.edge !== undefined && seg.bgEdge === undefined) {
        seg.bgEdge = opts.edge === "cap-alphabetic"
            ? magerie.BackgroundEdge.CapAlphabetic
            : magerie.BackgroundEdge.Extent
    }
}

/** Flatten a StyleProp<TextStyle> (possibly a nested array) into one object,
 *  later entries winning. The reconciler merges arrays for the native element,
 *  but every JS-side read of a style field (backgroundColor, color, the bg
 *  geometry triplet) must flatten first: `.backgroundColor` off an array is
 *  silently undefined, and BodyText's style is always [base, style] (#486). */
function flattenTextStyle(style: TextProps["style"]): TextStyle | undefined {
    if (!style || typeof style !== "object") return undefined
    if (!Array.isArray(style)) return style as TextStyle
    let acc: TextStyle | undefined
    for (const entry of style) {
        const flat = flattenTextStyle(entry as TextProps["style"])
        if (flat) acc = acc ? { ...acc, ...flat } : { ...flat }
    }
    return acc
}

/** Flatten children of a Text into a plain string */
function childrenToString(children: React.ReactNode): string {
    const parts: string[] = []
    React.Children.forEach(children, child => {
        if (child === null || child === undefined || typeof child === "boolean") return
        if (typeof child === "string" || typeof child === "number") {
            parts.push(String(child))
        } else if (React.isValidElement(child) && child.type === Text) {
            // Nested Text — flatten its children recursively
            parts.push(childrenToString((child.props as TextProps).children))
        }
    })
    return parts.join("")
}

/** Extract styled segments from children. Returns null if no nested Text found. */
function extractSegments(children: React.ReactNode, parentColor?: { r: number; g: number; b: number; a: number }): Segment[] | null {
    const segments: Segment[] = []
    let hasNestedText = false
    const defaultColor = parentColor || { r: 1, g: 1, b: 1, a: 1 }

    React.Children.forEach(children, child => {
        if (child === null || child === undefined || typeof child === "boolean") return
        if (typeof child === "string" || typeof child === "number") {
            segments.push({ text: String(child), ...defaultColor })
        } else if (React.isValidElement(child) && child.type === Text) {
            hasNestedText = true
            const childProps = child.props as TextProps
            const childStyle = flattenTextStyle(childProps.style)
            let color = defaultColor
            if (childStyle?.color) {
                const resolved = resolveColor(childStyle.color)
                if (resolved) {
                    color = { r: resolved.r, g: resolved.g, b: resolved.b, a: resolved.a }
                }
            }
            // Flatten child's children into text
            const text = childrenToString(childProps.children)
            if (text) {
                const seg: Segment = { text, ...color }
                // Per-segment font overrides
                if (childStyle?.fontWeight !== undefined) {
                    seg.fontWeight = resolveFontWeight(childStyle.fontWeight)
                }
                if (childStyle?.fontSize !== undefined) {
                    seg.fontSize = childStyle.fontSize
                }
                if (childStyle?.fontStyle !== undefined) {
                    seg.fontStyle = resolveFontStyle(childStyle.fontStyle)
                }
                resolveSegmentBackground(seg, {
                    color: childStyle?.backgroundColor,
                    radius: childStyle?.backgroundRadius,
                    paddingX: childStyle?.backgroundPaddingX,
                    paddingY: childStyle?.backgroundPaddingY,
                    edge: childStyle?.backgroundEdge,
                })
                segments.push(seg)
            }
        }
    })

    return hasNestedText ? segments : null
}

/**
 * Text component - displays text content.
 * Similar to React Native's Text component.
 *
 * Supports nested Text children for per-range styling:
 * ```tsx
 * <Text selectable>
 *     <Text style={{ color: "#ffd43b" }}>{"Yellow text\n"}</Text>
 *     <Text style={{ color: "#4a9eff" }}>{"Blue text\n"}</Text>
 * </Text>
 * ```
 *
 * When `selectable` is true, supports click-drag text selection and Cmd+C to copy.
 */
export function Text({ style, children, segments: segmentsProp, testID, selectable, numberOfLines, onLayout, nativeRef }: TextProps) {
    // Resolve outer style once — used both to detect a top-level backgroundColor
    // (which becomes a single-segment bg) and to pass through to the label.
    // Arrays are flattened so BodyText / merged styles keep their bg (#486).
    const flatStyle = flattenTextStyle(style)
    const outerBg = flatStyle?.backgroundColor

    // Use explicit segments prop if provided, otherwise check for nested Text children.
    // If the outer Text has a backgroundColor and no segments are otherwise present,
    // synthesize a single segment so the bg paints behind the entire run.
    let segments: Segment[] | TextSegment[] | null = segmentsProp || extractSegments(children)

    // Concatenate text either from segments (if any) or from raw children.
    const text = segments
        ? segments.map(s => s.text).join("")
        : React.Children.toArray(children)
            .map(child => (child !== null && child !== undefined ? String(child) : ''))
            .join('')

    // Resolve segment-level `backgroundColor` (ColorValue) and the bg
    // geometry triplet (radius, paddingX/Y) into the native numerics
    // expected by the TextSegment binding. Done here, not in the reconciler,
    // so the JS user-facing API stays string-friendly.
    if (segments && segments.length > 0) {
        segments = segments.map(s => {
            const seg: Segment = { ...s }
            const ts = s as TextSegment
            resolveSegmentBackground(seg, {
                color: ts.backgroundColor,
                radius: ts.backgroundRadius,
                paddingX: ts.backgroundPaddingX,
                paddingY: ts.backgroundPaddingY,
                edge: ts.backgroundEdge,
            })
            return seg
        })
    } else if (outerBg !== undefined && text) {
        const seg: Segment = { text, r: 1, g: 1, b: 1, a: 1 }
        if (flatStyle?.color) {
            const resolved = resolveColor(flatStyle.color)
            if (resolved) { seg.r = resolved.r; seg.g = resolved.g; seg.b = resolved.b; seg.a = resolved.a }
        }
        resolveSegmentBackground(seg, {
            color: outerBg,
            radius: flatStyle?.backgroundRadius,
            paddingX: flatStyle?.backgroundPaddingX,
            paddingY: flatStyle?.backgroundPaddingY,
            edge: flatStyle?.backgroundEdge,
        })
        segments = [seg]
    }

    // Pointer handlers for text selection (only when selectable)
    const handlePointerDown = useCallback((event: { x: number; y: number; target?: { setPointerCapture?: () => void } }) => {
        if (!selectable || !testID) return
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextElement | undefined } }
        const element = g.magerie?.findElementByTestId?.(testID) as TextElement | undefined
        if (element) {
            event.target?.setPointerCapture?.()
            element.handleSelectClick(event.x, event.y)
            element.handleSelectDragStart(event.x, event.y)
        }
    }, [selectable, testID])

    const handlePointerMove = useCallback((event: { x: number; y: number }) => {
        if (!selectable || !testID) return
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextElement | undefined } }
        const element = g.magerie?.findElementByTestId?.(testID) as TextElement | undefined
        if (element) {
            element.handleSelectDragMove(event.x, event.y)
        }
    }, [selectable, testID])

    const handlePointerUp = useCallback(() => {
        if (!selectable || !testID) return
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextElement | undefined } }
        const element = g.magerie?.findElementByTestId?.(testID) as TextElement | undefined
        if (element) {
            element.handleSelectDragEnd()
        }
    }, [selectable, testID])

    const handleKeyDown = useCallback((event: { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault: () => void }) => {
        if (!selectable || !testID) return
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextElement | undefined; copyToClipboard?: (text: string) => boolean } }
        const element = g.magerie?.findElementByTestId?.(testID) as TextElement | undefined
        if (!element) return

        // Platform command modifier: Cmd on macOS, Ctrl on Windows.
        const cmd = commandKeyHeld(event)
        if (event.key === "c" && cmd) {
            const selected = element.getSelectedText()
            if (selected) {
                g.magerie?.copyToClipboard?.(selected)
                event.preventDefault()
            }
        } else if (event.key === "a" && cmd) {
            element.selectAll()
            event.preventDefault()
        }
    }, [selectable, testID])

    if (selectable) {
        return (
            <magerie-label
                ref={nativeRef}
                style={style}
                text={text}
                segments={segments}
                testID={testID}
                numberOfLines={numberOfLines}
                selectable={true}
                focusable={true}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onKeyDown={handleKeyDown}
                onLayout={onLayout}
            />
        )
    }

    return <magerie-label ref={nativeRef} style={style} text={text} segments={segments} testID={testID} numberOfLines={numberOfLines} onLayout={onLayout} />
}

export default Text
