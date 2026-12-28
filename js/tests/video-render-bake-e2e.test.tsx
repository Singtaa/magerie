// Video Render bake — mounted e2e through the REAL pipeline (#419 V2b).
//
// The v2 orchestration test mocked the engine, so the upstream-output READ was
// never driven against the real pipeline - and that read (getNodeOutput with a
// node-id-prefixed connection port) was exactly the bug ("Nothing to Render" on a
// working Time->Noise graph). This drives the production chain: a real Time node
// -> real Noise (X param wired) -> Video Render, presses Render through the hook
// the button dispatches to, and asserts the bake completes, assetRef persists,
// AND the exported video's early vs late frames DIFFER (the noise actually
// scrolled - pins time-driving + the upstream read + the native encode).
// Gated on isAvailable + gpu (macOS).

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, advanceFrames, flushAll, settle, missing, wallSleep } from "./framework"
import { usePipeline, toExecutableNodes, PlaybackStore, type UsePipelineResult } from "../src/pipeline"
import { useVideoRender } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { Connection } from "../src/graph-model"
import { stagesLikeWrites } from "./test-helpers"

interface BakeApi {
    render: (nodeId: string) => void
    persisted: React.MutableRefObject<Array<{ paramKey?: string; value?: unknown }>>
    capturePath: string
    capturedPaths: React.MutableRefObject<string[]>
    /** Mutate a node param on the harness graph (mirrors a UI paramChange), so a
     *  test can re-bake with a changed setting (#419 V2v). */
    setParam: (nodeId: string, key: string, value: unknown) => void
}

/** `cut`: a translucent still in place of Time > Noise, so the render
 *  finds transparency (#1066). */
function BakeHarness({ onReady, cut = false }: { onReady: (api: BakeApi) => void; cut?: boolean }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const playbackStore = useMemo(() => new PlaybackStore(), [])
    const nodes = useMemo(() => [
        createGraphNode({ type: "time", id: "time", x: 0, y: 0 }),
        cut
            ? createGraphNode({ type: "solidColor", id: "noise", x: 100, y: 0, params: { color: "#c8000080", width: 48, height: 32 } })
            : createGraphNode({ type: "noise", id: "noise", x: 100, y: 0, params: { width: 48, height: 32 } }),
        createGraphNode({ type: "videoRender", id: "vr", x: 200, y: 0, params: { durationSec: 1, fps: 8, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0 } }),
    ], [])
    // Prefixed connection ports, exactly as the UI creates them.
    const conns = useMemo<Connection[]>(() => [
        ...(cut ? [] : [{ id: "c1", fromNodeId: "time", fromPortId: "time-out-value", toNodeId: "noise", toPortId: "noise-in-param-offsetX" }]),
        { id: "c2", fromNodeId: "noise", fromPortId: "noise-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
    ], [])
    const graphRef = useRef<Graph>({ nodes, connections: conns })
    const persisted = useRef<Array<{ paramKey?: string; value?: unknown }>>([])
    const dispatchGraphActionRef = useRef((a: { nodeId?: string; paramKey?: string; value?: unknown }) => {
        persisted.current.push(a)
        if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
    })
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-vr-e2e"), [])
    const capturePath = useMemo(() => magerie.fs.join(captureDir, `baked-${Date.now()}.mp4`), [captureDir])
    // Capture EVERY embedded asset to a distinct file we can probe (two-stream
    // alpha embeds a color + a matte; single-stream embeds one).
    const capturedPaths = useRef<string[]>([])
    const docHandleRef = useRef(stagesLikeWrites({ writeAsset: (id: string, _type: string, data: ArrayBuffer) => {
        magerie.fs.mkdir(captureDir, true)
        const p = magerie.fs.join(captureDir, `asset-${id}.mp4`)
        magerie.fs.writeFileBuffer(p, data)
        capturedPaths.current.push(p)
        // Back-compat: the first asset is also the single-stream capturePath.
        if (capturedPaths.current.length === 1) magerie.fs.writeFileBuffer(capturePath, data)
        return true
    } }))
    const { handleVideoRenderFromNode } = useVideoRender({
        pipelineEngine: pipe.engine, playbackStore,
        graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never,
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        pipe.setGraph(toExecutableNodes(nodes), conns)
        const setParam = (nodeId: string, key: string, value: unknown) =>
            dispatchGraphActionRef.current({ nodeId, paramKey: key, value })
        onReady({ render: handleVideoRenderFromNode, persisted, capturePath, capturedPaths, setParam })
    }, [])
    return null
}

describe("Video Render bake e2e - real Time->Noise->Render (#419 V2b)", () => {
    test("bakes a working time-driven graph; assetRef persists; early vs late frames differ", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))

        let api: BakeApi | null = null
        mountTestHarness(<BakeHarness onReady={(a) => { api = a }} />)
        expect(api).toBeTruthy()
        // Let the graph bind + execute so the noise has an output to read.
        advanceFrames(5)
        await wallSleep(80)
        flushAll()

        // Responsiveness (#419 V2m): the bake must YIELD a real frame tick between
        // frames, not run as one synchronous block. Prove it two ways: (1) a
        // self-rescheduling setTimeout that can only advance if the event loop runs
        // DURING the bake, and (2) a generous wall-time budget.
        let interleaved = 0
        let baking = true
        const tick = () => { if (baking) { interleaved++; setTimeout(tick, 0) } }
        setTimeout(tick, 0)
        const t0 = Date.now()
        api!.render("vr")
        // Bake runs frame-by-frame + finishes async -> assetRef persists.
        await settle("api!.persisted.current.some(p => p.paramKey === 'assetRef')", () => api!.persisted.current.some(p => p.paramKey === "assetRef"), { budgetMs: 10000 })
        baking = false
        const wall = Date.now() - t0
        // The event loop ran DURING the bake (it yielded at least once) instead of
        // being one synchronous block. Batched yielding (#419 V2o) yields ~every
        // 48ms of work + once up front, so a tiny 8-frame bake yields once - enough
        // to prove it is not frozen.
        expect(interleaved >= 1).toBe(true)
        // Generous wall-time budget for 8 tiny frames (would be seconds if a single
        // frame stalled on encoder backpressure or a settle poll).
        expect(wall < 2000).toBe(true)
        const width = api!.persisted.current.find(p => p.paramKey === "width")?.value
        // Baked the noise raster (NOT "produced no image"): opaque 48x32,
        // under the 48 px floor, scales up with its shape kept (#1060 item 15).
        expect(width).toBe(72)
        expect(api!.persisted.current.find(p => p.paramKey === "height")?.value).toBe(48)

        // The embedded mp4 was captured; probe it.
        expect(magerie.fs.exists(api!.capturePath)).toBe(true)
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(api!.capturePath, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined, { budgetMs: 10000 })
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - 1) < 0.4).toBe(true)

        // Early vs late frames must DIFFER - the Time node scrolled the noise.
        const thumbAt = (t: number) => new Promise<{ textureId: string; width: number; height: number } | null>(
            (res) => magerie.video.thumbnail(api!.capturePath, t, 32, res))
        const early = await thumbAt(0.05)
        const late = await thumbAt(0.95)
        expect(early).not.toBe(null)
        expect(late).not.toBe(null)
        if (!early || !late) return
        const ea = magerie.gpu.readbackTexture(early.textureId)!
        const la = magerie.gpu.readbackTexture(late.textureId)!
        let diff = 0
        const n = Math.min(ea.data.length, la.data.length)
        for (let i = 0; i < n; i++) diff += Math.abs(ea.data[i] - la.data[i])
        const perPixel = diff / (n / 4)
        expect(perPixel > 4).toBe(true)   // frames visibly differ (noise animated)
        magerie.gpu.releaseTexture(early.textureId)
        magerie.gpu.releaseTexture(late.textureId)
        magerie.fs.delete(api!.capturePath)
    })

    test("a translucent picture bakes TWO assets (color + matte); both embed + probe with the same duration/fps/raster (#419 V2b, #1066)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        let api: BakeApi | null = null
        mountTestHarness(<BakeHarness cut onReady={(a) => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(5)
        await wallSleep(80)
        flushAll()

        api!.render("vr")
        // Both streams finish async -> assetRef AND bakeMatteRef persist, distinct.
        await settle("bakeMatteRef persisted", () => api!.persisted.current.some(p => p.paramKey === "bakeMatteRef" && p.value), { budgetMs: 10000 })
        const assetRef = api!.persisted.current.find(p => p.paramKey === "assetRef")?.value as string
        const matteRef = api!.persisted.current.find(p => p.paramKey === "bakeMatteRef")?.value as string
        expect(typeof assetRef === "string" && assetRef.length > 0).toBe(true)
        expect(typeof matteRef === "string" && matteRef.length > 0).toBe(true)
        expect(assetRef).not.toBe(matteRef)                 // two distinct in-doc assets
        expect(api!.capturedPaths.current.length).toBe(2)   // color + matte embedded

        // Probe BOTH captured files: same duration / fps / raster (the pair is a
        // matched color+matte, not a mismatched blob).
        const probe = (p: string) => new Promise<{ duration: number; fps: number; width: number; height: number } | null>(
            (res) => magerie.video.probe(p, (i) => res(i as never)))
        const [colorInfo, matteInfo] = await Promise.all(api!.capturedPaths.current.map(probe))
        expect(colorInfo).not.toBe(null)
        expect(matteInfo).not.toBe(null)
        if (!colorInfo || !matteInfo) return
        expect(colorInfo.width).toBe(matteInfo.width)
        expect(colorInfo.height).toBe(matteInfo.height)
        expect(colorInfo.width).toBe(48)
        expect(Math.abs(colorInfo.duration - matteInfo.duration) < 0.2).toBe(true)
        api!.capturedPaths.current.forEach(p => magerie.fs.delete(p))
    })

    // #419 V2v: re-Rendering used to mint a FRESH sourceGuid, orphaning every placed
    // timeline clip (they referenced a dead id -> "?" + gone from the Monitor). The
    // guid is now NODE-STABLE: minted on the first bake, reused on every re-bake, so a
    // placed clip (which references the guid) resolves to the NEW asset in place.
    test("re-Render reuses the NODE-STABLE sourceGuid; a changed re-bake updates the same clip to a NEW asset (#419 V2v)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        let api: BakeApi | undefined
        mountTestHarness(<BakeHarness onReady={(a) => { api = a }} />)
        await settle("api !== undefined", () => api !== undefined, { budgetMs: 10000 })
        if (!api) throw new Error("BakeHarness never reported ready")
        try {
            // First bake.
            api.render("vr")
            await settle("api!.persisted.current.some(p => p.paramKey === 'assetRef')", () => api!.persisted.current.some(p => p.paramKey === "assetRef"), { budgetMs: 10000 })
            const guid1 = api.persisted.current.find(p => p.paramKey === "sourceGuid")?.value as string
            const asset1 = api.persisted.current.find(p => p.paramKey === "assetRef")?.value as string
            expect(typeof guid1 === "string" && guid1.length > 0).toBe(true)

            // Re-Render with a CHANGED setting (longer duration -> different frames ->
            // a new embedded asset), exactly the user's "re-Render a changed graph".
            api.setParam("vr", "durationSec", 2)
            api.render("vr")
            await settle("two assetRefs persisted", () => api!.persisted.current.filter(p => p.paramKey === "assetRef").length >= 2, { budgetMs: 10000 })

            const guids = api.persisted.current.filter(p => p.paramKey === "sourceGuid").map(p => p.value)
            const assets = api.persisted.current.filter(p => p.paramKey === "assetRef").map(p => p.value)
            // STABLE identity: every re-bake reuses the first guid (was fresh before V2v).
            expect(guids.length >= 2).toBe(true)
            expect(guids.every(g => g === guid1)).toBe(true)
            // ...to a NEW asset: a clip referencing the stable guid resolves to the new
            // bake. (The executor stamps params.sourceGuid on the descriptor's
            // sourceRef.guid - pinned in video-render.test.tsx - so a clip keyed on the
            // stable guid resolves in place, no unresolved "?".)
            expect(assets[assets.length - 1]).not.toBe(asset1)
        } finally {
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })
})
