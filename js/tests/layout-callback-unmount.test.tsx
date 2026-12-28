// An onLayout handler may mount and unmount freely, itself included (#1176).
//
// Element::UpdateLayoutRects fired onLayout in the middle of the layout walk,
// and a handler's setState commits synchronously there. A handler that
// unmounted its own View (or an ancestor, or a sibling still to be walked)
// erased from the child vector its parent was iterating, and the reconciler's
// setOnLayout(null) or a fresh closure destroyed the std::function that was
// running: SIGSEGV, no verdict. The walk now queues each element's layout
// event and fires them in walk order once the pass is done, so every handler
// sees a finished layout, and an element taken off the tree by an earlier
// handler of the same pass gets no event.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, getRect } from "./framework"

const passes = (n: number): void => {
    for (let i = 0; i < n; i++) {
        flushAll()
        advanceFrames(1)
    }
}

/** The issue's repro: "self" unmounts itself from its own onLayout once
 *  "grow" has widened it. */
function SelfRemoving() {
    const [w, setW] = useState(100)
    const [shown, setShown] = useState(true)
    return (
        <View testID="self-root" style={{ width: 400, height: 400 }}>
            {shown && <View testID="self" style={{ width: w, height: 50 }} onLayout={e => { if (e.width === 200) setShown(false) }} />}
            <View testID="self-grow" style={{ width: 10, height: 10 }} onLayout={() => { if (w === 100) setW(200) }} />
        </View>
    )
}

/** A handler deep in a subtree unmounts the whole subtree, with siblings
 *  after it still to walk. */
function AncestorRemoving() {
    const [w, setW] = useState(100)
    const [shown, setShown] = useState(true)
    return (
        <View testID="anc-root" style={{ width: 400, height: 400 }}>
            {shown && (
                <View testID="anc-wrap" style={{ width: 300, height: 200 }}>
                    <View style={{ width: w, height: 20 }} onLayout={e => { if (e.width === 200) setShown(false) }} />
                    <View style={{ width: w, height: 20 }} />
                    <View style={{ width: w, height: 20 }} />
                </View>
            )}
            <View testID="anc-after" style={{ width: 10, height: 10 }} onLayout={() => { if (w === 100) setW(200) }} />
        </View>
    )
}

let laterCalls: number[] = []

/** An earlier element's handler unmounts a later sibling laid out in the
 *  same pass: that sibling, off the tree, gets no event for it. */
function SiblingRemoving() {
    const [w, setW] = useState(100)
    const [laterShown, setLaterShown] = useState(true)
    return (
        <View testID="sib-root" style={{ width: 400, height: 400 }}>
            <View style={{ width: w, height: 20 }} onLayout={e => { if (e.width === 200) setLaterShown(false) }} />
            {laterShown && <View testID="sib-later" style={{ width: w, height: 20 }} onLayout={e => { laterCalls.push(e.width) }} />}
            <View style={{ width: 10, height: 10 }} onLayout={() => { if (w === 100) setW(200) }} />
        </View>
    )
}

let rerenders = 0

/** Every call re-renders with a new inline handler, so the reconciler
 *  replaces the closure that is running. */
function ClosureReplacing() {
    const [w, setW] = useState(100)
    const [seen, setSeen] = useState(0)
    rerenders++
    return (
        <View testID="clo-root" style={{ width: 400, height: 400 }}>
            <View testID="clo-box" style={{ width: w, height: 20 }} onLayout={e => setSeen(e.width + seen * 0)} />
            <View style={{ width: 10, height: 10 }} onLayout={() => { if (w === 100) setW(200) }} />
            <View testID={`clo-seen-${seen}`} style={{ width: 1, height: 1 }} />
        </View>
    )
}

let parentSawChildWidth = -1

/** A parent's handler reads its child's rect: the pass is finished, so the
 *  child is already where this pass put it. */
function ParentReadsChild() {
    const [w, setW] = useState(100)
    return (
        <View testID="par-root" style={{ width: 400, height: 400 }}>
            <View
                style={{ width: w + 50, height: 60 }}
                onLayout={() => { parentSawChildWidth = getRect("par-child").width }}
            >
                <View testID="par-child" style={{ width: w, height: 20 }} />
            </View>
            <View style={{ width: 10, height: 10 }} onLayout={() => { if (w === 100) setW(200) }} />
        </View>
    )
}

describe("onLayout handlers that change the tree (#1176)", () => {
    test("a View unmounted by its own onLayout: no crash, gone, siblings kept", () => {
        mountTestHarness(<SelfRemoving />)
        passes(4)
        expect(elementExists("self")).toBe(false)
        expect(elementExists("self-grow")).toBe(true)
        expect(getRect("self-root").width).toBe(400)
    })

    test("a handler unmounting its ancestor mid-walk: no crash, the subtree is gone", () => {
        mountTestHarness(<AncestorRemoving />)
        passes(4)
        expect(elementExists("anc-wrap")).toBe(false)
        expect(elementExists("anc-after")).toBe(true)
    })

    test("a sibling an earlier handler unmounted gets no event from that pass", () => {
        laterCalls = []
        mountTestHarness(<SiblingRemoving />)
        passes(4)
        expect(elementExists("sib-later")).toBe(false)
        expect(laterCalls).toEqual([100])
    })

    test("a handler whose re-render replaces it keeps running to the end", () => {
        rerenders = 0
        mountTestHarness(<ClosureReplacing />)
        passes(4)
        expect(elementExists("clo-seen-200")).toBe(true)
        expect(rerenders).toBeGreaterThan(2)
    })

    test("a parent's handler sees its child's rect from the same pass", () => {
        parentSawChildWidth = -1
        mountTestHarness(<ParentReadsChild />)
        passes(4)
        expect(getRect("par-child").width).toBe(200)
        expect(parentSawChildWidth).toBe(200)
    })
})
