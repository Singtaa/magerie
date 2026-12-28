// W and H fields for every Frame member kind and for groups. They show the
// design's size as drawn, in the element's own axes, and a typed size changes
// the design: a path scales its anchors about its box centre, an image and a
// text block resize about their centre, a group scales its rest transform.
// Mixed and field math work as on the other fields, and a commit is one undo
// entry. Past the design (a later state, a keyed playhead) they key a scale:
// frame-size-past-design.test.tsx.

import React from "react"
import {
    describe, describeIf, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, expectElement, getText, auditLayout, pixelAt,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents, selectNode, showFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import { memberSize, resizeMember, groupSize, resizeGroup } from "../src/node-graph/frame/frameMemberSize"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore, isGPUAvailable } from "../src/pipeline"
import type { Affine } from "../src/pipeline-core"

const A = (x: number, y: number, h = 0) => ({ x, y, inDx: -h, inDy: 0, outDx: h, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const SHIFT = magerie.Modifier.Shift

function frame(params: Record<string, unknown> = {}): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
/** A filled w x h bar with its top-left at (x, y). */
const bar = (id: string, x: number, y: number, w: number, h: number, parentId?: string): VectorPath =>
    ({ id, anchors: [A(x, y), A(x + w, y), A(x + w, y + h), A(x, y + h)], closed: true, style: RED, frameId: "vf1", ...(parentId ? { parentId } : {}) })

// The size math (frameMemberSize)

describe("size fields - the math", () => {
    test("a path's W scales its anchors and handles about its box centre; H stays", () => {
        const p: VectorPath = { ...bar("p", 100, 100, 100, 40), anchors: [A(100, 100, 10), A(200, 100), A(200, 140), A(100, 140)] }
        // The hull: the handle at x 90 widens it to 90..200.
        expect(memberSize({ kind: "path", path: p }, null)).toEqual({ width: 110, height: 40 })
        const w = resizeMember({ kind: "path", path: p }, null, { width: 220 })
        if (w?.kind !== "path") throw new Error("path write")
        const after = { ...p, anchors: w.anchors }
        expect(memberSize({ kind: "path", path: after }, null)).toEqual({ width: 220, height: 40 })
        // The centre (145, 120) stays; the handle doubles with the anchors.
        expect(w.anchors[0].x).toBe(145 - 55 * 2 + 10 * 2)
        expect(w.anchors[0].outDx).toBe(20)
        expect(w.anchors[0].y).toBe(100)
    })

    test("a flat path has no H to scale: asking for one writes nothing", () => {
        const line: VectorPath = { ...bar("l", 0, 0, 1, 1), anchors: [A(0, 50), A(100, 50)], closed: false }
        expect(resizeMember({ kind: "path", path: line }, null, { height: 30 })).toBe(null)
    })

    test("an image resizes about its centre", () => {
        const image: FrameImageElement = { id: "i", frameId: "vf1", x: 100, y: 100, width: 80, height: 40, rotation: 0.5, source: { kind: "node", nodeId: "n" } }
        expect(resizeMember({ kind: "image", image }, null, { width: 120 })).toEqual({ kind: "image", id: "i", x: 80, y: 100, width: 120, height: 40 })
    })

    test("a text block sets its wrap box about its centre, even turned a quarter", () => {
        const text: TextObject = { id: "t", x: 100, y: 100, text: "Hi", fontFamily: "Inter", fontSize: 20, color: "#000000", rotation: 90 }
        const box = { x: 100, y: 100, width: 60, height: 24 }
        const w = resizeMember({ kind: "text", text, box }, null, { width: 100 })
        if (w?.kind !== "text") throw new Error("text write")
        expect(w.maxWidth).toBe(100)
        expect(w.boxHeight).toBe(24)
        // Turned 90 about its top-left, its centre sits at (100 - 12, 100 + 30).
        const centre = (x: number, y: number, bw: number, bh: number) => ({ x: x - bh / 2, y: y + bw / 2 })
        const c0 = centre(100, 100, 60, 24), c1 = centre(w.x, w.y, 100, 24)
        expect(Math.abs(c1.x - c0.x) + Math.abs(c1.y - c0.y) < 1e-9).toBe(true)
        // The smallest box is the resize handles' 16.
        const tiny = resizeMember({ kind: "text", text: { ...text, rotation: 0 }, box }, null, { height: 2 })
        expect(tiny?.kind === "text" && tiny.boxHeight).toBe(16)
    })

    test("inside a group scaled 2x, W reads the drawn size and writes back through it", () => {
        const G: Affine = [2, 0, 0, 2, 0, 0]
        const p = bar("p", 0, 0, 50, 10)
        expect(memberSize({ kind: "path", path: p }, G)).toEqual({ width: 100, height: 20 })
        const w = resizeMember({ kind: "path", path: p }, G, { width: 200 })
        if (w?.kind !== "path") throw new Error("path write")
        expect(memberSize({ kind: "path", path: { ...p, anchors: w.anchors } }, G)).toEqual({ width: 200, height: 20 })
    })

    test("a group's W is its content through the rest scale, turned or not; a flip stays a flip", () => {
        const groups: VectorGroup[] = [{ id: "g", frameId: "vf1", order: 0, name: "G" }]
        const scene = { frame: frame(), paths: [bar("a", 150, 150, 100, 40, "g")], groups, images: [], texts: [] }
        const rest: VectorGroupTransform = { pivot: { x: 100, y: 70 }, translate: { x: 0, y: 0 }, scale: { x: -2, y: 1 }, rotation: Math.PI / 4, opacity: 1 }
        const sized = { ...scene, groups: [{ ...groups[0], transform: rest }] }
        expect(groupSize(sized, "g", rest)).toEqual({ width: 200, height: 40 })
        const next = resizeGroup(sized, "g", rest, { width: 300 })
        expect(next?.scale).toEqual({ x: -3, y: 1 })
        expect(next?.rotation).toBe(Math.PI / 4)
    })
})

// e2e through NodeGraph

/** The harness binds no Cmd+Z: tests undo through useGraphActions. */
const host: { undo: () => void; cursor: () => number } = { undo: () => {}, cursor: () => 0 }

function RoundTrip({ initial, log, playbackStore }: { initial: Graph; log: NodeGraphAction[]; playbackStore?: PlaybackStore }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.undo = undo
    host.cursor = () => actionLog.getCursor()
    return (
        <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={playbackStore} />
    )
}

function mount(annotations: Partial<NonNullable<Graph["annotations"]>>, params: Record<string, unknown> = {}, playbackStore?: PlaybackStore): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [frame(params)], connections: [], annotations: { strokes: [], ...annotations } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} playbackStore={playbackStore} />)
    flushAll()
    // The fields are in the inspector a pick opens; Contents, left of a
    // Frame this near the board's edge, would cover it.
    hideFrameContents()
    return log
}
function tap(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
}
function openContents() {
    showFrameContents()
    flushAll()
}
/** Click a field's value, type, Enter: the person's path. */
function typeField(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}
function isRed(x: number, y: number): boolean {
    magerie.forceRender()
    const p = pixelAt(x, y)
    return p.r > 200 && p.g < 80 && p.b < 80
}
type Sizes = Extract<NodeGraphAction, { type: "setVectorMemberSizes" }>
const sizeWrites = (log: NodeGraphAction[]) => log.filter((a): a is Sizes => a.type === "setVectorMemberSizes")

describe("size fields e2e - a path's design", () => {
    test("W and H show its size; a typed W widens it about its centre, one undo entry", () => {
        const log = mount({ paths: [bar("m1", 150, 150, 100, 40)] })
        tap(200, 170)
        expect(getText("frame-member-w-vf1")).toBe("100")
        expect(getText("frame-member-h-vf1")).toBe("40")
        // Liveness: the bar is drawn where the probes expect it.
        expect(isRed(160, 170)).toBe(true)
        expect(isRed(120, 170)).toBe(false)
        const before = host.cursor()
        typeField("frame-member-w-vf1", "200")
        expect(sizeWrites(log).length).toBe(1)
        expect(host.cursor()).toBe(before + 1)
        // 100..300 now, centred on 200 as before.
        expect(isRed(120, 170)).toBe(true)
        expect(isRed(290, 170)).toBe(true)
        expect(getText("frame-member-w-vf1")).toBe("200")
        expect(getText("frame-member-x-vf1")).toBe("100")
        host.undo(); flushAll()
        expect(host.cursor()).toBe(before)
        expect(isRed(120, 170)).toBe(false)
    })

    test("field math: H *2 doubles it", () => {
        mount({ paths: [bar("m1", 150, 150, 100, 40)] })
        tap(200, 170)
        typeField("frame-member-h-vf1", "*2")
        expect(getText("frame-member-h-vf1")).toBe("80")
        // Left of the box's top edge handle, which sits at (200, 130).
        expect(isRed(170, 135)).toBe(true)
    })

    test("the fields sit in the inspector beside the Frame, readable and untruncated", () => {
        mount({ paths: [bar("m1", 150, 150, 100, 40)] })
        tap(200, 170)
        for (const id of ["frame-member-w-vf1", "frame-member-h-vf1"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("frame-inspector-panel-vf1")
            expectElement(id).toNotBeTruncated()
            expectElement(id).toMeetWCAG("AA")
        }
        expect(auditLayout("frame-inspector-panel-vf1").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

describe("size fields e2e - several members", () => {
    test("widths that differ read Mixed; +20 widens each from its own, a typed value sets both, each one entry", () => {
        const log = mount({ paths: [bar("m1", 150, 150, 100, 40), bar("m2", 150, 240, 60, 20)] })
        tap(200, 170)
        tap(180, 250, SHIFT)
        expect(getText("frame-member-w-vf1")).toBe("Mixed")
        expect(getText("frame-member-h-vf1")).toBe("Mixed")
        const before = host.cursor()
        typeField("frame-member-w-vf1", "+20")
        expect(sizeWrites(log).length).toBe(1)
        expect(host.cursor()).toBe(before + 1)
        expect(getText("frame-member-w-vf1")).toBe("Mixed")
        typeField("frame-member-w-vf1", "150")
        expect(sizeWrites(log).length).toBe(2)
        expect(getText("frame-member-w-vf1")).toBe("150")
        expect(host.cursor()).toBe(before + 2)
    })
})

describe("size fields e2e - text", () => {
    test("a typed W sets the block's wrap box about its centre", () => {
        const text: TextObject = { id: "t1", x: 150, y: 150, text: "Size me", fontFamily: "Inter", fontSize: 24, color: "#000000", frameId: "vf1" }
        const log = mount({ texts: [text] })
        tap(170, 162)
        // Liveness: the block is the selection and its W shows.
        expect(elementExists("frame-member-w-vf1")).toBe(true)
        const w0 = Number(getText("frame-member-w-vf1"))
        expect(w0 > 20).toBe(true)
        typeField("frame-member-w-vf1", String(Math.round(w0) + 40))
        const w = sizeWrites(log)
        expect(w.length).toBe(1)
        const t = w[0].writes[0]
        if (t.kind !== "text") throw new Error("text write")
        expect(t.maxWidth).toBe(Math.round(w0) + 40)
        // Wider by 40 about its centre: the origin moves left by half.
        expect(Math.abs(t.x - (150 - (Math.round(w0) + 40 - w0) / 2)) < 1e-6).toBe(true)
    })
})

function nodeImage(id: string, x: number, y: number, w: number, h: number, sourceNodeId: string): FrameImageElement {
    return { id, frameId: "vf1", x, y, width: w, height: h, source: { kind: "node", nodeId: sourceNodeId } }
}

describeIf(isGPUAvailable(), "size fields e2e - an image's design", () => {
    test("a typed H resizes it about its centre", () => {
        const store = new PlaybackStore()
        const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
        store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
        const log = mount({ images: [nodeImage("i1", 150, 150, 80, 60, "src1")] }, {}, store)
        tap(190, 180)
        expect(getText("frame-member-w-vf1")).toBe("80")
        expect(getText("frame-member-h-vf1")).toBe("60")
        typeField("frame-member-h-vf1", "100")
        const w = sizeWrites(log)[0]?.writes[0]
        expect(w).toEqual({ kind: "image", id: "i1", x: 150, y: 130, width: 80, height: 100 })
        expect(getText("frame-member-h-vf1")).toBe("100")
        magerie.gpu!.releaseTexture(tex)
    })
})

describe("size fields e2e - a group", () => {
    function mountGroup(): NodeGraphAction[] {
        const log = mount({
            paths: [bar("a", 150, 150, 100, 40, "g1"), bar("b", 150, 230, 100, 40, "g1")],
            groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }],
        })
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        openContents()
        click("vfrow-g1")
        flushAll()
        return log
    }

    test("W and H show its box; a typed W scales its rest transform along x only, one entry", () => {
        const log = mountGroup()
        expect(getText("frame-group-w-vf1")).toBe("100")
        expect(getText("frame-group-h-vf1")).toBe("120")
        const before = host.cursor()
        typeField("frame-group-w-vf1", "200")
        const props = log.filter((a): a is Extract<NodeGraphAction, { type: "setVectorGroupProps" }> => a.type === "setVectorGroupProps")
        expect(props.length).toBe(1)
        expect(props[0].transform?.scale).toEqual({ x: 2, y: 1 })
        expect(host.cursor()).toBe(before + 1)
        expect(getText("frame-group-w-vf1")).toBe("200")
        expect(getText("frame-group-h-vf1")).toBe("120")
    })

    test("the group's fields sit in the popover, readable", () => {
        mountGroup()
        for (const id of ["frame-group-w-vf1", "frame-group-h-vf1"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("frame-group-fields-vf1")
            expectElement(id).toNotBeTruncated()
            expectElement(id).toMeetWCAG("AA")
        }
        expect(auditLayout("frame-group-fields-vf1").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
