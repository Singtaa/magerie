// A suite's last harness and the canvases it made are torn down when the
// suite ends (framework/runner.ts, releaseTestHarness), not whenever a later
// test happens to mount one.
//
// Every canvas keeps its history in tiers all canvases share, so one left
// alive skews the byte counts of every suite after it. Measured: the last
// test of history-cap-merge-redo-bugs ended with a 64x64 board mounted;
// history-walk, which mounts nothing, settled the tiers with the GPU and
// memory budgets at 0 and spilled that board's one entry to disk; and
// paint-history-tiers then found 34 bytes on disk that were none of its own.

import React, { useEffect, useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, skip, notInRun } from "./framework"

/** Set by the suite that leaves them behind, when it ran in this process (a
 *  sharded run may put the two suites in different shards). */
let leftBehind: { board: string; loose: string } | null = null
let boardUnmounted = false

function strokedCanvas(): string {
    const handle = magerie.canvas!.create(64, 64)!
    const layer = handle.addLayer()
    handle.clearHistory()
    expect(handle.beginStroke(layer, {
        size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 },
    })).toBe(true)
    handle.dab(32, 32, 8, 1, 0)
    handle.commitStroke()
    expect(handle.historySize()).toBe(1)
    return handle.id
}

/** A board's canvas outlives the board's unmount, as an image node's paint
 *  session does (the harness releases it). */
function Board(props: { onCanvas: (id: string) => void }) {
    const [id] = useState(strokedCanvas)
    useEffect(() => {
        props.onCanvas(id)
        return () => { boardUnmounted = true }
    }, [])
    return <View testID="suite-globals-harness-board" style={{ width: 64, height: 64 }} />
}

describe("suite globals: a suite that ends with a board mounted and a canvas unreleased", () => {
    test("leaves a mounted board's canvas and a loose canvas, each with history", () => {
        let board = ""
        mountTestHarness(<Board onCanvas={id => { board = id }} />)
        const loose = strokedCanvas()
        expect(board).not.toBe("")
        expect(magerie.canvas!.get(board)).not.toBe(null)
        expect(magerie.canvas!.get(loose)).not.toBe(null)
        expect(boardUnmounted).toBe(false)
        leftBehind = { board, loose }
    })
})

describe("suite globals: the next suite starts without them", () => {
    test("the board is unmounted and both canvases are released", () => {
        if (!leftBehind) return skip(notInRun("the suite that leaves them behind"))
        expect(boardUnmounted).toBe(true)
        expect(magerie.canvas!.get(leftBehind.board)).toBe(null)
        expect(magerie.canvas!.get(leftBehind.loose)).toBe(null)
    })
})
