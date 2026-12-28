// Playback flushes and React. During Play the pipeline flushes up to ~31
// times a second, and the store's native bindings carry each flush to the
// board without React. A flush also bumped usePipeline's executionVersion
// state, so the component that owns usePipeline (the App) re-rendered,
// synchronously, once per flush: 44 ms a flush on the Hero board on
// Windows, which dropped it from 55 to 7.7 fps under global Play. Its one
// reader, the paint toolbar's brush shape textures, now follows the store
// itself (useBrushShapeTextures).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, waitFor, advanceFrames } from "./framework"
import { usePipeline, PlaybackStore } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { useBrushShapeTextures } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { NodeType, NodeParamsMap } from "../src/document"
import type { Connection } from "../src/graph-model"

function timeNode(id: string): ExecutableNode {
    const node = createGraphNode({ type: "time", x: 0, y: 0, id })
    return { ...node, type: node.type as NodeType, params: { ...(node.params ?? {}), value: 0, speed: 1 } as NodeParamsMap[NodeType] }
}

describe("playback flushes stay out of React", () => {
    test("Play: the component that owns usePipeline does not re-render per flush", async () => {
        let pipe: UsePipelineResult | null = null
        let renders = 0
        function Harness() {
            renders++
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        pipe!.setGraph([timeNode("time1")], [])
        let flushes = 0
        const unbind = pipe!.playbackStore.registerNativeBinding("test-flush-count", () => { flushes++ })
        try {
            pipe!.play()
            flushAll()
            // Play's own isPlaying render is behind this line.
            const before = renders
            await waitFor(() => flushes >= 6, { timeout: 3000, label: "six playback flushes" })
            expect(`renders over ${flushes >= 6 ? "6+" : flushes} flushes: ${renders - before}`).toBe("renders over 6+ flushes: 0")
        } finally {
            pipe!.pause()
            unbind()
            // A tick in flight at the pause still schedules its flush.
            advanceFrames(4)
        }
    })

    // Stable identities, as the board's graph is between edits.
    const NODES = [{ id: "shape1", type: "noise" }, { id: "brush1", type: "brush" }]
    const CONNECTIONS: Connection[] = [
        { id: "c1", fromNodeId: "shape1", fromPortId: "shape1-out-image", toNodeId: "brush1", toPortId: "brush1-in-shape" },
    ]

    test("a brush's shape texture follows the store paused and playing; a flush that moves no brush id does not render", () => {
        const store = new PlaybackStore()
        let seen: Map<string, string> | null = null
        let renders = 0
        function Probe() {
            renders++
            seen = useBrushShapeTextures(store, NODES, CONNECTIONS)
            return null
        }
        mountTestHarness(<Probe />)
        const push = (textures: [string, string][]) => {
            store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map(textures) })
            flushAll()
        }
        try {
            // Paused: the store's listeners.
            push([["shape1", "tex_a"]])
            expect(seen!.get("node:brush1")).toBe("tex_a")
            // Playing: the listeners are silent, the native bindings run.
            store.setPlaying(true)
            flushAll()
            push([["shape1", "tex_b"]])
            expect(seen!.get("node:brush1")).toBe("tex_b")

            const rendersBefore = renders
            const mapBefore = seen
            push([["shape1", "tex_b"], ["other", "tex_z"]])
            expect(store.getSnapshot().nodeOutputTextures.get("other")).toBe("tex_z")
            expect(renders).toBe(rendersBefore)
            expect(seen).toBe(mapBefore)
        } finally {
            store.setPlaying(false)
            flushAll()
        }
    })
})
