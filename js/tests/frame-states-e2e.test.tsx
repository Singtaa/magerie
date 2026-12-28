// Frame States P1 e2e (#537): the strip gesture + THE STATES RULE, driven
// through the real NodeGraph like a user.
//
// 1. Selecting a frame shows the strip; "+" materializes base + duplicate
//    (states paramChange with the activeState select riding interim).
// 2. With a non-base state active, a one-motion body drag on a member writes
//    the state's translate override - and NEVER an updateVectorPath (base
//    geometry untouched). Model-level invariants live in
//    frame-states-model.test.tsx; this file pins the gesture wiring.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, drag, elementExists, expectElement, advanceFrames, getPathBounds, getElement, pointerSequence } from "./framework"
import { NodeGraphWithProviders, selectNode, boxSelect, getLivePathBounds, hideFrameContents, showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { NodeGraphAction } from "../src/node-graph/types"
import { applyGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, TextObject } from "../src/graph-model"
import type { FrameState } from "../src/node-types"

/**
 * Wait for the preview ticker, which runs on the WALL clock: advancing the
 * virtual frame clock fires the interval but leaves Date.now() where it was,
 * so a loop that only calls advanceFrames measures however long the loop
 * itself happened to take. That was enough while every tick re-rendered
 * NodeGraph; it stopped being enough when playback moved off React
 * (hooks/useFramePlaybackLane).
 */
async function waitForPlayback(pred: () => boolean, budgetMs = 1500): Promise<boolean> {
    const end = Date.now() + budgetMs
    while (Date.now() < end) {
        if (pred()) return true
        await new Promise(r => setTimeout(r, 25))
        flushAll()
    }
    return pred()
}


function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, ...extraParams },
    }
}

function memberPath(id: string, cx: number, cy: number, frameId: string): VectorPath {
    return {
        id,
        anchors: [{ x: cx, y: cy, inDx: 0, inDy: 0, outDx: 10, outDy: 0 }],
        closed: false,
        style: { fill: "none", stroke: "#fff", strokeWidth: 4 },
        frameId,
    }
}

/** A closed, FILLED square member - unambiguous hit target for drag tests. */
function memberRect(id: string, x: number, y: number, size: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)],
        closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId,
    }
}

function lastParamChange(log: NodeGraphAction[], key: string) {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "paramChange" && a.paramKey === key) return a
    }
    return undefined
}

describe("frame states e2e - strip", () => {
    test("selecting the frame shows the strip; + materializes base + duplicate", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], paths: [memberPath("m1", 150, 150, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} activeDesignTool={null} />,
        )
        flushAll()

        expect(selectNode("vf1")).toBe(true)
        flushAll()
        // The strip lives in the pill's States panel (#538 UX redesign) -
        // chrome never covers the canvas. Open the tab first.
        click("vector-frame-tab-states-vf1")
        flushAll()
        // The Animate tab (#632): an unanimated Frame shows the two choice
        // cards; picking States IS the first action (it sets the mode) and
        // reveals the strip with its discoverable +. The cards do not come
        // back afterwards - the mode is picked once.
        expectElement("frame-animate-choice-vf1").toHaveNonZeroSize()
        click("frame-animate-mode-states-vf1")
        flushAll()
        expect(lastParamChange(log, "animationMode")?.value).toBe("states")
        expect(elementExists("frame-animate-choice-vf1")).toBe(false)
        // NOTE: pill panels render BELOW the node root by design, which the
        // toBeVisible ancestor-clip heuristic misreads - assert size instead.
        expectElement("frame-states-add-vf1").toHaveNonZeroSize()

        click("frame-states-add-vf1")
        flushAll()

        const statesWrite = lastParamChange(log, "states")
        expect(statesWrite).toBeTruthy()
        const states = statesWrite!.value as FrameState[]
        expect(states.length).toBe(2)
        expect(Object.keys(states[0].overrides).length).toBe(0)
        // Selection of the new state is FINAL (reaches the UI - the strip
        // must highlight the new thumb) and transient (never undo history).
        const activeWrite = lastParamChange(log, "activeState")
        expect(activeWrite?.value).toBe(1)
        expect(activeWrite?.interim).toBe(false)
        expect((activeWrite as { transient?: boolean } | undefined)?.transient).toBe(true)

        // Strip re-rendered with both thumbs.
        expectElement("frame-states-thumb-vf1-0").toHaveNonZeroSize()
        expectElement("frame-states-thumb-vf1-1").toHaveNonZeroSize()
    })
})

describe("frame states e2e - THE STATES RULE", () => {
    test("body drag in a non-base state writes the override, never base geometry", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 100, "vf1")] },
        }
        // Identity viewport, so the world coords below are screen coords.
        // Pointer dispatch does apply the board's pan and zoom to a member;
        // path-gestures.test.tsx drives one at other viewports (#922 L1).
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()

        // One-motion body drag on the member, at its world centre (the screen
        // centre at this viewport; pathScreenPoint finds it at any other).
        const sx = 200  // world center of the 100x100 member rect at (150,150)
        const sy = 200
        expect(magerie.hitTestPath(sx, sy).includes("vector-path-m1")).toBe(true)
        const boundsAtRest = getPathBounds("vector-path-m1")
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + 40, y: sy + 20 },
        ])
        // LIVE FOLLOW (field test 2026-08-08): mid-gesture, before release,
        // the displayed path must already have moved - no snap-on-release.
        const boundsMidDrag = getPathBounds("vector-path-m1")
        expect(boundsMidDrag).toBeTruthy()
        expect(Math.abs(boundsMidDrag!.x - boundsAtRest!.x) > 1).toBe(true)
        pointerSequence([{ type: "up", x: sx + 40, y: sy + 20 }])

        // The commit wrote state 1's translate override with the total delta...
        const statesWrite = lastParamChange(log, "states")
        expect(statesWrite).toBeTruthy()
        expect(statesWrite!.interim).toBe(false)
        // Screen deltas divide by board scale in the gesture, so assert the
        // scale-agnostic facts: a positive translate with the 2:1 drag ratio.
        const s1 = (statesWrite!.value as FrameState[])[1]
        const t = s1.overrides.m1?.transform?.translate
        expect(t).toBeTruthy()
        expect(t!.x > 0).toBe(true)
        expect(t!.y > 0).toBe(true)
        expect(Math.abs(t!.x / t!.y - 2) < 0.01).toBe(true)
        // ...and base geometry was NEVER touched.
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
    })
})

describe("frame states e2e - play preview", () => {
    test("transport shows with 2+ states; play animates the member on-board", async () => {
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.1, overrides: {} },
            {
                id: "s1", holdSec: 0.1, overrides: {
                    m1: {
                        transform: {
                            pivot: { x: 0, y: 0 },
                            translate: { x: 120, y: 0 },
                            scale: { x: 1, y: 1 },
                            rotation: 0,
                        },
                    },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 0, loop: true })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 60, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool={null} />,
        )
        flushAll()

        // Transport lives in the pill's States panel: select + open the tab.
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-states-vf1")
        flushAll()
        expectElement("frame-transport-vf1").toHaveNonZeroSize()
        const before = getPathBounds("vector-path-m1")
        expect(before).toBeTruthy()

        click("frame-play-vf1")
        flushAll()
        // Pump real frames so the ~33ms preview ticker fires and the
        // evaluated overrides re-render the committed path mid-transition.
        const moved = () => { const now = getLivePathBounds("m1"); return !!now && Math.abs(now.x - before!.x) > 1 }
        expect(await waitForPlayback(moved)).toBe(true)

        // Toggling again stops the preview (member returns to a held state
        // on the next data pass rather than continuing to advance).
        click("frame-play-vf1")
        flushAll()
    })

    // #670: the ticker's clock is a seam, the way painting's is (#667).
    //
    // Before it, the preview measured elapsed time with Date.now(). A host
    // driving its own clock - the demo recorder advances 16.7ms of virtual
    // time per frame while spending ~100ms of wall on each - saw the
    // animation run at the ratio between the two, so two takes of one shot
    // did not match: 67 of 76 frames across the animated segment differed.
    // With the seam, all 876 frames of two takes are byte-identical although
    // one ran in 58s of wall and the other in 110s.
    //
    // The test asserts the property that makes that true: the pose is a
    // function of the SUPPLIED clock and of nothing else. The wall clock is
    // held still throughout, so a pose that moved with it would move here.
    test("#670: the preview pose follows the supplied clock, not the wall", async () => {
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.1, overrides: {} },
            {
                id: "s1", holdSec: 0.1, overrides: {
                    m1: {
                        transform: {
                            pivot: { x: 0, y: 0 },
                            translate: { x: 120, y: 0 },
                            scale: { x: 1, y: 1 },
                            rotation: 0,
                        },
                    },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 0, loop: true })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 60, "vf1")] },
        }
        // A clock the test owns outright. Starts at an arbitrary epoch so a
        // stray Date.now() cannot pass by coincidence.
        let clockMs = 5_000_000
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool={null} previewClock={() => clockMs} />,
        )
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-states-vf1")
        flushAll()
        const before = getPathBounds("vector-path-m1")
        expect(before).toBeTruthy()

        click("frame-play-vf1")
        flushAll()

        /** Let the ~33ms ticker fire without moving the supplied clock. */
        const pumpTicks = async () => {
            for (let i = 0; i < 6; i++) {
                await new Promise(r => setTimeout(r, 25))
                advanceFrames(2)
                flushAll()
            }
        }

        // 1. Wall time passes, the supplied clock does not: the pose is still
        //    the play-start pose. This is the half that used to fail.
        await pumpTicks()
        const held = getLivePathBounds("m1")
        expect(held).toBeTruthy()
        expect(Math.abs(held!.x - before!.x) < 1).toBe(true)

        // 2. Move the supplied clock into the transition and the pose moves.
        clockMs += 900
        await pumpTicks()
        const moved = getLivePathBounds("m1")
        expect(moved).toBeTruthy()
        expect(Math.abs(moved!.x - before!.x) > 1).toBe(true)

        // 3. The SAME clock value gives the SAME pose, which is the property
        //    a reproducible take rests on.
        const atT = moved!.x
        await pumpTicks()
        const again = getLivePathBounds("m1")
        expect(again).toBeTruthy()
        expect(Math.abs(again!.x - atT) < 0.001).toBe(true)

        click("frame-play-vf1")
        flushAll()
    })
})

// #550 A3 - per-state PRESENTATION for the selected member.
//
// The eye (A1) and the opacity slider are two halves of ONE override record,
// so they share a home: the inspector right of the Frame. Board selection is
// what feeds the block - the list mirrors its clicks into it, so picking a
// member on the canvas and picking its row land in the same place.
describe("frame states e2e - per-state presentation (#550)", () => {
    test("selected member gets a per-state eye + opacity; both write overrides, base geometry untouched", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 60, "vf1")] },
        }
        // The pointer: the inspector is the vector overlay's, off under a
        // paint tool (null).
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} activeDesignTool="pointer" />,
        )
        flushAll()

        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        // Liveness + the real precondition: the tree rendered, and with NO
        // member selected there is nothing to author.
        expectElement("vfrow-m1").toHaveNonZeroSize()
        expect(elementExists("frame-member-presentation-vf1")).toBe(false)

        click("vfrow-m1")
        flushAll()
        expectElement("frame-member-presentation-vf1").toHaveNonZeroSize()

        // Eye -> `visible` in the ACTIVE state only: one hideLockVectorItems
        // (#1009), which writes the state's override in an animated Frame.
        click("frame-member-eye-vf1")
        flushAll()
        const eye = log.filter(a => a.type === "hideLockVectorItems").pop()
        expect(eye).toEqual({ type: "hideLockVectorItems", items: [{ kind: "path", id: "m1" }], visible: false })
        const afterEye = applyGraphAction(graph, eye!).nodes[0].params!.states as FrameState[]
        expect(afterEye[1].overrides.m1?.visible).toBe(false)
        expect(afterEye[0].overrides.m1).toBeUndefined()

        // Opacity -> `opacity` in the ACTIVE state. Absolute drag mode maps
        // the pointer-down position onto the 0..1 range, so grabbing the
        // track mid-way lands well under the default 1.
        drag("frame-member-opacity-vf1", -30, 0)
        flushAll()
        const afterOpacity = lastParamChange(log, "states")!.value as FrameState[]
        const o = afterOpacity[1].overrides.m1?.opacity
        expect(typeof o).toBe("number")
        expect(o!).toBeLessThan(1)
        expect(o!).toBeGreaterThanOrEqual(0)
        expect(afterOpacity[0].overrides.m1).toBeUndefined()

        // Never a geometry write - presentation is an override, always.
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
    })
})

// #550 A4 - group moves. The gesture only ever reports the path under the
// cursor; the rest of the selection follows by the same delta, and each path
// routes by ITS OWN frame state (override vs geometry).
describe("frame states e2e - group move (#550 A4)", () => {
    test("dragging one of two selected members moves BOTH as state overrides, in one write", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1 })],
            connections: [],
            annotations: {
                strokes: [],
                paths: [memberRect("m1", 150, 150, 60, "vf1"), memberRect("m2", 250, 150, 60, "vf1")],
            },
        }
        // Identity viewport, so world coords are screen coords (see THE
        // STATES RULE test above). A Path's layout rect is not its shape, so
        // drag(id) cannot aim at it; dragPath can (#922 L1).
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()
        hideFrameContents()

        // Box-select both members, then drag one of them. The dashed
        // highlights are the liveness gate: without a real 2-path selection
        // this test would pass for free on the single-path code path.
        boxSelect(40, 40, 460, 460)
        flushAll()
        expectElement("vector-path-selection-m1").toHaveNonZeroSize()
        expectElement("vector-path-selection-m2").toHaveNonZeroSize()

        const sx = 180   // world centre of m1 (60x60 at 150,150)
        const sy = 180
        expect(magerie.hitTestPath(sx, sy).includes("vector-path-m1")).toBe(true)
        const m2AtRest = getPathBounds("vector-path-m2")
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + 40, y: sy + 25 },
        ])
        // The COMPANION follows live, mid-gesture - the whole point of A4.
        const m2MidDrag = getPathBounds("vector-path-m2")
        expect(m2MidDrag).toBeTruthy()
        expect(Math.abs(m2MidDrag!.x - m2AtRest!.x) > 1).toBe(true)
        pointerSequence([{ type: "up", x: sx + 40, y: sy + 25 }])

        // ONE states write carries BOTH members (not one action per path).
        const write = lastParamChange(log, "states")
        expect(write).toBeTruthy()
        const states = write!.value as FrameState[]
        const t1 = states[1].overrides.m1?.transform?.translate
        const t2 = states[1].overrides.m2?.transform?.translate
        expect(t1).toBeTruthy()
        expect(t2).toBeTruthy()
        // Same delta for both, pointing the way the drag went.
        expect(Math.abs(t1!.x - t2!.x) < 0.01).toBe(true)
        expect(Math.abs(t1!.y - t2!.y) < 0.01).toBe(true)
        expect(t1!.x > 0 && t1!.y > 0).toBe(true)
        // Base geometry untouched; base state untouched.
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
        expect(Object.keys(states[0].overrides).length).toBe(0)

        // The group stays selected after the move (a drag is not a re-pick).
        expectElement("vector-path-selection-m2").toHaveNonZeroSize()
    })

    test("a base-state group move writes geometry once, on release only", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { activeState: 0 })],
            connections: [],
            annotations: {
                strokes: [],
                paths: [memberRect("m1", 150, 150, 60, "vf1"), memberRect("m2", 250, 150, 60, "vf1")],
            },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()
        hideFrameContents()

        boxSelect(40, 40, 460, 460)
        flushAll()
        expectElement("vector-path-selection-m1").toHaveNonZeroSize()
        expectElement("vector-path-selection-m2").toHaveNonZeroSize()

        const sx = 180
        const sy = 180
        expect(magerie.hitTestPath(sx, sy).includes("vector-path-m1")).toBe(true)
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + 40, y: sy + 25 },
        ])
        pointerSequence([{ type: "up", x: sx + 40, y: sy + 25 }])

        // moveSelection is a DELTA action and the reducer applies everything
        // it sees, so exactly ONE lands (per-move interims would stack).
        const moves = log.filter(a => a.type === "moveSelection")
        expect(moves.length).toBe(1)
        const mv = moves[0] as unknown as { pathIds?: string[]; dx: number; dy: number; interim: boolean }
        expect(mv.interim).toBe(false)
        expect((mv.pathIds ?? []).slice().sort()).toEqual(["m1", "m2"])
        // A member drag moves members, never the frame that contains them.
        expect((mv as unknown as { nodeIds: string[] }).nodeIds).toEqual([])
        expect(mv.dx > 0 && mv.dy > 0).toBe(true)
        // Base state = geometry, so no per-state override was written.
        expect(lastParamChange(log, "states")).toBe(undefined)
    })
})

// P6b (#542): framed text renders INSIDE the frame's group - clipped and
// interleaved with paths - and its moves follow THE STATES RULE.
function memberText(id: string, x: number, y: number, frameId: string): TextObject {
    return { id, x, y, text: "Hello", fontFamily: "Helvetica", fontSize: 20, color: "#ffffff", frameId }
}

describe("frame text members e2e (#542 P6b)", () => {
    test("framed text is CLIPPED by its frame; wild text at the same spot is not", () => {
        // Two identical blocks OUTSIDE the frame rect (which spans x 100..400):
        // one a member, one wild. Only the member should vanish, which is only
        // true if it renders inside the frame's clip box rather than in the
        // flat text layer. Geometric containment can't tell those apart -
        // clipping can.
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { clipContents: true })],
            connections: [],
            annotations: {
                strokes: [],
                paths: [memberRect("m1", 150, 150, 60, "vf1")],
                texts: [
                    memberText("t1", 450, 200, "vf1"),
                    { ...memberText("t2", 450, 260, "vf1"), frameId: undefined } as TextObject,
                ],
            },
        }
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />,
        )
        flushAll()

        // Liveness: the wild block really did render at that spot, so the
        // member's absence below means CLIPPED, not "text never rendered".
        expectElement("text-object-t2").toBeVisible()
        expectElement("text-object-t1").not.toBeVisible()
        // ...and the frame's clip container is the thing doing it.
        expectElement("vector-clip-vf1").toHaveNonZeroSize()
    })

    test("a text object's own rotation renders on the board, matching the raster", () => {
        // The raster has always been able to rotate a block (paintTextMember
        // reads `rotation`); if the board ignores it, a bake stops matching
        // the preview. Rotating a wide block changes its on-screen WIDTH,
        // which is the cheapest observable proof it was applied.
        const mk = (id: string, rotation?: number): TextObject => ({
            ...memberText(id, 140, 160, "vf1"), text: "wide enough to measure", rotation,
        })
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [], texts: [mk("t1"), { ...mk("t2", 90), y: 260 }] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />,
        )
        flushAll()

        const flatRect = getElement("text-object-t1")?.getScreenRect()
        const turnedRect = getElement("text-object-t2")?.getScreenRect()
        expect(flatRect).toBeTruthy()
        expect(turnedRect).toBeTruthy()
        // Liveness: the unrotated block really is wide (so "narrow" below
        // means rotated, not "text failed to render").
        expect(flatRect!.width > 60).toBe(true)
        // A quarter turn puts that width on the vertical axis.
        expect(turnedRect!.width < flatRect!.width / 2).toBe(true)
    })

    test("moving framed text in a non-base state writes the override, never geometry", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [], texts: [memberText("t1", 160, 240, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()

        const r = getElement("text-object-t1")?.getScreenRect()
        expect(r).toBeTruthy()
        const sx = r!.x + r!.width / 2
        const sy = r!.y + r!.height / 2
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + 45, y: sy + 20 },
        ])
        pointerSequence([{ type: "up", x: sx + 45, y: sy + 20 }])

        const write = lastParamChange(log, "states")
        expect(write).toBeTruthy()
        const states = write!.value as FrameState[]
        const t = states[1].overrides.t1?.transform?.translate
        expect(t).toBeTruthy()
        expect(t!.x > 0 && t!.y > 0).toBe(true)
        expect(Object.keys(states[0].overrides).length).toBe(0)
        // Base geometry untouched: no positional updateTextObject landed.
        expect(log.some(a => a.type === "updateTextObject" && (a as { x?: number }).x !== undefined)).toBe(false)
    })
})

// FIELD BUG (2026-08-15): after moving a member in a non-base state, the whole
// board went dead to the Pointer tool - no clicks, no drags, not even the
// frame's own pill - while pan/zoom still worked and switching to the Brush
// tool restored it.
//
// Cause: the member transform overlay (#550 A2) reuses the lasso's
// TransformOverlay, whose input layer covers the ENTIRE graph and swallows
// every press ("we don't want any pointer event to fall through to image-node
// shells underneath"). That is right for the lasso, where transforming
// floating pixels IS a modal gesture, and wrong for a member selection, which
// is just a selection.
describe("frame states - member transform must not make the board modal (#550 A2)", () => {
    test("with a member selected in a non-base state, the rest of the board still takes clicks", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1 })],
            connections: [],
            annotations: {
                strokes: [],
                paths: [memberRect("m1", 150, 150, 60, "vf1"), memberRect("m2", 260, 150, 60, "vf1")],
            },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()

        // Drag m1, which leaves it selected -> the transform overlay mounts.
        const sx = 180
        const sy = 180
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + 30, y: sy + 15 },
        ])
        pointerSequence([{ type: "up", x: sx + 30, y: sy + 15 }])
        // Liveness: the overlay really is up. Without it this test would pass
        // for free on a build where the handles never mount at all.
        expectElement("lasso-transform-bbox").toHaveNonZeroSize()

        // Now the actual claim: a press on the OTHER member still reaches it.
        const before = log.length
        pointerSequence([
            { type: "down", x: 290, y: 180 },
            { type: "move", x: 330, y: 200 },
        ])
        pointerSequence([{ type: "up", x: 330, y: 200 }])
        const wrote = log.slice(before).some(a =>
            a.type === "paramChange" && a.paramKey === "states" &&
            !!((a.value as FrameState[])[1].overrides.m2))
        expect(wrote).toBe(true)
    })
})

describe("frame states - member handles still transform in non-modal mode (#550 A2)", () => {
    test("dragging a corner hit target scales the member's per-state override", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 80, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()

        // Tap-select the member so the handles mount without a move.
        pointerSequence([
            { type: "down", x: 190, y: 190 },
            { type: "up", x: 190, y: 190 },
        ])
        // Liveness: the handle hit targets exist (they replace the board-wide
        // input layer, which must NOT be mounted in this mode).
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()
        expect(elementExists("lasso-transform-input-layer")).toBe(false)

        // Drag the bottom-right corner outward -> scale up.
        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 40, y: cy + 40 },
        ])
        pointerSequence([{ type: "up", x: cx + 40, y: cy + 40 }])

        const write = lastParamChange(log, "states")
        expect(write).toBeTruthy()
        const sc = (write!.value as FrameState[])[1].overrides.m1?.transform?.scale
        expect(sc).toBeTruthy()
        expect(sc!.x > 1).toBe(true)
        expect(sc!.y > 1).toBe(true)
    })
})

// FIELD BUGS (2026-08-15, round 2).
describe("frame states - board preview covers every member kind (#542)", () => {
    test("text animates in the PLAY preview, not just in the bake", async () => {
        // Reported: text moved in the rendered video but sat still on the
        // frame. The preview hook re-derived its own element list and never
        // included text ids, so the evaluator resolved nothing for them.
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.1, overrides: {} },
            {
                id: "s1", holdSec: 0.1, overrides: {
                    t1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 140, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { states: seededStates, activeState: 0, loop: true, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [], texts: [memberText("t1", 140, 200, "vf1")] },
        }
        // Explicit window: this frame reaches (500, 500) world and a shard
        // run's default window can be smaller, which leaves the member
        // unrendered and fails for the wrong reason.
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />,
        )
        flushAll()

        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-states-vf1")
        flushAll()
        const before = getElement("text-object-t1")?.getScreenRect()
        expect(before).toBeTruthy()

        click("frame-play-vf1")
        flushAll()
        const moved = () => { const now = getElement("text-object-t1")?.getScreenRect(); return !!now && Math.abs(now.x - before!.x) > 1 }
        expect(await waitForPlayback(moved)).toBe(true)
        click("frame-play-vf1")
        flushAll()
    })
})

// FIELD BUG (2026-08-15, round 3): handle drags did nothing visible. The
// diagnostic showed the press DID reach the overlay and the override WAS
// written - but with `interim: true`, which skips setNodes by design, so
// nothing redrew; and the commit then wrote back the pre-gesture prop, so the
// drag produced no result at all.
//
// The old test asserted only that a paramChange fired, which was true the
// whole time it was broken. This one asserts what the user actually sees.
describe("frame states - handle drags render live (#550 A2)", () => {
    test("the member redraws DURING a corner drag, and the commit keeps it", () => {
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 80, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()

        pointerSequence([
            { type: "down", x: 190, y: 190 },
            { type: "up", x: 190, y: 190 },
        ])
        const atRest = getPathBounds("vector-path-m1")
        expect(atRest).toBeTruthy()

        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 60 },
        ])

        // MID-DRAG: the member itself must already be bigger. This is the
        // assertion the previous test was missing - an override written with
        // interim never reaches the UI on its own.
        const midDrag = getPathBounds("vector-path-m1")
        expect(midDrag).toBeTruthy()
        expect(midDrag!.width > atRest!.width + 1).toBe(true)

        pointerSequence([{ type: "up", x: cx + 60, y: cy + 60 }])
        // AND THE COMMIT CARRIES THE DRAGGED VALUE. This half was the other
        // failure: onGestureCommit re-sent `memberTransform.transformation`,
        // which was still the PRE-gesture prop (interim never reached the
        // UI), so a finished drag recorded identity. The rendered result
        // after release is not asserted here - this wrapper does not feed
        // emitted actions back into the graph the way the App does.
        const sc = (lastParamChange(log, "states")!.value as FrameState[])[1].overrides.m1?.transform?.scale
        expect(sc).toBeTruthy()
        expect(sc!.x > 1.5).toBe(true)
    })
})

// FIELD BUGS (2026-08-15, round 4). Three separate faults, one report:
//   - a body drag on a SCALED member ran away from the cursor, further the
//     longer you dragged, then snapped into place on release
//   - a handle drag flung the member on the first move
//   - a selected member vanished during playback (only its toolbar moved)
describe("frame states - live preview under an existing override (#550)", () => {
    function scaledGraph(log: NodeGraphAction[]) {
        // state 2 already scales m1 by 2 about its own centre.
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            {
                id: "s1", holdSec: 0.5, overrides: {
                    m1: { transform: { pivot: { x: 90, y: 90 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { states: seededStates, activeState: 1, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 80, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()
        return graph
    }

    test("a body drag moves the member BY THE CURSOR DELTA even when the state scales it", () => {
        const log: NodeGraphAction[] = []
        scaledGraph(log)
        const before = getPathBounds("vector-path-m1")
        expect(before).toBeTruthy()

        // Press the member where it actually DRAWS (scaled about its centre).
        const sx = before!.x + before!.width / 2
        const sy = before!.y + before!.height / 2
        const DX = 60
        const DY = 40
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + DX, y: sy + DY },
        ])

        const mid = getPathBounds("vector-path-m1")
        expect(mid).toBeTruthy()
        // THE CLAIM: displayed movement equals the cursor delta. The old live
        // preview applied the gesture-start override on top of base+delta, so
        // a scale of 2 moved it 2x as far (and it snapped back on release).
        expect(Math.abs((mid!.x - before!.x) - DX) < 2).toBe(true)
        expect(Math.abs((mid!.y - before!.y) - DY) < 2).toBe(true)
        // ...and the size is untouched by a move.
        expect(Math.abs(mid!.width - before!.width) < 2).toBe(true)

        pointerSequence([{ type: "up", x: sx + DX, y: sy + DY }])
    })

    test("a handle drag on a TRANSLATED member scales about the member, not the frame corner", () => {
        // translateStateOverride leaves the pivot at the identity (0,0), which
        // in world terms is the frame's corner. Feeding that to the overlay
        // scaled everything about the corner and flung the member away.
        const log: NodeGraphAction[] = []
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            {
                id: "s1", holdSec: 0.5, overrides: {
                    m1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 70, y: 50 }, scale: { x: 1, y: 1 }, rotation: 0 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { states: seededStates, activeState: 1, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 80, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph}
                onAction={(a: NodeGraphAction) => log.push(a)}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />,
        )
        flushAll()

        const before = getPathBounds("vector-path-m1")!
        pointerSequence([
            { type: "down", x: before.x + before.width / 2, y: before.y + before.height / 2 },
            { type: "up", x: before.x + before.width / 2, y: before.y + before.height / 2 },
        ])
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()

        // A ONE-PIXEL handle nudge must barely move anything. Scaling about
        // the frame corner instead would jump it by a large fraction of its
        // distance from that corner.
        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 1, y: cy + 1 },
        ])
        const nudged = getPathBounds("vector-path-m1")!
        expect(Math.abs(nudged.x - before.x) < 4).toBe(true)
        expect(Math.abs(nudged.y - before.y) < 4).toBe(true)
        pointerSequence([{ type: "up", x: cx + 1, y: cy + 1 }])
    })
})

describe("frame states - a selected member stays visible during playback (#538)", () => {
    test("play with a member SELECTED still animates the member itself", async () => {
        // Reported: with the path selected, starting playback made the path
        // disappear and only its floating toolbar moved. Playback set
        // suppressAnchorEdit=false, which handed the selected member to the
        // anchor-edit overlay - and that renders it at its BASE position, out
        // of the committed layer the animation draws in.
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.1, overrides: {} },
            {
                id: "s1", holdSec: 0.1, overrides: {
                    m1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 130, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { states: seededStates, activeState: 0, loop: true, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 60, "vf1")] },
        }
        // Explicit window: this frame reaches (500, 500) world, and a shard
        // run's default window can be smaller than a serial one - the member
        // then never renders and the liveness gate fails for the wrong reason.
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />,
        )
        flushAll()

        // Liveness: the member renders in the committed layer to begin with.
        const before = getPathBounds("vector-path-m1")
        expect(before).toBeTruthy()

        // Open the States panel FIRST: selecting the frame node clears any
        // member selection, so doing it after would dissolve the precondition
        // (and the panel stays open once opened, which is the real sequence).
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-states-vf1")
        flushAll()

        // NOW select the member and open its points (a double-click: with the
        // Frame selected too, Enter is the preview's). At the BASE state a
        // path with open points legitimately moves to the anchor-edit
        // overlay, which is why playback has to close them or the animation
        // loses the member.
        pointerSequence([{ type: "down", x: 180, y: 180 }, { type: "up", x: 180, y: 180 }])
        pointerSequence([{ type: "down", x: 180, y: 180 }, { type: "up", x: 180, y: 180 }])
        expect(getPathBounds("vector-path-m1")).toBe(null)   // it IS in the edit overlay

        click("frame-play-vf1")
        flushAll()

        // It must still EXIST (not vanish into the edit overlay) and move.
        expect(getLivePathBounds("m1")).toBeTruthy()
        const moved = () => { const now = getLivePathBounds("m1"); return !!now && Math.abs(now.x - before!.x) > 1 }
        expect(await waitForPlayback(moved)).toBe(true)
        expect(getLivePathBounds("m1")).toBeTruthy()
        click("frame-play-vf1")
        flushAll()
    })
})

// FIELD ROUND 5 (2026-08-16): chrome collisions.
describe("frame states - chrome does not collide or linger (#550 A2)", () => {
    function selectedMemberGraph(activeState: number) {
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.1, overrides: {} },
            {
                id: "s1", holdSec: 0.1, overrides: {
                    m1: { transform: { pivot: { x: 90, y: 90 }, translate: { x: 40, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.6 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400, { states: seededStates, activeState, loop: true, clipContents: false })],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 180, 180, 80, "vf1")] },
        }
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />,
        )
        flushAll()
        return graph
    }

    test("the member's style sits in the inspector right of the Frame, clear of the transform box's rotate handle", () => {
        selectedMemberGraph(1)
        const b = getPathBounds("vector-path-m1")!
        pointerSequence([
            { type: "down", x: b.x + b.width / 2, y: b.y + b.height / 2 },
            { type: "up", x: b.x + b.width / 2, y: b.y + b.height / 2 },
        ])

        // Liveness: both pieces of chrome are up, and a Frame member has no
        // floating bar to collide.
        expectElement("frame-inspector-viewport-vf1").toHaveNonZeroSize()
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        expect(elementExists("vector-style-toolbar")).toBe(false)
        // THE CLAIM: the inspector starts right of the Frame and of the
        // rotate handle, so a rotated box can never cover it.
        const insp = getElement("frame-inspector-viewport-vf1")!.getScreenRect()
        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const f = getElement("node-vf1")!.getScreenRect()
        expect(insp.x >= f.x + f.width).toBe(true)
        expect(insp.x >= rot.x + rot.width).toBe(true)
    })

    test("the transform box disappears during playback", () => {
        // Start on state 2 so the box is available, and open the panel BEFORE
        // selecting the member (selecting the frame clears member selection).
        // A tall window, so the panel opens BELOW the pill: flipped above it,
        // over the frame, it now covers the member, and a press there lands on
        // the panel (#750), not on the member this test needs to select.
        selectedMemberGraph(1)
        magerie.setWindowSize?.(1000, 1300)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        click("vector-frame-tab-states-vf1")
        flushAll()
        const b = getPathBounds("vector-path-m1")!
        pointerSequence([
            { type: "down", x: b.x + b.width / 2, y: b.y + b.height / 2 },
            { type: "up", x: b.x + b.width / 2, y: b.y + b.height / 2 },
        ])
        const hadBox = elementExists("lasso-transform-handle-corner-br")

        click("frame-play-vf1")
        flushAll()
        advanceFrames(5)
        // Liveness first: the box really was up before play (otherwise
        // "gone during playback" is vacuously true).
        expect(hadBox).toBe(true)
        expect(elementExists("lasso-transform-handle-corner-br")).toBe(false)
        click("frame-play-vf1")
        flushAll()
    })
})
