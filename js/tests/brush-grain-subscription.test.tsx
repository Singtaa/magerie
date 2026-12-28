// The brush preview must track its GRAIN texture live, not just its shape.
//
// Field report: after pasting a textured brush, the shade in the Brush node's
// preview looked darker, and only a click anywhere on the board corrected it.
//
// Cause was an asymmetry, not a missing mechanism. Both texture ids reach
// BrushNode as props computed from a render-time
// `playbackStore.getSnapshot()` read. Shape ALSO subscribed via
// useNodeOutputTexture and preferred the live value; grain did not. So when an
// upstream Image node's output texture changed - exactly what happens moments
// after a paste, once the asset fetch lands - nothing told React about the
// grain. The preview kept a render made WITHOUT grain, which is solid rather
// than broken up, and solid reads darker. Any unrelated click re-rendered the
// slot, the snapshot was re-read, and it corrected itself.
//
// These pin the MECHANISM the fix relies on: a subscription sees an upstream
// change, a captured snapshot read does not. The second test is the bug's
// shape, kept as the contrast.
//
// WHAT THEY DO NOT COVER, stated so nobody reads more into them: they do not
// exercise BrushNode's own wiring, so reverting the grainSourceNodeId
// subscription would NOT turn them red. No test harness mounts BrushNode with
// a playbackStore today, and building one for a cosmetic preview fix is
// disproportionate. The wiring is verified by reading - grain now mirrors
// shape exactly - and confirmed for real by pasting a textured brush and
// watching the preview come up correct without a click.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { useNodeOutputTexture, PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"

function Probe({ store, nodeId, onValue }: {
    store: PlaybackStore | undefined
    nodeId: string
    onValue: (v: string | undefined) => void
}) {
    const tex = useNodeOutputTexture(store, nodeId)
    onValue(tex)
    return <View testID="probe" style={{ width: 4, height: 4 }} />
}

describe("brush grain texture subscription (#603)", () => {
    test("a subscriber sees an upstream texture change without any other render", () => {
        // This is the property grain was missing. If this ever stops holding,
        // subscribing grain would not have fixed anything.
        const store = new PlaybackStore()
        const seen: Array<string | undefined> = []
        mountTestHarness(<Probe store={store} nodeId="img-grain" onValue={v => seen.push(v)} />)
        flushAll()

        const before = seen[seen.length - 1]

        store.update({
            ...createEmptyPlaybackSnapshot(),
            nodeOutputTextures: new Map([["img-grain", "tex-real-grain"]]),
        })
        flushAll()

        const after = seen[seen.length - 1]
        // Liveness: the value must actually have STARTED undefined, or
        // "it changed" would be meaningless.
        expect(before).toBe(undefined)
        expect(after).toBe("tex-real-grain")
    })

    test("an unsubscribed read does NOT see the change - the old grain path", () => {
        // The behaviour that produced the bug, kept as the contrast: a
        // render-time snapshot read captured once is stale forever after.
        const store = new PlaybackStore()
        const snapshotOnce = store.getSnapshot().nodeOutputTextures.get("img-grain")

        store.update({
            ...createEmptyPlaybackSnapshot(),
            nodeOutputTextures: new Map([["img-grain", "tex-real-grain"]]),
        })

        expect(snapshotOnce).toBe(undefined)
        // ...while a fresh read would have seen it. The stale value is the bug.
        expect(store.getSnapshot().nodeOutputTextures.get("img-grain")).toBe("tex-real-grain")
    })

    test("passing no source node means no subscription", () => {
        // Brushes with nothing wired to in-grain must not subscribe: the
        // callback fires inside flushSync on every pipeline tick, which is why
        // the shape path guards it the same way.
        const seen: Array<string | undefined> = []
        mountTestHarness(<Probe store={undefined} nodeId="" onValue={v => seen.push(v)} />)
        flushAll()
        expect(seen[seen.length - 1]).toBe(undefined)
    })
})
