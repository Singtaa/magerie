// Record Mode cold review: each
// test proves one finding against main at 71392c68b. Red here is the finding;
// the builder's fix turns it green.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, gesture, advanceFrames } from "./framework"
import { openReplayWindow, playReplay } from "../src/record"
import type { NativeTakeResult } from "../src/magerie-record"
import type { GraphNodeData } from "../src/magerie-graph"
import { View } from "../src/magerie-react"
import { _resetReplayForTests } from "../src/record/testing"
import { createDocument } from "../src/document"
import { generateNodeId, generateConnectionId } from "../src/graph-model"

const fs = () => magerie.fs
const rec = () => magerie.record!

let dir = ""
let seq = 0

function freshDir(): void {
    dir = fs().join(fs().processCacheDir("record-cold-review"), `case-${Date.now()}-${++seq}`)
    fs().mkdir(dir, true)
}

function stopped(): NativeTakeResult {
    rec().stop("call")
    return rec()._finishEndingForTests!()!
}

function boardFile(): string {
    const board = fs().join(dir, "Pad.mage")
    const created = createDocument(board, "Pad")
    if (!created.ok) throw new Error(created.error.message)
    created.value.close()
    return board
}

function start(board: string): void {
    expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
}

function playToEnd(): void {
    expect(playReplay({ rate: 0 })).toBe(true)
    for (let i = 0; i < 20 && rec().playStatus()!.playing; i++) advanceFrames(1)
    expect(rec().playStatus()!.playing).toBe(false)
}

function cleanUp(): void {
    if (rec().isRecording()) stopped()
    _resetReplayForTests()
}

describe("Record Mode cold review: a board drag that ends over the Recorder panel", () => {
    afterEach(cleanUp)
    test("replays its release (the take's up is over the panel's rect)", () => {
        freshDir()
        const log: string[] = []
        function Pad() {
            return (
                <View
                    testID="pad"
                    style={{ position: "absolute", left: 0, top: 0, width: 600, height: 500, backgroundColor: "#202020" }}
                    onPointerDown={(e) => { log.push(`down ${e.x},${e.y}`); e.currentTarget.setPointerCapture?.() }}
                    onPointerMove={(e) => { if (e.buttons) log.push(`drag ${e.x},${e.y}`) }}
                    onPointerUp={(e) => log.push(`up ${e.x},${e.y}`)}
                />
            )
        }
        mountTestHarness(<Pad />)
        flushAll()
        start(boardFile())
        // The panel, bottom left, as notePanelLayout hands it over.
        rec().setPanelRect(0, 380, 240, 120)
        // A node dragged down to the bottom left and let go there.
        gesture().down(300, 200).moveTo(200, 300).moveTo(100, 420).up().run()
        const take = stopped().path
        flushAll()
        const recorded = [...log]
        // Liveness: the take's drag ended with its release over the panel.
        expect(recorded[0]).toBe("down 300,200")
        expect(recorded[recorded.length - 1]).toBe("up 100,420")
        log.length = 0
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        playToEnd()
        flushAll()
        expect(log).toEqual(recorded)
    })
})

describe("Record Mode cold review: ids handed out on replay follow the take's creation order", () => {
    afterEach(cleanUp)
    test("two nodes and two wires made in one push (a multi-file paste, a duplicate) keep their order", () => {
        freshDir()
        mountTestHarness(<View />)
        flushAll()
        const board = boardFile()
        // The app pushes its whole graph (syncGraphToNativeShadow, setGraph):
        // new nodes are appended in the order they were made.
        const native = magerie.graph.create()!
        native.setGraph([{ id: "base", type: "noise", x: 0, y: 0, params: {} }], [])
        start(board)
        const pushed = native.setGraph(
            [
                { id: "base", type: "noise", x: 0, y: 0, params: {} },
                { id: "zz-made-first", type: "noise", x: 100, y: 0, params: { scale: 1 } },
                { id: "aa-made-second", type: "noise", x: 200, y: 0, params: { scale: 2 } },
            ],
            [
                { id: "w-zz-made-first", fromNodeId: "base", fromPortId: "out", toNodeId: "zz-made-first", toPortId: "in" },
                { id: "w-aa-made-second", fromNodeId: "base", fromPortId: "out", toNodeId: "aa-made-second", toPortId: "in" },
            ],
        )
        expect(pushed).toBe(true)
        const take = stopped().path
        native.release()

        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        expect(playReplay({ rate: 0 })).toBe(true)
        // The replay makes the same two nodes in the same order: the first it
        // makes must get the first one's id.
        const nodeIds = [generateNodeId(), generateNodeId()]
        const wireIds = [generateConnectionId(), generateConnectionId()]
        expect({ nodeIds, wireIds }).toEqual({
            nodeIds: ["zz-made-first", "aa-made-second"],
            wireIds: ["w-zz-made-first", "w-aa-made-second"],
        })
    })
})

describe("Record Mode cold review: a pasted file the writer cannot read", () => {
    afterEach(cleanUp)
    test("is not stored as an empty payload in a take that says it is complete", () => {
        freshDir()
        mountTestHarness(<View />)
        flushAll()
        start(boardFile())
        // A file pasted, then moved or deleted before the writer thread reads
        // it (it reads it on its own thread, after any larger payload ahead).
        const gone = fs().join(dir, "moved-away.png")
        const seqNo = rec().addPayload({ kind: "pasteFile", name: "moved-away.png", path: gone })
        expect(seqNo).toBeGreaterThan(0)
        const result = stopped()
        const rows = rec().readTable(result.path, "take_payloads") ?? []
        const row = rows.find((r) => r.name === "moved-away.png")
        expect(row).toBeDefined()
        // Either the take says it lost the file, or it holds its bytes; a
        // complete take with a 0-byte payload replays a paste with no file.
        expect({ complete: result.complete, size: row!.size }).not.toEqual({ complete: true, size: 0 })
    })
})

describe("Record Mode cold review: the graph hook on the app's real path", () => {
    afterEach(cleanUp)
    // The budget (#1134): the graph hook's median share of the push it rides
    // on stays under 2%, on every box; on the Mac it also stays under 50 us.
    // The hook hashes per node as the push does, so a slower box or a busy
    // one slows both alike: the share read 0.66-1.06% on the Mac and on
    // Windows, alone and beside 16 busy loops, while Windows' absolute cost
    // (35-52 us alone, 120 beside the loops) measured the box. A hook slowed
    // by 40 us read 2.76% on the Mac. The Mac's 50 us catches a slower push
    // as well (the share alone would hide one).
    const HOOK_SHARE_MAX = 0.02
    const HOOK_US_MAC = 50
    const median = (xs: number[]) => {
        const s = [...xs].sort((a, b) => a - b)
        return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
    }
    // Three takes of `pushes` slider steps on n0, each step one push of the
    // whole graph (NativePipelineEngine / useGraphHistory both call setGraph).
    // Each push is timed by the clock around it, and the hook's part of it by
    // the recorder's own counters (calls and total, 1 us resolution) read
    // before and after, so the test's status read is in neither. A take's
    // figures are its median push; the best take counts (a full run's other
    // shards can only add time).
    function hookTakes(label: string, board: string, nodes: (v: number) => GraphNodeData[], pushes: number): { share: number; hookUs: number } {
        const native = magerie.graph.create()!
        native.setGraph(nodes(1), [])
        const shares: number[] = []
        const hooks: number[] = []
        for (let take = 0; take < 3; take++) {
            start(board)
            const share: number[] = []
            const hook: number[] = []
            let before = rec().status()!.cost
            for (let s = 0; s < pushes; s++) {
                const pushStart = magerie.record!.clockUs()
                native.setGraph(nodes(1 + (take * pushes + s) / (3 * pushes)), [], { keepView: true })
                const pushUs = magerie.record!.clockUs() - pushStart
                const after = rec().status()!.cost
                // Liveness: the hook ran for this push.
                expect(after.calls).toBeGreaterThan(before.calls)
                const hookUs = (after.mainMs - before.mainMs) * 1000 / (after.calls - before.calls)
                hook.push(hookUs)
                share.push(hookUs / pushUs)
                before = after
            }
            stopped()
            shares.push(median(share))
            hooks.push(median(hook))
            // eslint-disable-next-line no-console
            console.log(`[cold-review] ${label}, take ${take + 1}: recorder hook median ${median(hook).toFixed(1)} us, ${(100 * median(share)).toFixed(2)}% of a push (median ${(median(hook) / median(share)).toFixed(0)} us); mean ${before.meanUs} us, max ${before.maxUs} us in ${before.maxIn}, ${before.calls} calls`)
        }
        native.release()
        return { share: Math.min(...shares), hookUs: Math.min(...hooks) }
    }
    function expectInBudget(cost: { share: number; hookUs: number }): void {
        expect(cost.share).toBeLessThan(HOOK_SHARE_MAX)
        if (magerie.platform === "macos") expect(cost.hookUs).toBeLessThan(HOOK_US_MAC)
    }
    test("a slider drag on a 308-node board, pushed whole as the app pushes it, costs the recorder under 2% of a push (and 50 us on the Mac) a hook", () => {
        freshDir()
        mountTestHarness(<View />)
        flushAll()
        // 308 nodes, params about the size of a real node's (a Noise with its
        // gradient stops and the flags the app writes).
        const params = (i: number, v: number) => ({
            scale: v, octaves: 4, persistence: 0.5, lacunarity: 2, seed: i, type: "perlin", invert: false,
            stops: [{ p: 0, c: "#000000" }, { p: 0.5, c: "#7f7f7f" }, { p: 1, c: "#ffffff" }],
            outputWidth: 1024, outputHeight: 1024, label: `Noise ${i}`, blendMode: "normal", opacity: 1,
        })
        const nodes = (v: number) => Array.from({ length: 308 }, (_, i) => ({ id: `n${i}`, type: "noise", x: (i % 20) * 300, y: Math.floor(i / 20) * 300, params: params(i, i === 0 ? v : 1) }))
        expectInBudget(hookTakes("308-node push", boardFile(), nodes, 60))
    })
    test("one node with 2 MB of params (a Frame's paths, a spreadsheet's cells) on the same board: the hook copies it every push", () => {
        freshDir()
        mountTestHarness(<View />)
        flushAll()
        const big = "x".repeat(2 << 20)
        const nodes = (v: number) => Array.from({ length: 308 }, (_, i) => ({ id: `n${i}`, type: "noise", x: i * 10, y: 0, params: i === 1 ? { cells: big } : { scale: i === 0 ? v : 1, seed: i } }))
        // The same pushes not recording, for the printed comparison.
        const bare = magerie.graph.create()!
        bare.setGraph(nodes(1), [])
        const bareStart = magerie.record!.clockUs()
        for (let s = 0; s < 30; s++) bare.setGraph(nodes(1 + s / 60), [], { keepView: true })
        // eslint-disable-next-line no-console
        console.log(`[cold-review] 308 nodes, one with 2 MB params: ${((magerie.record!.clockUs() - bareStart) / 30).toFixed(0)} us a push not recording`)
        bare.release()
        expectInBudget(hookTakes("308 nodes, one with 2 MB params", boardFile(), nodes, 30))
    })
})
