// toBePainted and the occlusion check (#922 H7): visible by geometry is not
// painted. An empty box, or one under a click-through overlay, passes
// toBeVisible; toBePainted reads the pixels.

import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    expectElement,
    getRect,
} from "./framework"

function Harness() {
    const box = { width: 80, height: 40, backgroundColor: "#d04040" }
    return (
        <View testID="pp-root" style={{ flex: 1, padding: 20, gap: 12, backgroundColor: "#202020" }}>
            <View testID="pp-filled" style={box} />
            <View testID="pp-empty" style={{ width: 80, height: 40 }} />
            <View style={{ width: 80, height: 40 }}>
                <View testID="pp-under-overlay" style={box} />
                <View testID="pp-overlay" style={{ position: "absolute", left: 0, top: 0, width: 80, height: 40, backgroundColor: "#4040d0", pointerEvents: "none" }} />
            </View>
            <View style={{ width: 80, height: 40 }}>
                <View testID="pp-under-unnamed" style={box} />
                <View style={{ position: "absolute", left: 0, top: 0, width: 80, height: 40, backgroundColor: "#40d040" }} />
            </View>
        </View>
    )
}

describe("paint proof", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("a filled box is painted", () => {
        expectElement("pp-filled").toBeVisible()
        expectElement("pp-filled").toBePainted()
    })

    test("an empty box is visible by geometry but paints nothing", () => {
        expectElement("pp-empty").toBeVisible()
        expectElement("pp-empty").not.toBePainted()
        expect(() => expectElement("pp-empty").toBePainted()).toThrow("0/9 points change without it")
    })

    test("a box under a click-through overlay is not painted, and the message names the overlay", () => {
        expectElement("pp-under-overlay").toBeVisible()
        expect(() => expectElement("pp-under-overlay").toBePainted()).toThrow("pp-under-overlay, pp-overlay")
    })

    test("an unnamed cover occludes", () => {
        expect(() => expectElement("pp-under-unnamed").toBeVisible()).toThrow("occluded by")
        expectElement("pp-under-unnamed").not.toBePainted()
    })

    test("paintedElementsAt lists what is drawn at a point, back to front", () => {
        const r = getRect("pp-under-overlay")
        const list = magerie.paintedElementsAt(r.x + r.width / 2, r.y + r.height / 2)
        expect(list.slice(-2)).toEqual(["pp-under-overlay", "pp-overlay"])
    })
})
