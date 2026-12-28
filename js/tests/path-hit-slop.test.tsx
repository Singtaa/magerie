// A path's hit slop must reach past its ancestors' bounds (#812). Two ways it
// did not: a straight horizontal or vertical path has zero-area bounds, and
// GetContentAABB gave such a path no box at all, slop or not; and the slop
// setter did not mark the layout rects stale, so a slop changed on a path that
// nothing else moved left the ancestors' subtree AABB at the old reach. Either
// way a press inside the slop but past the parent's edge was pruned before the
// path's own hit test ran. The presses here are also past the slop around the
// path's 0x0 layout origin, so they fail as well if the slop ever grows the
// path's own (cull) box instead of its geometry.

import React, { useState } from "react"
import { View } from "magerie-react"
import { Path } from "../src/components"
import { describe, test, expect, mountTestHarness, getRect, flushAll } from "./framework"

let setPathSlop: (slop: number) => void = () => {}

function SlopPath({ d, initialSlop }: { d: string; initialSlop: number }) {
    const [slop, setSlop] = useState(initialSlop)
    setPathSlop = setSlop
    return (
        <View testID="slop-path-parent" style={{ position: "absolute", left: 200, top: 300, width: 40, height: 40 }}>
            <Path
                testID="slop-path"
                d={d}
                style={{ position: "absolute", left: 0, top: 0, stroke: "#ffffff", strokeWidth: 2, hitSlop: slop }}
                onPointerDown={() => {}}
            />
        </View>
    )
}

describe("a path's hit slop reaches past its parent's edge (#812)", () => {
    test("a straight line's slop counts, though its bounds have no height", () => {
        mountTestHarness(<SlopPath d="M 0 20 L 40 20" initialSlop={34} />)
        const parent = getRect("slop-path-parent")
        const x = parent.x + parent.width / 2
        // On the line: the path takes presses at all.
        expect(magerie.hitTestAt(x, parent.y + 20)).toBe("slop-path")
        // 30 below the line, 10 below the parent's bottom edge.
        expect(magerie.hitTestAt(x, parent.y + parent.height + 10)).toBe("slop-path")
    })

    test("a slop set after mount reaches past the edge with no layout change", () => {
        // A shallow V, so its bounds have area: only the stale mark is at stake.
        mountTestHarness(<SlopPath d="M 0 20 L 20 22 L 40 20" initialSlop={0} />)
        const parent = getRect("slop-path-parent")
        const x = parent.x + parent.width / 2
        expect(magerie.hitTestAt(x, parent.y + 22)).toBe("slop-path")
        // 28 below the V's point, 10 below the parent's bottom edge.
        const y = parent.y + parent.height + 10
        expect(magerie.hitTestAt(x, y)).not.toBe("slop-path")
        setPathSlop(34)
        flushAll()
        expect(magerie.hitTestAt(x, y)).toBe("slop-path")
    })
})
