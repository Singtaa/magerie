// One native input dispatch renders once (#784).
//
// Native calls the reconciler's input dispatch runner around each dispatch
// step (src/core/input/InputDispatch.h), and the runner runs the step inside
// one React batch: every setState made by the handlers one dispatch reaches
// (the target, its ancestors while bubbling) renders once, at the end of the
// dispatch, as ReactDOM batches one dispatched event. Before #784 each setState
// rendered on its own, inside the handler: a pen-down on the board was three
// whole-NodeGraph renders, 5-25 ms each on the ASUS box (#784 comments 8531
// and 8535).
//
// Each case below injects exactly one native event and counts the commits it
// made (getCommitCount), after a liveness check that the handlers really ran.
// The click case pins the other half of the rule: the steps a browser
// dispatches as separate events stay separate batches, so a Pressable's
// onPress still sees what its own pointer-up rendered.
//
// The board case is shared with option 2 (docs/pen-down-render-design.md):
// batching takes a pen-down to at most one NodeGraph render; moving the
// per-stroke state off NodeGraph will tighten the same assertion to zero.
//
// The lift cases: the up renders nothing, and a stroke end's deferred updates
// (timers, outside input batching) run as one batch: one board render per lift.

import React, { useEffect, useMemo, useRef, useState } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, advanceFrames, flushAll, pointerSequence } from "./framework"
import { mountTestHarness, getRect, getText, click } from "./framework/utils"
import { getCommitCount } from "../src/reconciler"
import { NodeGraph, createGraphNode, useGraphActions, type Graph, type ToolMode, getNodeGraphRenderCount } from "../src/node-graph"
import type { BrushSettings } from "../src/brush"
import { ActionLog, type Scope } from "../src/actions"

const center = (testId: string) => {
    const r = getRect(testId)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** The commits `inject` made, counted before anything else can flush. */
function commitsDuring(inject: () => void): number {
    const before = getCommitCount()
    inject()
    return getCommitCount() - before
}

function TwoStatesOnDown() {
    const [a, setA] = useState(0)
    const [b, setB] = useState(0)
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="two-states-target"
                style={{ width: 120, height: 80 }}
                onPointerDown={() => { setA(v => v + 1); setB(v => v + 1) }}
            />
            <Text testID="two-states-a">{String(a)}</Text>
            <Text testID="two-states-b">{String(b)}</Text>
        </View>
    )
}

function BubblingDown() {
    const [child, setChild] = useState(0)
    const [parent, setParent] = useState(0)
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="bubble-parent"
                style={{ width: 200, height: 120, padding: 20 }}
                onPointerDown={() => setParent(v => v + 1)}
            >
                <View
                    testID="bubble-child"
                    style={{ width: 80, height: 60 }}
                    onPointerDown={() => setChild(v => v + 1)}
                />
            </View>
            <Text testID="bubble-child-count">{String(child)}</Text>
            <Text testID="bubble-parent-count">{String(parent)}</Text>
        </View>
    )
}

function HoverAcross() {
    const [left, setLeft] = useState(0)
    const [entered, setEntered] = useState(0)
    return (
        <View style={{ flex: 1, flexDirection: "row" }}>
            <View
                testID="hover-a"
                style={{ width: 100, height: 80 }}
                onPointerLeave={() => setLeft(v => v + 1)}
            />
            <View
                testID="hover-b"
                style={{ width: 100, height: 80 }}
                onPointerEnter={() => setEntered(v => v + 1)}
            />
            <Text testID="hover-left">{String(left)}</Text>
            <Text testID="hover-entered">{String(entered)}</Text>
        </View>
    )
}

function KeyTwoStates() {
    const [keys, setKeys] = useState(0)
    const [last, setLast] = useState("")
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="key-two-states"
                focusable
                style={{ width: 120, height: 80 }}
                onKeyDown={(e) => { setKeys(v => v + 1); setLast(e.key) }}
            />
            <Text testID="key-two-count">{String(keys)}</Text>
            <Text testID="key-two-last">{last}</Text>
        </View>
    )
}

/** Each key records which key's passive effect had run when its handler ran
 *  (the shape of useTextEditModel's external-change check). */
function KeyEffectOrder() {
    const [keys, setKeys] = useState(0)
    const [seen, setSeen] = useState(-1)
    const effectRanFor = useRef(0)
    useEffect(() => { effectRanFor.current = keys }, [keys])
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="key-effect-order"
                focusable
                style={{ width: 120, height: 80 }}
                onKeyDown={() => { setSeen(effectRanFor.current); setKeys(v => v + 1) }}
            />
            <Text testID="key-effect-count">{String(keys)}</Text>
            <Text testID="key-effect-seen">{String(seen)}</Text>
        </View>
    )
}

/** The same check for pointer downs: a down and up, then a second down. */
function DownEffectOrder() {
    const [downs, setDowns] = useState(0)
    const [seen, setSeen] = useState(-1)
    const effectRanFor = useRef(0)
    useEffect(() => { effectRanFor.current = downs }, [downs])
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="down-effect-order"
                style={{ width: 120, height: 80 }}
                onPointerDown={() => { setSeen(effectRanFor.current); setDowns(v => v + 1) }}
            />
            <Text testID="down-effect-count">{String(downs)}</Text>
            <Text testID="down-effect-seen">{String(seen)}</Text>
        </View>
    )
}

/** A commit outside any input dispatch (a timer's, a promise's) leaves its
 *  effects pending; a key's handler must still see them. */
let bumpOutsideInput: (() => void) | null = null
function CommitThenKey() {
    const [ticks, setTicks] = useState(0)
    const [seen, setSeen] = useState(-1)
    const effectRanFor = useRef(0)
    useEffect(() => { effectRanFor.current = ticks }, [ticks])
    bumpOutsideInput = () => setTicks(v => v + 1)
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="commit-then-key"
                focusable
                style={{ width: 120, height: 80 }}
                onKeyDown={() => setSeen(effectRanFor.current)}
            />
            <Text testID="commit-then-key-ticks">{String(ticks)}</Text>
            <Text testID="commit-then-key-seen">{String(seen)}</Text>
        </View>
    )
}

function ScrollTwoStates() {
    const [ticks, setTicks] = useState(0)
    const [dy, setDy] = useState(0)
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="scroll-two-states"
                style={{ width: 160, height: 100 }}
                onScroll={(e) => { setTicks(v => v + 1); setDy(e.deltaY) }}
            />
            <Text testID="scroll-two-ticks">{String(ticks)}</Text>
            <Text testID="scroll-two-dy">{String(dy)}</Text>
        </View>
    )
}

/** The native click (`onClick` / `onPress` on a box, run by
 *  Element::HandleClick after the up) reads `released` from its own closure,
 *  so it sees the up handler's setState only if that render landed before the
 *  click ran. */
function ClickAfterUp() {
    const [released, setReleased] = useState(false)
    const seen = useRef<string>("none")
    const [shown, setShown] = useState("none")
    return (
        <View style={{ flex: 1 }}>
            <magerie-box
                testID="click-after-up"
                style={{ width: 120, height: 80 }}
                onPointerUp={() => setReleased(true)}
                onClick={() => { seen.current = released ? "released" : "stale"; setShown(seen.current) }}
            />
            <Text testID="click-after-up-seen">{shown}</Text>
        </View>
    )
}

describe("One native input dispatch renders once (#784)", () => {
    test("a pointer down whose handler sets two states renders once", () => {
        mountTestHarness(<TwoStatesOnDown />)
        const p = center("two-states-target")
        const commits = commitsDuring(() => magerie.injectPointerEvent("down", p.x, p.y))
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        // Liveness: both setStates ran and both reached the screen.
        expect(getText("two-states-a")).toBe("1")
        expect(getText("two-states-b")).toBe("1")
        expect(commits).toBe(1)
    })

    test("a child and its parent setting state in one bubbling down render once", () => {
        mountTestHarness(<BubblingDown />)
        const p = center("bubble-child")
        const commits = commitsDuring(() => magerie.injectPointerEvent("down", p.x, p.y))
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        expect(getText("bubble-child-count")).toBe("1")
        expect(getText("bubble-parent-count")).toBe("1")
        expect(commits).toBe(1)
    })

    test("a move that leaves one element and enters another renders once", () => {
        mountTestHarness(<HoverAcross />)
        const a = center("hover-a")
        const b = center("hover-b")
        pointerSequence([{ type: "move", x: a.x, y: a.y }])
        const commits = commitsDuring(() => magerie.injectPointerEvent("move", b.x, b.y))
        flushAll()
        expect(getText("hover-left")).toBe("1")
        expect(getText("hover-entered")).toBe("1")
        expect(commits).toBe(1)
    })

    test("a key down whose handler sets two states renders once", () => {
        mountTestHarness(<KeyTwoStates />)
        magerie.setFocusByTestId("key-two-states")
        flushAll()
        // injectKey sends the down and the up; only the down has a handler.
        const commits = commitsDuring(() => magerie.injectKey("q", "KeyQ"))
        flushAll()
        expect(getText("key-two-count")).toBe("1")
        expect(getText("key-two-last")).toBe("q")
        expect(commits).toBe(1)
    })

    test("a key's effects have run when the next key's handler runs", () => {
        // In a LegacyRoot a batch's passive effects wait for the next render,
        // which is the next event's batch, after its handlers. The text
        // editors read an effect-synced ref in the handler and put the caret
        // at 0 from the third key on (i6, #784).
        mountTestHarness(<KeyEffectOrder />)
        magerie.setFocusByTestId("key-effect-order")
        flushAll()
        magerie.injectKey("a", "KeyA")
        magerie.injectKey("b", "KeyB")
        flushAll()
        expect(getText("key-effect-count")).toBe("2")
        expect(getText("key-effect-seen")).toBe("1")
    })

    test("a pointer down's effects have run when the next down's handler runs", () => {
        mountTestHarness(<DownEffectOrder />)
        const p = center("down-effect-order")
        pointerSequence([
            { type: "down", x: p.x, y: p.y },
            { type: "up", x: p.x, y: p.y },
            { type: "down", x: p.x, y: p.y },
            { type: "up", x: p.x, y: p.y },
        ])
        expect(getText("down-effect-count")).toBe("2")
        expect(getText("down-effect-seen")).toBe("1")
    })

    test("a key's handler sees the effects of a commit made outside input", () => {
        // A LegacyRoot leaves a sync commit's passive effects pending; the
        // key's dispatch runs them before its handlers (CodeNode's debounced
        // commit, then a keystroke).
        mountTestHarness(<CommitThenKey />)
        magerie.setFocusByTestId("commit-then-key")
        flushAll()
        bumpOutsideInput?.()
        magerie.injectKey("k", "KeyK")
        flushAll()
        expect(getText("commit-then-key-ticks")).toBe("1")
        expect(getText("commit-then-key-seen")).toBe("1")
    })

    test("a scroll whose handler sets two states renders once", () => {
        mountTestHarness(<ScrollTwoStates />)
        const commits = commitsDuring(() => magerie.injectScrollOnElement("scroll-two-states", 0, -40))
        flushAll()
        expect(getText("scroll-two-ticks")).toBe("1")
        expect(getText("scroll-two-dy")).not.toBe("0")
        expect(commits).toBe(1)
    })

    test("the click after an up still sees what the up rendered", () => {
        mountTestHarness(<ClickAfterUp />)
        const p = center("click-after-up")
        pointerSequence([
            { type: "down", x: p.x, y: p.y },
            { type: "up", x: p.x, y: p.y },
        ])
        // Liveness: the click ran at all ("none" otherwise).
        expect(getText("click-after-up-seen")).not.toBe("none")
        expect(getText("click-after-up-seen")).toBe("released")
    })
})

const PEN: BrushSettings = {
    size: 15,
    color: { r: 0.1, g: 0.11, b: 0.14 },
    opacity: 1.0,
    spacing: 0.05,
    blendMode: "normal",
}

describe("A pen-down renders the board at most once (#784)", () => {
    test("one pen-down on an image node is at most one NodeGraph render", () => {
        const img = createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 })
        mountTestHarness(
            <View style={{ flex: 1 }}>
                <NodeGraph initialGraph={{ nodes: [img], connections: [] }} toolMode="brush" brushSettings={PEN} />
            </View>
        )
        advanceFrames(2)
        const renders = () => getNodeGraphRenderCount()
        expect(getText("debug-brush-stroking")).toBe("false")
        const p = center("node-img1")

        const before = renders()
        pointerSequence([{ type: "down", x: p.x, y: p.y }], { flush: "none" })
        const during = renders() - before
        // Liveness: the press really started a stroke.
        expect(getText("debug-brush-stroking")).toBe("true")

        pointerSequence([{ type: "up", x: p.x, y: p.y }], { flush: "none" })
        advanceFrames(2)
        // Before #784: four renders on a node's first stroke (setBrushStroking,
        // quickShape's begin, the paint overlay bump, and the begin bump for
        // the session the first dab creates; Mac, 2026-10-11). Option 2
        // tightens this to 0.
        expect(during).toBeLessThanOrEqual(1)
    })
})

// A lift renders the board once. The up's own dispatch rendered it for
// QuickShape's phase (nothing reads it), then each deferred update (the
// cursor flag, onPaintStroke, the overlay bump) was a 0 ms timer, each its
// own render: four per lift, 17-30 + 8-11 ms of them on Windows (try/931).
describe("A pen lift renders the board once", () => {
    const LIFT_PEN = { pressure: 1, tiltX: 0.0001, tiltY: 0 }

    /** The app's onPaintStroke writes the painted node's params, a board
     *  render; this host re-renders the board the same way. */
    function LiftHost({ node, onPainted }: { node: ReturnType<typeof createGraphNode>; onPainted: () => void }) {
        const [, setPainted] = useState(0)
        const graph = useRef({ nodes: [node], connections: [] }).current
        return (
            <View style={{ flex: 1 }}>
                <NodeGraph initialGraph={graph} toolMode="brush" brushSettings={PEN}
                    onPaintStroke={() => { onPainted(); setPainted(v => v + 1) }} />
            </View>
        )
    }

    /** Board renders in the down's dispatch, the up's, and the frames after it. */
    function liftRenders(type: "image" | "brush"): { down: number; up: number; after: number } {
        let painted = 0
        const node = type === "image"
            ? createGraphNode({ type, id: "n1", x: 100, y: 100, width: 200, height: 200 })
            : createGraphNode({ type, id: "n1", x: 100, y: 100 })
        mountTestHarness(<LiftHost node={node} onPainted={() => { painted++ }} />)
        advanceFrames(2)
        const r = getRect(type === "image" ? "node-n1" : "playback-image-n1")
        const y = r.y + r.height / 2
        const renders = () => getNodeGraphRenderCount()
        const atDown = renders()
        pointerSequence([{ type: "down", x: r.x + r.width * 0.2, y, ...LIFT_PEN }], { flush: "none" })
        const down = renders() - atDown
        for (let i = 1; i <= 8; i++) {
            pointerSequence([{ type: "move", x: r.x + r.width * (0.2 + 0.6 * i / 8), y, ...LIFT_PEN }], { flush: "none" })
            advanceFrames(1)
        }
        // Liveness: a stroke is in progress at the lift.
        expect(getText("debug-brush-stroking")).toBe("true")
        const before = renders()
        pointerSequence([{ type: "up", x: r.x + r.width * 0.8, y, ...LIFT_PEN }], { flush: "none" })
        const up = renders() - before
        advanceFrames(3)
        const after = renders() - before - up
        // Liveness: the deferred updates ran, the cursor flag and the commit.
        expect(getText("debug-brush-stroking")).toBe("false")
        expect(painted).toBe(1)
        return { down, up, after }
    }

    // The down too: closing an omni menu that is not open was a same-value set
    // React ran NodeGraph for before bailing out (the old probe text hid it).
    test("a lift on an image node", () => {
        const { down, up, after } = liftRenders("image")
        expect(`down ${down}, up ${up}, after ${after}`).toBe("down 0, up 0, after 1")
    })

    test("a lift on a brush node's preview", () => {
        const { down, up, after } = liftRenders("brush")
        expect(`down ${down}, up ${up}, after ${after}`).toBe("down 0, up 0, after 1")
    })

    // The board's own share of a lift is none (#784, extended to the lift): the
    // stroke end's overlay bump rendered all of NodeGraph for the painted slot
    // and the open Layers popover's thumbnail, which now listen to the node's
    // paint signal. This host renders nothing for onPaintStroke.
    test("the board's own share is none; the open Layers thumbnail shows the stroke", () => {
        const RED: BrushSettings = { ...PEN, size: 30, color: { r: 1, g: 0, b: 0 } }
        let painted = 0
        const img = createGraphNode({ type: "image", id: "n1", x: 100, y: 100, width: 200, height: 200 })
        const tool: { set?: (t: ToolMode) => void } = {}
        // Select mode first: the Layers badge shows on a selected node, and a
        // brush-mode click paints.
        function Host() {
            const [toolMode, setToolMode] = useState<ToolMode>("select")
            tool.set = setToolMode
            return (
                <View style={{ flex: 1 }}>
                    <NodeGraph initialGraph={{ nodes: [img], connections: [] }} toolMode={toolMode} brushSettings={RED}
                        onPaintStroke={() => { painted++ }} />
                </View>
            )
        }
        mountTestHarness(<Host />)
        advanceFrames(2)
        expect(click("node-n1")).toBe(true)
        advanceFrames(2)
        expect(click("node-layers-badge-n1")).toBe(true)
        advanceFrames(2)
        tool.set!("brush")
        flushAll()
        advanceFrames(2)
        const target = magerie.getRegisteredTestIds().find(id => id.startsWith("layer-thumb-target-"))
        if (!target) throw new Error("the Layers popover did not open")
        const thumbId = `layer-thumb-${target.slice("layer-thumb-target-".length)}`
        const thumbHasRed = () => {
            if (!magerie.isTestIdInTree(thumbId)) return false
            magerie.forceRender()
            const t = getRect(thumbId)
            for (let y = Math.round(t.y); y < t.y + t.height; y++) {
                const p = magerie.readPixel(Math.round(t.x + t.width / 2), y)
                if (p && p.r > 150 && p.g < 80 && p.b < 80) return true
            }
            return false
        }
        // Liveness: no red before the stroke.
        expect(thumbHasRed()).toBe(false)
        const r = getRect("node-n1")
        const y = r.y + r.height / 2
        pointerSequence([{ type: "down", x: r.x + r.width * 0.2, y, ...LIFT_PEN }], { flush: "none" })
        for (let i = 1; i <= 8; i++) {
            pointerSequence([{ type: "move", x: r.x + r.width * (0.2 + 0.6 * i / 8), y, ...LIFT_PEN }], { flush: "none" })
            advanceFrames(1)
        }
        expect(getText("debug-brush-stroking")).toBe("true")
        const renders = () => getNodeGraphRenderCount()
        const before = renders()
        pointerSequence([{ type: "up", x: r.x + r.width * 0.8, y, ...LIFT_PEN }], { flush: "none" })
        advanceFrames(3)
        // Liveness: the stroke ended and committed.
        expect(getText("debug-brush-stroking")).toBe("false")
        expect(painted).toBe(1)
        expect(renders() - before).toBe(0)
        expect(thumbHasRed()).toBe(true)
    })
})

// An undo append re-rendered the whole board (#943): NodeGraph forced a render
// on every action-log change for the History popover, open or not. The
// readers subscribe themselves now: the open popover's slot and the probe.
// The history hooks did the same to their owner, the App's GraphContentArea,
// for undo state nothing there reads at render: 2.5-4.6 ms inside each image
// lift's append on Windows (lane8).
describe("An action-log append renders no board (#943)", () => {
    const renders = () => getNodeGraphRenderCount()
    const append = (log: ActionLog, scope: Scope) => log.append({
        id: `t-${Math.random()}`, scope, kind: "graph-snapshot", label: "Test",
        timestamp: Date.now(), apply: () => {}, revert: () => {},
    })

    function withImage(run: (log: ActionLog) => void) {
        const log = new ActionLog()
        try {
            const img = createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 })
            mountTestHarness(
                <View style={{ flex: 1 }}>
                    <NodeGraph initialGraph={{ nodes: [img], connections: [] }} actionLog={log} />
                </View>
            )
            advanceFrames(2)
            run(log)
        } finally {
            mountTestHarness(<View />)
            log.release()
        }
    }

    test("no History popover open: the board does not re-render", () => {
        withImage(log => {
            const before = renders()
            append(log, "node:img1")
            flushAll()
            advanceFrames(1)
            // Liveness: the append landed, and the probe (its own subscriber) shows it.
            expect(getText("debug-history-cursors")).toBe(JSON.stringify({ "node:img1": { applied: 1, total: 1 } }))
            expect(renders() - before).toBe(0)
        })
    })

    test("the history's owner does not re-render", () => {
        let renders = 0
        let log: ActionLog | null = null
        function Owner() {
            renders++
            log = useGraphActions(useMemo(() => ({ nodes: [], connections: [] }), [])).actionLog
            return <View testID="history-owner" />
        }
        try {
            mountTestHarness(<Owner />)
            flushAll()
            const before = renders
            append(log!, "node:img1")
            flushAll()
            // Liveness: the append landed.
            expect(log!.getState().undoCount).toBe(1)
            expect(renders - before).toBe(0)
        } finally {
            mountTestHarness(<View />)
        }
    })

    test("an open History popover still tracks the append", () => {
        withImage(log => {
            expect(click("node-img1")).toBe(true)
            advanceFrames(2)
            expect(click("node-timelapse-badge-img1")).toBe(true)
            advanceFrames(2)
            const play = () => magerie.findElementByTestId("history-play")?.getStyle("opacity")
            // Nothing to play yet.
            expect(play()).toBeCloseTo(0.3, 3)
            append(log, "node:img1")
            flushAll()
            advanceFrames(1)
            expect(play()).toBeCloseTo(1, 3)
        })
    })
})

// The board's debug probe (19-26 hidden Texts) rendered with every NodeGraph
// render in the shipped app too, where nothing can read it: the bindings that
// read testIDs exist only under --test / --dev-ui.
describe("The board's debug probe mounts only on the test surface", () => {
    test("no magerie.testSurface (a shipped app): no probe", () => {
        const mount = () => {
            mountTestHarness(<View />)
            const img = createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 })
            mountTestHarness(
                <View style={{ flex: 1 }}>
                    <NodeGraph initialGraph={{ nodes: [img], connections: [] }} />
                </View>
            )
            advanceFrames(1)
        }
        const surface = magerie as { testSurface?: true }
        const saved = surface.testSurface
        try {
            mount()
            expect(magerie.isTestIdInTree("debug-render-count")).toBe(true)
            surface.testSurface = undefined
            mount()
            // Liveness: the board rendered.
            expect(magerie.isTestIdInTree("node-img1")).toBe(true)
            expect(magerie.isTestIdInTree("debug-render-count")).toBe(false)
        } finally {
            surface.testSurface = saved
            mountTestHarness(<View />)
        }
    })
})

// Every graph the host hands down rendered the board twice: once for the new
// prop, then again when NodeGraph's sync effect copied it into its own state
// (lane8b, Windows: the brush lift's scheduler commit, NodeGraph:#1 [4]->[4],
// 7.2-12.4 ms, after every previewStroke write).
describe("A graph handed down renders the board once", () => {
    test("one NodeGraph render and one commit; the board shows the change", () => {
        let hand: ((update: (g: Graph) => Graph) => void) | null = null
        function Host() {
            const [graph, setGraph] = useState<Graph>(() => ({
                nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 }), createGraphNode({ type: "blur", id: "b1", x: 400, y: 100 })],
                connections: [],
            }))
            hand = setGraph
            return <View style={{ flex: 1 }}><NodeGraph initialGraph={graph} /></View>
        }
        try {
            mountTestHarness(<Host />)
            advanceFrames(2)
            const x0 = getRect("node-b1").x
            const renders = () => getNodeGraphRenderCount()
            const before = renders()
            const commits = getCommitCount()
            hand!(g => ({ ...g, nodes: g.nodes.map(n => n.id === "b1" ? { ...n, x: n.x + 100 } : n) }))
            flushAll()
            advanceFrames(2)
            // Liveness: the board moved the node.
            expect(getRect("node-b1").x).toBeGreaterThan(x0 + 50)
            expect({ renders: renders() - before, commits: getCommitCount() - commits }).toEqual({ renders: 1, commits: 1 })
        } finally {
            mountTestHarness(<View />)
        }
    })
})
