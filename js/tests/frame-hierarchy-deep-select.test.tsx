// Groups as board selections (#993) for images and text: a click on a
// grouped image or text selects its group, Cmd-click picks the member, as
// for paths (frame-hierarchy-select.test.tsx). A drag on a grouped member
// moves the group; a Cmd-drag moves the member alone, for all three kinds.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, elementExists, getPathBounds, getVisibility, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import { PlaybackStore } from "../src/pipeline"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

const FRAME: GraphNode = { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
// One group: an 80x80 image (150..230, 150..230), a text at (300,150) and a
// bar (150..400, 280..290), so the group's box is 250 wide.
const IMAGE: FrameImageElement = { id: "i1", frameId: "vf1", parentId: "g1", x: 150, y: 150, width: 80, height: 80, source: { kind: "node", nodeId: "src1" } }
const TEXT: TextObject = { id: "t1", frameId: "vf1", parentId: "g1", x: 300, y: 150, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff" }
const BAR: VectorPath = { id: "m1", anchors: [A(150, 280), A(400, 280), A(400, 290), A(150, 290)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", parentId: "g1" }
const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Card" }

/** The image member renders, and so takes a tap, only with a texture. */
function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function mount(): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const members = { paths: [BAR], images: [IMAGE], texts: [TEXT] }
    const graph: Graph = { nodes: [FRAME], connections: [], annotations: { strokes: [], groups: [G1], ...members } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={texturedStore()} />)
    flushAll()
    return log
}

/** 40 right in steps, with the same modifiers throughout. */
function drag(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    for (const dx of [10, 20, 30, 40]) { magerie.injectPointerEvent("move", x + dx, y, { modifiers }); flushAll() }
    magerie.injectPointerEvent("up", x + 40, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}

/** The writes that moved the group, and those that moved one member. */
const groupMoves = (log: NodeGraphAction[]) => log.filter(a => a.type === "setVectorGroupProps" && a.transform !== undefined)
const memberMoves = (log: NodeGraphAction[], id: string) => log.filter(a =>
    (a.type === "updateVectorPath" && a.pathId === id) || (a.type === "updateFrameImage" && a.elementId === id) || (a.type === "updateTextObject" && a.textId === id))

function tap(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}

const centreOf = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }

/** The transform box's outline width; null when none is up. */
function boxWidth(): number | null {
    if (!elementExists("lasso-transform-bbox")) return null
    return getPathBounds("lasso-transform-bbox")?.width ?? null
}

const near = (a: number | null, b: number) => {
    if (a === null || Math.abs(a - b) >= 4) throw new Error(`box width ${a}, want ${b}`)
    return true
}

describe("frame hierarchy select - images and text follow Figma's rules", () => {
    test("a click on a grouped image selects the group", () => {
        mount()
        const c = centreOf("frame-image-i1")
        tap(c.x, c.y)
        expect(near(boxWidth(), 250)).toBe(true)
    })

    test("Cmd-click on a grouped image picks the image", () => {
        mount()
        const c = centreOf("frame-image-i1")
        tap(c.x, c.y, primaryModifier())
        expect(near(boxWidth(), 80)).toBe(true)
    })

    test("a click on a grouped text selects the group", () => {
        mount()
        const c = centreOf("text-object-t1")
        tap(c.x, c.y)
        expect(near(boxWidth(), 250)).toBe(true)
    })

    test("Cmd-click on a grouped text picks the text", () => {
        mount()
        const r = getElement("text-object-t1")!.getScreenRect()
        tap(r.x + r.width / 2, r.y + r.height / 2, primaryModifier())
        // The text's own box, not the group's.
        const w = boxWidth()
        expect(near(w, r.width)).toBe(true)
    })
})

describe("frame hierarchy drag - Cmd-drag moves the member, a drag the group", () => {
    const kinds: Array<{ kind: string; id: string; at: () => { x: number; y: number } }> = [
        { kind: "path", id: "m1", at: () => {
            // Liveness: the bar is drawn and nothing covers it.
            const v = getVisibility("vector-path-m1")
            if (v.isOccluded) throw new Error(`the bar is covered by ${v.occludedBy}`)
            const b = getPathBounds("vector-path-m1")!
            return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
        } },
        { kind: "image", id: "i1", at: () => centreOf("frame-image-i1") },
        { kind: "text", id: "t1", at: () => centreOf("text-object-t1") },
    ]
    for (const k of kinds) {
        test(`a drag on a grouped ${k.kind} moves the group`, () => {
            const log = mount()
            const c = k.at()
            drag(c.x, c.y)
            const g = groupMoves(log)
            if (g.length === 0) throw new Error(`no group move; actions: ${log.map(a => a.type).join(", ")}`)
            const last = g[g.length - 1] as Extract<NodeGraphAction, { type: "setVectorGroupProps" }>
            // The group's own box snaps now, and nothing is near it.
            expect(Math.abs(last.transform!.translate.x - 40) < 0.5).toBe(true)
            expect(memberMoves(log, k.id)).toHaveLength(0)
        })

        test(`a Cmd-drag on a grouped ${k.kind} moves it alone`, () => {
            const log = mount()
            const c = k.at()
            drag(c.x, c.y, primaryModifier())
            expect(groupMoves(log)).toHaveLength(0)
            expect(memberMoves(log, k.id).length > 0).toBe(true)
        })
    }
})
