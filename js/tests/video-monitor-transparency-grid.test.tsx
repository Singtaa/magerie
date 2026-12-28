// Video Monitor transparency-grid toggle (#419 V2s)
//
// The Monitor composites over opaque BLACK by design (final-output semantics),
// which reads as "broken" when previewing an alpha-carrying comp. This opt-in
// toggle mirrors the Video Render preview: the SESSION descriptor copy gains
// __previewTransparent (compositor clears transparent) + a checker renders behind
// the video. Export is untouched. The toggle only surfaces for a matted comp.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, click, elementExists, auditLayout } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import type { GraphNode } from "../src/node-graph/types"
import type { ChangePhase } from "../src/utils"

const clip = (matte: boolean) => ({
    sourceRef: { path: "c.mp4", guid: "c", hasAudio: false, ...(matte ? { mattePath: "m.mp4" } : {}) },
    timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false,
})
const OPAQUE = JSON.stringify({ schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 2, tracks: [{ clips: [clip(false)] }] })
const MATTED = JSON.stringify({ schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 2, tracks: [{ clips: [clip(true)] }] })

function seededStore(desc: string): PlaybackStore {
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeVideoOutputs: new Map([["vm1", desc]]),
    }
    store.update(snap)
    return store
}

function stubVideo(captured: { desc?: string }): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = (d: string) => { captured.desc = d; return "sess1" }
    v.setDescriptor = (_s: string, d: string) => { captured.desc = d }
    v.destroySession = () => {}
    v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 2, playing: false })
    v.seek = () => {}; v.play = () => {}; v.pause = () => {}; v.setSessionVolume = () => {}
    return () => { Object.assign(v, saved) }
}

function monitorNode(params: Record<string, unknown>, w = 320, h = 220): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: w, height: h, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }], params,
    } as unknown as GraphNode
}

type PC = (id: string, key: string, value: unknown, phase?: ChangePhase) => void
function mountMonitor(store: PlaybackStore, params: Record<string, unknown>, onParamChange?: PC, w = 320, h = 220) {
    mountWithProviders(
        <VideoMonitorNode
            node={monitorNode(params, w, h)} getScale={() => 1} isSelected
            playbackStore={store}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={onParamChange ?? (() => {})}
        />
    )
    flushAll()
}

describe("VideoMonitorNode transparency grid (#419 V2s)", () => {
    test("the grid toggle surfaces ONLY for an alpha-carrying (matted) comp", () => {
        const cap: { desc?: string } = {}
        let restore = stubVideo(cap)
        try {
            mountMonitor(seededStore(OPAQUE), {})
            expect(elementExists("video-monitor-grid-vm1")).toBe(false)   // opaque comp: no toggle
        } finally { restore() }
        restore = stubVideo(cap)
        try {
            mountMonitor(seededStore(MATTED), {})
            expect(elementExists("video-monitor-grid-vm1")).toBe(true)    // matted comp: toggle appears
        } finally { restore() }
    })

    test("ON injects __previewTransparent into the SESSION copy; the pipeline descriptor stays opaque (export unaffected)", () => {
        const cap: { desc?: string } = {}
        const restore = stubVideo(cap)
        try {
            const store = seededStore(MATTED)
            mountMonitor(store, { transparencyGrid: true })
            expect(cap.desc).toBeTruthy()
            expect(cap.desc ? JSON.parse(cap.desc).__previewTransparent : undefined).toBe(true)   // session clears transparent
            // The descriptor the exporter reads (the node's pipeline output) never got the flag.
            const pipelineDesc = store.getSnapshot().nodeVideoOutputs.get("vm1")!
            expect(JSON.parse(pipelineDesc).__previewTransparent).toBe(undefined)
        } finally { restore() }
    })

    test("OFF / default: session descriptor has NO flag (opaque black - honest final output)", () => {
        const cap: { desc?: string } = {}
        const restore = stubVideo(cap)
        try {
            mountMonitor(seededStore(MATTED), { transparencyGrid: false })
            expect(cap.desc).toBeTruthy()
            expect(cap.desc ? JSON.parse(cap.desc).__previewTransparent : undefined).toBe(undefined)
        } finally { restore() }
    })

    test("the video's Image draws the checker under it ONLY when the grid is on", () => {
        // The video's own Image carries the checker since #1274: its cell size, 0 with none.
        const checkerCell = () => {
            expect(elementExists("video-monitor-image-vm1")).toBe(true)
            const el = magerie.findElementByTestId("video-monitor-image-vm1") as unknown as { getTransparencyCheckerCellSize(): number }
            return el.getTransparencyCheckerCellSize()
        }
        const cap: { desc?: string } = {}
        let restore = stubVideo(cap)
        try {
            mountMonitor(seededStore(MATTED), { transparencyGrid: true })
            expect(checkerCell() > 0).toBe(true)
        } finally { restore() }
        restore = stubVideo(cap)
        try {
            mountMonitor(seededStore(MATTED), { transparencyGrid: false })
            expect(checkerCell()).toBe(0)
        } finally { restore() }
    })

    test("clicking the toggle commits transparencyGrid as ONE undoable paramChange (interim=false)", () => {
        const cap: { desc?: string } = {}
        const restore = stubVideo(cap)
        try {
            const commits: Array<{ key: string; value: unknown; interim: boolean }> = []
            mountMonitor(seededStore(MATTED), {}, (_id, key, value, phase) => commits.push({ key, value, interim: phase === "live" }))
            click("video-monitor-grid-vm1")
            flushAll()
            const grid = commits.filter(x => x.key === "transparencyGrid")
            expect(grid.length).toBe(1)
            expect(grid[0].value).toBe(true)
            expect(grid[0].interim).toBe(false)   // committed (undoable), not an interim gesture
        } finally { restore() }
    })

    test("pill layout audits clean with the grid on; grid + speaker + volume all present", () => {
        const cap: { desc?: string } = {}
        const restore = stubVideo(cap)
        try {
            mountMonitor(seededStore(MATTED), { transparencyGrid: true })
            expect(elementExists("video-monitor-grid-vm1")).toBe(true)
            expect(elementExists("video-monitor-mute-vm1")).toBe(true)
            expect(elementExists("video-monitor-volume-vm1")).toBe(true)
            // Audit the transport PILL: the grid + speaker + volume must all fit (no
            // overflow / zero-size) alongside the scrub slider at the default width.
            const errors = auditLayout("video-transport-vm1").filter(i => i.severity === "error")
            expect(errors.length).toBe(0)
        } finally { restore() }
    })
})
