// The segmented text draw's cache key (#1337). The Mac bakes segment colors
// into a texture cached under a key of the text, the style and each segment's
// overrides; a field the build reads that the key misses draws the old
// texture: stale text on screen. Each case draws A, switches the same element
// to B, and compares that frame with B drawn under a key nothing else has used
// (a base color of its own: nested-Text segments carry their own colors, so
// the base color changes the key and not the pixels).
//
// A segment color is keyed at 8 bits (truncated). Two colors that truncate
// alike but bake differently (0.4985 and 0.5015 through the segments prop)
// did not draw stale in the probe for #1337, so no case claims it.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    readRegion,
    diffPixels,
} from "./framework"
import { View, Text, flushSync } from "../src/magerie-react"

let setSegments: ((s: React.ReactNode) => void) | null = null

function Probe({ initial, baseColor }: { initial: React.ReactNode; baseColor: string }) {
    const [segments, setS] = React.useState<React.ReactNode>(initial)
    setSegments = setS
    return (
        <View testID="tsk-root" style={{ flex: 1, backgroundColor: "#181818", padding: 16 }}>
            <View testID="tsk-area" style={{ width: 1200, height: 72, backgroundColor: "#181818" }}>
                {/* A set width: it is in the key too, so a width that follows
                    the text would hide a size the key misses. Underlined: a
                    plain single line is drawn glyph by glyph on the Mac and
                    never reaches the texture cache, so its key goes untested. */}
                <Text testID="tsk-text" style={{ width: 1190, color: baseColor, fontSize: 21, fontFamily: "monospace", textDecorationLine: "underline" }}>{segments}</Text>
            </View>
        </View>
    )
}

// Each call gets two base colors no other call uses, so its A and its fresh
// B never meet an earlier test's texture.
let nextBase = 1
function bases(): [string, string] {
    const hex = (n: number) => `#2${n.toString(16).padStart(5, "0")}`
    const a = hex(nextBase++), b = hex(nextBase++)
    return [a, b]
}

function expectSwitchedIsFresh(a: React.ReactNode, b: React.ReactNode) {
    const [baseA, baseFresh] = bases()
    mountTestHarness(<Probe initial={a} baseColor={baseA} />)
    advanceFrames(2)
    const aPixels = readRegion("tsk-area", { device: true })

    flushSync(() => setSegments!(b))
    advanceFrames(2)
    const switched = readRegion("tsk-area", { device: true })

    mountTestHarness(<Probe initial={b} baseColor={baseFresh} />)
    advanceFrames(2)
    const fresh = readRegion("tsk-area", { device: true })

    // Liveness: B draws differently from A, so a stale B would show.
    expect(diffPixels(aPixels, fresh).count).toBeGreaterThan(0)
    expect(diffPixels(switched, fresh).count).toBe(0)
}

describe("segmented text cache key (#1337)", () => {
    test("a segment boundary that moves over the same text draws fresh, never the old texture", () => {
        expectSwitchedIsFresh(
            [<Text key="a" style={{ fontWeight: 700 }}>Key</Text>, " probe text"],
            [<Text key="a" style={{ fontWeight: 700 }}>Key p</Text>, "robe text"],
        )
    })

    test("a segment font size a hundredth of a point away draws fresh", () => {
        // Small type on a long line: 0.09% of its 1000 or so points moves the
        // text after it by most of a point, seen at any display scale (#1537).
        // Monospace, as the Mac's own font takes the growth back in its
        // spacing. In whole hundredths both sizes are 1000.
        const long = "Key probe ".repeat(18)
        expectSwitchedIsFresh(
            [<Text key="a" style={{ fontSize: 10 }}>{long}</Text>, "text"],
            [<Text key="a" style={{ fontSize: 10.009 }}>{long}</Text>, "text"],
        )
    })
})
