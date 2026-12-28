// #987 was filed as a Keyframes Frame drawing each rotated member twice on the
// board, the animated arc plus a ghost at its 0 s pose. The ghosts turned out
// to be shapes detached by the Contents row's ✕ (frame-contents-delete.test).
// This pins the filed repro anyway: a circle trimmed to a 60-degree arc,
// Rotation 360 over 2 s about the Frame centre, the playhead at 0.5 s.
//
// Pinned by the board's pixels: at a quarter turn the arc is where the
// rotation puts it, and nothing is left where it sat at 0 s.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getElement, getText } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const FX = 100, FY = 100, FW = 400, FH = 300
const CX = FW / 2, CY = FH / 2   // frame-local centre: the pivot
const R = 100

function frame(params: Record<string, unknown>): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: FX, y: FY, width: FW, height: FH, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: FW, height: FH, ...params } }
}

/** Straight segments around the frame centre, in world space, from angle 0
 *  (right of the centre): the whole circle (closed, trimmed to an arc by the
 *  Trim key), or the 60-degree arc itself (open, no Trim). */
function arcPath(whole: boolean): VectorPath {
    const anchors = []
    const n = whole ? 48 : 9
    for (let i = 0; i < n; i++) {
        const a = whole ? (i / 48) * Math.PI * 2 : (i / 8) * (Math.PI / 3)
        anchors.push({ x: FX + CX + R * Math.cos(a), y: FY + CY + R * Math.sin(a), inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    }
    return { id: "arc", anchors, closed: whole, style: { fill: "none", stroke: "#ff0000", strokeWidth: 10 }, frameId: "vf1" }
}

const TRACKS = (withTrim: boolean): FrameKeyframes["tracks"] => ({ arc: {
    pivot: { x: CX, y: CY },
    rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 2, v: Math.PI * 2 }],
    ...(withTrim ? { trim: [{ t: 0, v: { start: 0, end: 0.17, offset: 0 } }] } : {}),
} })

/** World point on the circle at `deg` (0 = right of the centre). */
function onCircle(deg: number): { x: number; y: number } {
    const a = deg * Math.PI / 180
    return { x: Math.round(FX + CX + R * Math.cos(a)), y: Math.round(FY + CY + R * Math.sin(a)) }
}

/** Red within 3 px of a point (the stroke is 10 wide). */
function redNear(p: { x: number; y: number }): boolean {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const c = magerie.readPixel(p.x + dx, p.y + dy)
        if (c && c.r > 200 && c.g < 80 && c.b < 80) return true
    }
    return false
}

/** Where the arc's middle is: at 0 s, and a quarter turn on either way. */
function arcState(): { at0: boolean; turned: boolean } {
    magerie.forceRender()
    // The arc spans 0..60 degrees; its middle, 30 degrees, is clear of the
    // turned arc (90..150 or -90..-30) whichever way the rotation runs.
    const turnedA = onCircle(30 + 90), turnedB = onCircle(30 - 90)
    return { at0: redNear(onCircle(30)), turned: redNear(turnedA) || redNear(turnedB) }
}

function mount(clip: boolean, withTrim: boolean): void {
    const graph: Graph = {
        nodes: [frame({ clipContents: clip, animationMode: "keyframes", keyframes: { tracks: TRACKS(withTrim), fps: 10, playhead: 0.5 } })],
        connections: [],
        annotations: { strokes: [], paths: [arcPath(withTrim)] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
}

/** Hold the ruler's scrub at f5 (t = 0.5 s), the board's live lane; returns
 *  the release. */
function holdScrubAtHalf(): () => void {
    expect(selectNode("vf1")).toBe(true); flushAll()
    click("vector-frame-tab-states-vf1"); flushAll()
    const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
    const y = r.y + r.height / 2
    let x = r.x + 2
    for (; x < r.x + r.width; x += 1) {
        magerie.injectPointerEvent("down", x, y); flushAll()
        if (getText("frame-kf-readout-vf1").startsWith("f5 ")) break
        magerie.injectPointerEvent("up", x, y); flushAll()
    }
    expect(getText("frame-kf-readout-vf1").startsWith("f5 ")).toBe(true)
    return () => { magerie.injectPointerEvent("up", x, y); flushAll() }
}

for (const clip of [false, true]) {
    describe(`#987 a keyframed member is drawn once on the board (${clip ? "clipping" : "non-clipping"} frame)`, () => {
        test("idle at 0.5 s: the arc is a quarter turn on, and no ghost at its 0 s place", () => {
            mount(clip, true)
            const s = arcState()
            expect(s.turned).toBe(true)   // liveness: the arc is drawn, turned
            expect(s.at0).toBe(false)
        })

        test("scrubbing to 0.5 s (the live lane): the arc is turned, and no ghost at its 0 s place", () => {
            mount(clip, true)
            const release = holdScrubAtHalf()
            const s = arcState()
            release()
            expect(s.turned).toBe(true)
            expect(s.at0).toBe(false)
        })

        test("an open arc with Rotation keys and no Trim keys: turned, and no ghost", () => {
            mount(clip, false)
            const s = arcState()
            expect(s.turned).toBe(true)
            expect(s.at0).toBe(false)
        })
    })
}
