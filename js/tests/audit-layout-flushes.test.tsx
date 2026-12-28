// auditLayout snapshotted the tree without laying it out, so an element
// committed after the last layout pass read 0x0 and reported "collapsed",
// although the next frame lays it out before it draws (#809). A wait in real
// time lets input and async callbacks commit in between: the filmstrip's trim
// handles, mounted by a hover, on Windows beside golden.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, auditLayout } from "./framework"
import { View, flushSync } from "magerie-react"

let showBox: (on: boolean) => void = () => {}

function LateBox() {
    const [on, setOn] = useState(false)
    showBox = setOn
    return (
        <View testID="audit-late-root" style={{ width: 200, height: 100, backgroundColor: "#202020" }}>
            {on && <View testID="audit-late-box" style={{ width: 40, height: 40, backgroundColor: "#808080" }} />}
        </View>
    )
}

describe("auditLayout lays out before it reads (#809)", () => {
    test("an element committed after the last layout pass is audited at its laid-out size", () => {
        mountTestHarness(<LateBox />)
        // React commits the box and no layout pass runs, as when a callback
        // commits during a real-time wait.
        flushSync(() => showBox(true))
        expect(magerie.findElementByTestId("audit-late-box") !== undefined).toBe(true)
        const collapsed = auditLayout("audit-late-root").filter(i => i.category === "collapsed")
        expect(JSON.stringify(collapsed)).toBe("[]")
    })
})
