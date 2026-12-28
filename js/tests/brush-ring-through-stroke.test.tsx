// The brush ring stays up through a stroke (#911 follow-up).
//
// The bug on Windows: the brush ring showed on hover and disappeared as soon
// as a stroke started.
//
// BrushCursor swapped the ring for a crosshair while a stroke was live. On
// Windows that request never reached WM_SETCURSOR before #911, so the OS ring
// simply stayed through the stroke, as people knew it. #911 (ba90b33a3)
// made the override reach WM_SETCURSOR, so the ring turned into a crosshair on
// contact, and 3853c2686 hid even that under a pen ("none"), leaving nothing.
// The in-frame ring (pen, and above 128 px) has always stood down mid-stroke.
//
// The cursor through a stroke is now the cursor while hovering: the same ring,
// OS or in-frame, at every size, for a pen and for the mouse. These read both
// paths on frames between the press and the release and compare them with
// the hover just before.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, afterEach, mountTestHarness, advanceFrames, pointerSequence } from "./framework"
import { getRect, getText } from "./framework/utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import { clearCursorImageCache } from "../src/brush"

function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 400, height: 300 })], connections: [] }
}

function brush(size: number): BrushSettings {
    return { size, color: { r: 0.6, g: 0.2, b: 0.2 }, opacity: 1, spacing: 0.1, blendMode: "normal", dynamics: { size: { min: 1, max: 1, curve: 1 } } }
}

// Ring diameters 24 (an OS cursor for the mouse) and 200 (in the frame).
const SIZES = [12, 100]
// A pen: a sub-threshold tilt classifies the injected stroke as one.
const POINTERS: Array<[string, { pressure: number; tiltX: number } | undefined]> = [
    ["mouse", undefined],
    ["pen", { pressure: 1, tiltX: 0.0001 }],
]

/** What the user sees: the in-frame ring, and the OS cursor where the
 *  platform has a probe for it. */
function cursorShown(): string {
    const ring = magerie.findElementByTestId("brush-cursor") ? `in-frame ${Math.round(getRect("brush-cursor").width)}` : "no in-frame ring"
    const os = magerie._cursorStateForTests?.()
    const osText = os ? `OS ${os.cursor}${os.cursor === "custom" ? ` ${os.width}` : ""}` : "OS unprobed"
    return `${ring}, ${osText}`
}

describe("the brush ring stays up through a stroke (#911)", () => {
    afterEach(() => {
        magerie.clearCustomCursor()
        magerie.setCursorOverride("")
    })

    for (const size of SIZES) {
        for (const [kind, pen] of POINTERS) {
            test(`size ${size}, ${kind}: between the press and the release the cursor is the hover cursor`, () => {
                clearCursorImageCache()
                mountTestHarness(
                    <View style={{ flex: 1 }}>
                        <NodeGraph initialGraph={graph()} toolMode="brush" brushSettings={brush(size)} />
                    </View>
                )
                advanceFrames(2)
                const r = getRect("node-img1")
                const x = r.x + r.width / 2, y = r.y + r.height / 2
                pointerSequence([
                    { type: "move", x: x - 40, y, ...pen },
                    { type: "move", x: x - 30, y, ...pen },
                ])
                advanceFrames(2)
                const hover = cursorShown()
                // Liveness: hovering shows a ring, on one path or the other.
                expect(hover.includes("in-frame") || hover.includes("OS custom")).toBe(true)

                pointerSequence([{ type: "down", x: x - 30, y, ...pen }], { flush: "none" })
                const during: string[] = []
                for (let i = 1; i <= 4; i++) {
                    pointerSequence([{ type: "move", x: x - 30 + i * 15, y: y + i * 4, ...pen }])
                    advanceFrames(1)
                    // Liveness: the stroke is live on the frames read.
                    expect(getText("debug-brush-stroking")).toBe("true")
                    during.push(cursorShown())
                }
                pointerSequence([{ type: "up", x: x + 30, y: y + 16, ...pen }])
                advanceFrames(2)
                expect(during).toEqual([hover, hover, hover, hover])
            })
        }
    }
})
