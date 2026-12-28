// Run button on the JavaScript node pill: hover/press visual feedback.
// The button is the node's primary affordance (manual execution model), so
// it must read as clickable: distinct background on hover and on press.

import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    advanceFrames,
    getElement,
    mountTestHarness,
    pointerSequence,
} from "./framework"
import { RunButton } from "../src/node-graph"

const BTN = "node-run-button-t1"

describe("RunButton - hover/press feedback", () => {
    test("background changes on hover and again on press", () => {
        // Offset the button from the origin so the parked pointer (0,0)
        // does not sit on it while the baseline style is read.
        mountTestHarness(
            <View style={{ paddingTop: 200, paddingLeft: 200 }}>
                <RunButton nodeId="t1" onRun={() => {}} />
            </View>,
        )

        // Baseline: pointer parked away from the button.
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)
        const base = getElement(BTN)!.getStyle("backgroundColor")

        magerie.injectHoverOnElement(BTN)
        magerie.flushLayout()
        advanceFrames(1)
        const hovered = getElement(BTN)!.getStyle("backgroundColor")
        expect(hovered === base).toBe(false)

        const rect = getElement(BTN)!.getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }], { flush: "layout" })
        advanceFrames(1)
        const pressed = getElement(BTN)!.getStyle("backgroundColor")
        expect(pressed === base).toBe(false)
        expect(pressed === hovered).toBe(false)
        pointerSequence([{ type: "up", x: cx, y: cy }], { flush: "none" })
    })
})
