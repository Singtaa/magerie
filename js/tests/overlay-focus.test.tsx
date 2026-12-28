// useOverlayFocus hook
// Verifies a transient overlay self-focuses when it opens and restores focus
// to the previously focused element when it closes. Pairs with
// focus-cleanup.test.tsx (native pointer clearing) and confirm-dialog.test.tsx
// (integration via a real overlay).

import React, { useState } from "react"
import { describe, test, expect } from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { useOverlayFocus } from "../src/components"
import { mountTestHarness, advanceFrames, click, pressKey, elementExists } from "./framework"

declare const magerie: {
    setFocusByTestId: (testId: string) => boolean
    getFocusedTestId: () => string | undefined
}

function Overlay({ onClose }: { onClose: () => void }) {
    useOverlayFocus("hook-overlay")
    return (
        <View
            testID="hook-overlay"
            focusable={true}
            onKeyDown={(e: { key: string }) => { if (e.key === "Escape") onClose() }}
            style={{ width: 40, height: 40 }}
        />
    )
}

function Harness() {
    const [open, setOpen] = useState(false)
    return (
        <View testID="hook-root" style={{ flex: 1, padding: 20 }}>
            <View testID="hook-anchor" focusable={true} style={{ width: 20, height: 20 }} />
            <Pressable testID="hook-open" onPress={() => setOpen(true)}>
                <Text>Open</Text>
            </Pressable>
            {open && <Overlay onClose={() => setOpen(false)} />}
        </View>
    )
}

describe("useOverlayFocus", () => {
    test("self-focuses on open and restores prior focus on close", () => {
        mountTestHarness(<Harness />)
        advanceFrames(2)

        // Board-like anchor holds focus before the overlay opens.
        magerie.setFocusByTestId("hook-anchor")
        expect(magerie.getFocusedTestId()).toBe("hook-anchor")

        // Open: the hook self-focuses the overlay (debounced ~16ms).
        click("hook-open")
        advanceFrames(3)
        expect(elementExists("hook-overlay")).toBe(true)
        expect(magerie.getFocusedTestId()).toBe("hook-overlay")

        // Close via the overlay's own Escape handler (fires only while it holds
        // focus). The hook must hand focus back to the anchor — not leave it
        // null, which would leave board shortcuts dead until the next click.
        pressKey("Escape", "Escape")
        advanceFrames(3)
        expect(elementExists("hook-overlay")).toBe(false)
        expect(magerie.getFocusedTestId()).toBe("hook-anchor")
    })
})
