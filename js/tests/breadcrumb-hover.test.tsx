// Breadcrumb hover underline bug reproduction
// Tests the interaction between Pressable hover state and Text textDecorationLine
// toggling. See the bug: breadcrumbs sometimes leave underline stuck on after
// cursor moves away, and text appears to shift 1px down on hover.

import { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    getRect,
    mountTestHarness,
    getText,
    pointerSequence,
} from "./framework"

function BreadcrumbHarness() {
    const [hoverStates, setHoverStates] = useState<Record<string, boolean>>({})
    const labels = ["Root", "Inner", "Leaf"]
    // Mirror TitleBar: wrap breadcrumbs in a centerOverlay that itself has pointerEvents:"none"
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            <View style={{
                position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
                alignItems: "center", justifyContent: "center",
                pointerEvents: "none",
            }}>
                {/* centerPill re-enables pointerEvents for its subtree */}
                <View style={{
                    flexDirection: "row",
                    alignItems: "center",
                    height: 38,
                    paddingHorizontal: 14,
                    paddingVertical: 2,
                    pointerEvents: "auto",
                }}>
                    {labels.map((label, i) => (
                        <View key={label} style={{ flexDirection: "row", alignItems: "center" }}>
                            {i > 0 && (
                                <Text style={{ fontSize: 15, color: "#ffffff", opacity: 0.4, marginHorizontal: 6 }}>
                                    {"\u203a"}
                                </Text>
                            )}
                            <Pressable
                                testID={`crumb-${label}`}
                                style={{ paddingHorizontal: 4, paddingVertical: 8 }}
                            >
                                {({ hovered }) => {
                                    if (hoverStates[label] !== hovered) {
                                        setHoverStates(s => ({ ...s, [label]: hovered }))
                                    }
                                    return (
                                        <Text testID={`crumb-text-${label}`} style={{
                                            fontSize: 15,
                                            color: "#ffffff",
                                            textDecorationLine: hovered ? "underline" : "none",
                                        }}>
                                            {label}
                                        </Text>
                                    )
                                }}
                            </Pressable>
                        </View>
                    ))}
                </View>
            </View>
            {/* Flag outputs (off-screen so they don't intercept hits) */}
            <View style={{ position: "absolute", left: -9999 }}>
                {labels.map(label => (
                    <Text key={label} testID={`flag-${label}`} style={{ color: "#ffffff", fontSize: 12 }}>
                        {hoverStates[label] ? "true" : "false"}
                    </Text>
                ))}
            </View>
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<BreadcrumbHarness />)
    advanceFrames(2)
}

describe("Breadcrumb hover underline", () => {
    beforeEach(ensureMounted)

    function reset() {
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)
    }

    test("text Y position does not change when decoration toggles", () => {
        reset()
        const rectBefore = getRect("crumb-text-Root")

        magerie.injectHoverOnElement("crumb-Root")
        magerie.flushLayout()
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("true")

        const rectHover = getRect("crumb-text-Root")
        expect(rectHover.y).toBe(rectBefore.y)
        expect(rectHover.height).toBe(rectBefore.height)

        reset()
        expect(getText("flag-Root")).toBe("false")

        const rectAfter = getRect("crumb-text-Root")
        expect(rectAfter.y).toBe(rectBefore.y)
        expect(rectAfter.height).toBe(rectBefore.height)
    })

    test("native textDecoration matches React hover state after transitions", () => {
        reset()
        const text = getElement("crumb-text-Root") as unknown as { getTextDecoration(): number }
        expect(text.getTextDecoration()).toBe(0)

        magerie.injectHoverOnElement("crumb-Root")
        magerie.flushLayout()
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("true")
        expect(text.getTextDecoration()).toBe(1)

        reset()
        expect(getText("flag-Root")).toBe("false")
        expect(text.getTextDecoration()).toBe(0)
    })

    test("hover clears when cursor moves far away", () => {
        reset()
        magerie.injectHoverOnElement("crumb-Root")
        magerie.flushLayout()
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("true")

        reset()
        expect(getText("flag-Root")).toBe("false")
    })

    test("hover clears when cursor moves just past the right edge of the crumb", () => {
        reset()
        const rect = getRect("crumb-Root")

        pointerSequence([{ type: "move", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("true")

        pointerSequence([{ type: "move", x: rect.x + rect.width + 2, y: rect.y + rect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("false")
    })

    test("moving between adjacent crumbs — each leaves cleanly", () => {
        reset()
        const rootRect = getRect("crumb-Root")
        const innerRect = getRect("crumb-Inner")
        const leafRect = getRect("crumb-Leaf")

        // Hover Root
        pointerSequence([{ type: "move", x: rootRect.x + rootRect.width / 2, y: rootRect.y + rootRect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("true")
        expect(getText("flag-Inner")).toBe("false")
        expect(getText("flag-Leaf")).toBe("false")

        // Move to Inner (skipping the separator ›)
        pointerSequence([{ type: "move", x: innerRect.x + innerRect.width / 2, y: innerRect.y + innerRect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("false")
        expect(getText("flag-Inner")).toBe("true")
        expect(getText("flag-Leaf")).toBe("false")

        pointerSequence([{ type: "move", x: leafRect.x + leafRect.width / 2, y: leafRect.y + leafRect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("false")
        expect(getText("flag-Inner")).toBe("false")
        expect(getText("flag-Leaf")).toBe("true")

        // Move away entirely
        reset()
        expect(getText("flag-Root")).toBe("false")
        expect(getText("flag-Inner")).toBe("false")
        expect(getText("flag-Leaf")).toBe("false")
    })

    test("rapid hover/unhover does not desync React state from native decoration", () => {
        reset()
        const rect = getRect("crumb-Root")
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        // Rapid in/out 20x
        for (let i = 0; i < 20; i++) {
            pointerSequence([{ type: "move", x: cx, y: cy }], { flush: "layout" })
            advanceFrames(1)
            expect(getText("flag-Root")).toBe("true")

            pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
            advanceFrames(1)
            expect(getText("flag-Root")).toBe("false")
        }
    })

    test("array-style + null hover pattern clears decoration on leave (Main Board bug)", () => {
        // Reproduces the exact pattern used by TitleBar's onDocumentNamePress
        // branch: `style={[base, hovered ? { textDecorationLine: "underline" } : null]}`.
        // Previously, when hovered flipped back to false the reconciler saw
        // textDecorationLine transition from "underline" → undefined and skipped
        // the native setTextDecoration(0) call, leaving "Main Board" underlined
        // forever after the first hover.
        function MainBoardLikeHarness() {
            return (
                <View testID="mb-root" style={{ flex: 1, backgroundColor: "#18181b", padding: 20 }}>
                    <Pressable testID="mb-pressable" style={{ padding: 8 }}>
                        {({ hovered }) => (
                            <Text testID="mb-text" style={[
                                { fontSize: 15, color: "#ffffff", fontWeight: 600 as const },
                                hovered ? { textDecorationLine: "underline" as const } : null,
                            ]}>
                                Main Board
                            </Text>
                        )}
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(<MainBoardLikeHarness />)
        advanceFrames(2)

        const text = getElement("mb-text") as unknown as { getTextDecoration(): number }
        expect(text.getTextDecoration()).toBe(0)

        magerie.injectHoverOnElement("mb-pressable")
        magerie.flushLayout()
        advanceFrames(1)
        expect(text.getTextDecoration()).toBe(1)

        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)
        expect(text.getTextDecoration()).toBe(0)

        // And re-hover should still work.
        magerie.injectHoverOnElement("mb-pressable")
        magerie.flushLayout()
        advanceFrames(1)
        expect(text.getTextDecoration()).toBe(1)

        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)
        expect(text.getTextDecoration()).toBe(0)
    })

    test("hover over the ‹separator chevron› between crumbs leaves both adjacent crumbs unhighlighted", () => {
        reset()
        const rootRect = getRect("crumb-Root")
        const innerRect = getRect("crumb-Inner")

        // Hover Root to set the initial state
        pointerSequence([{ type: "move", x: rootRect.x + rootRect.width / 2, y: rootRect.y + rootRect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(getText("flag-Root")).toBe("true")

        // Move pointer into the gap between Root and Inner (over the ‹ chevron)
        const gapX = (rootRect.x + rootRect.width + innerRect.x) / 2
        pointerSequence([{ type: "move", x: gapX, y: rootRect.y + rootRect.height / 2 }], { flush: "layout" })
        advanceFrames(1)

        // Neither should be hovered now
        expect(getText("flag-Root")).toBe("false")
        expect(getText("flag-Inner")).toBe("false")
    })
})
