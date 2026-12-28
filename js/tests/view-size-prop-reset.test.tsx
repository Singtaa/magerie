// View size-prop reset on removal: a dropped width, height, maxWidth or
// maxHeight falls back to its default, auto or no limit, as the text props
// do (text-style-prop-reset.test.tsx). view.ts set them to 0, so a View that
// once had a height and then lost it stayed 0 px tall: the Frame's Contents
// panel (AnchoredPanel's viewport) collapsed for good after one capped layout.

import React from "react"
import { View } from "magerie-react"
import type { ViewStyle } from "../src/styles"
import { describe, test, expect, mountTestHarness, flushAll, getRect } from "./framework"

let setBoxStyle: (s: ViewStyle) => void = () => {}

/** A box round an 80 x 30 child, its own style set from the test. */
function Harness() {
    const [style, set] = React.useState<ViewStyle>({})
    setBoxStyle = set
    return (
        <View testID="root" style={{ alignItems: "flex-start" }}>
            <View testID="box" style={style}>
                <View style={{ width: 80, height: 30 }} />
            </View>
        </View>
    )
}

function mount() {
    mountTestHarness(<Harness />)
    flushAll()
}
function restyle(s: ViewStyle) {
    setBoxStyle(s)
    flushAll()
    magerie.flushLayout()
}
const size = () => { const r = getRect("box"); return [r.width, r.height] }

describe("View size-prop reset on removal", () => {
    test("height set, then removed: as tall as its content again", () => {
        mount()
        restyle({ height: 50 })
        expect(size()).toEqual([80, 50])
        restyle({})
        expect(size()).toEqual([80, 30])
    })

    test("width set, then removed: as wide as its content again", () => {
        mount()
        restyle({ width: 120 })
        expect(size()).toEqual([120, 30])
        restyle({})
        expect(size()).toEqual([80, 30])
    })

    test("maxHeight and maxWidth set, then removed: no limit again", () => {
        mount()
        restyle({ maxHeight: 10, maxWidth: 40, overflow: "hidden" })
        expect(size()).toEqual([40, 10])
        restyle({})
        expect(size()).toEqual([80, 30])
    })

    test("held out: never set, the content's size", () => {
        mount()
        expect(size()).toEqual([80, 30])
    })

    test("held out: a height of 0 set on purpose stays 0", () => {
        mount()
        restyle({ height: 0, overflow: "hidden" })
        expect(size()).toEqual([80, 0])
    })
})
