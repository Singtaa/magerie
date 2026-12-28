// Video Monitor volume-slider routing + thumb removal (#419 V1g)
//
// v1f's volume slider passed its logical pin (the onChange fired) but was DEAD in
// the live app: interim onParamChange does NOT round-trip into node.params
// (NodeGraph skips setNodes on interim gestures), so a controlled value={volume}
// FROZE during the drag - the fill never moved, so it read as unresponsive. The
// fix gives the slider local drag-display state (mirrors the scrub slider's
// status.time). Also removes the round thumb (user request; keep the fill).
// These drive the REAL pointer chain via COORDINATE injection.

import React from "react"
import { describe, test, expect, mountWithProviders, mountTestHarness, getRect, flushAll, click, elementExists, settle, pointerSequence } from "./framework"
import { actionLog } from "./test-helpers"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import type { GraphNode, Graph, NodeGraphAction } from "../src/node-graph/types"

const DESC = JSON.stringify({ schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 2, tracks: [{ clips: [] }] })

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

function monitorNode(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 360, height: 240, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
        params,
    } as unknown as GraphNode
}

describe("VideoMonitorNode volume slider (#419 V1g)", () => {
    test("the FILL tracks the drag LIVE (interim value not frozen)", async () => {
        // The real prod bug: interim onParamChange does NOT round-trip into
        // node.params, so value={volume} froze -> the fill never moved. Assert the
        // FILL width actually grows mid-drag (before release), driven by the local
        // display state - mirroring the production commit-only-finals behavior.
        const restore = stubVideo()
        try {
            const store = seededStore()
            const params: Array<{ key: string; value: unknown }> = []
            const moves: number[] = []
            function Harness() {
                const [n, setN] = React.useState(monitorNode({ volume: 0.05 }))
                return (
                    <VideoMonitorNode
                        node={n} getScale={() => 1} isSelected
                        playbackStore={store}
                        chrome={{ onSelect: () => {}, onMove: () => { moves.push(1) } }}
                        onParamChange={(id, key, value, phase) => {
                            params.push({ key, value })
                            // Mirror production: commit ONLY finals to node.params
                            // (interim is intentionally dropped by NodeGraph).
                            if (phase !== "live" && key === "volume") setN(p => ({ ...p, params: { ...p.params, [key]: value } }))
                        }}
                    />
                )
            }
            mountWithProviders(<Harness />)
            flushAll()
            const before = getRect("video-monitor-volume-slider-vm1-fill").width
            const sl = getRect("video-monitor-volume-vm1")
            pointerSequence([
                { type: "down", x: sl.x + 2, y: sl.y + sl.height / 2 },
                { type: "move", x: sl.x + sl.width - 2, y: sl.y + sl.height / 2 },
            ])
            const midDrag = getRect("video-monitor-volume-slider-vm1-fill").width   // BEFORE release
            pointerSequence([{ type: "up", x: sl.x + sl.width - 2, y: sl.y + sl.height / 2 }])
            expect(params.some(p => p.key === "volume")).toBe(true)   // fired
            expect(midDrag > before + 5).toBe(true)                   // fill moved LIVE (not frozen)
            expect(moves.length).toBe(0)                              // node did NOT move
        } finally { restore() }
    })

    test("no round thumb on the volume slider (user asked to remove it); fill still shown", async () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            mountWithProviders(
                <VideoMonitorNode
                    node={monitorNode({ volume: 0.5 })} getScale={() => 1} isSelected
                    playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={() => {}}
                />,
            )
            flushAll()
            expect(elementExists("video-monitor-volume-slider-vm1-thumb")).toBe(false)  // fill-only
            expect(getRect("video-monitor-volume-slider-vm1-fill").width > 0).toBe(true) // fill still shown
        } finally { restore() }
    })

    test("full-graph: dragging the volume slider changes volume + does NOT move the node", async () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const actions = actionLog<NodeGraphAction>()
            const graph: Graph = {
                nodes: [{
                    id: "vm1", type: "videoMonitor", x: 80, y: 80, width: 360, height: 240, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                    params: { volume: 0.2 },
                }],
                connections: [],
            }
            mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} onAction={actions.push} playbackStore={store} /></ContextMenuProvider>)
            await settle("getRect('node-vm1').width > 0", () => getRect("node-vm1").width > 0, { budgetMs: 3000 })
            // Select the monitor so the transport pill is visible. Click the TITLE
            // PILL, not the body: the body is now the clip-pick surface (#419 V1g).
            click("node-title-pill-vm1")
            flushAll()
            const sl = getRect("video-monitor-volume-vm1")
            actions.clear()
            pointerSequence([
                { type: "down", x: sl.x + 4, y: sl.y + sl.height / 2 },
                { type: "move", x: sl.x + sl.width - 4, y: sl.y + sl.height / 2 },
                { type: "up", x: sl.x + sl.width - 4, y: sl.y + sl.height / 2 },
            ])
            const volumeChanged = actions.ofType("paramChange").some(a => a.paramKey === "volume")
            const nodeMoved = actions.ofType("moveNodes").length > 0
            expect(volumeChanged).toBe(true)
            expect(nodeMoved).toBe(false)
        } finally { restore() }
    })
})
