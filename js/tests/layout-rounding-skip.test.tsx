// Yoga's pixel-grid rounding skips what the flex pass left alone (#793).
//
// Upstream Yoga re-rounds every node after every updated layout: on a 160-node
// board that was ~13k nodes and most of each layout pass, for a change that
// touched a handful. The rounding now skips a node whose hasNewLayout is clear
// and whose absolute origin and scale match its last rounding. These pins hold
// the cost down and hold each guard: a size change at an unmoved origin (the
// flag), a scale change with nothing dirty (the scale). The origin guard is
// pinned by layout-rects-incremental's fractional move.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, getRect, flushAll } from "./framework"

const rounded = (): number => magerie.getActivityCounters?.()?.layoutNodesRounded ?? -1
const pass = (): void => { flushAll(); magerie.flushLayout() }
/** On the pixel grid at 1x or 2x (the scales the harness runs at): a skip
 *  that never rounds leaves the flex pass's fractional values, which can
 *  still agree with a fresh twin that was not rounded either. */
const onGrid = (v: number): boolean => Math.abs(v * 2 - Math.round(v * 2)) < 1e-3

/** Enough untouched nodes that a full rounding is unmistakable. */
function Filler() {
    const cells = []
    for (let i = 0; i < 300; i++) cells.push(<View key={i} style={{ width: 4, height: 4 }} />)
    return <View style={{ position: "absolute", left: 600, top: 0, width: 200, flexDirection: "row", flexWrap: "wrap" }}>{cells}</View>
}

/** A parent at a fractional left, a child and a grandchild at fractional offsets. */
function FracTree({ left, top, width, suffix }: { left: number; top: number; width: number; suffix: string }) {
    return (
        <View style={{ position: "absolute", left, top, width: 30, height: 20 }}>
            <View style={{ position: "absolute", left: 0.3, top: 0, width: 20, height: 10 }}>
                <View testID={`rs-g-${suffix}`} style={{ position: "absolute", left: 0.3, top: 0, width, height: 4 }} />
            </View>
        </View>
    )
}

let set: Record<string, (v: number) => void> = {}

function Board() {
    const [leaf, setLeaf] = useState(20)
    const [width, setWidth] = useState(3)
    const [fresh, setFresh] = useState(0)
    set = { leaf: setLeaf, width: setWidth, fresh: setFresh }
    return (
        <View style={{ width: 1280, height: 800 }}>
            <Filler />
            <View style={{ position: "absolute", left: 0, top: 0, flexDirection: "row" }}>
                <View testID="rs-leaf" style={{ width: leaf, height: 10 }} />
                <View style={{ width: 10, height: 10 }} />
            </View>
            {/* The same subtree twice at a fixed fractional origin: one changed in
                place, one mounted fresh each step. */}
            <FracTree left={10} top={520} width={width} suffix="moved" />
            <FracTree key={`fresh-${width}-${fresh}`} left={10} top={560} width={width} suffix="fresh" />
        </View>
    )
}

function mountBoard() {
    mountTestHarness(<Board />)
    pass()
}

describe("pixel-grid rounding skips what the flex pass left alone (#793)", () => {
    test("one leaf's new width rounds a few nodes, after a mount that rounded the board", () => {
        const before = rounded()
        mountBoard()
        const mounted = rounded()
        expect(before >= 0).toBe(true)
        // Liveness: the mount rounded the whole board.
        expect(mounted - before >= 300).toBe(true)
        set.leaf(30)
        pass()
        expect(getRect("rs-leaf").width).toBe(30)
        const changed = rounded() - mounted
        expect(`${changed < 50}: ${changed} rounded`).toBe(`true: ${changed} rounded`)
    })

    test("a size change at an unmoved fractional origin rounds like a fresh layout", () => {
        mountBoard()
        const widths = new Set<number>()
        const off: string[] = []
        // One unit in 0.1 steps: the grandchild's rounded width crosses grid
        // steps while its origin stays put.
        for (let i = 0; i <= 10; i++) {
            set.width(3 + i / 10)
            pass()
            const moved = getRect("rs-g-moved")
            const fresh = getRect("rs-g-fresh")
            if (moved.width !== fresh.width || moved.x !== fresh.x || !onGrid(moved.x) || !onGrid(moved.width)) {
                off.push(`step ${i}: ${moved.x}/${moved.width} vs ${fresh.x}/${fresh.width}`)
            }
            widths.add(moved.width)
        }
        // Liveness: the sweep crossed a grid step.
        expect(widths.size > 1).toBe(true)
        expect(off.join("; ")).toBe("")
    })

    test("a scale change with nothing dirty re-rounds a cached subtree", () => {
        mountBoard()
        const x0 = getRect("rs-g-moved").x
        // At 1x the grandchild (absolute x 10.6 from the board) sits on 11; at
        // 2x on 10.5. Go to whichever scale this machine is not at.
        const original = magerie._setLayoutPointScaleForTests(2)
        expect(original !== undefined).toBe(true)
        try {
            if (original === 2) magerie._setLayoutPointScaleForTests(1)
            // Nothing in React or Yoga is dirty: only the scale changed.
            magerie.flushLayout()
            const moved = getRect("rs-g-moved").x
            // Liveness: the new scale moved it.
            expect(moved !== x0).toBe(true)
            set.fresh(1)
            pass()
            expect(moved).toBe(getRect("rs-g-fresh").x)
        } finally {
            magerie._setLayoutPointScaleForTests(original ?? 1)
            pass()
        }
    })
})
