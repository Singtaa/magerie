// Frame Keyframes K-P1 (#632): the Animate panel driven through the
// production chain. Segment-first flow, scrub -> transient playhead write,
// body drag at the scrubbed playhead -> keys appear on the sheet, the
// property diamond toggles a hold key, easing chips write the segment ease,
// Delete removes the selection, loop / fps write settings, States convert,
// the refused reverse toasts, Enter / , . / [ ] shortcuts, and the Space
// TAP plays while held Space still pans. Layout audit + WCAG on the panel.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    click,
    elementExists,
    expectElement,
    getElement,
    getText,
    getPathBounds,
    auditLayout,
    advanceFrames,
    pointerSequence,
} from "./framework"
import { Pressable } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, getLivePathBounds } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes, FrameState } from "../src/node-types"

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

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

const TWO_KEYS: FrameKeyframes = {
    tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } },
    playhead: 0,
}

function mount(params: Record<string, unknown>, log: NodeGraphAction[]) {
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 400, 300, params)],
        connections: [],
        annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 100, "vf1")] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => log.push(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />,
    )
    flushAll()
}

function openAnimate() {
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    click("vector-frame-tab-states-vf1")
    flushAll()
}

describe("frame keyframes panel - pick-once flow", () => {
    test("an unanimated Frame shows the two choice cards; Keyframes reveals the timeline", () => {
        const log: NodeGraphAction[] = []
        mount({}, log)
        openAnimate()
        expectElement("frame-animate-choice-vf1").toHaveNonZeroSize()
        expect(elementExists("frame-kf-ruler-vf1")).toBe(false)
        expect(elementExists("frame-states-add-vf1")).toBe(false)
        click("frame-animate-mode-keyframes-vf1")
        flushAll()
        expect(lastParamChange(log, "animationMode")?.value).toBe("keyframes")
        expectElement("frame-kf-ruler-vf1").toHaveNonZeroSize()
        expectElement("frame-kf-empty-vf1").toHaveNonZeroSize()
        // The picker is gone once the mode is set - it is a once-per-Frame
        // decision, not permanent chrome at the top of every open (#632 field
        // 2026-09-13). With no keys yet, going back to States is still legal,
        // so the bottom row is the switch rather than the reason it is not.
        expect(elementExists("frame-animate-choice-vf1")).toBe(false)
        expectElement("frame-animate-switch-vf1").toHaveNonZeroSize()
        // One member row, collapsed; the tab badge shows nothing until a key lands.
        expectElement("frame-kf-row-m1-vf1").toHaveNonZeroSize()
        expect(elementExists("frame-states-count-vf1")).toBe(false)
        // Layout + legibility of the panel.
        expect(auditLayout("frame-kf-panel-vf1").filter(i => i.severity === "error")).toHaveLength(0)
        expectElement("frame-kf-readout-vf1").toMeetWCAG("AA")
    })

    test("scrubbing the ruler writes the playhead TRANSIENT (no undo entry) once on release", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0 } }, log)
        openAnimate()
        const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
        const x0 = r.x + 20
        const y = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: x0, y },
            { type: "move", x: x0 + 40, y },
        ])
        // Mid-drag: no param write yet (the board follows through the scrub
        // channel), but the NEEDLE and the readout already moved (field
        // 2026-09-10: they used to sit on the committed param until release,
        // which read as "I can only click, not scrub").
        expect(lastParamChange(log, "keyframes")).toBe(undefined)
        expect(getText("frame-kf-readout-vf1").startsWith("f0 ")).toBe(false)
        const needleMid = getElement("frame-kf-playhead-vf1")!.getScreenRect().x
        expect(needleMid - r.x > 30).toBe(true)
        pointerSequence([{ type: "up", x: x0 + 40, y }])
        const w = lastParamChange(log, "keyframes")
        expect(w).toBeTruthy()
        expect((w as { transient?: boolean }).transient).toBe(true)
        expect(((w!.value as FrameKeyframes).playhead ?? 0) > 0).toBe(true)
        // The readout follows.
        expect(getText("frame-kf-readout-vf1").startsWith("f0 ")).toBe(false)
    })

    test("dragging a key retimes it (field 2026-09-10: keys did not drag)", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { ...TWO_KEYS, fps: 10 } }, log)
        openAnimate()
        click("frame-kf-expand-m1-vf1")
        flushAll()
        const k = getElement("frame-kf-key-m1-translate-1000-vf1")!.getScreenRect()
        const cx = k.x + k.width / 2, cy = k.y + k.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy },
        ])
        pointerSequence([{ type: "up", x: cx + 60, y: cy }])
        const w = lastParamChange(log, "keyframes")!
        expect(w.interim).toBe(false)
        const times = (w.value as FrameKeyframes).tracks.m1.translate!.map(kk => kk.t)
        expect(times[0]).toBe(0)
        expect(times[1] > 1).toBe(true)
        // Snapped to the 10 fps grid.
        expect(Math.abs(times[1] * 10 - Math.round(times[1] * 10)) < 1e-6).toBe(true)
    })

    test("a body drag at a scrubbed playhead writes keys with the panel open", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { tracks: {}, playhead: 1 } }, log)
        openAnimate()
        // Drag the member (raw-world hit region, see frame-keyframes-e2e).
        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "move", x: 240, y: 220 },
            { type: "up", x: 240, y: 220 },
        ])
        const kf = lastParamChange(log, "keyframes")!.value as FrameKeyframes
        expect(kf.tracks.m1.translate!.length).toBe(2)
        // HARNESS NOTE: a gesture's paramChange is applied by the PARENT
        // (App) and comes back through initialGraph; this wrapper only logs
        // it, so the sheet's reflection of a drag is pinned from seeded
        // params in the next test, not here.
    })

    test("keys show on the sheet (badge, summary, property row); the diamond toggles a hold", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { ...TWO_KEYS, playhead: 1 } }, log)
        openAnimate()
        // The tab badge counts keyed members; expand shows the Position row
        // with its diamond FILLED at the playhead (a key sits at t=1).
        expect(getText("frame-states-count-vf1")).toBe("1")
        click("frame-kf-expand-m1-vf1")
        flushAll()
        expectElement("frame-kf-row-m1-translate-vf1").toHaveNonZeroSize()
        expectElement("frame-kf-key-m1-translate-1000-vf1").toHaveNonZeroSize()
        expectElement("frame-kf-key-m1-translate-0-vf1").toHaveNonZeroSize()
        // Opacity has no keys: clicking its diamond keys the current value
        // (a hold) with the two-key rule.
        click("frame-kf-label-m1-opacity-vf1")
        flushAll()
        const kf2 = lastParamChange(log, "keyframes")!.value as FrameKeyframes
        expect(kf2.tracks.m1.opacity!.map(k => k.t)).toEqual([0, 1])
        // Click again removes the key at the playhead.
        click("frame-kf-label-m1-opacity-vf1")
        flushAll()
        const kf3 = lastParamChange(log, "keyframes")!.value as FrameKeyframes
        expect(kf3.tracks.m1.opacity!.map(k => k.t)).toEqual([0])
    })

    test("selecting a key shows the easing card; a preset writes the segment ease; Delete removes it", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: TWO_KEYS }, log)
        openAnimate()
        click("frame-kf-expand-m1-vf1")
        flushAll()
        expect(elementExists("frame-kf-ease-vf1")).toBe(false)
        const k = getElement("frame-kf-key-m1-translate-0-vf1")!.getScreenRect()
        pointerSequence([
            { type: "down", x: k.x + k.width / 2, y: k.y + k.height / 2 },
            { type: "up", x: k.x + k.width / 2, y: k.y + k.height / 2 },
        ])
        expectElement("frame-kf-ease-vf1").toHaveNonZeroSize()
        click("frame-kf-ease-hold-vf1")
        flushAll()
        const kf = lastParamChange(log, "keyframes")!.value as FrameKeyframes
        expect(kf.tracks.m1.translate![0].ease).toEqual({ kind: "hold" })
        click("frame-kf-delete-vf1")
        flushAll()
        const kf2 = lastParamChange(log, "keyframes")!.value as FrameKeyframes
        expect(kf2.tracks.m1.translate!.map(kk => kk.t)).toEqual([1])
    })

    test("loop and fps write the settings block", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: TWO_KEYS }, log)
        openAnimate()
        click("frame-kf-loop-vf1")
        flushAll()
        expect((lastParamChange(log, "keyframes")!.value as FrameKeyframes).loop).toBe(false)
        click("frame-kf-gear-vf1")
        flushAll()
        click("frame-kf-fps-24-vf1")
        flushAll()
        expect((lastParamChange(log, "keyframes")!.value as FrameKeyframes).fps).toBe(24)
    })
})

describe("frame keyframes panel - mode switching", () => {
    const seededStates: FrameState[] = [
        { id: "s0", holdSec: 0.5, overrides: {} },
        { id: "s1", holdSec: 0.5, overrides: { m1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 80, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } } } },
    ]

    test("States -> Keyframes offers Convert; converting writes tracks + the explicit mode", () => {
        const log: NodeGraphAction[] = []
        mount({ states: seededStates, activeState: 1 }, log)
        openAnimate()
        expectElement("frame-states-add-vf1").toHaveNonZeroSize()
        // A Frame that already animates has no picker - the switch at the
        // bottom is the way across, and it still asks about the states.
        expect(elementExists("frame-animate-mode-keyframes-vf1")).toBe(false)
        click("frame-animate-switch-vf1")
        flushAll()
        expectElement("frame-animate-convert-vf1").toHaveNonZeroSize()
        click("frame-animate-convert-yes-vf1")
        flushAll()
        const kf = lastParamChange(log, "keyframes")!.value as FrameKeyframes
        expect(kf.tracks.m1.translate!.length >= 3).toBe(true)
        expect(kf.tracks.m1.translate![kf.tracks.m1.translate!.length - 1].v).toEqual({ x: 80, y: 0 })
        expect(lastParamChange(log, "animationMode")?.value).toBe("keyframes")
        expectElement("frame-kf-ruler-vf1").toHaveNonZeroSize()
    })

    test("Keyframes -> States with keys and no states is not OFFERED, and says why", () => {
        mount({ animationMode: "keyframes", keyframes: TWO_KEYS }, [])
        openAnimate()
        // The old flow rendered a clickable "States" that answered with a
        // toast. Now there is nothing to click, and the row carries the
        // reason - no trap, and no silence either.
        expect(elementExists("frame-animate-switch-vf1")).toBe(false)
        expect(elementExists("frame-animate-mode-states-vf1")).toBe(false)
        expectElement("frame-animate-switch-blocked-vf1").toHaveNonZeroSize()
        expectElement("frame-kf-ruler-vf1").toHaveNonZeroSize()
    })

    test("the switch at the bottom moves a States Frame to Keyframes", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "states" }, log)
        openAnimate()
        expectElement("frame-states-add-vf1").toHaveNonZeroSize()
        click("frame-animate-switch-vf1")
        flushAll()
        expect(lastParamChange(log, "animationMode")?.value).toBe("keyframes")
        expectElement("frame-kf-ruler-vf1").toHaveNonZeroSize()
    })

    test("States mode gets the loop toggle too", () => {
        const log: NodeGraphAction[] = []
        mount({ states: seededStates, activeState: 1 }, log)
        openAnimate()
        click("frame-loop-vf1")
        flushAll()
        expect(lastParamChange(log, "loop")?.value).toBe(false)
    })
})

describe("frame keyframes panel - keyboard + Space tap", () => {
    test("Enter plays, , . step frames, [ ] jump between keys", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { ...TWO_KEYS, fps: 10, playhead: 0 } }, log)
        openAnimate()
        const before = getLivePathBounds("m1")!
        magerie.injectKey("Enter", "Enter")
        flushAll()
        // Pump real frames so the ~33ms preview ticker fires.
        let moved = false
        for (let i = 0; i < 60 && !moved; i++) {
            advanceFrames(5)
            const now = getLivePathBounds("m1")
            if (now && Math.abs(now.x - before.x) > 1) moved = true
        }
        expect(moved).toBe(true)
        magerie.injectKey("Enter", "Enter")
        flushAll()
        // Stop LANDS the playhead where playback stopped (transient write),
        // and the needle sits there.
        let w = lastParamChange(log, "keyframes")!
        expect((w as { transient?: boolean }).transient).toBe(true)
        const landed = (w.value as FrameKeyframes).playhead ?? 0
        expect(landed > 0).toBe(true)
        expect(getText("frame-kf-readout-vf1").startsWith(`f${Math.round(landed * 10)} `)).toBe(true)
        magerie.injectKey("[", "BracketLeft")
        flushAll()
        expect((lastParamChange(log, "keyframes")!.value as FrameKeyframes).playhead).toBe(0)

        magerie.injectKey(".", "Period")
        flushAll()
        w = lastParamChange(log, "keyframes")!
        expect(Math.abs(((w.value as FrameKeyframes).playhead ?? 0) - 0.1) < 1e-6).toBe(true)
        expect((w as { transient?: boolean }).transient).toBe(true)
        magerie.injectKey("]", "BracketRight")
        flushAll()
        w = lastParamChange(log, "keyframes")!
        expect((w.value as FrameKeyframes).playhead).toBe(1)
        magerie.injectKey("[", "BracketLeft")
        flushAll()
        w = lastParamChange(log, "keyframes")!
        expect((w.value as FrameKeyframes).playhead).toBe(0)
    })

    test("with a paint tool active, [ ] keep their brush-size meaning on a selected keyframed Frame (#767)", () => {
        // Field 2026-10-09: the brackets went dead while painting. A Frame
        // selected in Keyframes mode registered [ / ] as key-jump callbacks
        // that always consume the key, and stayed armed after a switch to
        // the brush; a Flipbook stands down in brush mode, the Frame did not.
        const log: NodeGraphAction[] = []
        let up = 0
        let down = 0
        function Switchable() {
            const [tool, setTool] = React.useState<"select" | "brush">("select")
            return (
                <>
                    <NodeGraphTestWrapper
                        initialGraph={{
                            nodes: [frame("vf1", 100, 100, 400, 300, { animationMode: "keyframes", keyframes: { ...TWO_KEYS, playhead: 0 } })],
                            connections: [],
                            annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 100, "vf1")] },
                        }}
                        onAction={(a: NodeGraphAction) => log.push(a)}
                        toolMode={tool}
                        activeDesignTool={tool === "brush" ? null : "pointer"}
                        initialViewport={{ x: 0, y: 0, scale: 1 }}
                        brushSizeUp={() => { up++ }}
                        brushSizeDown={() => { down++ }}
                    />
                    <Pressable testID="kf-switch-to-brush" onPress={() => setTool("brush")} style={{ position: "absolute", left: 0, top: 0, width: 6, height: 6 }} />
                </>
            )
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<Switchable />)
        flushAll()
        openAnimate()
        // Liveness: in the select tool the Frame owns ] (jumps to the next key).
        magerie.injectKey("]", "BracketRight")
        flushAll()
        expect((lastParamChange(log, "keyframes")!.value as FrameKeyframes).playhead).toBe(1)
        expect(up).toBe(0)
        // Switch to the brush with the Frame still selected: ] and [ are brush size.
        click("kf-switch-to-brush")
        flushAll()
        const writes = log.filter(a => a.type === "paramChange" && a.paramKey === "keyframes").length
        magerie.injectKey("[", "BracketLeft")
        flushAll()
        magerie.injectKey("]", "BracketRight")
        flushAll()
        expect({ up, down }).toEqual({ up: 1, down: 1 })
        expect(log.filter(a => a.type === "paramChange" && a.paramKey === "keyframes").length).toBe(writes)
    })

    test("playback ticks and a scrub move the needle without re-rendering the sheet rows", () => {
        // Field 2026-09-10 (Lottie playback): a 100-member sheet costs
        // ~250 ms to render, and it re-rendered on EVERY tick (an unstable
        // slotCtx callback re-rendered every node slot, and the rows were
        // rendered with the needle). Rows are memoized apart from it now.
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { ...TWO_KEYS, fps: 10, playhead: 0 } }, log)
        openAnimate()
        const renders = () => Number(getText("frame-kf-sheet-renders-vf1"))
        expect(renders() >= 1).toBe(true)
        // Play: the needle advances (liveness), the rows do not re-render.
        magerie.injectKey("Enter", "Enter")
        flushAll()
        const base = renders()
        const needle0 = getElement("frame-kf-playhead-vf1")!.getScreenRect().x
        let moved = false
        for (let i = 0; i < 60 && !moved; i++) {
            advanceFrames(5)
            if (Math.abs(getElement("frame-kf-playhead-vf1")!.getScreenRect().x - needle0) > 1) moved = true
        }
        expect(moved).toBe(true)
        expect(renders() - base).toBeLessThanOrEqual(1)
        magerie.injectKey("Enter", "Enter")
        flushAll()
        // Scrub: same contract per pointer move.
        const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
        const y = r.y + r.height / 2
        pointerSequence([{ type: "down", x: r.x + 20, y }])
        const scrubBase = renders()
        for (let i = 1; i <= 10; i++) { pointerSequence([{ type: "move", x: r.x + 20 + i * 4, y }]) }
        expect(getElement("frame-kf-playhead-vf1")!.getScreenRect().x - r.x > 40).toBe(true)
        expect(renders() - scrubBase).toBe(0)
        pointerSequence([{ type: "up", x: r.x + 60, y }])
    })

    test("a tall sheet renders only the visible window; the wheel over its labels scrolls it and shows a scrollbar", () => {
        // Field 2026-09-10: a 270-row Lottie sheet rendered every row, so a
        // pan or zoom re-laid out thousands of diamonds.
        const log: NodeGraphAction[] = []
        const paths: VectorPath[] = []
        for (let i = 0; i < 30; i++) paths.push(memberRect(`m${i}`, 150 + (i % 5) * 20, 150 + Math.floor(i / 5) * 20, 10, "vf1"))
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 300, { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0 } })],
            connections: [],
            annotations: { strokes: [], paths },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        openAnimate()
        // Rows run front-most first: m29 at the top, m0 past the window.
        expectElement("frame-kf-row-m29-vf1").toHaveNonZeroSize()
        expect(elementExists("frame-kf-row-m0-vf1")).toBe(false)
        expectElement("frame-kf-scrollbar-vf1").toHaveNonZeroSize()
        // The delta is the content's motion (two fingers up = content up = negative).
        // Over the label column: the lanes take the wheel for time.
        const sheet = getElement("frame-kf-sheet-vf1")!.getScreenRect()
        // A layout pass between wheels, as between frames: the handler moves with its row.
        for (let i = 0; i < 12; i++) {
            magerie.injectScroll(Math.round(sheet.x + 30), Math.round(sheet.y + sheet.height / 2), 0, -40)
            flushAll()
        }
        expect(elementExists("frame-kf-row-m29-vf1")).toBe(false)     // scrolled out
        expectElement("frame-kf-row-m0-vf1").toHaveNonZeroSize()
    })

    test("the label column is resizable through the splitter (field 2026-09-10: names were cut off)", () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: { ...TWO_KEYS, playhead: 0 } }, log)
        openAnimate()
        const before = getElement("frame-kf-label-m1-vf1")!.getScreenRect().width
        const rulerBefore = getElement("frame-kf-ruler-vf1")!.getScreenRect().x
        const s = getElement("frame-kf-splitter-vf1")!.getScreenRect()
        const x = s.x + s.width / 2, y = s.y + s.height / 2
        pointerSequence([
            { type: "down", x, y },
            { type: "move", x: x + 40, y },
            { type: "up", x: x + 40, y },
        ])
        const after = getElement("frame-kf-label-m1-vf1")!.getScreenRect().width
        expect(Math.abs((after - before) - 40) < 2).toBe(true)
        expect(Math.abs((getElement("frame-kf-ruler-vf1")!.getScreenRect().x - rulerBefore) - 40) < 2).toBe(true)
        // Vertical wheel scrolls WITH the fingers (the delta is the content's motion).
    })

    test("a Space TAP toggles play on the selected animated Frame; a second tap stops it", async () => {
        const log: NodeGraphAction[] = []
        mount({ animationMode: "keyframes", keyframes: TWO_KEYS }, log)
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const before = getLivePathBounds("m1")!
        magerie.injectKey(" ", "Space")
        flushAll()
        // The ticker reads the WALL clock, so this waits for real: 60 px over
        // a second means ~1 px per 16 ms, and a loop that only spins the
        // virtual frame clock measures however long the loop itself happened
        // to take (it passed on the old slow render path for exactly that
        // reason, and went borderline the moment playback got fast).
        let moved = false
        for (let i = 0; i < 20 && !moved; i++) {
            await new Promise(r => setTimeout(r, 25))
            flushAll()
            const now = getLivePathBounds("m1")
            if (now && Math.abs(now.x - before.x) > 1) moved = true
        }
        expect(moved).toBe(true)
        // Stop it.
        magerie.injectKey(" ", "Space")
        flushAll()
        // Held Space + drag = pan is untouched (no key-down/up injection
        // exists in the harness; the pointer hook's spacePannedRef gate is
        // what keeps a pan from reading as a tap, and Space+drag pan has its
        // own pins).
        advanceFrames(3)
        const stopped = getLivePathBounds("m1")!
        advanceFrames(10)
        expect(Math.abs(getLivePathBounds("m1")!.x - stopped.x) < 0.5).toBe(true)
    })
})
