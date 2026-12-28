// View transitions: F, Action Bar recalls, Reset Zoom and node fits move
// smoothly when the "Animate Transitions" setting is on (default on in the
// app; NodeGraph's own default is off, as tests and embedders expect).
//
// Pinned here:
//   - the path math (viewTransition.ts): exact endpoints, log-space zoom,
//     the van Wijk zoom-out on a far pan, distance-paced duration;
//   - the final view equals the instant jump, to the bit;
//   - any other input takes over from the current point with no jump
//     (a scroll, a pointer gesture, another shortcut);
//   - the setting off is the instant jump;
//   - frame work is transform-only: no NodeGraph render while the camera
//     moves, one at the end, nothing after;
//   - a node fit commits at once and only what is shown eases.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, pressKey, getRect, primaryModifier, pointerSequence } from "./framework"
import { NodeGraphWithProviders, getNodeGraphDebugState, selectNodes, clearSelection } from "./node-graph-utils"
import { planViewTransition, easeOutCubic, transitionDurationMs, rectPathLength, VIEW_TRANSITION_MAX_MS, setViewTransitionClock, getNodeGraphRenderCount } from "../src/node-graph"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"

// Helpers

const CONTAINER = { width: 1280, height: 800 }

/** The transitions' clock in these tests (setViewTransitionClock): the frame
 *  timestamp also counts the real time each rendered frame takes, which
 *  moves with machine load, so progress would too. */
let clockMs = 0

/** Install the test clock for one describe's tests (hooks registered at
 *  module scope never run in this framework). */
function useTestClock(): void {
    beforeEach(() => {
        clockMs = 0
        setViewTransitionClock(() => clockMs)
    })
    afterEach(() => setViewTransitionClock(null))
}

/** One display frame: the clock moves, then a real App::Update runs the
 *  frame callbacks (advanceFrames only ticks timers). */
function frame(ms = 16): void {
    clockMs += ms
    magerie.advanceTime(ms)
    magerie.forceRender()
    flushAll()
}

function frames(n: number, ms = 16): void {
    for (let i = 0; i < n; i++) frame(ms)
}

function renderCount(): number {
    return getNodeGraphRenderCount()
}

/** Two nodes, both on screen at the start (a click selects them), apart
 *  enough that framing one pans and zooms a long way. */
function createGraph(): Graph {
    return {
        nodes: [
            { id: "near", type: "noise", x: 100, y: 100, width: 160, height: 80, label: "Near", inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }] },
            { id: "far", type: "noise", x: 1000, y: 600, width: 160, height: 80, label: "Far", inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }] },
        ],
        connections: [],
    }
}

interface Mounted {
    bridge: () => GraphCommandBridge
}

function mountBoard(animateTransitions: boolean, actions?: NodeGraphAction[]): Mounted {
    let bridge: GraphCommandBridge | null = null
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={createGraph()}
            animateTransitions={animateTransitions}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            onBridgeReady={(b) => { bridge = b }}
            onAction={actions ? (a: NodeGraphAction) => { actions.push(a) } : undefined}
        />,
    )
    magerie.flushLayout()
    return {
        bridge: () => {
            if (!bridge) throw new Error("bridge not ready")
            return bridge
        },
    }
}

/** Select the far node, and make sure the click landed. */
function selectFar(): void {
    expect(selectNodes(["far"])).toBe(true)
    expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["far"])
}

/** A world rect far off the board: framing it runs a transition at the
 *  full length cap. The test clock includes real time per rendered frame,
 *  so a test that needs a transition still in flight after a few frames
 *  starts this one, not a short F. */
const FAR_RECT = { minX: 60000, minY: -40000, maxX: 60400, maxY: -39800 }

function startLongTransition(m: Mounted): void {
    m.bridge().frameBounds(FAR_RECT)
    frame()
    frame()
}

function liveView(m: Mounted): { x: number; y: number; scale: number } {
    const v = m.bridge().getViewport()
    return { x: v.x, y: v.y, scale: v.scale }
}

/** The view an instant F lands on for the given selection: the reference
 *  every animated run must end on exactly. */
function instantFit(selection: string[]): { x: number; y: number; scale: number } {
    const m = mountBoard(false)
    if (selection.length > 0) expect(selectNodes(selection)).toBe(true)
    pressKey("f", "KeyF")
    return liveView(m)
}

// Path math

describe("view transition - path", () => {
    test("starts and ends exactly on the two views", () => {
        const from = { x: 13.25, y: -40.5, scale: 0.8 }
        const to = { x: -2100.125, y: 977.75, scale: 2.5 }
        const plan = planViewTransition(from, to, CONTAINER)
        expect(plan !== null).toBe(true)
        const end = plan!.sample(1)
        expect(end.x).toBe(to.x)
        expect(end.y).toBe(to.y)
        expect(end.scale).toBe(to.scale)
        const start = plan!.sample(0)
        expect(start.x).toBe(from.x)
        expect(start.scale).toBe(from.scale)
    })

    test("a zoom about a fixed centre moves in log space: halfway is the geometric mean", () => {
        // Same world centre, zoom 0.5 -> 8.
        const cw = CONTAINER.width
        const ch = CONTAINER.height
        const centre = { x: 300, y: 200 }
        const at = (scale: number) => ({ x: cw / 2 - centre.x * scale, y: ch / 2 - centre.y * scale, scale })
        const plan = planViewTransition(at(0.5), at(8), CONTAINER)!
        // easeOutCubic(t) = 0.5 at t = 1 - cbrt(0.5).
        const half = plan.sample(1 - Math.cbrt(0.5))
        expect(Math.abs(half.scale - 2)).toBeLessThan(1e-9)
        // The centre stays put all the way.
        const world = (v: { x: number; y: number; scale: number }) => ({ x: (cw / 2 - v.x) / v.scale, y: (ch / 2 - v.y) / v.scale })
        for (const t of [0.1, 0.3, 0.6, 0.9]) {
            const w = world(plan.sample(t))
            expect(Math.abs(w.x - centre.x)).toBeLessThan(1e-6)
            expect(Math.abs(w.y - centre.y)).toBeLessThan(1e-6)
        }
    })

    test("a far pan at one zoom zooms out on the way (smooth zoom-and-pan)", () => {
        const from = { x: 0, y: 0, scale: 1 }
        const to = { x: -20000, y: -9000, scale: 1 }
        const plan = planViewTransition(from, to, CONTAINER)!
        let lowest = Infinity
        for (let t = 0.05; t < 1; t += 0.05) lowest = Math.min(lowest, plan.sample(t).scale)
        expect(lowest).toBeLessThan(0.5)
        // ...and never past either end on the way in.
        for (let t = 0.05; t < 1; t += 0.05) expect(plan.sample(t).scale).toBeLessThanOrEqual(1 + 1e-9)
    })

    test("a far jump stays inside the board's zoom range, and still lands exactly", () => {
        const from = { x: 0, y: 0, scale: 1 }
        const to = { x: -70000, y: 30000, scale: 0.8 }
        // Unbounded, this path zooms out far past the board's minimum.
        const free = planViewTransition(from, to, CONTAINER)!
        let freeLowest = Infinity
        for (let t = 0.02; t < 1; t += 0.02) freeLowest = Math.min(freeLowest, free.sample(t).scale)
        expect(freeLowest).toBeLessThan(0.05)
        const bounded = planViewTransition(from, to, CONTAINER, { minScale: 0.05 })!
        let lowest = Infinity
        for (let t = 0.02; t < 1; t += 0.02) lowest = Math.min(lowest, bounded.sample(t).scale)
        expect(lowest).toBeGreaterThanOrEqual(0.05 * (1 - 1e-9))
        // ...still a zoom-out on the way, not a flat slide.
        expect(lowest).toBeLessThan(0.2)
        const end = bounded.sample(1)
        expect(end.x).toBe(to.x)
        expect(end.y).toBe(to.y)
        expect(end.scale).toBe(to.scale)
    })

    test("duration follows distance: tiny moves are instant, far ones are capped", () => {
        expect(planViewTransition({ x: 0, y: 0, scale: 1 }, { x: 0.2, y: 0, scale: 1 }, CONTAINER)).toBe(null)
        const doubling = planViewTransition({ x: 0, y: 0, scale: 1 }, { x: -640, y: -400, scale: 2 }, CONTAINER)!
        expect(doubling.durationMs).toBeGreaterThan(80)
        expect(doubling.durationMs).toBeLessThan(200)
        const far = planViewTransition({ x: 0, y: 0, scale: 1 }, { x: -900000, y: 0, scale: 0.1 }, CONTAINER)!
        expect(far.durationMs).toBe(VIEW_TRANSITION_MAX_MS)
        expect(transitionDurationMs(1e9)).toBe(VIEW_TRANSITION_MAX_MS)
    })

    test("ease out: fast start, gentle landing", () => {
        expect(easeOutCubic(0)).toBe(0)
        expect(easeOutCubic(1)).toBe(1)
        expect(easeOutCubic(0.1) - easeOutCubic(0)).toBeGreaterThan(easeOutCubic(1) - easeOutCubic(0.9))
    })

    test("a node doubling in size paces like a doubling of zoom", () => {
        const s = rectPathLength({ x: 0, y: 0, width: 100, height: 50 }, { x: -50, y: -25, width: 200, height: 100 })
        expect(Math.abs(s - Math.log(2) / Math.SQRT2)).toBeLessThan(1e-12)
    })
})

// Camera on the board

describe("view transition - F on the board", () => {
    useTestClock()

    test("the animated F lands exactly on the instant F", () => {
        const target = instantFit(["far"])
        // Liveness: the instant jump really moved the view.
        expect(target.x === 0 && target.y === 0 && target.scale === 1).toBe(false)

        const m = mountBoard(true)
        selectFar()
        pressKey("f", "KeyF")
        // Not there yet: the press only starts the transition.
        const first = liveView(m)
        expect(first.x === target.x && first.y === target.y && first.scale === target.scale).toBe(false)

        frames(40)
        const end = liveView(m)
        expect(end.x).toBe(target.x)
        expect(end.y).toBe(target.y)
        expect(end.scale).toBe(target.scale)
        // The rendered state agrees (the settle render ran).
        const dbg = getNodeGraphDebugState().viewport
        expect(dbg.x).toBe(target.x)
        expect(dbg.scale).toBe(target.scale)
    })

    test("the view moves between frames toward the target, without overshoot", () => {
        const m = mountBoard(true)
        m.bridge().frameBounds(FAR_RECT)
        const views: { x: number; y: number; scale: number }[] = []
        for (let i = 0; i < 60; i++) {
            frame()
            const v = liveView(m)
            views.push(v)
            const prev = views[views.length - 2]
            if (prev && prev.x === v.x && prev.y === v.y && prev.scale === v.scale) break
        }
        // The screen offset is not monotone on a zoom-and-pan path; the
        // world point at the centre of the view is: it travels straight to
        // the target's centre.
        const { width: cw, height: ch } = m.bridge().getViewport()
        const centre = (v: { x: number; y: number; scale: number }) => ({ x: (cw / 2 - v.x) / v.scale, y: (ch / 2 - v.y) / v.scale })
        const goal = centre(views[views.length - 1]!)
        // Liveness: the landed view is the far rect's centre.
        expect(Math.abs(goal.x - (FAR_RECT.minX + FAR_RECT.maxX) / 2)).toBeLessThan(1)
        const dist = views.map(v => { const c = centre(v); return Math.hypot(c.x - goal.x, c.y - goal.y) })
        expect(new Set(dist.map(d => Math.round(d))).size).toBeGreaterThan(10)
        for (let i = 1; i < dist.length; i++) expect(dist[i]!).toBeLessThanOrEqual(dist[i - 1]! * (1 + 1e-6) + 1e-3)
    })

    test("transform only: no NodeGraph render while it moves, one at the end, none after", () => {
        const m = mountBoard(true)
        startLongTransition(m)
        const during = renderCount()
        const startX = liveView(m).x
        frames(5)
        // Liveness: the view did move over those frames.
        expect(liveView(m).x).not.toBe(startX)
        expect(renderCount()).toBe(during)
        frames(40)
        const settled = renderCount()
        expect(settled).toBe(during + 1)
        frames(20)
        expect(renderCount()).toBe(settled)
    })

    test("the setting off is the instant jump, on the press", () => {
        const target = instantFit(["far"])
        const m = mountBoard(false)
        selectFar()
        pressKey("f", "KeyF")
        const v = liveView(m)
        expect(v.x).toBe(target.x)
        expect(v.y).toBe(target.y)
        expect(v.scale).toBe(target.scale)
    })

    test("a pinch mid-way takes over from where the view is, with no jump", () => {
        const m = mountBoard(true)
        startLongTransition(m)
        const mid = liveView(m)
        // Liveness: in flight.
        expect(mid.x === 0 && mid.scale === 1).toBe(false)
        // Pinch zoom (both platforms) reads the live view and writes it.
        magerie.injectMagnifyOnElement("node-graph", 0.05)
        flushAll()
        const afterPinch = liveView(m)
        frames(40)
        const later = liveView(m)
        // The transition stopped: the view stays where the pinch put it.
        expect(later.x).toBe(afterPinch.x)
        expect(later.y).toBe(afterPinch.y)
        expect(later.scale).toBe(afterPinch.scale)
        // ...which is one pinch step from where the transition was: no jump.
        expect(Math.abs(afterPinch.scale / mid.scale - 1.05)).toBeLessThan(0.01)
        // The pinch zooms about its centre (the board's centre here): the
        // world point under it is the same before and after.
        const r = getRect("node-graph")
        const px = r.x + r.width / 2
        const py = r.y + r.height / 2
        const worldBefore = { x: (px - mid.x) / mid.scale, y: (py - mid.y) / mid.scale }
        const worldAfter = { x: (px - afterPinch.x) / afterPinch.scale, y: (py - afterPinch.y) / afterPinch.scale }
        expect(Math.abs(worldAfter.x - worldBefore.x)).toBeLessThan(0.01 / mid.scale)
        expect(Math.abs(worldAfter.y - worldBefore.y)).toBeLessThan(0.01 / mid.scale)
    })

    test("a second F mid-way starts from the current point and lands on its own target", () => {
        const want = instantFit(["far"])
        const m = mountBoard(true)
        selectFar()
        startLongTransition(m)
        const mid = liveView(m)
        // F on the selection while the long jump is in flight.
        pressKey("f", "KeyF")
        // Started from the current point: the press itself moves nothing.
        const atPress = liveView(m)
        expect(atPress.x).toBe(mid.x)
        expect(atPress.y).toBe(mid.y)
        expect(atPress.scale).toBe(mid.scale)
        frames(40)
        const end = liveView(m)
        // F's target does not depend on where the view starts: the instant
        // F from the opening view is the reference.
        expect(end.x).toBe(want.x)
        expect(end.y).toBe(want.y)
        expect(end.scale).toBe(want.scale)
    })

    test("a pointer press mid-way stops the view where it is", () => {
        const m = mountBoard(true)
        startLongTransition(m)
        // Liveness: still moving.
        const before = liveView(m)
        frame()
        expect(liveView(m).x).not.toBe(before.x)
        // A middle-button press starts a pan and captures the pointer.
        const rect = getRect("node-graph")
        pointerSequence([{ type: "down", x: rect.x + 600, y: rect.y + 500, button: 1 }])
        const pressed = liveView(m)
        frames(10)
        const held = liveView(m)
        expect(held.x).toBe(pressed.x)
        expect(held.scale).toBe(pressed.scale)
        pointerSequence([{ type: "up", x: rect.x + 600, y: rect.y + 500, button: 1 }])
    })
})

describe("view transition - Action Bar recall", () => {
    useTestClock()

    test("the framing second press animates and lands on the instant result", () => {
        const recall = (animate: boolean): { m: Mounted; v: () => { x: number; y: number; scale: number } } => {
            const m = mountBoard(animate)
            selectFar()
            magerie.injectKey("1", "Digit1", { modifiers: primaryModifier() })
            flushAll()
            clearSelection()
            magerie.injectKey("1", "Digit1")
            flushAll()
            magerie.injectKey("1", "Digit1")
            flushAll()
            return { m, v: () => liveView(m) }
        }
        const instant = recall(false).v()
        expect(instant.x === 0 && instant.scale === 1).toBe(false)

        const { v } = recall(true)
        const atPress = v()
        expect(atPress.x === instant.x && atPress.scale === instant.scale).toBe(false)
        frames(40)
        const end = v()
        expect(end.x).toBe(instant.x)
        expect(end.y).toBe(instant.y)
        expect(end.scale).toBe(instant.scale)
    })
})

describe("view transition - agents land at once", () => {
    test("an MCP-style frameBounds with animate:false is instant even with the setting on", () => {
        const m = mountBoard(true)
        m.bridge().frameBounds({ minX: 4000, minY: 2600, maxX: 4160, maxY: 2680 }, { animate: false })
        const v = liveView(m)
        const dbg = getNodeGraphDebugState().viewport
        expect(v.x).toBe(dbg.x)
        expect(v.scale).toBe(dbg.scale)
        expect(v.x === 0).toBe(false)
    })
})

// Node fits

// A text node fits to its text.
describe("view transition - node fit", () => {
    useTestClock()

    const FIT_CODE = Array.from({ length: 30 }, (_v, i) => `let line${i} = ${i}`).join("\n")

    function mountFit(animate: boolean, actions: NodeGraphAction[]): Mounted {
        let bridge: GraphCommandBridge | null = null
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{
                    nodes: [{
                        id: "text-a", type: "text", x: 200, y: 150, width: 320, height: 160, label: "Text",
                        inputs: [], outputs: [{ id: "out", name: "Text", type: "text" }],
                        params: { text: FIT_CODE },
                    }],
                    connections: [],
                }}
                animateTransitions={animate}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onBridgeReady={(b) => { bridge = b }}
                onAction={(a: NodeGraphAction) => { actions.push(a) }}
            />,
        )
        magerie.flushLayout()
        return { bridge: () => bridge! }
    }

    function bodyRect() {
        return getRect("node-text-a")
    }

    test("commits at once, shows the old rect first, eases, and ends on the instant result", () => {
        const instantActions: NodeGraphAction[] = []
        const ref = mountFit(false, instantActions)
        ref.bridge().selectAll()
        ref.bridge().imageFitRatio()
        flushAll()
        const want = instantActions.find(a => a.type === "resizeNodes")
        expect(want !== undefined).toBe(true)
        const wantRect = bodyRect()

        const actions: NodeGraphAction[] = []
        const m = mountFit(true, actions)
        m.bridge().selectAll()
        const before = bodyRect()
        m.bridge().imageFitRatio()
        flushAll()
        // The document has the fitted size from the press: same action.
        const got = actions.find(a => a.type === "resizeNodes")
        expect(JSON.stringify(got)).toBe(JSON.stringify(want))
        // ...while the node is still shown at its old rect (no flash).
        const shown0 = bodyRect()
        expect(shown0.height).toBe(before.height)
        expect(shown0.width).toBe(before.width)

        const lo = Math.min(before.height, wantRect.height)
        const hi = Math.max(before.height, wantRect.height)
        const between = new Set<number>()
        for (let i = 0; i < 40; i++) {
            frame()
            const h = bodyRect().height
            if (h > lo + 0.5 && h < hi - 0.5) between.add(Math.round(h))
        }
        expect(between.size).toBeGreaterThan(3)
        const end = bodyRect()
        expect(end.x).toBe(wantRect.x)
        expect(end.y).toBe(wantRect.y)
        expect(end.width).toBe(wantRect.width)
        expect(end.height).toBe(wantRect.height)
    })

    test("the setting off fits on the press", () => {
        const actions: NodeGraphAction[] = []
        const m = mountFit(false, actions)
        m.bridge().selectAll()
        const before = bodyRect()
        m.bridge().imageFitRatio()
        flushAll()
        expect(bodyRect().height === before.height).toBe(false)
    })

    test("a second fit press mid-way leaves the node on its fitted rect", () => {
        const actions: NodeGraphAction[] = []
        const m = mountFit(true, actions)
        m.bridge().selectAll()
        const before = bodyRect()
        m.bridge().imageFitRatio()
        flushAll()
        frames(2)
        // Already fitted: the second press changes nothing, and the first
        // transition still lands on the committed rect.
        m.bridge().imageFitRatio()
        flushAll()
        frames(40)
        const end = bodyRect()
        expect(end.height === before.height).toBe(false)
    })
})

// A Frame's Alt+Shift+F (#759)

// Alt+Shift+F on a Frame is a centre-anchored Scale: the frame AND its members
// scale together. The members and the outline render outside the slot
// (BoardVectorContent, FrameChromeLayer), so easing the slot alone would show
// a growing body around members that had already jumped. All three ease.
describe("view transition - Frame Alt+Shift+F (#759)", () => {
    useTestClock()

    const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    // A 200x100 frame whose output is 1000x500: Alt+Shift+F scales it 2.5x
    // about its centre (400, 250), to 500x250 at (150, 125). One red square
    // member around the centre: 40x40 before, 100x100 after.
    function graph(): Graph {
        return {
            nodes: [{
                id: "vf1", type: "vectorFrame", x: 300, y: 200, width: 200, height: 100, label: "vf1",
                inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
                // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
                params: { width: 200, height: 100, outputWidth: 1000, outputHeight: 500, backgroundColor: "#ffffff" },
            }],
            connections: [],
            annotations: {
                strokes: [], images: [], texts: [],
                // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
                paths: [{ id: "sq", frameId: "vf1", closed: true, anchors: [A(380, 230), A(420, 230), A(420, 270), A(380, 270)], style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 } }],
            },
        }
    }

    function mountFrame(animate: boolean, actions: NodeGraphAction[]): Mounted {
        let bridge: GraphCommandBridge | null = null
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph()}
                animateTransitions={animate}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onBridgeReady={(b) => { bridge = b }}
                onAction={(a: NodeGraphAction) => { actions.push(a) }}
            />,
        )
        magerie.flushLayout()
        return { bridge: () => bridge! }
    }

    /** The window point of world (x, y): the slot at its committed (300, 200). */
    let origin = { x: 0, y: 0 }
    function red(wx: number, wy: number): boolean {
        magerie.forceRender()
        const p = magerie.readPixel(Math.round(origin.x + wx), Math.round(origin.y + wy))
        return !!p && p.r > 200 && p.g < 80 && p.b < 80
    }
    const rectOf = (id: string) => { const r = getRect(id); return { x: r.x, y: r.y, width: r.width, height: r.height } }

    test("the outline and the members ease with the body, from the old size to the committed one", () => {
        const instant: NodeGraphAction[] = []
        const ref = mountFrame(false, instant)
        ref.bridge().selectAll()
        ref.bridge().imageRealSize()
        flushAll()
        const want = instant.find(a => a.type === "resizeNodes")
        expect(want !== undefined).toBe(true)
        const wantBody = rectOf("node-vf1")
        const wantChrome = rectOf("frame-chrome-vf1")

        const actions: NodeGraphAction[] = []
        const m = mountFrame(true, actions)
        const body0 = rectOf("node-vf1")
        origin = { x: body0.x - 300, y: body0.y - 200 }
        const chrome0 = rectOf("frame-chrome-vf1")
        // Liveness: the square is drawn where the document has it, and the
        // probe point (world 440, 250) is off it now and on it once scaled.
        expect(red(400, 250)).toBe(true)
        expect(red(440, 250)).toBe(false)
        m.bridge().selectAll()
        m.bridge().imageRealSize()
        flushAll()
        // The document has the scale from the press: the same action.
        const got = actions.find(a => a.type === "resizeNodes")
        expect(JSON.stringify(got)).toBe(JSON.stringify(want))
        // ...while all three pieces still show the old frame (no flash).
        expect(rectOf("node-vf1")).toEqual(body0)
        expect(rectOf("frame-chrome-vf1")).toEqual(chrome0)
        expect(red(440, 250)).toBe(false)
        expect(red(418, 250)).toBe(true)

        // In between: the outline passes through sizes between the two, and
        // the square's right edge (420 -> 450) passes the probe at 435.
        const widths = new Set<number>()
        let probeRedAt = -1
        for (let i = 0; i < 40; i++) {
            frame()
            const c = rectOf("frame-chrome-vf1")
            expect(Math.abs(c.width - rectOf("node-vf1").width) < 0.5).toBe(true)
            if (c.width > chrome0.width + 0.5 && c.width < wantChrome.width - 0.5) widths.add(Math.round(c.width))
            if (probeRedAt < 0 && red(435, 250)) probeRedAt = i
        }
        expect(widths.size).toBeGreaterThan(3)
        expect(probeRedAt).toBeGreaterThan(0)
        // Landed exactly on the instant result.
        expect(rectOf("node-vf1")).toEqual(wantBody)
        expect(rectOf("frame-chrome-vf1")).toEqual(wantChrome)
        expect(red(440, 250)).toBe(true)
        expect(red(445, 295)).toBe(true)
    })

    test("the setting off scales on the press", () => {
        const actions: NodeGraphAction[] = []
        const m = mountFrame(false, actions)
        const body0 = rectOf("node-vf1")
        origin = { x: body0.x - 300, y: body0.y - 200 }
        m.bridge().selectAll()
        m.bridge().imageRealSize()
        flushAll()
        expect(rectOf("frame-chrome-vf1").width).toBe(500)
        expect(red(440, 250)).toBe(true)
    })
})
