// Script-driven bake e2e (#422 P1) — Shader / JS -> Image to Video.
//
// Pins the scripted-animation-to-video chain the motion-graphics work builds
// on: a Shader (SL) node animating on `time` and a JavaScript node advancing
// onFrame state (through Renderer 2D) both bake into real H.264 whose early vs late frames PROVE the
// animation ran under the bake's stepped clock; a semi-transparent JS panel
// bakes through the two-stream alpha path with a correct matte, found with no
// switch (#1066), from the first frame that is not opaque; and two
// consecutive bakes of a STATEFUL animation are identical because every bake
// starts from a fresh arm (epoch bump) instead of inheriting onFrame state
// from a prior play/bake (#422 P1 reproducibility fix).
// Gated on isAvailable + gpu (macOS today, per capabilities().export).

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, flushAll, advanceFrames, settle, missing } from "./framework"
import { usePipeline, toExecutableNodes, PlaybackStore, type UsePipelineResult } from "../src/pipeline"
import { useVideoRender } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import { clearJavaScriptArm } from "../src/nodes"
import type { GraphNode, Graph } from "../src/node-graph/types"
import type { Connection } from "../src/graph-model"
import { stagesLikeWrites } from "./test-helpers"

interface BakeApi {
    render: (nodeId: string) => void
    persisted: React.MutableRefObject<Array<{ paramKey?: string; value?: unknown }>>
    capturedPaths: React.MutableRefObject<string[]>
    engine: UsePipelineResult["engine"]
}

/** Bake harness over an arbitrary graph (same production wiring as
 *  video-render-bake-e2e.test.tsx, parameterized on nodes/connections). */
function BakeHarness({ nodes, conns, onReady }: {
    nodes: GraphNode[]
    conns: Connection[]
    onReady: (api: BakeApi) => void
}) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const playbackStore = useMemo(() => new PlaybackStore(), [])
    const graphRef = useRef<Graph>({ nodes, connections: conns })
    const persisted = useRef<Array<{ paramKey?: string; value?: unknown }>>([])
    const dispatchGraphActionRef = useRef((a: { nodeId?: string; paramKey?: string; value?: unknown }) => {
        persisted.current.push(a)
        if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
    })
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-script-bake-e2e"), [])
    const capturedPaths = useRef<string[]>([])
    const seq = useRef(0)
    const docHandleRef = useRef(stagesLikeWrites({ writeAsset: (id: string, _type: string, data: ArrayBuffer) => {
        magerie.fs.mkdir(captureDir, true)
        // Sequence prefix: two identical bakes may reuse an asset id; each
        // capture must still be a distinct probe-able file.
        const p = magerie.fs.join(captureDir, `asset-${++seq.current}-${id}.mp4`)
        magerie.fs.writeFileBuffer(p, data)
        capturedPaths.current.push(p)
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
        onReady({ render: handleVideoRenderFromNode, persisted, capturedPaths, engine: pipe.engine })
    }, [])
    return null
}

/** Mount a graph, wait for the api, settle the first execute. */
async function mountBake(nodes: GraphNode[], conns: Connection[]): Promise<BakeApi> {
    let api: BakeApi | null = null
    mountTestHarness(<BakeHarness nodes={nodes} conns={conns} onReady={(a) => { api = a }} />)
    expect(api).toBeTruthy()
    advanceFrames(5)
    await new Promise(r => setTimeout(r, 80))
    flushAll()
    return api!
}

const thumbAt = (path: string, t: number, maxDim = 32) =>
    new Promise<{ textureId: string; width: number; height: number } | null>(
        (res) => magerie.video.thumbnail(path, t, maxDim, res))

/** Average per-pixel absolute byte difference between two same-size thumbnails. */
function perPixelDiff(a: { textureId: string }, b: { textureId: string }): number {
    const da = magerie.gpu!.readbackTexture(a.textureId)!
    const db = magerie.gpu!.readbackTexture(b.textureId)!
    let diff = 0
    const n = Math.min(da.data.length, db.data.length)
    for (let i = 0; i < n; i++) diff += Math.abs(da.data[i] - db.data[i])
    return diff / (n / 4)
}

function releaseThumbs(...thumbs: Array<{ textureId: string } | null>) {
    for (const t of thumbs) if (t) magerie.gpu!.releaseTexture(t.textureId)
}

function videoRenderNodeAt(id: string): GraphNode {
    return createGraphNode({ type: "videoRender", id, x: 400, y: 0, params: {
        durationSec: 1, fps: 8, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0,
    } })
}

function chainConns(fromId: string, fromPort: string): Connection[] {
    return [
        { id: "c1", fromNodeId: fromId, fromPortId: `${fromId}-${fromPort}`, toNodeId: "r2d", toPortId: "r2d-in-renderer2d" },
        { id: "c2", fromNodeId: "r2d", fromPortId: "r2d-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
    ]
}

describe("script-driven bake e2e - Shader / JS -> Image to Video (#422 P1)", () => {
    test("an SL shader animating on time bakes an ANIMATED video", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // Red ramps with time (0 -> ~0.875 over the 1s bake); green/blue are a
        // static uv gradient, alpha opaque. The Shader node outputs an image,
        // so it wires straight into Image to Video.
        const code = "float4 main() {\n    return float4(time, uv.x, uv.y, 1);\n}\n"
        const nodes = [
            createGraphNode({ type: "sl", id: "sl", x: 0, y: 0, params: { code, width: 64, height: 48 } }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, [
            { id: "c1", fromNodeId: "sl", fromPortId: "sl-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
        ])

        api.render("vr")
        await settle("api.persisted.current.some(p => p.paramKey === 'assetRef')", () => api.persisted.current.some(p => p.paramKey === "assetRef"), { budgetMs: 10000 })
        // The Shader node renders at its own width and height.
        expect(api.persisted.current.find(p => p.paramKey === "width")?.value).toBe(64)
        expect(api.capturedPaths.current.length).toBe(1)
        const path = api.capturedPaths.current[0]

        let info: { duration: number } | null | undefined
        magerie.video.probe(path, (i) => { info = i as never })
        await settle("info !== undefined", () => info !== undefined, { budgetMs: 10000 })
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - 1) < 0.4).toBe(true)

        // The shader animated under the bake's stepped clock: early vs late differ.
        const early = await thumbAt(path, 0.05)
        const late = await thumbAt(path, 0.95)
        expect(early).not.toBe(null)
        expect(late).not.toBe(null)
        if (!early || !late) return
        expect(perPixelDiff(early, late) > 4).toBe(true)
        releaseThumbs(early, late)
        api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
    })

    test("thumbnail seek floors a sub-frame time to the displayed frame (#424, cross-platform)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // 8fps -> frames display at 0, 0.125, 0.25... A sub-frame request
        // (t=0.02) is INSIDE frame 0's display interval, so both platforms must
        // return frame 0 (floor semantics, matching Mac/AVFoundation). The
        // Windows engine formerly advanced to the frame AT-OR-AFTER t and
        // returned frame 1 - the divergence behind the two #422 P4 e2e
        // failures that were worked around test-side with t=0.0.
        // A grey that ramps with time, so every frame differs from the last.
        const code = [
            "//@output renderer2d out 64x48",
            "out.draw((ctx, time) => {",
            "    const v = Math.round(Math.min(1, time) * 255)",
            "    ctx.fillStyle = `rgb(${v}, ${v}, ${v})`",
            "    ctx.fillRect(0, 0, 64, 48)",
            "})",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-floor", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, chainConns("js-floor", "out-out"))
        api.render("vr")
        await settle("api.persisted.current.some(p => p.paramKey === 'assetRef')", () => api.persisted.current.some(p => p.paramKey === "assetRef"), { budgetMs: 10000 })
        const path = api.capturedPaths.current[0]

        const frame0 = await thumbAt(path, 0.0)
        const subFrame = await thumbAt(path, 0.02)   // inside frame 0's interval
        const frame1 = await thumbAt(path, 0.13)     // inside frame 1's interval
        expect(frame0).not.toBe(null)
        expect(subFrame).not.toBe(null)
        expect(frame1).not.toBe(null)
        if (!frame0 || !subFrame || !frame1) return
        // Floor: the sub-frame request decodes frame 0, byte-identical to t=0.
        expect(perPixelDiff(frame0, subFrame) < 2).toBe(true)
        // Discriminating power: frame 1 really is a different frame (the ramp).
        expect(perPixelDiff(subFrame, frame1) > 4).toBe(true)
        releaseThumbs(frame0, subFrame, frame1)
        clearJavaScriptArm("js-floor")
        api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
    })

    test("JS onFrame state advances during a bake (moving bar, dt-integrated)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // The bar's position comes ONLY from onFrame dt integration (the draw
        // recipe deliberately ignores `time`), so early vs late frames differ
        // only if the bake actually ticks onFrame.
        const code = [
            "//@output renderer2d out 64x48",
            "let x = 0",
            "out.draw((ctx) => {",
            "    ctx.fillStyle = \"#000000\"",
            "    ctx.fillRect(0, 0, 64, 48)",
            "    ctx.fillStyle = \"#ffffff\"",
            "    ctx.fillRect(Math.min(56, x), 0, 8, 48)",
            "})",
            "onFrame((time, dt) => { x += dt * 40 })",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-bar", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, chainConns("js-bar", "out-out"))

        try {
            api.render("vr")
            await settle("api.persisted.current.some(p => p.paramKey === 'assetRef')", () => api.persisted.current.some(p => p.paramKey === "assetRef"), { budgetMs: 10000 })
            // canvas2d renderables bake at the 2x retina backing (64x48 -> 128x96).
            expect(api.persisted.current.find(p => p.paramKey === "width")?.value).toBe(128)
            const path = api.capturedPaths.current[0]
            const early = await thumbAt(path, 0.05)
            const late = await thumbAt(path, 0.95)
            expect(early).not.toBe(null)
            expect(late).not.toBe(null)
            if (!early || !late) return
            // Bar at x=0 early vs x=35 late: clearly different frames.
            expect(perPixelDiff(early, late) > 4).toBe(true)
            releaseThumbs(early, late)
        } finally {
            clearJavaScriptArm("js-bar")
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })

    test("re-Render reproducibility: two consecutive bakes of a stateful animation are identical (#422 P1)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // Same moving-bar scene. Without a fresh arm per bake, bake 2 inherits
        // bake 1's accumulated x (~35) and its first frame starts mid-animation.
        const code = [
            "//@output renderer2d out 64x48",
            "let x = 0",
            "out.draw((ctx) => {",
            "    ctx.fillStyle = \"#000000\"",
            "    ctx.fillRect(0, 0, 64, 48)",
            "    ctx.fillStyle = \"#ffffff\"",
            "    ctx.fillRect(Math.min(56, x), 0, 8, 48)",
            "})",
            "onFrame((time, dt) => { x += dt * 40 })",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-repro", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, chainConns("js-repro", "out-out"))

        try {
            api.render("vr")
            await settle("api.persisted.current.filter(p => p.paramKey === 'assetRef').length >= 1", () => api.persisted.current.filter(p => p.paramKey === "assetRef").length >= 1, { budgetMs: 10000 })
            api.render("vr")
            await settle("api.persisted.current.filter(p => p.paramKey === 'assetRef').length >= 2", () => api.persisted.current.filter(p => p.paramKey === "assetRef").length >= 2, { budgetMs: 10000 })
            expect(api.capturedPaths.current.length).toBe(2)
            const [path1, path2] = api.capturedPaths.current

            const early1 = await thumbAt(path1, 0.05)
            const early2 = await thumbAt(path2, 0.05)
            const late1 = await thumbAt(path1, 0.95)
            expect(early1).not.toBe(null)
            expect(early2).not.toBe(null)
            expect(late1).not.toBe(null)
            if (!early1 || !early2 || !late1) return
            // Sanity: the animation ran within bake 1.
            expect(perPixelDiff(early1, late1) > 4).toBe(true)
            // Reproducibility: bake 2's first frame equals bake 1's first frame
            // (fresh arm at t=0), not a continuation from x~35.
            expect(perPixelDiff(early1, early2) < 4).toBe(true)
            releaseThumbs(early1, early2, late1)
        } finally {
            clearJavaScriptArm("js-repro")
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })

    test("fixedStepDt pins onFrame dt exactly; cleared, the wall-clock clamp still guards (#422 P1)", async () => {
        // Engine-level (no encode): a 4fps step (dt 0.25) exceeds the 0.1s
        // MAX_FRAME_DT clamp — fixedStepDt must deliver the exact step, and
        // clearing it must restore the clamp for live wall-clock playback.
        const code = "//@output float lastDt\nonFrame((t, dt) => { lastDt.value = dt })"
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-dt", x: 0, y: 0, params: { code, outputManifest: [{ name: "lastDt", type: "float" }] } }),
        ]
        const api = await mountBake(nodes, [])
        const engine = api.engine
        const step = async (t: number) => {
            engine.setTime(t)
            engine.invalidateTimeNodes()
            await engine.execute()
        }
        const lastDt = () => {
            const out = engine.getNodeOutput("js-dt", "out-lastDt")
            return out && out.type === "number" ? out.value : undefined
        }
        try {
            engine.setIsPlaying(true)
            engine.setFixedStepDt(0.25)
            await step(0)      // arms (setup; no onFrame on the arm execute)
            await step(0.25)   // first tick: dt must be the exact 0.25 step
            expect(lastDt()).toBe(0.25)
            engine.setFixedStepDt(null)
            await step(0.75)   // raw wall delta 0.5 -> clamped to MAX_FRAME_DT
            const clamped = lastDt()
            expect(clamped !== undefined && Math.abs(clamped - 0.1) < 1e-9).toBe(true)
        } finally {
            engine.setIsPlaying(false)
            engine.setFixedStepDt(null)
            clearJavaScriptArm("js-dt")
        }
    })

    test("typewriter text panel (fillText + roundRect) bakes with correct alpha over time (#422 P2)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // The motion-graphics precursor: a semi-transparent rounded panel with
        // OPAQUE text revealed typewriter-style by the stepped clock. The matte
        // must show ~50% at panel pixels on every frame, and jump to ~100% at a
        // glyph pixel only once the reveal reaches it.
        const code = [
            "//@output renderer2d out 128x64",
            "const msg = \"█████\"",
            "out.draw((ctx, time) => {",
            "    ctx.fillStyle = \"rgba(20, 20, 30, 0.5)\"",
            "    ctx.beginPath()",
            "    ctx.roundRect(4, 4, 120, 56, 10)",
            "    ctx.fill()",
            "    ctx.fillStyle = \"#ffffff\"",
            "    ctx.font = \"24px sans-serif\"",
            "    if (ctx.measureText(msg).width <= 0) return",
            "    const n = Math.min(msg.length, Math.floor(time * 10))",
            "    if (n > 0) ctx.fillText(msg.slice(0, n), 12, 44)",
            "})",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-tw", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, chainConns("js-tw", "out-out"))

        try {
            api.render("vr")
            await settle("bakeMatteRef persisted", () => api.persisted.current.some(p => p.paramKey === "bakeMatteRef" && p.value), { budgetMs: 10000 })
            expect(api.capturedPaths.current.length).toBe(2)   // color, then matte
            const [colorPath, mattePath] = api.capturedPaths.current

            const px = (t: { textureId: string; width: number; height: number }, fx: number, fy: number) => {
                const rb = magerie.gpu!.readbackTexture(t.textureId)!
                const x = Math.round(fx * (t.width - 1)), y = Math.round(fy * (t.height - 1))
                const i = (y * t.width + x) * 4
                return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
            }
            // Glyph spot: inside the first FULL BLOCK (baseline 44, font 24 ->
            // ink band roughly y 26..46; x from 12). Panel spot: inside the
            // rounded panel, above the text band. Fractions of the 128x64 canvas.
            const glyph = { fx: 20 / 128, fy: 36 / 64 }
            const panel = { fx: 100 / 128, fy: 14 / 64 }
            const outside = { fx: 1 / 128, fy: 1 / 64 }

            // Static-start sample at EXACTLY t=0 (frame 0): a sub-frame time like
            // 0.05 lands on frame 1 on Windows, whose thumbnail seek rounds UP while
            // Mac floors (#424). Frame 0 is inside both platforms' seek semantics.
            const matteEarly = await thumbAt(mattePath, 0.0, 64)
            const matteLate = await thumbAt(mattePath, 0.95, 64)
            const colorLate = await thumbAt(colorPath, 0.95, 64)
            expect(matteEarly).not.toBe(null)
            expect(matteLate).not.toBe(null)
            expect(colorLate).not.toBe(null)
            if (!matteEarly || !matteLate || !colorLate) return

            // Frame 0 (t=0): no text yet — glyph spot shows only the 50% panel.
            expect(px(matteEarly, glyph.fx, glyph.fy)[1] < 190).toBe(true)
            // Late frame: reveal reached the first glyph — near-opaque matte.
            expect(px(matteLate, glyph.fx, glyph.fy)[1] > 200).toBe(true)
            // The panel held ~50% alpha throughout, and outside stayed clear.
            const panelMatte = px(matteLate, panel.fx, panel.fy)[1]
            expect(panelMatte > 70 && panelMatte < 190).toBe(true)
            expect(px(matteLate, outside.fx, outside.fy)[1] < 40).toBe(true)
            // Color stream at the glyph: white text (all channels high).
            const c = px(colorLate, glyph.fx, glyph.fy)
            expect(c[0] > 170 && c[1] > 170 && c[2] > 170).toBe(true)
            releaseThumbs(matteEarly, matteLate, colorLate)
        } finally {
            clearJavaScriptArm("js-tw")
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })

    test("magerie.anim recipe (envelope + shake + typewriter) bakes the fade + reveal into the matte (#422 P3)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // The P3 acceptance scene: a rounded panel whose opacity is an anim.envelope
        // (fade in / hold / fade out over the 2s), twitching on an anim.shake, with
        // FULL-BLOCK text revealed by anim.typewriter. Every value is a pure function
        // of the stepped clock, so the matte fades from ~0 up and back to ~0 and the
        // glyph lights up only once the reveal reaches it.
        const code = [
            "//@output renderer2d out 128x64",
            "//@duration 2",
            "const msg = \"█████\"",
            "out.draw((ctx, time) => {",
            "    const op = magerie.anim.envelope(time, { fadeIn: 0.4, fadeOut: 0.8, duration: 2 })",
            "    const s = magerie.anim.shake(time, { freq: 12, amp: 2, seed: 1 })",
            "    ctx.fillStyle = `rgba(20, 20, 30, ${0.6 * op})`",
            "    ctx.beginPath()",
            "    ctx.roundRect(6 + s.x, 6 + s.y, 116, 52, 10)",
            "    ctx.fill()",
            "    const shown = magerie.anim.typewriter(msg, time, { cps: 4, delay: 0.5 })",
            "    if (shown.length > 0) {",
            "        ctx.fillStyle = `rgba(255, 255, 255, ${op})`",
            "        ctx.font = \"24px sans-serif\"",
            "        ctx.fillText(shown, 12 + s.x, 42 + s.y)",
            "    }",
            "})",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-anim", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            createGraphNode({ type: "videoRender", id: "vr", x: 400, y: 0, params: {
                durationSec: 2, fps: 8, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0,
            } }),
        ]
        const api = await mountBake(nodes, chainConns("js-anim", "out-out"))

        try {
            api.render("vr")
            await settle("bakeMatteRef persisted", () => api.persisted.current.some(p => p.paramKey === "bakeMatteRef" && p.value), { budgetMs: 10000 })
            expect(api.capturedPaths.current.length).toBe(2)   // color, then matte
            expect(api.persisted.current.find(p => p.paramKey === "bakeDurationSec")?.value).toBe(2)
            const mattePath = api.capturedPaths.current[1]

            const px = (t: { textureId: string; width: number; height: number }, fx: number, fy: number) => {
                const rb = magerie.gpu!.readbackTexture(t.textureId)!
                const x = Math.round(fx * (t.width - 1)), y = Math.round(fy * (t.height - 1))
                const i = (y * t.width + x) * 4
                return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
            }
            const glyph = { fx: 20 / 128, fy: 36 / 64 }
            const panel = { fx: 100 / 128, fy: 14 / 64 }

            // Fade-in start at EXACTLY t=0 (frame 0): a sub-frame time lands on frame
            // 1 on Windows (thumbnail seek rounds up; Mac floors - #424).
            const mFadeIn = await thumbAt(mattePath, 0.0, 64)   // fade-in start (frame 0)
            const mReveal = await thumbAt(mattePath, 0.3, 64)    // before the typewriter delay
            const mMid = await thumbAt(mattePath, 1.0, 64)       // held + first glyph shown
            const mFadeOut = await thumbAt(mattePath, 1.98, 64)  // fade-out end
            expect(mFadeIn).not.toBe(null)
            expect(mReveal).not.toBe(null)
            expect(mMid).not.toBe(null)
            expect(mFadeOut).not.toBe(null)
            if (!mFadeIn || !mReveal || !mMid || !mFadeOut) return

            // Envelope: near-0 at both ends (fade in from 0, fade back to 0), high mid.
            expect(px(mFadeIn, panel.fx, panel.fy)[1] < 40).toBe(true)
            expect(px(mMid, panel.fx, panel.fy)[1] > 70).toBe(true)
            expect(px(mFadeOut, panel.fx, panel.fy)[1] < 40).toBe(true)
            // Typewriter: the glyph spot is only the panel before the reveal (t=0.3,
            // still under the 0.5s delay), and jumps to near-opaque once revealed (mid).
            expect(px(mReveal, glyph.fx, glyph.fy)[1] < 190).toBe(true)
            expect(px(mMid, glyph.fx, glyph.fy)[1] > 200).toBe(true)
            expect(px(mReveal, glyph.fx, glyph.fy)[1] < px(mMid, glyph.fx, glyph.fy)[1]).toBe(true)
            releaseThumbs(mFadeIn, mReveal, mMid, mFadeOut)
        } finally {
            clearJavaScriptArm("js-anim")
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })

    test("JS semi-transparent panel bakes color + matte streams with correct alpha (#422 P1)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // A centered half-transparent red panel over a fully transparent
        // background: the canvas2d target starts (0,0,0,0) and fills composite
        // premultiplied, exactly what the split bake expects.
        const code = [
            "//@output renderer2d out 64x48",
            "out.draw((ctx) => {",
            "    ctx.fillStyle = \"rgba(255, 0, 0, 0.5)\"",
            "    ctx.fillRect(16, 12, 32, 24)",
            "})",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-panel", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, chainConns("js-panel", "out-out"))

        try {
            api.render("vr")
            await settle("bakeMatteRef persisted", () => api.persisted.current.some(p => p.paramKey === "bakeMatteRef" && p.value), { budgetMs: 10000 })
            expect(api.capturedPaths.current.length).toBe(2)   // color, then matte
            const [colorPath, mattePath] = api.capturedPaths.current

            const color = await thumbAt(colorPath, 0.5)
            const matte = await thumbAt(mattePath, 0.5)
            expect(color).not.toBe(null)
            expect(matte).not.toBe(null)
            if (!color || !matte) return

            const px = (t: { textureId: string; width: number; height: number }, fx: number, fy: number) => {
                const rb = magerie.gpu!.readbackTexture(t.textureId)!
                const x = Math.round(fx * (t.width - 1)), y = Math.round(fy * (t.height - 1))
                const i = (y * t.width + x) * 4
                return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
            }
            // Matte: alpha-as-luma. Panel center ~0.5 alpha -> mid gray; corner
            // (transparent) -> near black. Grayscale, so channel order is moot.
            const matteCenter = px(matte, 0.5, 0.5)
            const matteCorner = px(matte, 0.05, 0.05)
            expect(matteCenter[1] > 80 && matteCenter[1] < 190).toBe(true)
            expect(matteCorner[1] < 40).toBe(true)
            // Color: straight (un-premultiplied) RGB. Panel center is pure red:
            // green (index 1 in RGBA or BGRA alike) stays low, the red channel
            // (index 0 or 2 depending on layout) is high.
            const colorCenter = px(color, 0.5, 0.5)
            expect(colorCenter[1] < 90).toBe(true)
            expect(Math.max(colorCenter[0], colorCenter[2]) > 170).toBe(true)
            releaseThumbs(color, matte)
        } finally {
            clearJavaScriptArm("js-panel")
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })

    test("transparency that starts midway: the matte starts there, white before it (#1066)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // Opaque red over the whole canvas for the first half second, then
        // over its left half only: frames 0 to 3 are opaque, 4 to 7 are not.
        const code = [
            "//@output renderer2d out 64x48",
            "out.draw((ctx, time) => {",
            "    ctx.fillStyle = \"rgb(200, 0, 0)\"",
            "    ctx.fillRect(0, 0, time < 0.5 ? 64 : 32, 48)",
            "})",
        ].join("\n")
        const nodes = [
            createGraphNode({ type: "javascript", id: "js-cut", x: 0, y: 0, params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } }),
            createGraphNode({ type: "renderer2d", id: "r2d", x: 200, y: 0 }),
            videoRenderNodeAt("vr"),
        ]
        const api = await mountBake(nodes, chainConns("js-cut", "out-out"))

        try {
            api.render("vr")
            await settle("bakeMatteRef persisted", () => api.persisted.current.some(p => p.paramKey === "bakeMatteRef" && p.value), { budgetMs: 10000 })
            expect(api.capturedPaths.current.length).toBe(2)   // color, then matte
            const mattePath = api.capturedPaths.current[1]
            const early = await thumbAt(mattePath, 0.125, 64)   // frame 1, before the cut
            const late = await thumbAt(mattePath, 0.75, 64)     // frame 6, after it
            expect(early).not.toBe(null)
            expect(late).not.toBe(null)
            if (!early || !late) return
            const luma = (t: { textureId: string; width: number; height: number }, fx: number) => {
                const rb = magerie.gpu!.readbackTexture(t.textureId)!
                const x = Math.round(fx * (t.width - 1)), y = Math.round(0.5 * (t.height - 1))
                return rb.data[(y * t.width + x) * 4 + 1]
            }
            // Before the cut the whole matte is white; after it the right half is black.
            expect(luma(early, 0.85) > 200 ? "white" : `${luma(early, 0.85)}`).toBe("white")
            expect(luma(late, 0.15) > 200 ? "white" : `${luma(late, 0.15)}`).toBe("white")
            expect(luma(late, 0.85) < 40 ? "black" : `${luma(late, 0.85)}`).toBe("black")
            releaseThumbs(early, late)
        } finally {
            clearJavaScriptArm("js-cut")
            api.capturedPaths.current.forEach(p => magerie.fs.delete(p))
        }
    })
})
