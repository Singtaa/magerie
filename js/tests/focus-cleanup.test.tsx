// Focus cleanup on unmount
// Pins App::ClearElementReferences wiring: when a focused element is removed
// from the tree, the native focus pointer must not keep dispatching keyboard
// events to the detached element (stale dispatch / eventual use-after-free).
//
// Note: getFocusedTestId() can't probe this — UnregisterTestId blanks the
// element's testId before removal, so it reports `undefined` either way. The
// real symptom is that the dead element keeps receiving keydowns, so we assert
// against an onKeyDown side effect instead.

import React, { useState } from "react"
import { describe, test, expect, getText } from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { mountTestHarness, advanceFrames, click, pressKey, getElement, elementExists } from "./framework"

declare const magerie: {
    setFocusByTestId: (testId: string) => boolean
    getFocusedTestId: () => string | undefined
}

function ToggleHarness() {
    const [show, setShow] = useState(true)
    const [hits, setHits] = useState(0)

    return (
        <View testID="cleanup-root" style={{ flex: 1, padding: 20 }}>
            <Text testID="cleanup-hits">{String(hits)}</Text>
            <Pressable testID="cleanup-toggle" onPress={() => setShow(s => !s)}>
                <Text>Toggle</Text>
            </Pressable>

            {show && (
                <View
                    testID="cleanup-child"
                    focusable={true}
                    onKeyDown={() => setHits(n => n + 1)}
                    style={{ width: 20, height: 20 }}
                />
            )}
        </View>
    )
}

describe("Focus cleanup on unmount", () => {
    test("keydown stops dispatching to a focused element once it unmounts", () => {
        mountTestHarness(<ToggleHarness />)
        advanceFrames(2)

        magerie.setFocusByTestId("cleanup-child")
        expect(magerie.getFocusedTestId()).toBe("cleanup-child")

        // Sanity: while mounted + focused, the child receives keydowns.
        pressKey("x", "KeyX")
        advanceFrames(1)
        expect(getText("cleanup-hits")).toBe("1")

        // Unmount the focused child.
        click("cleanup-toggle")
        advanceFrames(2)
        expect(elementExists("cleanup-child")).toBe(false)

        // Without ClearElementReferences wired into the unmount path, the dead
        // element stays the focus target and this keydown still fires its
        // handler (and would be a use-after-free once freed). With it, focus is
        // cleared so the keydown goes nowhere and the counter stays at 1.
        pressKey("x", "KeyX")
        advanceFrames(1)
        expect(getText("cleanup-hits")).toBe("1")
    })
})
