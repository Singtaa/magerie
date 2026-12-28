// AutocompletePopup — floating completion menu positioned at the cursor.
//
// Renders as a fixed-position View at the given screen coordinates.
// Selection state is controlled by the parent (CodeEditor handles keys).
// Under the list, the highlighted item's documentation, when it has one (an
// SL built-in's one-line doc, a script-API helper's description).

import { memo, useEffect } from "react"
import { View, Text, ScrollView, Pressable, BodyText } from "../components"
import { useColors, useTypography, MONOSPACE_FONT_FAMILY } from "../theme"
import type { CompletionItem } from "./completions"

// Constants

const MAX_VISIBLE_ITEMS = 8
const ITEM_HEIGHT = 24
// Wide enough for script-API signature details ("magerie.generators.noise
// (type?, seed?, opts?)"). Rows clip anything longer at the right edge.
const POPUP_WIDTH = 420
const POPUP_PADDING = 4
/** Lines of documentation shown before it is cut with an ellipsis. */
const DOC_MAX_LINES = 3

// Native scroll element access

interface NativeScrollElement {
    setScrollOffset(x: number, y: number): void
    getScrollOffset(): { x: number; y: number }
}

function findScrollElement(testID: string): NativeScrollElement | undefined {
    const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => NativeScrollElement | undefined } }
    return g.magerie?.findElementByTestId?.(testID) as NativeScrollElement | undefined
}

// Kind badge

function kindLabel(kind: CompletionItem["kind"]): string {
    switch (kind) {
        case "function": return "f"
        case "type": return "T"
        case "keyword": return "K"
        case "variable": return "v"
        case "snippet": return "S"
        case "macro": return "M"
        default: return "?"
    }
}

function kindColor(kind: CompletionItem["kind"], colors: ReturnType<typeof useColors>): string {
    switch (kind) {
        case "function": return colors.accent
        case "type": return colors.success
        case "keyword": return colors.info
        case "variable": return colors.text
        case "snippet": return colors.warning
        case "macro": return colors.accentHover
        default: return colors.textSecondary
    }
}

// Props

export interface AutocompletePopupProps {
    items: CompletionItem[]
    /** Screen position of the cursor */
    anchorX: number
    anchorY: number
    anchorHeight: number
    /** Currently selected index (controlled by parent) */
    selectedIndex: number
    /** Called when user clicks a completion */
    onSelect: (item: CompletionItem) => void
}

// Component

const SCROLL_VIEW_TEST_ID = "autocomplete-scroll"

export const AutocompletePopup = memo(function AutocompletePopup({
    items,
    anchorX,
    anchorY,
    anchorHeight,
    selectedIndex,
    onSelect,
}: AutocompletePopupProps) {
    const colors = useColors()
    const typo = useTypography()

    // Scroll to keep selected item visible
    useEffect(() => {
        const el = findScrollElement(SCROLL_VIEW_TEST_ID)
        if (!el) return

        const itemTop = selectedIndex * ITEM_HEIGHT
        const itemBottom = itemTop + ITEM_HEIGHT
        const visibleHeight = Math.min(items.length, MAX_VISIBLE_ITEMS) * ITEM_HEIGHT
        const currentOffset = el.getScrollOffset?.()?.y ?? 0

        if (itemTop < currentOffset) {
            // Selected item is above the visible area
            el.setScrollOffset(0, itemTop)
        } else if (itemBottom > currentOffset + visibleHeight) {
            // Selected item is below the visible area
            el.setScrollOffset(0, itemBottom - visibleHeight)
        }
    }, [selectedIndex, items.length])

    if (items.length === 0) return null

    const listHeight = Math.min(items.length, MAX_VISIBLE_ITEMS) * ITEM_HEIGHT + POPUP_PADDING * 2
    const top = anchorY + anchorHeight + 2
    const doc = items[selectedIndex]?.documentation

    return (
        <View
            testID="autocomplete-popup"
            style={{
                position: "fixed",
                left: anchorX,
                top,
                width: POPUP_WIDTH,
                backgroundColor: colors.background,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.nodeBorder,
                boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
                overflow: "hidden",
            }}
        >
            <ScrollView
                testID={SCROLL_VIEW_TEST_ID}
                style={{ height: listHeight }}
                contentSize={{ width: POPUP_WIDTH, height: items.length * ITEM_HEIGHT }}
            >
                {items.map((item, i) => (
                    <Pressable
                        key={item.label + i}
                        testID={`autocomplete-item-${i}`}
                        onPointerDown={() => onSelect(item)}
                        style={() => ({
                            height: ITEM_HEIGHT,
                            paddingHorizontal: 8,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            // Both texts are non-shrinking (a shrunk Text
                            // wraps - vertical letter stacks); long details
                            // clip at the row's right edge instead.
                            overflow: "hidden",
                            backgroundColor: i === selectedIndex
                                ? (colors.accent + "33")
                                : "transparent",
                        })}
                    >
                        <Text style={{
                            fontSize: 11,
                            fontFamily: MONOSPACE_FONT_FAMILY,
                            color: kindColor(item.kind, colors),
                            width: 14,
                            flexShrink: 0,
                        }}>
                            {kindLabel(item.kind)}
                        </Text>

                        <Text
                            testID={`autocomplete-label-${i}`}
                            style={{
                                fontSize: 13,
                                fontFamily: MONOSPACE_FONT_FAMILY,
                                color: colors.text,
                                flexShrink: 0,
                            }}
                        >
                            {item.label}
                        </Text>

                        {/* Flexible spacer keeps the detail right-aligned
                            when it fits and collapses first when it doesn't. */}
                        <View style={{ flexGrow: 1, flexShrink: 1 }} />

                        {item.detail && (
                            <Text style={{
                                fontSize: 11,
                                // The selected row's tint needs the brighter step.
                                color: i === selectedIndex ? colors.textPrimary : colors.textSecondary,
                                flexShrink: 0,
                            }}>
                                {item.detail}
                            </Text>
                        )}
                    </Pressable>
                ))}
            </ScrollView>
            {doc ? <View style={{ height: 1, backgroundColor: colors.border }} /> : null}
            {doc ? (
                <View testID="autocomplete-doc" style={{ paddingHorizontal: 8, paddingVertical: 6 }}>
                    <BodyText
                        testID="autocomplete-doc-text"
                        numberOfLines={DOC_MAX_LINES}
                        style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, textOverflow: "ellipsis" }}
                    >
                        {doc}
                    </BodyText>
                </View>
            ) : null}
        </View>
    )
})

// Key intercept helper

/** Keys that the autocomplete popup consumes when visible */
const INTERCEPT_KEYS = new Set(["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"])

export function isAutocompleteKey(key: string): boolean {
    return INTERCEPT_KEYS.has(key)
}
