// A layout pass places only what changed (#793).
//
// Every layout pass ended in Element::UpdateLayoutRects from the root, which
// visited every element: ~7-8 ms on a 160-node board (13,489 elements) even
// when Yoga had almost nothing to lay out. The walk now skips a subtree whose
// Yoga node has no new layout, whose parent origin did not move and which is
// not marked stale. These pins hold the cost down (an idle pass visits ~1
// element) and hold the result: each case changes something a wrong skip
// would miss and checks the rects and hit-testing a full walk would give.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getRect, flushAll, elementExists } from "./framework"

const visited = (): number => magerie.getActivityCounters?.()?.layoutRectsVisited ?? -1
const pass = (): void => { flushAll(); magerie.flushLayout() }

/** Enough untouched elements that a full walk is unmistakable. */
function Filler() {
    const cells = []
    for (let i = 0; i < 300; i++) cells.push(<View key={i} style={{ width: 4, height: 4 }} />)
    return <View style={{ position: "absolute", left: 600, top: 0, width: 200, flexDirection: "row", flexWrap: "wrap" }}>{cells}</View>
}

let set: Record<string, (v: unknown) => void> = {}

/** A parent at a fractional left with a child and grandchild at fractional
 *  offsets: Yoga re-rounds the whole subtree from absolute positions, so a
 *  small move can shift the grandchild by a grid step while the child's
 *  rounded results stay put. */
function FracTree({ left, top, suffix }: { left: number; top: number; suffix: string }) {
    return (
        <View style={{ position: "absolute", left, top, width: 30, height: 20 }}>
            <View style={{ position: "absolute", left: 0.3, top: 0, width: 20, height: 10 }}>
                <View testID={`frac-g-${suffix}`} style={{ position: "absolute", left: 0.3, top: 0, width: 3.3, height: 4 }} />
            </View>
        </View>
    )
}

function Board() {
    const [moverLeft, setMoverLeft] = useState(0)
    const [label, setLabel] = useState("A")
    const [hidden, setHidden] = useState(false)
    const [order, setOrder] = useState(["r0", "r1", "r2"])
    const [slop, setSlop] = useState(0)
    const [fixed, setFixed] = useState(false)
    const [frac, setFrac] = useState(10)
    set = {
        moverLeft: v => setMoverLeft(v as number), label: v => setLabel(v as string), hidden: v => setHidden(v as boolean),
        order: v => setOrder(v as string[]), slop: v => setSlop(v as number), fixed: v => setFixed(v as boolean),
        frac: v => setFrac(v as number),
    }
    return (
        <View style={{ width: 1280, height: 800 }}>
            <Filler />
            {/* A moved parent: its children's absolute rects follow. */}
            <View testID="mover" style={{ position: "absolute", left: moverLeft, top: 0, width: 100, height: 60 }}>
                <View testID="mover-child" style={{ marginLeft: 10, marginTop: 10, width: 20, height: 20 }} />
            </View>
            {/* An unmoved row whose first card widens with its label. */}
            <View style={{ position: "absolute", left: 0, top: 100, flexDirection: "row" }}>
                <View testID="card-0" style={{ paddingLeft: 6, paddingRight: 6, height: 24, justifyContent: "center" }}>
                    <Text style={{ fontSize: 13 }}>{label}</Text>
                </View>
                <View testID="card-1" style={{ width: 40, height: 24 }} />
            </View>
            {/* A child removed and put back (native RemoveChild / InsertChildBefore). */}
            <View style={{ position: "absolute", left: 0, top: 160, flexDirection: "row" }}>
                {hidden ? null : <View testID="toggled" style={{ width: 50, height: 20 }} />}
                <View testID="after-toggled" style={{ width: 30, height: 20 }} />
            </View>
            {/* A reorder inside one parent (native InsertChildBefore). */}
            <View style={{ position: "absolute", left: 0, top: 220 }}>
                {order.map(id => <View key={id} testID={id} style={{ width: 30, height: 10 }} />)}
            </View>
            {/* Hit slop past the parent's edge: only the subtree AABB can say so. */}
            <View style={{ position: "absolute", left: 200, top: 300, width: 40, height: 40 }}>
                <View testID="slop-target" style={{ width: 40, height: 40, hitSlop: slop }} />
            </View>
            {/* Absolute <-> fixed inside an offset parent: no change to Yoga. */}
            <View testID="flip-parent" style={{ position: "absolute", left: 100, top: 400, width: 200, height: 100 }}>
                <View testID="flip" style={{ position: fixed ? "fixed" : "absolute", left: 30, top: 20, width: 40, height: 20 }} />
            </View>
            {/* The same subtree twice: one moved in place, one mounted fresh each step. */}
            <FracTree left={frac} top={520} suffix="moved" />
            <FracTree key={`fresh-${frac}`} left={frac} top={560} suffix="fresh" />
        </View>
    )
}

function mountBoard() {
    mountTestHarness(<Board />)
    pass()
}

describe("a layout pass places only what changed (#793)", () => {
    test("a pass with nothing new visits about one element, after a mount that visited them all", () => {
        const before = visited()
        mountBoard()
        const mounted = visited()
        expect(before >= 0).toBe(true)
        // Liveness: the mount placed the whole board.
        expect(mounted - before >= 300).toBe(true)
        magerie.flushLayout()
        magerie.flushLayout()
        const idle = visited() - mounted
        expect(`${idle <= 2}: ${idle} visited by two idle passes`).toBe(`true: ${idle} visited by two idle passes`)
    })

    test("a moved parent moves its children's rects, without walking the board", () => {
        mountBoard()
        const child = getRect("mover-child")
        const v0 = visited()
        set.moverLeft(30)
        pass()
        expect(getRect("mover-child").x).toBe(child.x + 30)
        expect(getRect("mover-child").y).toBe(child.y)
        expect(visited() - v0 < 50).toBe(true)
    })

    test("a label that widens a card in an unmoved parent updates the card, its sibling and hit-testing", () => {
        mountBoard()
        const card = getRect("card-0")
        const next = getRect("card-1")
        set.label("A much longer label")
        pass()
        const wider = getRect("card-0")
        expect(wider.width > card.width + 40).toBe(true)
        expect(getRect("card-1").x).toBe(next.x + (wider.width - card.width))
        // A point in the card's new width, past where it ended before.
        const x = card.x + card.width + 20
        expect(magerie.hitTestPath(x, wider.y + wider.height / 2).includes("card-0")).toBe(true)
    })

    test("a child removed and put back: its sibling is placed both ways", () => {
        mountBoard()
        const sibling = getRect("after-toggled")
        set.hidden(true)
        pass()
        expect(elementExists("toggled")).toBe(false)
        expect(getRect("after-toggled").x).toBe(sibling.x - 50)
        set.hidden(false)
        pass()
        expect(getRect("toggled").width).toBe(50)
        expect(getRect("after-toggled").x).toBe(sibling.x)
    })

    test("a reorder inside one parent re-places the moved children", () => {
        mountBoard()
        const y0 = getRect("r0").y
        set.order(["r2", "r1", "r0"])
        pass()
        expect(getRect("r2").y).toBe(y0)
        expect(getRect("r0").y).toBe(y0 + 20)
    })

    test("hit slop past the parent's edge reaches hit-testing once set (no layout change)", () => {
        mountBoard()
        const r = getRect("slop-target")
        const x = r.x + r.width + 6
        const y = r.y + r.height / 2
        expect(magerie.hitTestAt(x, y)).not.toBe("slop-target")
        set.slop(12)
        pass()
        expect(magerie.hitTestAt(x, y)).toBe("slop-target")
    })

    test("a fractional move places a grandchild where a fresh layout would", () => {
        mountBoard()
        const xs = new Set<number>()
        const off: string[] = []
        // Two units in 0.1 steps: at a 1x grid and at 2x, some step moves the
        // grandchild's rounded x while the child's rounded results stay put.
        for (let i = 0; i <= 20; i++) {
            set.frac(10 + i / 10)
            pass()
            const moved = getRect("frac-g-moved")
            const fresh = getRect("frac-g-fresh")
            if (moved.x !== fresh.x) off.push(`step ${i} x: ${moved.x} vs ${fresh.x}`)
            // The size too (#811): a cached node rounds from its unrounded
            // size, as a fresh one does, not from its last rounded size.
            if (moved.width !== fresh.width) off.push(`step ${i} width: ${moved.width} vs ${fresh.width}`)
            xs.add(moved.x)
        }
        // Liveness: the sweep crossed grid steps (the grandchild moved).
        expect(xs.size > 1).toBe(true)
        expect(off.join("; ")).toBe("")
    })

    test("absolute to fixed and back moves the element between parent-relative and window-relative", () => {
        mountBoard()
        const parent = getRect("flip-parent")
        expect(getRect("flip").x).toBe(parent.x + 30)
        set.fixed(true)
        pass()
        expect(getRect("flip").x).toBe(30)
        expect(getRect("flip").y).toBe(20)
        set.fixed(false)
        pass()
        expect(getRect("flip").x).toBe(parent.x + 30)
    })
})
