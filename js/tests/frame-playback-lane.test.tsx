// Native playback lane (2026-09-12): a Frame animates WITHOUT React.
//
// Field report: "when the animation is playing on the Frame node, panning the
// board becomes super laggy", then "Lottiefiles playground doesn't have any lag
// issue". Measured on demo-happy2016 (93 members): every ~33 ms tick was a
// setState that re-rendered all of NodeGraph - 28 renders a second at ~16 ms
// each, close to half the main thread. Playback now resolves per tick and
// writes the result straight onto the native elements
// (hooks/useFramePlaybackLane), so a tick re-renders nothing.
//
// The isolation claim is worthless without the liveness gate beside it: a
// broken lane re-renders nothing too. Every render-count assertion here sits
// next to proof that the members actually moved.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getPathBounds, wallSleep } from "./framework"
import { getNodeGraphRenderCount } from "../src/node-graph"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { FrameKeyframes } from "../src/node-types"
import { PlaybackStore } from "../src/pipeline"
import type { FrameImageElement, TextObject } from "../src/graph-model"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function frame(params: Record<string, unknown>): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...params },
    }
}
const box = (id: string, x: number, y: number, fill: string): VectorPath => ({
    id, anchors: [A(x, y), A(x + 40, y), A(x + 40, y + 20), A(x, y + 20)], closed: true,
    style: { fill, stroke: "none", strokeWidth: 0 }, frameId: "vf1",
})

/** m1 slides 60 px right over 1 s. m2 is hidden until half way. m3 turns blue. */
const MOVER = box("m1", 160, 160, "#ff0000")
const LATE = box("m2", 160, 200, "#00ff00")
const PAINTED = box("m3", 160, 240, "#ff0000")
const TRACKS: FrameKeyframes["tracks"] = {
    m1: { pivot: { x: 80, y: 70 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 60, y: 0 } }] },
    m2: { visible: [{ t: 0, v: false }, { t: 0.5, v: true }] },
    m3: { fill: [{ t: 0, v: "#ff0000", ease: { kind: "linear" } }, { t: 1, v: "#0000ff" }] },
}

function mount(log: NodeGraphAction[]) {
    const graph: Graph = {
        nodes: [frame({ animationMode: "keyframes", keyframes: { tracks: TRACKS, fps: 10, duration: 1, loop: false, playhead: 0 } })],
        connections: [],
        annotations: { strokes: [], paths: [MOVER, LATE, PAINTED] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
}

const renderCount = () => getNodeGraphRenderCount()

// The ticker reads the WALL clock (playback runs in real time, like the app),
// so these tests sleep for real instead of advancing the virtual frame clock.
async function tick(ms = 40): Promise<void> {
    await wallSleep(ms)
    flushAll()
}
/**
 * NodeGraph renders during a fixed window.
 *
 * Compared against the same window with playback OFF rather than against a
 * constant: the board re-renders a few times a second on its own (pipeline
 * publishes, preview clocks), and under a full-suite load that background rate
 * moves. The claim is "playback adds none", which is a DELTA - an absolute
 * bound was a flake waiting for a busy machine.
 */
async function renderRateOver(ms: number): Promise<number> {
    const before = renderCount()
    await tick(ms)
    return renderCount() - before
}

/** Sleep in slices until `pred` holds or the budget runs out. */
async function until(pred: () => boolean, budgetMs = 1500): Promise<boolean> {
    const end = Date.now() + budgetMs
    while (Date.now() < end) {
        if (pred()) return true
        await tick()
    }
    return pred()
}
const play = () => { expect(selectNode("vf1")).toBe(true); magerie.injectKey("Enter", "Enter"); flushAll() }

/** The landed Keyframes playhead from the stop write. */
function landedPlayhead(log: NodeGraphAction[]): number {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i] as { type: string; paramKey?: string; value?: unknown }
        if (a.type === "paramChange" && a.paramKey === "keyframes") return (a.value as FrameKeyframes).playhead ?? 0
    }
    return 0
}

describe("frame playback lane - a tick moves the members and renders nothing", () => {
    test("members animate while NodeGraph does not re-render", async () => {
        const log: NodeGraphAction[] = []
        mount(log)
        const x0 = getPathBounds("vector-path-m1")!.x
        const idle = await renderRateOver(400)
        play()
        const moved = () => Math.abs((getPathBounds("vector-path-m1")?.x ?? x0) - x0)
        // Liveness FIRST: without this the render-count claim below passes for
        // a lane that writes nothing at all.
        expect(await until(() => moved() >= 8)).toBe(true)
        // ...and playback itself re-rendered nothing: ~12 ticks fit in this
        // window, and the old setState path would have rendered on every one.
        expect(await renderRateOver(400)).toBeLessThanOrEqual(idle + 1)
        magerie.injectKey("Enter", "Enter"); flushAll()
    })

    test("a member hidden at play start still appears later (the lists are structurally complete)", async () => {
        // The lane can only rewrite elements React already made. Culling an
        // invisible member at play start would strand it invisible for the
        // whole animation, with no render coming to bring it back.
        const log: NodeGraphAction[] = []
        mount(log)
        play()
        // An empty `d` measures as the engine's degenerate 2x2 box.
        const hiddenAtStart = getPathBounds("vector-path-m2")
        expect(hiddenAtStart === null || hiddenAtStart.width < 3).toBe(true)
        const shown = () => { const b = getPathBounds("vector-path-m2"); return !!b && b.width > 30 }
        expect(await until(shown)).toBe(true)
        magerie.injectKey("Enter", "Enter"); flushAll()
    })

    test("an animated fill repaints during playback", async () => {
        const log: NodeGraphAction[] = []
        mount(log)
        magerie.forceRender()
        const before = magerie.readPixel(180, 250)!
        expect(before.r > 200 && before.b < 80).toBe(true)
        play()
        const blue = () => {
            magerie.forceRender()
            const p = magerie.readPixel(180, 250)
            return !!p && p.b > 120 && p.b > p.r
        }
        expect(await until(blue)).toBe(true)
        magerie.injectKey("Enter", "Enter"); flushAll()
    })

    test("stopping hands the elements back at exactly the landed playhead", async () => {
        // React's prop diff never saw the lane's writes, so any member it
        // decides not to rewrite on the stop render has to already be right.
        // m1 translates linearly 0 -> 60 over the second, so the landed
        // playhead predicts its position outright.
        const log: NodeGraphAction[] = []
        mount(log)
        const x0 = getPathBounds("vector-path-m1")!.x
        play()
        const moved = () => Math.abs((getPathBounds("vector-path-m1")?.x ?? x0) - x0)
        expect(await until(() => moved() >= 8)).toBe(true)
        magerie.injectKey("Enter", "Enter"); flushAll()
        const t = landedPlayhead(log)
        const expected = x0 + 60 * t
        const actual = getPathBounds("vector-path-m1")!.x
        expect(t > 0.05).toBe(true)
        expect(Math.abs(actual - expected) < 1.5).toBe(true)
    })
})

// #640: image and text members go through the lane too.
//
// A path resolves into one `d` string, which is why those went first. These
// two resolve into LAYOUT - a position, a box, an opacity, a transform - so
// they are placed by `frameMemberPlacement`, the same functions the React
// views use, and written onto the member's wrapper element.


const TEXT: TextObject = {
    id: "t1", frameId: "vf1", x: 160, y: 300, text: "puff",
    fontSize: 24, fontFamily: "", color: "#00ff00", align: "left",
}
const IMG: FrameImageElement = {
    id: "i1", frameId: "vf1", x: 300, y: 160, width: 60, height: 60,
    source: { kind: "node", nodeId: "src1" },
}
/** PlaybackStore serving a real texture for `src1`, so the member renders. */
function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

const MIXED_TRACKS: FrameKeyframes["tracks"] = {
    m1: TRACKS.m1,
    t1: { pivot: { x: 80, y: 70 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 60, y: 0 } }] },
    i1: { pivot: { x: 80, y: 70 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 0, y: 60 } }] },
}

function mountMixed() {
    const graph: Graph = {
        nodes: [frame({ animationMode: "keyframes", keyframes: { tracks: MIXED_TRACKS, fps: 10, duration: 1, loop: false, playhead: 0 } })],
        connections: [],
        annotations: { strokes: [], paths: [MOVER], texts: [TEXT], images: [IMG] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={texturedStore()} />,
    )
    flushAll()
}

describe("frame playback lane - image and text members (#640)", () => {
    test("all three member kinds animate, and NodeGraph still does not re-render", async () => {
        mountMixed()
        const at = (id: string) => magerie.findElementByTestId(id)?.getScreenRect()
        // Liveness for the fixture itself: both members really mounted. The
        // image resolves its texture through the playback store, which can
        // take a flush or two under load - poll rather than assume one.
        expect(await until(() => !!at("text-object-t1") && !!at("frame-image-i1"), 1000)).toBe(true)
        const x0 = getPathBounds("vector-path-m1")!.x
        const t0 = at("text-object-t1")!.x
        const i0 = at("frame-image-i1")!.y
        const idle = await renderRateOver(400)
        play()
        const moved = () =>
            Math.abs((getPathBounds("vector-path-m1")?.x ?? x0) - x0) >= 8
            && Math.abs((at("text-object-t1")?.x ?? t0) - t0) >= 8
            && Math.abs((at("frame-image-i1")?.y ?? i0) - i0) >= 8
        expect(await until(moved)).toBe(true)
        expect(await renderRateOver(400)).toBeLessThanOrEqual(idle + 1)
        magerie.injectKey("Enter", "Enter"); flushAll()
    })
})

describe("a Color node's swatch, while the board plays (#1502)", () => {
    const publish = (store: PlaybackStore, r: number, g: number, b: number) =>
        store.update({ ...store.getSnapshot(), nodePortColors: new Map([["c1", new Map([["out-color", { r, g, b, a: 1 }]])]]) })
    const mountColor = (store: PlaybackStore) => {
        const node: GraphNode = {
            id: "c1", type: "color", x: 100, y: 100, label: "Color",
            inputs: [], outputs: [{ id: "c1-out-color", name: "Color", type: "color" }], params: { color: "#ff0000" },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [], annotations: { strokes: [], paths: [] } }} initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={store} />)
        flushAll()
    }
    const shown = () => {
        flushAll()
        magerie.forceRender()
        const r = magerie.findElementByTestId("port-swatch-c1-out-color")?.getScreenRect()
        if (!r) return "none"
        const p = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))!
        return p.r > 200 && p.g < 60 ? "red" : p.g > 200 && p.r < 60 ? "green" : p.b > 200 && p.r < 60 ? "blue" : `rgb ${p.r} ${p.g} ${p.b}`
    }

    test("follows each change, and keeps the last one when the board stops", () => {
        const store = new PlaybackStore()
        publish(store, 1, 0, 0)
        mountColor(store)
        expect(shown()).toBe("red")
        store.setPlaying(true)
        publish(store, 0, 1, 0)
        expect(shown()).toBe("green")
        publish(store, 0, 0, 1)
        expect(shown()).toBe("blue")
        store.setPlaying(false)
        expect(shown()).toBe("blue")
        publish(store, 1, 0, 0)
        expect(shown()).toBe("red")
    })

    test("back at the colour it started with, it still shows that one after a stop", () => {
        const store = new PlaybackStore()
        publish(store, 1, 0, 0)
        mountColor(store)
        store.setPlaying(true)
        publish(store, 0, 1, 0)
        expect(shown()).toBe("green")
        publish(store, 1, 0, 0)
        store.setPlaying(false)
        expect(shown()).toBe("red")
    })

    test("a first colour that lands during playback shows", () => {
        const store = new PlaybackStore()
        mountColor(store)
        expect(shown()).toBe("none")
        store.setPlaying(true)
        publish(store, 0, 1, 0)
        expect(shown()).toBe("green")
        publish(store, 0, 0, 1)
        expect(shown()).toBe("blue")
    })
})

describe("a Frame's picture from a node, while the board plays (#1500)", () => {
    const solid = (r: number, g: number, b: number) => magerie.gpu!.createBlankTexture(64, 64, r, g, b, 1)
    const publish = (store: PlaybackStore, id: string, tex: string) =>
        store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([[id, tex]]) })
    const mountPicture = (store: PlaybackStore) => {
        magerie.setWindowSize(1100, 900)
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [frame({})], connections: [], annotations: { strokes: [], paths: [], images: [IMG] } }}
                activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={store} />,
        )
        flushAll()
    }
    // The picture's middle: "red", "green" or "blue" by its strongest channel.
    const shown = () => {
        flushAll()
        magerie.forceRender()
        const r = magerie.findElementByTestId("frame-image-i1")?.getScreenRect()
        if (!r) return "none"
        const p = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))!
        const top = Math.max(p.r, p.g, p.b)
        return top < 128 || Math.min(p.r, p.g, p.b) > 128 ? "blank" : top === p.r ? "red" : top === p.g ? "green" : "blue"
    }

    test("it shows each tick's picture, and the last one after Pause", () => {
        const store = new PlaybackStore()
        publish(store, "src1", solid(1, 0, 0))
        mountPicture(store)
        expect(shown()).toBe("red")
        store.setPlaying(true)
        publish(store, "src1", solid(0, 1, 0))
        expect(shown()).toBe("green")
        publish(store, "src1", solid(0, 0, 1))
        expect(shown()).toBe("blue")
        store.setPlaying(false)
        expect(shown()).toBe("blue")
    })

    test("a first picture that lands during playback shows", () => {
        const store = new PlaybackStore()
        mountPicture(store)
        expect(shown()).toBe("none")
        store.setPlaying(true)
        publish(store, "src1", solid(0, 1, 0))
        expect(shown()).toBe("green")
        publish(store, "src1", solid(1, 0, 0))
        expect(shown()).toBe("red")
    })
})
