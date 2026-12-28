// A press whose down handler unmounts its own element (a one-shot tool such
// as the eyedropper) must not leave the app holding that element: the up
// walks the holder's parents, and the element is freed the next frame
// (a crash, AppInput.cpp pressHolders).

import React, { useState } from "react"
import { View } from "../src/components"
import { describe, test, expect, mountTestHarness, getRect, pointerSequence, flushAll } from "./framework"

function OneShot() {
    const [armed, setArmed] = useState(true)
    return (
        <View testID="one-shot-root" style={{ width: 200, height: 200 }}>
            {armed ? (
                <View testID="one-shot" style={{ width: 200, height: 200, backgroundColor: "#335" }}
                    onPointerDown={() => setArmed(false)} />
            ) : null}
        </View>
    )
}

describe("press held by an element its down unmounts", () => {
    test("the app lets go of the unmounted element before the up", () => {
        mountTestHarness(<OneShot />)
        const r = getRect("one-shot")
        const x = r.x + r.width / 2
        const y = r.y + r.height / 2
        pointerSequence([{ type: "down", x, y }])
        flushAll()
        expect(magerie._pressHolderForTests()).not.toBe("unmounted")
        pointerSequence([{ type: "up", x, y }])
        expect(magerie._pressHolderForTests()).toBe("none")
    })
})
