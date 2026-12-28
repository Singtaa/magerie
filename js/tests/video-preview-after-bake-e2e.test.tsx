// P2 (#419 V2o): after a bake, a downstream filter's PREVIEW goes fully
// transparent during playback (a freed texture, not stale content). Repro through
// the REAL usePipeline (its nodeComplete -> retain/flush -> playbackStore dance) +
// the REAL bake (useVideoRender): play a tick (assert the filter's store texture
// renders ink), run a full bake (churns the retain dance across ~frames), play
// another tick, and assert the filter's store texture STILL renders ink.

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, advanceFrames, flushAll, settle, wallSleep, missing } from "./framework"
import { usePipeline, toExecutableNodes, type UsePipelineResult, type PlaybackStore } from "../src/pipeline"
import { useVideoRender } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { Connection } from "../src/graph-model"
import { stagesLikeWrites } from "./test-helpers"

interface Api { engine: UsePipelineResult["engine"]; store: PlaybackStore; render: (id: string) => void; persisted: React.MutableRefObject<Array<{ paramKey?: string }>>; isPlayingRef: React.MutableRefObject<boolean>; counts: { pause: number; play: number } }

function Harness({ onReady }: { onReady: (a: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    // Simulate "the app is playing" + spy the transport so we can assert the bake
    // pauses the playback loop (so it can't race the bake) and resumes it after.
    const counts = useRef({ pause: 0, play: 0 })
    const isPlayingRef = useRef(true)
    const pauseRef = useRef(() => { counts.current.pause++; isPlayingRef.current = false; pipe.pause() })
    const playRef = useRef(() => { counts.current.play++; isPlayingRef.current = true; pipe.play() })
    const nodes = useMemo(() => [
        createGraphNode({ type: "time", id: "time1", x: 0, y: 0 }),
        createGraphNode({ type: "noise", id: "noise1", x: 100, y: 0, params: { width: 32, height: 32 } }),
        createGraphNode({ type: "channelShuffle", id: "sh1", x: 200, y: 0, params: { outR: "r", outG: "g", outB: "b", outA: "r" } }),
        createGraphNode({ type: "videoRender", id: "vr", x: 300, y: 0, params: { durationSec: 1, fps: 8, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0 } }),
    ], [])
    const conns = useMemo<Connection[]>(() => [
        { id: "c1", fromNodeId: "time1", fromPortId: "time1-out-value", toNodeId: "noise1", toPortId: "noise1-in-param-offsetX" },
        { id: "c2", fromNodeId: "noise1", fromPortId: "noise1-out-image", toNodeId: "sh1", toPortId: "sh1-in-image" },
        { id: "c3", fromNodeId: "sh1", fromPortId: "sh1-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
    ], [])
    const graphRef = useRef<Graph>({ nodes, connections: conns })
    const persisted = useRef<Array<{ paramKey?: string }>>([])
    const dispatchGraphActionRef = useRef((a: { nodeId?: string; paramKey?: string; value?: unknown }) => {
        persisted.current.push(a)
        if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
    })
    const docHandleRef = useRef(stagesLikeWrites({ writeAsset: () => true }))
    const { handleVideoRenderFromNode } = useVideoRender({
        pipelineEngine: pipe.engine, playbackStore: pipe.playbackStore,
        graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never,
        isPlayingRef, pauseRef, playRef,
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        pipe.setGraph(toExecutableNodes(nodes), conns)
        pipe.engine.setIsPlaying(true)
        onReady({ engine: pipe.engine, store: pipe.playbackStore, render: handleVideoRenderFromNode, persisted, isPlayingRef, counts: counts.current })
    }, [])
    return null
}

describe("P2: filter preview survives a bake (#419 V2o)", () => {
    test("play -> bake -> play: the Channel Shuffle's preview texture still renders ink after the bake", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        let api: Api | null = null
        mountTestHarness(<Harness onReady={(a) => { api = a }} />)
        expect(api).toBeTruthy()
        if (!api) return
        const A = api

        // Drive one playback tick and return the STORE's sh1 preview texture (committed
        // through the throttled flush), reading back whether it carries ink.
        const tickAndInk = async (t: number): Promise<{ id: string; ink: boolean }> => {
            A.engine.setTime(t)
            A.engine.invalidateTimeNodes()
            await A.engine.execute()
            // Let usePipeline's throttled texture flush commit to the store.
            await settle("sh1's preview texture in the store", () => !!A.store.getSnapshot().nodeOutputTextures.get("sh1"), { budgetMs: 2000 })
            await wallSleep(60); flushAll()
            const id = A.store.getSnapshot().nodeOutputTextures.get("sh1")!
            const rb = magerie.gpu!.readbackTexture(id)
            let sum = 0
            if (rb) for (let i = 0; i < rb.data.length; i++) sum += rb.data[i]
            return { id, ink: sum > 0 }
        }

        // 1) Play a tick BEFORE any bake: the filter preview renders ink (sanity).
        const before = await tickAndInk(0.3)
        expect(before.ink).toBe(true)

        // 2) Bake while "playing". The fix (#419 V2o) must PAUSE the playback loop
        //    for the bake (so it cannot double-drive the pipeline + retain dance)
        //    and RESUME it after, instead of letting the two race.
        expect(A.isPlayingRef.current).toBe(true)
        A.render("vr")
        await settle("A.persisted.current.some(p => p.paramKey === 'assetRef')", () => A.persisted.current.some(p => p.paramKey === "assetRef"), { budgetMs: 8000 })
        advanceFrames(3); flushAll()
        // The resume after the bake lands when it lands: wait for it.
        const resumed = (a: Api) => a.counts.play >= 1 && a.isPlayingRef.current
        await settle("playback resumed after the bake", () => resumed(A), { budgetMs: 4000 })
        expect(A.counts.pause).toBeGreaterThanOrEqual(1)   // paused for the bake
        expect(A.counts.play).toBeGreaterThanOrEqual(1)    // resumed after
        expect(A.isPlayingRef.current).toBe(true)          // playback restored

        // 3) Play a tick AFTER the bake: the filter preview must STILL render ink
        //    (the reported bug is it going fully transparent = a freed texture).
        const after = await tickAndInk(0.6)
        expect(after.ink).toBe(true)
    })
})
