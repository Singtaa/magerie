// The edges of #1314's fix (a wave already in a node's cone finishes before
// the cone takes the node's newer value): each case must still end on the
// final parameters' picture, byte for byte a fresh engine's, and keep the
// board's ends changing while the hand moves.
// - two sliders dragged in turn, on the source and on a node mid-chain;
// - a drag on a node with two downstream branches, each to its own end;
// - a node deleted and its neighbours rewired mid-drag, with waves in flight;
// - a source that changes every frame on its own (a Time node, playing),
//   dragged as well: the waves must still finish.
// - a source cleared for each play tick (as a moving Script node is), dragged,
//   with an Image node under it: the Image never goes back to a picture the
//   source has moved on from (#1502).
// Each drag is as long in frames as its span is on a quiet box (quietSpan,
// up to DRAG_CAP_MS): a loaded box draws a tenth of the frames, so a fixed span
// carried a tenth of the moves and waves, red under load and green alone.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, wallSleep, settle } from "./framework"
import type { Graph } from "../src/node-graph"
import { isGPUAvailable } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { FixtureBuilder } from "../src/fixtures/helpers"
import {
    DragBoard, buildPaintChain, dragBoardState, recordChanges, dragParam, shownBytes, freshBytes, settleAfterRelease,
    quietSpan as span, dragPace as paced,
} from "./test-helpers/dragBoard"
import type { ChangeLog } from "./test-helpers/dragBoard"

async function mount(graph: Graph, ends: string[]): Promise<ChangeLog> {
    dragBoardState.lastParams.clear()
    mountTestHarness(<DragBoard graph={graph} />)
    flushAll()
    const log = recordChanges()
    await settle("the board's first pass reaches its ends", () => ends.every(id => log.seen(id)), { budgetMs: 15000 })
    return log
}

async function expectFinal(graph: { nodes: Graph["nodes"], connections: readonly Connection[] }, ends: string[]): Promise<void> {
    const want = await freshBytes(graph.nodes, graph.connections, ends)
    ends.forEach((id, i) => expect(shownBytes(id) === want[i]).toBe(true))
}

function byType(graph: Graph, type: string) {
    const n = graph.nodes.find(x => x.type === type)
    if (!n) throw new Error(`no ${type} on the board`)
    return n
}

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "an upstream drag reaches the board's ends, edge cases (#1314)", () => {
    test("two sliders dragged in turn, on the source then mid-chain", { timeout: 90000 }, async () => {
        const graph = buildPaintChain()
        const source = byType(graph, "noise")
        const hsl = byType(graph, "hslAdjust")
        const end = byType(graph, "materialPreview").id
        const log = await mount(graph, [end])
        const first = await dragParam(source.id, "scale", span(1500))
        await wallSleep(150)
        const second = await dragParam(hsl.id, "hue", span(1500))
        await settleAfterRelease(second.t1, log, [end], { capMs: 2000 })
        console.log(`[upstream-drag-edges] in turn: end ${log.count(end, first.t0, first.t1)} then ${log.count(end, second.t0, second.t1)} changes (${paced(first)}; ${paced(second)})`)
        expect(first.paramChanges).toBeGreaterThan(50)
        expect(second.paramChanges).toBeGreaterThan(50)
        expect(log.count(end, first.t0, first.t1)).toBeGreaterThanOrEqual(2)
        expect(log.count(end, second.t0, second.t1)).toBeGreaterThanOrEqual(2)
        await expectFinal(graph, [end])
    })

    test("a drag on a node with two downstream branches reaches both ends", { timeout: 60000 }, async () => {
        const g = new FixtureBuilder()
        const src = g.addNode({ type: "noise", x: 100, y: 300, label: "Source", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 512, height: 512 } as never })
        const a1 = g.addNode({ type: "colorAdjust", x: 400, y: 100, label: "A1" })
        const a2 = g.addNode({ type: "hslAdjust", x: 700, y: 100, label: "A2" })
        const a3 = g.addNode({ type: "dropShadow", x: 1000, y: 100, label: "A end" })
        const b1 = g.addNode({ type: "blur", x: 400, y: 500, label: "B1" })
        const b2 = g.addNode({ type: "colorAdjust", x: 700, y: 500, label: "B2" })
        const b3 = g.addNode({ type: "innerShadow", x: 1000, y: 500, label: "B end" })
        g.connect(src, "out-image", a1, "in-image")
        g.connect(a1, "out-image", a2, "in-image")
        g.connect(a2, "out-image", a3, "in-image")
        g.connect(src, "out-image", b1, "in-image")
        g.connect(b1, "out-image", b2, "in-image")
        g.connect(b2, "out-image", b3, "in-image")
        const graph = g.build() as unknown as Graph
        const ends = [a3.id, b3.id]
        const log = await mount(graph, ends)
        const drag = await dragParam(src.id, "scale", span(2000))
        await settleAfterRelease(drag.t1, log, ends, { capMs: 2000 })
        const counts = ends.map(id => log.count(id, drag.t0, drag.t1))
        console.log(`[upstream-drag-edges] two branches: ends ${counts.join(" / ")} changes (${paced(drag)})`)
        expect(drag.paramChanges).toBeGreaterThan(100)
        for (const c of counts) expect(c).toBeGreaterThanOrEqual(4)
        await expectFinal(graph, ends)
    })

    test("a node deleted and its neighbours rewired mid-drag", { timeout: 60000 }, async () => {
        const graph = buildPaintChain()
        const source = byType(graph, "noise")
        const color = byType(graph, "colorAdjust")
        const hsl = byType(graph, "hslAdjust")
        const drop = byType(graph, "dropShadow")
        const end = byType(graph, "materialPreview").id
        const log = await mount(graph, [end])
        const bridge: Connection = { id: "c-bridge", fromNodeId: color.id, fromPortId: `${color.id}-out-image`, toNodeId: drop.id, toPortId: `${drop.id}-in-image` }
        let rewiredAt = 0
        const drag = await dragParam(source.id, "scale", span(2000), () => {
            const pipe = dragBoardState.pipe!
            for (const c of graph.connections) if (c.fromNodeId === hsl.id || c.toNodeId === hsl.id) pipe.removeConnection(c.id)
            pipe.removeNode(hsl.id)
            pipe.addConnection(bridge)
            rewiredAt = Date.now()
        }, 900)
        await settleAfterRelease(drag.t1, log, [end], { capMs: 2000 })
        expect(rewiredAt).toBeGreaterThan(0)
        const after = log.count(end, rewiredAt, drag.t1)
        console.log(`[upstream-drag-edges] rewired at +${rewiredAt - drag.t0} ms: end ${log.count(end, drag.t0, rewiredAt)} changes before, ${after} after (${paced(drag)})`)
        expect(after).toBeGreaterThanOrEqual(2)
        const nodes = graph.nodes.filter(n => n.id !== hsl.id)
        const connections = [...graph.connections.filter(c => c.fromNodeId !== hsl.id && c.toNodeId !== hsl.id), bridge]
        await expectFinal({ nodes, connections }, [end])
    })

    test("a source that changes every frame on its own, playing and dragged: the waves still finish", { timeout: 60000 }, async () => {
        const g = new FixtureBuilder()
        const time = g.addNode({ type: "time", x: 0, y: 200, label: "Time" })
        const src = g.addNode({ type: "noise", x: 250, y: 200, label: "Source", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 512, height: 512 } as never })
        const n1 = g.addNode({ type: "colorAdjust", x: 550, y: 200, label: "N1" })
        const n2 = g.addNode({ type: "hslAdjust", x: 850, y: 200, label: "N2" })
        const n3 = g.addNode({ type: "dropShadow", x: 1150, y: 200, label: "N3" })
        const n4 = g.addNode({ type: "innerShadow", x: 1450, y: 200, label: "End" })
        g.connect(time, "out-value", src, "in-param-offsetX")
        g.connect(src, "out-image", n1, "in-image")
        g.connect(n1, "out-image", n2, "in-image")
        g.connect(n2, "out-image", n3, "in-image")
        g.connect(n3, "out-image", n4, "in-image")
        const graph = g.build() as unknown as Graph
        const log = await mount(graph, [n4.id])
        const pipe = dragBoardState.pipe!
        pipe.play()
        await wallSleep(500)
        const tPlay = Date.now()
        await wallSleep(1500)
        const playing = log.count(n4.id, tPlay, Date.now())
        const drag = await dragParam(src.id, "scale", span(1500))
        const dragged = log.count(n4.id, drag.t0, drag.t1)
        pipe.pause()
        await settleAfterRelease(drag.t1, log, [n4.id], { capMs: 1500 })
        console.log(`[upstream-drag-edges] playing: end ${playing} changes in 1.5 s, ${dragged} while also dragged (${paced(drag)})`)
        expect(drag.paramChanges).toBeGreaterThan(50)
        expect(playing).toBeGreaterThanOrEqual(6)
        expect(dragged).toBeGreaterThanOrEqual(6)
        // Paused, the board comes to rest: no node is left waiting.
        const t = Date.now()
        await wallSleep(500)
        expect(log.count(n4.id, t, Date.now())).toBe(0)
        const states = pipe.engine.getState().nodeStates
        for (const n of graph.nodes) expect(states.get(n.id)).not.toBe("dirty")
    })

    // An Image node with no feed keeps the picture it shows. Run while its
    // source held no output (cleared for the tick, still to run), it stored
    // that picture under "no input", and the next such run got it back: the
    // old colour flashed on the board mid-drag. Settles out of order (#1513)
    // did the same. A picture the source itself has gone back to (the slider
    // meets a value again, from the cache) is current, not older.
    test("a source cleared for each play tick and dragged: the Image under it never shows an older picture again", { timeout: 60000 }, async () => {
        const g = new FixtureBuilder()
        const src = g.addNode({ type: "noise", x: 250, y: 200, label: "Source", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 512, height: 512 } as never })
        const img = g.addNode({ type: "image", x: 650, y: 200, label: "Image" })
        g.connect(src, "out-image", img, "in-image")
        const graph = g.build() as unknown as Graph
        const log = await mount(graph, [img.id])
        const pipe = dragBoardState.pipe!
        const made: string[] = []
        const shown: string[] = []
        const older: string[] = []
        const textureOf = (outputs: unknown) => (JSON.stringify(outputs) ?? "").match(/"textureId":"([^"]*)"/)?.[1]
        pipe.engine.on("nodeComplete", (r: { nodeId: string, outputs: unknown }) => {
            const list = r.nodeId === src.id ? made : r.nodeId === img.id ? shown : null
            const id = textureOf(r.outputs)
            if (!list || !id || list[list.length - 1] === id) return
            if (list === shown && shown.includes(id) && made[made.length - 1] !== id) older.push(id)
            list.push(id)
        })
        pipe.engine.setNodeFilterTimeDependency(src.id, true)
        pipe.play()
        await wallSleep(300)
        const drag = await dragParam(src.id, "scale", span(3000))
        pipe.pause()
        await settleAfterRelease(drag.t1, log, [img.id], { capMs: 1500 })
        console.log(`[upstream-drag-edges] cleared each tick: source ${made.length} pictures, Image ${shown.length}, ${older.length} older shown again (${paced(drag)})`)
        expect(drag.paramChanges).toBeGreaterThan(50)
        expect(shown.length).toBeGreaterThanOrEqual(20)
        expect(older).toEqual([])
        await expectFinal(graph, [img.id])
    })
})
