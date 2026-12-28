// W and H past the design (#1010): in a later state or at a keyed playhead
// they show the member as drawn and write a per-axis scale where every other
// field writes (THE RULE): the state's override, or a scale key at the
// playhead. The design is left as it is. A path or an image scales about its
// centre; a group keys its animation's scale, its rest transform untouched.
// Text keeps W and H hidden past the design, and so does a member turned off
// the Frame's axes: there the override's scale is not along its own axes,
// and Scale sizes it.

import React from "react"
import {
    describe, describeIf, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, getText, pixelAt,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, showFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import type { FrameState, FrameKeyframes } from "../src/node-types"
import { PlaybackStore, isGPUAvailable } from "../src/pipeline"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const SHIFT = magerie.Modifier.Shift

function frame(params: Record<string, unknown>): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
/** A filled w x h bar with its top-left at (x, y). */
const bar = (id: string, x: number, y: number, w: number, h: number, parentId?: string): VectorPath =>
    ({ id, anchors: [A(x, y), A(x + w, y), A(x + w, y + h), A(x, y + h)], closed: true, style: RED, frameId: "vf1", ...(parentId ? { parentId } : {}) })

/** State 2 of two, no overrides yet. */
const STATE_2 = { states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }] as FrameState[], activeState: 1 }
/** Keyframes, the playhead at 1 s, nothing keyed. */
const AT_1S = { keyframes: { tracks: {}, playhead: 1 } }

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

function mount(annotations: Partial<NonNullable<Graph["annotations"]>>, params: Record<string, unknown>, playbackStore?: PlaybackStore): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [frame(params)], connections: [], annotations: { strokes: [], ...annotations } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} playbackStore={playbackStore} />)
    flushAll()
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
type ParamChange = Extract<NodeGraphAction, { type: "paramChange" }>
const paramChanges = (log: NodeGraphAction[], key: string) => log.filter((a): a is ParamChange => a.type === "paramChange" && a.paramKey === key && !a.interim)
const designWrites = (log: NodeGraphAction[]) => log.filter(a => a.type === "setVectorMemberSizes" || a.type === "setVectorGroupProps")

describe("W and H past the design - a path", () => {
    test("in state 2 W shows it as drawn; a typed W scales that state's override along x, about its centre, one entry", () => {
        const log = mount({ paths: [bar("m1", 150, 150, 100, 40)] }, STATE_2)
        tap(200, 170)
        openContents()
        expect(getText("frame-member-w-vf1")).toBe("100")
        expect(getText("frame-member-h-vf1")).toBe("40")
        // Liveness: the bar is drawn where the probes expect it.
        expect(isRed(160, 170)).toBe(true)
        expect(isRed(120, 170)).toBe(false)
        const before = host.cursor()
        typeField("frame-member-w-vf1", "200")
        const writes = paramChanges(log, "states")
        expect(writes.length).toBe(1)
        expect(host.cursor()).toBe(before + 1)
        expect(designWrites(log)).toHaveLength(0)
        const next = writes[0].value as FrameState[]
        expect(next[1].overrides!.m1.transform!.scale).toEqual({ x: 2, y: 1 })
        expect(next[0].overrides).toEqual({})
        // 100..300 now, centred on 200 as before.
        expect(isRed(120, 170)).toBe(true)
        expect(isRed(290, 170)).toBe(true)
        expect(getText("frame-member-w-vf1")).toBe("200")
        expect(getText("frame-member-h-vf1")).toBe("40")
        expect(getText("frame-member-scale-vf1")).toBe("200/100%")
        expect(getText("frame-member-x-vf1")).toBe("100")
        host.undo(); flushAll()
        expect(isRed(120, 170)).toBe(false)
    })

    test("at a keyed playhead a typed H keys scale only, at the playhead, about the member's centre", () => {
        const log = mount({ paths: [bar("m1", 150, 150, 100, 40)] }, AT_1S)
        tap(200, 170)
        openContents()
        expect(getText("frame-member-h-vf1")).toBe("40")
        typeField("frame-member-h-vf1", "80")
        const writes = paramChanges(log, "keyframes")
        expect(writes.length).toBe(1)
        expect(designWrites(log)).toHaveLength(0)
        const tr = (writes[0].value as FrameKeyframes).tracks.m1
        expect(tr.scale).toEqual([{ t: 0, v: { x: 1, y: 1 } }, { t: 1, v: { x: 1, y: 2 } }])
        expect(tr.pivot).toEqual({ x: 100, y: 70 })
        expect(tr.translate).toBe(undefined)
        expect(tr.rotation).toBe(undefined)
        expect(getText("frame-member-h-vf1")).toBe("80")
        expect(getText("frame-member-w-vf1")).toBe("100")
    })

    test("field math: W *2 in state 2 doubles it from what is drawn", () => {
        const log = mount({ paths: [bar("m1", 150, 150, 100, 40)] }, STATE_2)
        tap(200, 170)
        openContents()
        typeField("frame-member-scale-vf1", "50")
        expect(getText("frame-member-w-vf1")).toBe("50")
        typeField("frame-member-w-vf1", "*2")
        expect(getText("frame-member-w-vf1")).toBe("100")
        expect(getText("frame-member-h-vf1")).toBe("20")
        const next = paramChanges(log, "states").at(-1)!.value as FrameState[]
        expect(next[1].overrides!.m1.transform!.scale).toEqual({ x: 1, y: 0.5 })
    })
})

describe("W and H past the design - several members", () => {
    test("in state 2 widths that differ read Mixed; +20 widens each from its own, in one entry", () => {
        const log = mount({ paths: [bar("m1", 150, 150, 100, 40), bar("m2", 150, 240, 50, 20)] }, STATE_2)
        tap(200, 170)
        tap(170, 250, SHIFT)
        openContents()
        expect(getText("frame-member-w-vf1")).toBe("Mixed")
        const before = host.cursor()
        typeField("frame-member-w-vf1", "+20")
        const writes = paramChanges(log, "states")
        expect(writes.length).toBe(1)
        expect(host.cursor()).toBe(before + 1)
        const o = (writes[0].value as FrameState[])[1].overrides!
        expect(o.m1.transform!.scale).toEqual({ x: 1.2, y: 1 })
        expect(o.m2.transform!.scale).toEqual({ x: 1.4, y: 1 })
        typeField("frame-member-w-vf1", "150")
        expect(getText("frame-member-w-vf1")).toBe("150")
    })
})

describe("W and H past the design - a group", () => {
    function mountGroup(params: Record<string, unknown>): NodeGraphAction[] {
        const log = mount({
            paths: [bar("a", 150, 150, 100, 40, "g1"), bar("b", 150, 230, 100, 40, "g1")],
            groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }],
        }, params)
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        openContents()
        click("vfrow-g1")
        flushAll()
        return log
    }

    test("in state 2 W and H show its box; a typed W keys its animation's scale along x, the rest transform untouched", () => {
        const log = mountGroup(STATE_2)
        expect(getText("frame-group-w-vf1")).toBe("100")
        expect(getText("frame-group-h-vf1")).toBe("120")
        const before = host.cursor()
        typeField("frame-group-w-vf1", "200")
        expect(designWrites(log)).toHaveLength(0)
        const writes = paramChanges(log, "states")
        expect(writes.length).toBe(1)
        expect(host.cursor()).toBe(before + 1)
        expect((writes[0].value as FrameState[])[1].overrides!.g1.transform!.scale).toEqual({ x: 2, y: 1 })
        expect(getText("frame-group-w-vf1")).toBe("200")
        expect(getText("frame-group-h-vf1")).toBe("120")
    })

    test("at a keyed playhead a typed H keys the group's scale at the playhead", () => {
        const log = mountGroup(AT_1S)
        typeField("frame-group-h-vf1", "60")
        expect(designWrites(log)).toHaveLength(0)
        const tr = (paramChanges(log, "keyframes")[0].value as FrameKeyframes).tracks.g1
        expect(tr.scale).toEqual([{ t: 0, v: { x: 1, y: 1 } }, { t: 1, v: { x: 1, y: 0.5 } }])
        expect(getText("frame-group-h-vf1")).toBe("60")
    })
})

function nodeImage(id: string, x: number, y: number, w: number, h: number, sourceNodeId: string, rotation?: number): FrameImageElement {
    return { id, frameId: "vf1", x, y, width: w, height: h, source: { kind: "node", nodeId: sourceNodeId }, ...(rotation !== undefined ? { rotation } : {}) }
}
function imageStore() {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return { store, release: () => magerie.gpu!.releaseTexture(tex) }
}

describeIf(isGPUAvailable(), "W and H past the design - an image", () => {
    test("in state 2 a typed W scales its override along x", () => {
        const { store, release } = imageStore()
        const log = mount({ images: [nodeImage("i1", 150, 150, 80, 60, "src1")] }, STATE_2, store)
        tap(190, 180)
        openContents()
        expect(getText("frame-member-w-vf1")).toBe("80")
        typeField("frame-member-w-vf1", "160")
        expect(designWrites(log)).toHaveLength(0)
        expect((paramChanges(log, "states")[0].value as FrameState[])[1].overrides!.i1.transform!.scale).toEqual({ x: 2, y: 1 })
        expect(getText("frame-member-w-vf1")).toBe("160")
        expect(getText("frame-member-h-vf1")).toBe("60")
        release()
    })

    test("an image turned off the Frame's axes keeps W and H hidden past the design: Scale sizes it", () => {
        const { store, release } = imageStore()
        mount({ images: [nodeImage("i1", 150, 150, 80, 60, "src1", 0.5)] }, STATE_2, store)
        tap(190, 180)
        openContents()
        // Liveness: its fields are up, with Scale.
        expect(elementExists("frame-member-scale-vf1")).toBe(true)
        expect(elementExists("frame-member-w-vf1")).toBe(false)
        release()
    })
})

describe("W and H past the design - text", () => {
    test("text keeps W and H hidden past the design: Scale sizes it", () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        const text: TextObject = { id: "t1", x: 150, y: 150, text: "Size me", fontFamily: "Inter", fontSize: 24, color: "#000000", frameId: "vf1" }
        mount({ texts: [text] }, STATE_2)
        tap(170, 162)
        openContents()
        expect(elementExists("frame-member-scale-vf1")).toBe(true)
        expect(elementExists("frame-member-w-vf1")).toBe(false)
        expect(elementExists("frame-member-h-vf1")).toBe(false)
    })
})
