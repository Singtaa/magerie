// Frame groups as real parents (#993), on the board: a group's rest transform
// and its keys move what it holds, in both render lanes (idle geometry and
// the live native transform), clipping or not; nested groups compose and
// fade down; a skewing chain is baked into a path exactly; and a Frame whose
// groups are folders renders exactly as before.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getElement, getText, pixelAt, readRegion } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, hideFrameContents } from "./node-graph-utils"
import { buildFrameRenderLists, groupBox, groupBoxWrite } from "../src/node-graph"
import type { FrameRenderLists, CommittedVectorPath } from "../src/node-graph"
import { trsAffine, affineApply } from "../src/pipeline-core"
import type { Graph, GraphNode, VectorPath, VectorGroup, VectorGroupTransform } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})
function frame(params: Record<string, unknown>): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
/** A wide bar: world x 200..300, y 200..210 (Frame-local 100..200, 100..110). */
const bar = (parentId?: string): VectorPath => ({ id: "m1", anchors: [A(200, 200), A(300, 200), A(300, 210), A(200, 210)], closed: true, style: RED, frameId: "vf1", parentId })
/** A quarter turn about the bar's centre (Frame-local (150, 105)) stands it up:
 *  world x 245..255, y 155..255. */
const QUARTER = XF({ pivot: { x: 150, y: 105 }, rotation: Math.PI / 2 })

function mount(graph: Graph) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={() => {}} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    magerie.forceRender()
    hideFrameContents()
}
const isRed = (x: number, y: number) => { const p = pixelAt(x, y); return p.r > 200 && p.g < 80 && p.b < 80 }
/** Every 4th point of the Frame's area that paints red. One screen read:
 *  a pixelAt per point rendered 7,500 frames a grid (#1015: 125 s). */
function redGrid(): string[] {
    const area = readRegion({ x: 100, y: 100, width: 400, height: 300 })
    const out: string[] = []
    for (let y = 100; y < 400; y += 4) for (let x = 100; x < 500; x += 4) {
        const p = area.at(x - 100, y - 100)
        if (p.r > 200 && p.g < 80 && p.b < 80) out.push(`${x},${y}`)
    }
    return out
}
function expectStoodUp() {
    // Liveness: the stood-up bar paints where only the turn can put it ...
    expect(isRed(250, 170)).toBe(true)
    expect(isRed(250, 240)).toBe(true)
    // ... and not where the unturned bar was.
    expect(isRed(210, 205)).toBe(false)
    expect(isRed(290, 205)).toBe(false)
}

describe("frame hierarchy board - a group's rest transform", () => {
    test("a quarter-turned group stands its member up (non-clipping Frame)", () => {
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: QUARTER }
        mount({ nodes: [frame({})], connections: [], annotations: { strokes: [], paths: [bar("g1")], groups: [g] } })
        expectStoodUp()
    })

    test("the same in a clipping Frame (the clip inset is no pivot offset)", () => {
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: QUARTER }
        mount({ nodes: [frame({ clipContents: true })], connections: [], annotations: { strokes: [], paths: [bar("g1")], groups: [g] } })
        expectStoodUp()
    })

    test("the group's opacity fades its member", () => {
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: XF({ opacity: 0.5 }) }
        mount({ nodes: [frame({})], connections: [], annotations: { strokes: [], paths: [bar("g1")], groups: [g] } })
        const p = pixelAt(250, 205)
        // Half red over the board: clearly red-tinted, clearly not full red.
        expect(p.r > p.g + 40).toBe(true)
        expect(p.r < 230 || p.g > 40).toBe(true)
    })
})

describe("frame hierarchy board - a keyed group", () => {
    test("a group's rotation key turns its member, and both lanes paint the same pixels", () => {
        const tracks: FrameKeyframes["tracks"] = { g1: {
            pivot: { x: 150, y: 105 },
            rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: Math.PI / 2 }],
        } }
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0 }
        mount({ nodes: [frame({ animationMode: "keyframes", keyframes: { tracks, fps: 10, playhead: 1 } })], connections: [], annotations: { strokes: [], paths: [bar("g1")], groups: [g] } })
        expectStoodUp()
        const idle = redGrid()
        expect(idle.length > 20).toBe(true)
        // Scrub to f10 and hold: the live lane.
        expect(selectNode("vf1")).toBe(true); flushAll()
        click("vector-frame-tab-states-vf1"); flushAll()
        const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
        let x = r.x + r.width - 8
        for (; x > r.x; x -= 1) {
            magerie.injectPointerEvent("down", x, r.y + r.height / 2); flushAll()
            if (getText("frame-kf-readout-vf1").startsWith("f10 ")) break
            magerie.injectPointerEvent("up", x, r.y + r.height / 2); flushAll()
        }
        expect(getText("frame-kf-readout-vf1").startsWith("f10 ")).toBe(true)
        const live = redGrid()
        magerie.injectPointerEvent("up", x, r.y + r.height / 2); flushAll()
        const a = new Set(idle), b = new Set(live)
        const diff = idle.filter(k => !b.has(k)).length + live.filter(k => !a.has(k)).length
        expect(diff <= 4).toBe(true)
    })

    test("a member's own key composes inside its group's turn", () => {
        // The member slides +50 along the Frame's x in its own space; the
        // group then stands it up, so the slide comes out along +y.
        const tracks: FrameKeyframes["tracks"] = {
            m1: { pivot: { x: 150, y: 105 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 50, y: 0 } }] },
        }
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: QUARTER }
        mount({ nodes: [frame({ animationMode: "keyframes", keyframes: { tracks, fps: 10, playhead: 1 } })], connections: [], annotations: { strokes: [], paths: [bar("g1")], groups: [g] } })
        // Stood-up bar shifted +50 in y: x 245..255, y 205..305.
        expect(isRed(250, 290)).toBe(true)
        expect(isRed(250, 170)).toBe(false)
    })
})

describe("frame hierarchy board - render lists", () => {
    const rect = new Map([["vf1", { x: 100, y: 100, width: 400, height: 300 }]])
    const firstPath = (lists: FrameRenderLists): CommittedVectorPath => {
        for (const i of lists.clipGroups[0].items) if ("path" in i && i.path) return i.path
        throw new Error("no path item")
    }
    const firstD = (lists: FrameRenderLists) => firstPath(lists).d
    const firstStyle = (lists: FrameRenderLists) => firstPath(lists).style

    test("folders change nothing: the same d with and without them", () => {
        const plain = buildFrameRenderLists({ paths: [bar()], groups: [], frameClips: rect })
        const folders: VectorGroup[] = [{ id: "g1", frameId: "vf1", order: 0 }, { id: "g2", frameId: "vf1", order: 0, parentId: "g1", transform: XF({ pivot: { x: 9, y: 9 } }) }]
        const grouped = buildFrameRenderLists({ paths: [bar("g2")], groups: folders, frameClips: rect })
        expect(firstD(grouped)).toBe(firstD(plain))
        expect(firstStyle(grouped)).toEqual(firstStyle(plain))
    })

    test("nested groups multiply opacity", () => {
        const groups: VectorGroup[] = [
            { id: "outer", frameId: "vf1", order: 0, transform: XF({ opacity: 0.5 }) },
            { id: "inner", frameId: "vf1", order: 0, parentId: "outer", transform: XF({ opacity: 0.5 }) },
        ]
        const lists = buildFrameRenderLists({ paths: [bar("inner")], groups, frameClips: rect })
        expect(Math.abs((firstStyle(lists).opacity ?? 1) - 0.25) < 1e-9).toBe(true)
    })

    test("a skewing chain is baked into the path exactly", () => {
        // Outer squashes y by half; inner turns 45 degrees: a skew no TRS holds.
        const groups: VectorGroup[] = [
            { id: "outer", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 150, y: 105 }, scale: { x: 1, y: 0.5 } }) },
            { id: "inner", frameId: "vf1", order: 0, parentId: "outer", transform: XF({ pivot: { x: 150, y: 105 }, rotation: Math.PI / 4 }) },
        ]
        const lists = buildFrameRenderLists({ paths: [bar("inner")], groups, frameClips: rect })
        const item = firstPath(lists)
        expect(item.xf).toBe(undefined)
        // The bar's right end (Frame-local (200, 100)) turned 45 degrees
        // about (150, 105), then y halved about 105, minus the clip inset.
        const c = Math.SQRT1_2
        const ex = 150 + (50 * c - -5 * c)
        const ey = 105 + (50 * c + -5 * c) * 0.5
        const nums = item.d.match(/-?\d+(\.\d+)?/g)!.map(Number)
        let found = false
        for (let i = 0; i + 1 < nums.length; i += 2) if (Math.abs(nums[i] + 1 - ex) < 0.6 && Math.abs(nums[i + 1] + 1 - ey) < 0.6) found = true
        expect(found).toBe(true)
    })
})

describe("frame hierarchy board - the group box math", () => {
    const scene = (groups: VectorGroup[], overrides?: Map<string, { transform: VectorGroupTransform }>) =>
        ({ frame: frame({}), paths: [bar("g1")], groups, images: [], texts: [], overrides }) as Parameters<typeof groupBox>[0]

    test("a never-moved group's box is its content, pivot at the centre", () => {
        const box = groupBox(scene([{ id: "g1", frameId: "vf1", order: 0 }]), "g1")!
        expect(box.localRect).toEqual({ minX: 200, minY: 200, maxX: 300, maxY: 210 })
        expect(box.transformation.pivot).toEqual({ x: 250, y: 205 })
        expect(box.transformation.rotation).toBe(0)
    })

    test("rotating the box at base stores a rest transform that draws the same box", () => {
        const sc = scene([{ id: "g1", frameId: "vf1", order: 0 }])
        const box = groupBox(sc, "g1")!
        const w = groupBoxWrite(sc, "g1", { ...box.transformation, rotation: Math.PI / 2 }, true)!
        expect(w.override).toBe(undefined)
        expect(Math.abs(w.rest!.rotation - Math.PI / 2) < 1e-9).toBe(true)
        // Frame-local pivot: the bar's centre.
        expect(Math.abs(w.rest!.pivot.x - 150) < 1e-9 && Math.abs(w.rest!.pivot.y - 105) < 1e-9).toBe(true)
        const again = groupBox(scene([{ id: "g1", frameId: "vf1", order: 0, transform: w.rest }]), "g1")!
        expect(Math.abs(again.transformation.rotation - Math.PI / 2) < 1e-9).toBe(true)
        expect(again.localRect).toEqual(box.localRect)
    })

    test("moving the pivot dot keeps the group where it is", () => {
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: QUARTER }
        const sc = scene([g])
        const box = groupBox(sc, "g1")!
        // The overlay moves the pivot and compensates translate: same mapping.
        const p2 = { x: 300, y: 250 }
        const m = trsAffine(box.transformation)
        const q = affineApply(m, p2.x, p2.y)
        const moved = { ...box.transformation, pivot: p2, translate: { x: q.x - p2.x, y: q.y - p2.y } }
        const w = groupBoxWrite(sc, "g1", moved, true)!
        expect(Math.abs(w.rest!.pivot.x - 200) < 1e-9 && Math.abs(w.rest!.pivot.y - 150) < 1e-9).toBe(true)
        const before = trsAffine(QUARTER), after = trsAffine(w.rest!)
        for (let i = 0; i < 6; i++) expect(Math.abs(before[i] - after[i]) < 1e-9).toBe(true)
    })

    test("past base, the box writes the animation over the rest transform", () => {
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 150, y: 105 }, translate: { x: 10, y: 0 } }) }
        const sc = scene([g])
        const box = groupBox(sc, "g1")!
        const w = groupBoxWrite(sc, "g1", { ...box.transformation, rotation: Math.PI / 2 }, false)!
        expect(w.rest).toBe(undefined)
        // The animation turns about the rest pivot where the rest put it.
        expect(Math.abs(w.override!.pivot.x - 160) < 1e-9 && Math.abs(w.override!.pivot.y - 105) < 1e-9).toBe(true)
        expect(Math.abs(w.override!.rotation - Math.PI / 2) < 1e-9).toBe(true)
        expect(Math.abs(w.override!.translate.x) < 1e-9 && Math.abs(w.override!.translate.y) < 1e-9).toBe(true)
    })
})
