// Contents' Transform fields for a MULTI-selection (#994), the Figma way: X / Y
// are the selection's bounds and move the whole selection; Rotation, Scale and
// Opacity show the shared value or "Mixed", and a typed value sets every
// selected member about its own centre. One undo entry, and THE RULE: at the
// design one moveSelection for X / Y and one transformFrameMembers for
// Rotation (no Scale there, as for one member: W and H size it), one
// paramChange at the playhead or in a state.
// The disk path: four arcs, Rotation 360 once at the end key.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, type, pressKey, clearInput, elementExists, expectElement, getElement, getText, getPathBounds, auditLayout, pointerSequence } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"
import type { FrameKeyframes, FrameState } from "../src/node-types"

const DEG = Math.PI / 180
const SHIFT = { modifiers: magerie.Modifier.Shift }

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

/** A filled 100x40 bar. */
function bar(id: string, x: number, y: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 40), a(x, y + 40)],
        closed: true,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId,
    }
}

const host: { graph: () => Graph | null; undo: () => void } = { graph: () => null, undo: () => {} }

function RoundTrip({ initial, log, store }: { initial: Graph; log: NodeGraphAction[]; store?: PlaybackStore }) {
    const { graph, handleAction, actionLog, undo } = useGraphActions(initial)
    host.graph = () => graph
    host.undo = undo
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

/** Bars a (150..250 x 150..190) and b (150..250 x 230..270) in a Frame at
 *  (100, 100), both selected, Contents open. */
function mountTwo(extraParams: Record<string, unknown>, a: Partial<VectorPath> = {}): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 400, 300, extraParams)],
        connections: [],
        annotations: { strokes: [], paths: [{ ...bar("a", 150, 150, "vf1"), ...a }, bar("b", 150, 230, "vf1")] },
    }
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    magerie.injectPointerEvent("down", 200, 170)
    magerie.injectPointerEvent("up", 200, 170)
    magerie.injectPointerEvent("down", 200, 250, SHIFT)
    magerie.injectPointerEvent("up", 200, 250, SHIFT)
    flushAll()
    showFrameContents()
    flushAll()
    // Liveness: both bars really are selected.
    expectElement("vector-path-selection-a").toHaveNonZeroSize()
    expectElement("vector-path-selection-b").toHaveNonZeroSize()
    return log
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

/** Actions that each make an undo entry (useGraphActions merges interim ones). */
function entries(log: NodeGraphAction[], from: number): NodeGraphAction[] {
    return log.slice(from).filter(a => !("interim" in a && a.interim))
        .filter(a => a.type === "paramChange" || a.type === "moveSelection" || a.type === "updateVectorPath" || a.type === "transformFrameMembers")
}

describe("multi-selection fields (#994) - Keyframes", () => {
    test("the disk path: Rotation 360 at the end key turns every selected member, one entry", () => {
        const log = mountTwo({ keyframes: { tracks: {}, playhead: 1 } })
        expectElement("frame-member-fields-vf1").toBeVisible()
        expect(getText("frame-member-rotation-vf1")).toBe("0°")
        expect(getText("frame-member-scale-vf1")).toBe("100%")
        // X / Y: the selection's bounds centre, frame-local (150..250, 150..270).
        expect(getText("frame-member-x-vf1")).toBe("100")
        expect(getText("frame-member-y-vf1")).toBe("110")

        const n = log.length
        typeField("frame-member-rotation-vf1", "360")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        const w = made[0] as Extract<NodeGraphAction, { type: "paramChange" }>
        expect(w.paramKey).toBe("keyframes")
        const tracks = (w.value as FrameKeyframes).tracks
        for (const [id, pivot] of [["a", { x: 100, y: 70 }], ["b", { x: 100, y: 150 }]] as const) {
            const tr = tracks[id]
            expect(tr.rotation!.length).toBe(2)
            expect(tr.rotation![1].t).toBe(1)
            expect(Math.abs(tr.rotation![1].v - 360 * DEG)).toBeLessThan(1e-9)
            // Each about its OWN centre, not the selection's.
            expect(tr.pivot).toEqual(pivot)
        }
        expect(getText("frame-member-rotation-vf1")).toBe("360°")
    })

    test("rotations that differ read Mixed, and a typed value sets them all", () => {
        const log = mountTwo({ keyframes: { playhead: 1, tracks: { a: { pivot: { x: 100, y: 70 }, rotation: [{ t: 0, v: 0 }, { t: 1, v: 90 * DEG }] } } } })
        expect(getText("frame-member-rotation-vf1")).toBe("Mixed")
        typeField("frame-member-rotation-vf1", "45")
        const w = entries(log, 0).pop() as Extract<NodeGraphAction, { type: "paramChange" }>
        const tracks = (w.value as FrameKeyframes).tracks
        expect(Math.abs(tracks.a.rotation![1].v - 45 * DEG)).toBeLessThan(1e-9)
        expect(Math.abs(tracks.b.rotation![1].v - 45 * DEG)).toBeLessThan(1e-9)
        expect(getText("frame-member-rotation-vf1")).toBe("45°")
    })

    test("Opacity keys every selected member, one entry", () => {
        const log = mountTwo({ keyframes: { tracks: {}, playhead: 1 } })
        expect(getText("frame-member-opacity-vf1")).toBe("100%")
        expectElement("frame-member-opacity-vf1").toBeVisible()
        expectElement("frame-member-opacity-vf1").toBeInsideOf("frame-member-fields-vf1")
        expectElement("frame-member-opacity-vf1").toMeetWCAG("AA")
        expect(auditLayout("frame-member-fields-vf1").filter(i => i.severity === "error")).toHaveLength(0)
        const n = log.length
        typeField("frame-member-opacity-vf1", "50")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        const tracks = ((made[0] as Extract<NodeGraphAction, { type: "paramChange" }>).value as FrameKeyframes).tracks
        expect(tracks.a.opacity!.find(k => k.t === 1)!.v).toBe(0.5)
        expect(tracks.b.opacity!.find(k => k.t === 1)!.v).toBe(0.5)
    })

    test("X at the playhead moves the whole selection by the difference", () => {
        const log = mountTwo({ keyframes: { tracks: {}, playhead: 1 } })
        typeField("frame-member-x-vf1", "130")
        const tracks = ((entries(log, 0).pop() as Extract<NodeGraphAction, { type: "paramChange" }>).value as FrameKeyframes).tracks
        expect(tracks.a.translate!.find(k => k.t === 1)!.v).toEqual({ x: 30, y: 0 })
        expect(tracks.b.translate!.find(k => k.t === 1)!.v).toEqual({ x: 30, y: 0 })
    })
})

describe("multi-selection fields (#994) - the design and States", () => {
    test("at the design, X moves the selection as ONE moveSelection; Rotation shows, Scale doesn't", () => {
        const log = mountTwo({})
        expectElement("frame-member-fields-vf1").toBeVisible()
        expect(getText("frame-member-x-vf1")).toBe("100")
        expect(getText("frame-member-rotation-vf1")).toBe("0°")
        // As for one member: the design's size is W and H, so no Scale.
        expect(elementExists("frame-member-scale-vf1")).toBe(false)
        const a0 = getPathBounds("vector-path-a")!

        const n = log.length
        typeField("frame-member-x-vf1", "130")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        const mv = made[0] as Extract<NodeGraphAction, { type: "moveSelection" }>
        expect(mv.type).toBe("moveSelection")
        expect([...(mv.pathIds ?? [])].sort()).toEqual(["a", "b"])
        expect(mv.dx).toBe(30)
        expect(mv.dy).toBe(0)
        // The board followed.
        const a1 = getPathBounds("vector-path-a") ?? getPathBounds("vector-body")
        expect(Math.abs(a1!.x - a0.x - 30)).toBeLessThan(1)
        expect(getText("frame-member-x-vf1")).toBe("130")
    })

    test("at the design, Rotation 90 turns each member about its own centre, one entry", () => {
        const log = mountTwo({})
        // The drawn bounds carry a pad: measured on the 100-wide bar.
        const pad = (getPathBounds("vector-path-a")!.width - 100) / 2
        const n = log.length
        typeField("frame-member-rotation-vf1", "90")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        expect(made[0].type).toBe("transformFrameMembers")
        const paths = host.graph()!.annotations!.paths!
        for (const id of ["a", "b"]) expect(Math.abs(paths.find(p => p.id === id)!.rotation! - 90 * DEG)).toBeLessThan(1e-9)
        // Each 100x40 bar stands 40x100 about its own centre, not the selection's.
        for (const [id, cx, cy] of [["a", 200, 170], ["b", 200, 250]] as const) {
            const b = getPathBounds(`vector-path-${id}`)!
            expect(Math.abs(b.width - 2 * pad - 40)).toBeLessThan(1)
            expect(Math.abs(b.height - 2 * pad - 100)).toBeLessThan(1)
            expect(Math.abs(b.x + b.width / 2 - cx)).toBeLessThan(1)
            expect(Math.abs(b.y + b.height / 2 - cy)).toBeLessThan(1)
        }
        expect(getText("frame-member-rotation-vf1")).toBe("90°")
        // One undo puts both back.
        host.undo(); flushAll()
        for (const id of ["a", "b"]) expect(host.graph()!.annotations!.paths!.find(p => p.id === id)!.rotation ?? 0).toBe(0)
        expect(getText("frame-member-rotation-vf1")).toBe("0°")
    })

    test("at the design, rotations that differ read Mixed, and +90 turns each from its own", () => {
        const log = mountTwo({}, { rotation: 30 * DEG })
        expect(getText("frame-member-rotation-vf1")).toBe("Mixed")
        const n = log.length
        typeField("frame-member-rotation-vf1", "+90")
        expect(entries(log, n).length).toBe(1)
        const paths = host.graph()!.annotations!.paths!
        expect(Math.abs(paths.find(p => p.id === "a")!.rotation! - 120 * DEG)).toBeLessThan(1e-9)
        expect(Math.abs(paths.find(p => p.id === "b")!.rotation! - 90 * DEG)).toBeLessThan(1e-9)
    })

    test("at the design, rest opacities that differ read Mixed", () => {
        mountTwo({}, { opacity: 0.5 })
        expect(getText("frame-member-opacity-vf1")).toBe("Mixed")
    })

    test("in a later state, scales that differ read Mixed", () => {
        const states: FrameState[] = [
            { id: "s0", name: "Base", holdSec: 0, overrides: {} },
            { id: "s1", name: "Two", holdSec: 0, overrides: { a: { transform: { pivot: { x: 100, y: 70 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0 } } } },
        ]
        mountTwo({ states, activeState: 1 })
        expect(getText("frame-member-scale-vf1")).toBe("Mixed")
    })

    test("in a later state, Scale writes each member's override about its own centre, one entry", () => {
        const states: FrameState[] = [{ id: "s0", name: "Base", holdSec: 0, overrides: {} }, { id: "s1", name: "Two", holdSec: 0, overrides: {} }]
        const log = mountTwo({ states, activeState: 1 })
        expect(getText("frame-member-scale-vf1")).toBe("100%")
        const n = log.length
        typeField("frame-member-scale-vf1", "50")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        const w = made[0] as Extract<NodeGraphAction, { type: "paramChange" }>
        expect(w.paramKey).toBe("states")
        const ov = (w.value as FrameState[])[1].overrides
        expect(ov.a.transform!.scale).toEqual({ x: 0.5, y: 0.5 })
        expect(ov.b.transform!.scale).toEqual({ x: 0.5, y: 0.5 })
        expect(ov.a.transform!.pivot).toEqual({ x: 100, y: 70 })
        expect(ov.b.transform!.pivot).toEqual({ x: 100, y: 150 })
    })
})

/** A snapshot that serves a real texture for the image's source, so it draws
 *  and takes a tap. */
function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

describe("multi-selection fields (#994) - the design, mixed kinds", () => {
    test("Rotation 90 turns a path, an image and a text each about its own centre, one entry", () => {
        const log: NodeGraphAction[] = []
        const img: FrameImageElement = { id: "i1", frameId: "vf1", x: 300, y: 150, width: 80, height: 80, source: { kind: "node", nodeId: "src1" } }
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        const txt: TextObject = { id: "t1", x: 150, y: 300, text: "Hi", fontFamily: "Inter", fontSize: 20, color: "#000000", frameId: "vf1" }
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 500, 400)],
            connections: [],
            annotations: { strokes: [], paths: [bar("a", 150, 150, "vf1")], images: [img], texts: [txt] },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={graph} log={log} store={texturedStore()} />)
        flushAll()
        const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
        tap(200, 170)
        tap(340, 190, magerie.Modifier.Shift)
        const t0 = getElement("text-object-t1")!.getScreenRect()
        tap(t0.x + t0.width / 2, t0.y + t0.height / 2, magerie.Modifier.Shift)
        flushAll()
        showFrameContents()
        flushAll()
        expect(getText("frame-member-rotation-vf1")).toBe("0°")

        const n = log.length
        typeField("frame-member-rotation-vf1", "90")
        const made = entries(log, n)
        expect(made.length).toBe(1)
        expect(made[0].type).toBe("transformFrameMembers")
        const a = host.graph()!.annotations!
        expect(Math.abs(a.paths!.find(p => p.id === "a")!.rotation! - 90 * DEG)).toBeLessThan(1e-9)
        // The square image turns in place: its rect stays, its rotation is 90.
        const i = a.images!.find(e => e.id === "i1")!
        expect([Math.round(i.x), Math.round(i.y), Math.round(i.width), Math.round(i.height)]).toEqual([300, 150, 80, 80])
        expect(Math.abs(i.rotation! - 90 * DEG)).toBeLessThan(1e-9)
        // The text turns about its box's centre, so its origin swings round it.
        const t = a.texts!.find(e => e.id === "t1")!
        expect(t.rotation).toBe(90)
        const cx = t0.x + t0.width / 2, cy = t0.y + t0.height / 2
        expect(Math.abs(t.x - (cx + t0.height / 2))).toBeLessThan(1.5)
        expect(Math.abs(t.y - (cy - t0.width / 2))).toBeLessThan(1.5)
        expect(getText("frame-member-rotation-vf1")).toBe("90°")
    })
})
