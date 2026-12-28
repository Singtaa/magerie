// Hover after pointer capture ends (#677)
//
// `App::Update` refreshes the hover path only when `_hoverDirty || layoutRan`,
// and never while an element holds pointer capture - a drag does not care what
// it passes over, and the walk is O(viewport). The gap: nothing re-armed the
// flag when capture ENDED, so the path was left exactly as the press found it.
// The element under the press stayed hovered until the next MOVE event, or
// until an unrelated layout pass happened to refresh it first.
//
// In the app: drop a wire on a port and the port you dragged FROM stays lit
// until you move the mouse.
//
// In a recorded take, where nothing moves the pointer between beats, the
// second escape hatch is the one that fires, and it is real-time luck. Two
// takes of `node-graph` disagreed for 17 frames on the two port dots at the
// ends of a new wire: an 18.8s take held the stale hover until the next move
// at frame 645, a 98.5s take had an incidental layout pass clear it at 628.
// Same code, same shot, different machine speed.
//
// The harness is a View with `onPointerEnter` / `onPointerLeave`, which is
// what `Port.tsx` is. The trap that produces a test that cannot fail: a
// Pressable target re-renders on press, which supplies the very layout
// pass whose absence this bug needs.

import { useState } from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    flushAll,
    getRect,
    getText,
    mountTestHarness,
    pointerSequence,
} from "./framework"

/** Centre of an element in screen coords. Injection points are DERIVED, never
 *  written down: the harness root carries an offset, so hardcoded coordinates
 *  land on the background and every assertion reads "nothing is hovered",
 *  which is also what the bug looks like. */
function centreOf(testID: string): { x: number; y: number } {
    const r = getRect(testID)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Flush React, run one App::Update (which is where the hover walk lives),
 *  then flush whatever that walk's Enter/Leave handlers queued. */
function settle(): void {
    flushAll()
    magerie.forceRender()
    flushAll()
}

function CaptureHoverHarness() {
    const [aHover, setAHover] = useState(false)
    const [bHover, setBHover] = useState(false)

    return (
        <View testID="capture-root" style={{ flex: 1, backgroundColor: "#111" }}>
            <View
                testID="target-a"
                style={{
                    position: "absolute", left: 20, top: 20, width: 80, height: 80,
                    backgroundColor: aHover ? "#88cdff" : "#60a5fa",
                }}
                onPointerEnter={() => setAHover(true)}
                onPointerLeave={() => setAHover(false)}
                // What a port does: take capture on press so the whole drag is
                // routed here regardless of what it passes over.
                onPointerDown={() => { magerie.findElementByTestId("target-a")?.setPointerCapture?.() }}
            />
            <View
                testID="target-b"
                style={{
                    position: "absolute", left: 220, top: 20, width: 80, height: 80,
                    backgroundColor: bHover ? "#88cdff" : "#60a5fa",
                }}
                onPointerEnter={() => setBHover(true)}
                onPointerLeave={() => setBHover(false)}
            />
            <Text testID="hover-state">{`a=${aHover} b=${bHover}`}</Text>
        </View>
    )
}

describe("Hover after pointer capture (#677)", () => {
    beforeEach(() => {
        mountTestHarness(<CaptureHoverHarness />)
        settle()
    })

    // NOTE, measured not assumed: this first test passes with the fix AND
    // without it. `App::HandlePointerEvent` marks layout dirty on every Up as
    // a blanket, so `layoutRan` supplies a hover walk here anyway. It is a
    // regression guard for the end-to-end path, not the red-first pin. The
    // pin is the JS-release test below, which goes red without the fix
    // (a=true b=false), and the take proof on #677.
    test("releasing capture on pointer up re-evaluates hover", () => {
        const a = centreOf("target-a")
        const b = centreOf("target-b")

        pointerSequence([{ type: "move", x: a.x, y: a.y }], { flush: "none" })
        settle()
        // Liveness: this test is about a hover that CHANGES, so the start
        // state has to be the one we think it is.
        expect(getText("hover-state")).toBe("a=true b=false")

        pointerSequence([{ type: "down", x: a.x, y: a.y }], { flush: "none" })
        settle()
        // Capture is held, so crossing to B must NOT move hover. That is the
        // behaviour the stale path is a side effect of, and it stays.
        pointerSequence([{ type: "move", x: b.x, y: b.y }], { flush: "none" })
        settle()
        expect(getText("hover-state")).toBe("a=true b=false")

        // Release over B and move the pointer no further: everything from
        // here has to come from the release itself.
        pointerSequence([{ type: "up", x: b.x, y: b.y }], { flush: "none" })
        settle()

        expect(getText("hover-state")).toBe("a=false b=true")
    })

    test("releasing capture from JS re-evaluates hover too", () => {
        // The other way capture ends: an element hands it back itself, which
        // is what the pen overlay and the keyframe panel do.
        const a = centreOf("target-a")
        const b = centreOf("target-b")

        pointerSequence([{ type: "move", x: a.x, y: a.y }], { flush: "none" })
        settle()
        pointerSequence([{ type: "down", x: a.x, y: a.y }], { flush: "none" })
        settle()
        pointerSequence([{ type: "move", x: b.x, y: b.y }], { flush: "none" })
        settle()
        expect(getText("hover-state")).toBe("a=true b=false")

        magerie.findElementByTestId("target-a")?.releasePointerCapture?.()
        settle()

        expect(getText("hover-state")).toBe("a=false b=true")
    })

    test("a press that never leaves keeps its hover", () => {
        // The fix must not cost a plain click: press and release on A without
        // moving, and A is still hovered afterwards because the cursor is
        // still on it. Guards against re-arming hover into a wrong state.
        const a = centreOf("target-a")

        pointerSequence([{ type: "move", x: a.x, y: a.y }], { flush: "none" })
        settle()
        pointerSequence([{ type: "down", x: a.x, y: a.y }], { flush: "none" })
        settle()
        pointerSequence([{ type: "up", x: a.x, y: a.y }], { flush: "none" })
        settle()

        expect(getText("hover-state")).toBe("a=true b=false")
    })
})
