// Video Monitor select-then-manipulate interaction model (#419 V1h)
//
// The final gizmo interaction model, driven through the REAL pointer chain via
// COORDINATE injection over a mounted VideoMonitorNode (the v1g standing rule).
//
// Model: the gizmo overlay captures the pointer ONLY over the SELECTED clip's
// rect + handles (transform). Everything else leaves the body in charge:
//   - DRAG (anywhere non-selected-rect) moves the NODE, never changing selection.
//   - CLICK on a clip's rect picks that clip; CLICK on black selects the Monitor
//     node (pick miss -> node selection).
//
// Body == raster (640x360) so computeContainTransform is identity: body px == the
// raster px the registered pick hit-tests. Pick spy rule:
//   clip A = the selected clip's area  (fx,fy in [0.35,0.65]) -> hit
//   clip B = a second clip to the right (fx in [0.75,0.95], fy in [0.35,0.65]) -> hit
//   else -> miss (black frame)

import React from "react"
import { describe, test, expect, mountWithProviders, getRect, flushAll, pointerSequence } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, type VideoGizmoContext, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import type { GraphNode, SelectModifiers } from "../src/node-graph/types"

const W = 640, H = 360
const DESC = JSON.stringify({ schemaVersion: 2, width: W, height: H, fps: 30, duration: 2, tracks: [{ clips: [] }] })

function seededStore(): PlaybackStore {
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map([["vm1", DESC]]),
    }
    store.update(snap)
    return store
}

function stubVideo(): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = () => "sess1"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 2, playing: false })
    v.seek = () => {}
    v.play = () => {}
    v.pause = () => {}
    v.setSessionVolume = () => {}
    return () => { Object.assign(v, saved) }
}

function monitorNode(): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 40, y: 40, width: W, height: H, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
        params: {},
    } as unknown as GraphNode
}

// Pick spy that hit-tests clip A (center) + clip B (right), else miss.
function installPick(store: PlaybackStore) {
    const calls: Array<{ fx: number; fy: number }> = []
    store.registerVideoPick("vm1", (fx, fy) => {
        calls.push({ fx, fy })
        const inA = fx >= 0.35 && fx <= 0.65 && fy >= 0.35 && fy <= 0.65
        const inB = fx >= 0.75 && fx <= 0.95 && fy >= 0.35 && fy <= 0.65
        return inA || inB
    })
    return calls
}

// A selected-clip gizmo context, scale 0.3 -> rect covers clip A's area.
function gizmoCtx(onTransformChange: (p: unknown, f: boolean) => void): VideoGizmoContext {
    return {
        timelineNodeId: "tl1", selectedClipId: "A", clipRange: { start: 0, end: 5 },
        fit: "fit", transform: { scale: 0.3 },
        sourceSize: { width: W, height: H }, raster: { width: W, height: H },
        onTransformChange: (p, phase) => onTransformChange(p, phase === "commit"),
    }
}

type Spies = {
    moves: number
    selects: Array<{ id: string; mods: SelectModifiers }>
}
function mountMonitor(store: PlaybackStore, spies: Spies) {
    mountWithProviders(
        <VideoMonitorNode
            node={monitorNode()} getScale={() => 1} isSelected={false}
            playbackStore={store}
            chrome={{ onSelect: (id, mods) => spies.selects.push({ id, mods }), onMove: () => { spies.moves++ } }}
            onParamChange={() => {}}
        />,
    )
    flushAll()
}

describe("VideoMonitorNode select-then-manipulate - NO clip selected (#419 V1h)", () => {
    test("drag over video moves the NODE; no pick, no selection change", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            mountMonitor(store, spies)
            const b = getRect("node-vm1")
            pointerSequence([
                { type: "down", x: b.x + 320, y: b.y + 180 },
                { type: "move", x: b.x + 400, y: b.y + 180 },
                { type: "up", x: b.x + 400, y: b.y + 180 },
            ])
            expect(spies.moves > 0).toBe(true)      // node moved
            expect(picks.length).toBe(0)            // no pick on a drag
            expect(spies.selects.length).toBe(0)    // selection unchanged
        } finally { restore() }
    })

    test("click on a clip rect picks the clip; node NOT moved/selected", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            mountMonitor(store, spies)
            const b = getRect("node-vm1")
            pointerSequence([{ type: "down", x: b.x + 320, y: b.y + 180 }], { flush: "none" })   // clip A center
            pointerSequence([{ type: "up", x: b.x + 320, y: b.y + 180 }])
            expect(picks.length).toBe(1)            // pick ran
            expect(spies.selects.length).toBe(0)    // node NOT selected (pick HIT)
            expect(spies.moves).toBe(0)             // node NOT moved
        } finally { restore() }
    })

    test("click on black selects the MONITOR node (pick miss)", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            mountMonitor(store, spies)
            const b = getRect("node-vm1")
            pointerSequence([{ type: "down", x: b.x + 40, y: b.y + 180 }], { flush: "none" })    // far left = black
            pointerSequence([{ type: "up", x: b.x + 40, y: b.y + 180 }])
            expect(picks.length).toBe(1)                    // pick ran (missed)
            expect(spies.selects.map(s => s.id)).toEqual(["vm1"])   // node selected
            expect(spies.moves).toBe(0)
        } finally { restore() }
    })
})

describe("VideoMonitorNode select-then-manipulate - CLIP selected (#419 V1h)", () => {
    function mountSelected(store: PlaybackStore, spies: Spies) {
        const transforms: Array<{ p: unknown; f: boolean }> = []
        mountMonitor(store, spies)
        store.publishVideoGizmoContext("vm1", gizmoCtx((p, f) => transforms.push({ p, f })))
        flushAll()
        return transforms
    }

    test("drag on the SELECTED rect transforms the clip; node does not move", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            const transforms = mountSelected(store, spies)
            const b = getRect("node-vm1")
            // Center (320,180) is inside the scale-0.3 gizmo rect -> move gesture.
            pointerSequence([
                { type: "down", x: b.x + 320, y: b.y + 180 },
                { type: "move", x: b.x + 360, y: b.y + 180 },
                { type: "up", x: b.x + 360, y: b.y + 180 },
            ])
            expect(transforms.some(t => t.f)).toBe(true)   // committed a transform
            expect(spies.moves).toBe(0)                    // node did NOT move
            expect(picks.length).toBe(0)
        } finally { restore() }
    })

    test("drag OUTSIDE the selected rect moves the node; no transform", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            const transforms = mountSelected(store, spies)
            const b = getRect("node-vm1")
            // Far left (60,180) is outside the scale-0.3 rect -> bubbles to the body.
            pointerSequence([
                { type: "down", x: b.x + 60, y: b.y + 180 },
                { type: "move", x: b.x + 140, y: b.y + 180 },
                { type: "up", x: b.x + 140, y: b.y + 180 },
            ])
            expect(spies.moves > 0).toBe(true)             // node moved
            expect(transforms.length).toBe(0)             // no transform
        } finally { restore() }
    })

    test("click a DIFFERENT clip rect routes a pick (switch); node not selected", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            mountSelected(store, spies)
            const b = getRect("node-vm1")
            // (544,180) -> fx 0.85 = clip B, outside the selected rect -> pick hit.
            pointerSequence([
                { type: "down", x: b.x + 544, y: b.y + 180 },
                { type: "up", x: b.x + 544, y: b.y + 180 },
            ])
            expect(picks.length).toBe(1)
            expect(Math.abs(picks[picks.length - 1].fx - 0.85) < 0.05).toBe(true)   // hit clip B
            expect(spies.selects.length).toBe(0)           // pick HIT -> node not selected
        } finally { restore() }
    })

    test("a click on the selected rect YIELDS to an overlapping clip on top (#419 V2y)", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            // Ctx for selected clip A whose gizmo rect covers the center, PLUS the
            // V2y probe: the TOPMOST clip at the pressed point is "B" (drawn above
            // A there). The gizmo must NOT capture - the press bubbles to the body,
            // whose click routes a pick (selection switch), not a transform.
            const transforms: Array<{ p: unknown; f: boolean }> = []
            const ctx = gizmoCtx((p, f) => transforms.push({ p, f }))
            ctx.topmostClipIdAt = () => "B"
            store.publishVideoGizmoContext("vm1", ctx)
            mountMonitor(store, spies)
            const b = getRect("node-vm1")
            // CLICK (no drag) at the gizmo-rect center - inside A's selected rect,
            // but B is on top there.
            pointerSequence([
                { type: "down", x: b.x + 320, y: b.y + 180 },
                { type: "up", x: b.x + 320, y: b.y + 180 },
            ])
            expect(transforms.length).toBe(0)          // no transform capture
            expect(spies.moves).toBe(0)                // click, not a node drag
            expect(picks.length).toBe(1)               // the click picked (selection switch)
            expect(Math.abs(picks[0].fx - 0.5) < 0.02).toBe(true)
        } finally { restore() }
    })

    // Hero prep (5 Oct): a full-frame rain lane above the steam lane made the
    // steam's body unmovable; every press went to the rain, and the drag moved
    // the Monitor NODE instead.
    test("a DRAG on the selected rect under another clip moves the SELECTED clip (#419 V2y)", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            const transforms: Array<{ p: unknown; f: boolean }> = []
            const ctx = gizmoCtx((p, f) => transforms.push({ p, f }))
            ctx.topmostClipIdAt = () => "B"
            store.publishVideoGizmoContext("vm1", ctx)
            mountMonitor(store, spies)
            const b = getRect("node-vm1")
            pointerSequence([
                { type: "down", x: b.x + 320, y: b.y + 180 },
                { type: "move", x: b.x + 322, y: b.y + 180 },
            ], { flush: "none" })   // inside the slop: still undecided
            flushAll()
            expect(transforms.length).toBe(0)
            pointerSequence([
                { type: "move", x: b.x + 384, y: b.y + 180 },
                { type: "up", x: b.x + 384, y: b.y + 180 },
            ])
            const final = transforms.filter(t => t.f)
            expect(final.length).toBe(1)
            expect(Math.abs((final[0].p as { x: number }).x - 64 / W) < 0.002).toBe(true)   // moved by the full drag
            expect(spies.moves).toBe(0)                // the node stayed put
            expect(picks.length).toBe(0)               // and nothing was picked
        } finally { restore() }
    })

    test("click on black deselects the clip AND selects the Monitor node", () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks = installPick(store)
            const spies: Spies = { moves: 0, selects: [] }
            mountSelected(store, spies)
            const b = getRect("node-vm1")
            pointerSequence([{ type: "down", x: b.x + 60, y: b.y + 180 }], { flush: "none" })    // black (outside rect + miss)
            pointerSequence([{ type: "up", x: b.x + 60, y: b.y + 180 }])
            expect(picks.length).toBe(1)                    // pick ran (miss -> timeline deselects)
            expect(spies.selects.map(s => s.id)).toEqual(["vm1"])   // node selected
        } finally { restore() }
    })
})
