// THE RULE across the wire + alt-click sugar (#467 K2)
//
// A param driven by a Curve node keeps a LIVE control: interacting with it
// writes a point at the playhead into the CURVE's params (paramChange on
// the curve node, never the driven node). Alt-click on an aligned-port
// param creates a wired Curve node in one gesture (addNodeWithConnection,
// one undo entry). Both flows are driven through the real NodeGraph
// harness with production-prefixed port ids.

import React from "react"
import { describe, test, expect, mountTestHarness, clickAt, getElement, elementExists, dragFromTo, advanceFrames, settle } from "./framework"
import { actionLog } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { setEnvelopePointAt } from "../src/pipeline-core"
import { PlaybackStore } from "../src/pipeline"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { TitleBar } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import type { TitleBarAction } from "../src/panels/types"

function storeAt(t: number): PlaybackStore {
    const store = new PlaybackStore()
    store.update({ ...store.getSnapshot(), currentTime: t })
    return store
}

// Point-write primitive

describe("setEnvelopePointAt (#467 K2)", () => {
    test("inserts sorted; a write at an existing t UPDATES that point", () => {
        let pts = setEnvelopePointAt([], 3, 30)
        pts = setEnvelopePointAt(pts, 1, 10)
        expect(pts).toEqual([{ t: 1, v: 10 }, { t: 3, v: 30 }])
        pts = setEnvelopePointAt(pts, 3.0000001, 99)  // within eps: update, not insert
        expect(pts.length).toBe(2)
        expect(pts[1].v).toBe(99)
    })
})

// THE RULE: drags write into the curve at the playhead

describe("playhead-write across the wire (#467 K2)", () => {
    test("pressing the driven slider writes a point into the CURVE node", async () => {
        const blur = createGraphNode({ type: "blur", x: 420, y: 140, id: "b1" })
        const curve = createGraphNode({
            type: "curve", x: 80, y: 140, id: "c1",
            params: { points: [{ t: 0, v: 10 }], duration: 5, vMin: 0, vMax: 100 },
        })
        const graph: Graph = {
            nodes: [blur, curve],
            connections: [{
                id: "w1",
                fromNodeId: "c1", fromPortId: "c1-out-value",
                toNodeId: "b1", toPortId: "b1-in-param-radius",
            }],
        }
        const actions = actionLog<NodeGraphAction>()
        const store = storeAt(2)
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
                playbackStore={store}
            />,
        )
        await settle("elementExists('param-track-b1-radius')", () => elementExists("param-track-b1-radius"))

        // A drag on the slider track is a full write gesture (interim while
        // it moves, final on up; a press alone writes nothing). End at ~75%
        // of the 0..100 track.
        const rect = getElement("param-track-b1-radius")!.getScreenRect()
        const y = rect.y + rect.height / 2
        dragFromTo(rect.x + rect.width * 0.75 - 8, y, rect.x + rect.width * 0.75, y)

        const paramChanges = actions.ofType("paramChange")
        expect(paramChanges.length).toBeGreaterThan(0)
        // Every write landed on the CURVE's points — none on the blur.
        expect(paramChanges.every(a => a.nodeId === "c1" && a.paramKey === "points")).toBe(true)
        const final = paramChanges[paramChanges.length - 1]
        expect(final.interim).toBeFalsy()
        const pts = final.value as Array<{ t: number; v: number }>
        // The original t=0 point survives; the write landed at the playhead
        // (t=2) with a value from the pressed track position (~75 of 0..100;
        // wide tolerance for handle-inset math).
        expect(pts.length).toBe(2)
        expect(pts[0]).toEqual({ t: 0, v: 10 })
        expect(pts[1].t).toBe(2)
        expect(Math.abs(pts[1].v - 75)).toBeLessThan(10)

        // Second gesture at a scrubbed playhead: keyframes ACCUMULATE
        // (review round: nodeMap refreshes between gestures, so the second
        // write must build on the committed 2-point curve, not clobber it).
        store.update({ ...store.getSnapshot(), currentTime: 3.5 })
        dragFromTo(rect.x + rect.width * 0.25 - 8, y, rect.x + rect.width * 0.25, y)
        const later = actions.ofType("paramChange")
        const final2 = later[later.length - 1]
        const pts2 = final2.value as Array<{ t: number; v: number }>
        expect(pts2.length).toBe(3)
        expect(pts2.map(p => p.t)).toEqual([0, 2, 3.5])
        expect(Math.abs(pts2[2].v - 25)).toBeLessThan(10)
    })
})

// Alt-click sugar

describe("alt-click curve sugar (#467 K2)", () => {
    test("alt-click creates a wired, seeded Curve node once; second alt-click focuses it", async () => {
        const blur = createGraphNode({ type: "blur", x: 420, y: 140, id: "b1", params: { radius: 12, quality: "medium" } })
        const graph: Graph = { nodes: [blur], connections: [] }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
                playbackStore={storeAt(1.5)}
            />,
        )
        await settle("elementExists('param-track-b1-radius')", () => elementExists("param-track-b1-radius"))

        const rect = getElement("param-track-b1-radius")!.getScreenRect()
        clickAt(rect.x + rect.width / 2, rect.y + rect.height / 2, { modifiers: magerie.Modifier.Alt })

        const adds = actions.ofType("addNodeWithConnection")
        expect(adds.length).toBe(1)
        const added = adds[0]
        // Seeded at the playhead with the current static value; window from
        // the slider's own range (0..100).
        expect(added.node.type).toBe("curve")
        expect(added.node.params?.points).toEqual([{ t: 1.5, v: 12 }])
        expect(added.node.params?.vMin).toBe(0)
        expect(added.node.params?.vMax).toBe(100)
        expect(added.connection.fromPortId).toBe(`${added.node.id}-out-value`)
        expect(added.connection.toPortId).toBe("b1-in-param-radius")
        // No accidental slider write rode the alt-click.
        expect(actions.ofType("paramChange").some(a => a.nodeId === "b1" && a.paramKey === "radius")).toBe(false)

        // Second alt-click: the param is now curve-driven — focus, don't mint.
        clickAt(rect.x + rect.width / 2, rect.y + rect.height / 2, { modifiers: magerie.Modifier.Alt })
        expect(actions.ofType("addNodeWithConnection").length).toBe(1)
    })

    test("alt-click on the param PORT DOT creates the wired curve too", async () => {
        const blur = createGraphNode({ type: "blur", x: 420, y: 140, id: "b1", params: { radius: 7, quality: "medium" } })
        const graph: Graph = { nodes: [blur], connections: [] }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
                playbackStore={storeAt(0)}
            />,
        )
        await settle("elementExists('port-b1-b1-in-param-radius')", () => elementExists("port-b1-b1-in-param-radius"))

        const dot = getElement("port-b1-b1-in-param-radius")!.getScreenRect()
        clickAt(dot.x + dot.width / 2, dot.y + dot.height / 2, { modifiers: magerie.Modifier.Alt })

        const adds = actions.ofType("addNodeWithConnection")
        expect(adds.length).toBe(1)
        const added = adds[0]
        expect(added.node.type).toBe("curve")
        expect(added.node.params?.points).toEqual([{ t: 0, v: 7 }])
        expect(added.connection.toPortId).toBe("b1-in-param-radius")
        // No connection drag started from the alt-click on the dot.
        expect(actions.ofType("addConnection").length > 0).toBe(false)
    })
})

// Transport scrub (#467 K2 follow-up)

describe("titlebar time scrub (#467 K2 follow-up)", () => {
    test("dragging the paused time readout emits scrubTime actions", async () => {
        // The playback pill only unfurls with non-zero time; seed the store
        // at t=1 (a paused mid-session clock).
        const store = new PlaybackStore()
        store.update({ ...store.getSnapshot(), currentTime: 1 })
        const actions: TitleBarAction[] = []
        mountTestHarness(
            <ThemeProvider>
                <TitleBar
                    documentName="Doc"
                    isDirty={false}
                    onAction={(a) => actions.push(a)}
                    isPlaying={false}
                    playbackStore={store}
                />
            </ThemeProvider>,
        )
        // Let the expand-width transition settle so the scrub target has
        // its real rect.
        advanceFrames(30)
        const ready = await (async () => {
            const start = Date.now()
            while (Date.now() - start < 3000) {
                const r = magerie.findElementByTestId("titlebar-playback-time-scrub")?.getScreenRect()
                if (r && r.width > 0) return true
                await new Promise<void>(res => setTimeout(res, 10))
            }
            return false
        })()
        expect(ready).toBe(true)

        const rect = getElement("titlebar-playback-time-scrub")!.getScreenRect()
        const cy = rect.y + rect.height / 2
        dragFromTo(rect.x + 4, cy, rect.x + 54, cy)   // +50px at 0.02 s/px

        const scrubs = actions.filter((a): a is Extract<TitleBarAction, { type: "scrubTime" }> => a.type === "scrubTime")
        expect(scrubs.length).toBeGreaterThan(0)
        const last = scrubs[scrubs.length - 1]
        // Base t=1 plus ~50px * 0.02 s/px = ~2s; generous tolerance for the
        // drag's step quantization.
        expect(Math.abs(last.time - 2)).toBeLessThan(0.3)
    })

    test("scrub is inert while playing", async () => {
        const store = new PlaybackStore()
        store.update({ ...store.getSnapshot(), currentTime: 1 })
        const actions: TitleBarAction[] = []
        mountTestHarness(
            <ThemeProvider>
                <TitleBar documentName="Doc" isDirty={false} onAction={(a) => actions.push(a)} isPlaying={true} playbackStore={store} />
            </ThemeProvider>,
        )
        advanceFrames(30)
        const rect = getElement("titlebar-playback-time-scrub")!.getScreenRect()
        const cy = rect.y + rect.height / 2
        dragFromTo(rect.x + 4, cy, rect.x + 54, cy)
        expect(actions.some(a => a.type === "scrubTime")).toBe(false)
    })
})
