// Video Monitor click-to-select routing (#419 V1g)
//
// v1f's click-to-select passed its logical pin but was DEAD in the live app: the
// test called the pick callback directly and never drove the real pointer chain.
// The real bug: the node body's useNodeShell/useDrag captures the pointer on the
// down (setPointerCapture + stopPropagation), so the non-capturing pick layer
// never received the pointer-up -> the pick never fired. This drives the REAL
// chain via COORDINATE injection over a mounted VideoMonitorNode (the node body's
// own capture is inside the component, so a direct mount reproduces it faithfully).

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountWithProviders, getRect, flushAll, pointerSequence } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import type { GraphNode } from "../src/node-graph/types"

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

// Stub magerie.video so the monitor gets a session + texture => hasVideo=true
// (the pick layer only renders when a frame is showing).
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

describe("VideoMonitorNode click-to-select routing (#419 V1g)", () => {
    test("a coordinate click on the video body fires the registered pick (real chain)", async () => {
        const restore = stubVideo()
        try {
            const store = seededStore()
            const picks: Array<[number, number, number]> = []
            store.registerVideoPick("vm1", (fx, fy, t) => picks.push([fx, fy, t]))
            const moves: number[] = []
            mountWithProviders(
                <VideoMonitorNode
                    node={monitorNode()} getScale={() => 1} isSelected
                    playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => { moves.push(1) } }}
                    onParamChange={() => {}}
                />,
            )
            flushAll()
            const body = getRect("node-vm1")
            const cx = body.x + body.width / 2, cy = body.y + body.height / 2
            pointerSequence([
                { type: "down", x: cx, y: cy },
                { type: "up", x: cx, y: cy },
            ])
            expect(picks.length).toBe(1)          // pick fired through the real chain
            expect(moves.length).toBe(0)          // node did NOT move
        } finally {
            // Unmount under this test's stub: a Monitor left mounted holds the
            // stubbed session, and the next file's first mount destroys it under
            // that file's own stub (video-timelapse-playback logged a "destroy").
            mountWithProviders(<View />); flushAll()
            restore()
        }
    })

    // A Ctrl or Cmd click is a selection gesture everywhere on the board: on the
    // Monitor's body it toggles the node in the selection and does not pick a
    // clip, as on every other node's body.
    test("a Ctrl or Cmd click on the video body selects the node and does not pick", async () => {
        const restore = stubVideo()
        try {
            // bare Meta: both keys in turn, each a selection gesture on either platform
            for (const [mod, bit] of [["ctrlKey", magerie.Modifier.Ctrl], ["metaKey", magerie.Modifier.Meta]] as const) {
                const store = seededStore()
                const picks: number[] = []
                store.registerVideoPick("vm1", () => { picks.push(1); return true })
                const selects: Array<{ ctrlKey: boolean; metaKey: boolean }> = []
                mountWithProviders(
                    <VideoMonitorNode
                        node={monitorNode()} getScale={() => 1} isSelected
                        playbackStore={store}
                        chrome={{ onSelect: (_id, m) => { selects.push(m) }, onMove: () => {} }}
                        onParamChange={() => {}}
                    />,
                )
                flushAll()
                const body = getRect("node-vm1")
                const cx = body.x + body.width / 2, cy = body.y + body.height / 2
                pointerSequence([
                    { type: "down", x: cx, y: cy, modifiers: bit },
                    { type: "up", x: cx, y: cy, modifiers: bit },
                ])
                expect(picks.length).toBe(0)
                expect(selects.length).toBe(1)
                expect(selects[0][mod]).toBe(true)
                // Liveness: a plain click on the same spot picks.
                pointerSequence([
                    { type: "down", x: cx, y: cy },
                    { type: "up", x: cx, y: cy },
                ])
                expect(picks.length).toBe(1)
            }
        } finally {
            // Unmount under this test's stub: a Monitor left mounted holds the
            // stubbed session, and the next file's first mount destroys it under
            // that file's own stub (video-timelapse-playback logged a "destroy").
            mountWithProviders(<View />); flushAll()
            restore()
        }
    })
})
