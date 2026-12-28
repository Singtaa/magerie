// #1060 P2c: Render on a filter fed a video. The Render records the filter's
// live video frame by frame (its region steps on each source frame, at the
// video's own clock), embeds it, and the filter then plays the render with
// the source's sound still live. A matte is written only once a frame is cut,
// so a Color Key's render still cuts and an Invert's plays as one stream.
// The node's own content less its render, plus everything feeding it, is the
// stale cue. On the board Render is in the node's menu and on the Monitor it
// plays into, never on the node's face (render-offer.test.tsx). The render is
// the preview, frame for frame (usability items 2 and 15): Levels'
// every param bakes, set before the press or edited after mount, and a clip
// under the writer's 48 px floor is scaled up to it, never padded.

import React, { useRef } from "react"
import {
    describe, test, expect, describeIf, mountTestHarness, settle, skip, missing, flushAll, advanceFrames,
    expectElement, elementExists, auditLayout, readTexture, repoPath,
} from "./framework"
import { FED_W, FED_H, FED_FPS, execNode, wire, proxyNode, redVideo, redGreenVideo, videoOut, pixelOf, writeTestVideo, solidFrame, previewPixel, stagesLikeWrites } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { nodeRegistry, signingPortId } from "../src/nodes"
import type { ExecutionContext, PortOutput } from "../src/pipeline"
import { ContextMenuProvider, View } from "../src/components"
import { createGraphNode, NodePreview } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { ExecutableNode, UsePipelineResult } from "../src/pipeline"
import { useFedFilterRender } from "../src/app"
import { computeFedRenderHash, renderedFedVideo, RENDERED_VIDEO_PARAM } from "../src/video"
import type { FedVideoRender, GraphHashNode, VideoCompositionDesc } from "../src/video"
import { createDocument, hasArchive, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { assetIdFromRef } from "../src/assets"

const live = (hasAudio?: boolean): VideoCompositionDesc => ({
    schemaVersion: 2, width: FED_W, height: FED_H, fps: FED_FPS, duration: 2,
    filters: [{ ref: "region" }],
    tracks: [
        { clips: [{ sourceRef: { path: "/src.mp4", guid: "src", hasAudio }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, filters: [{ ref: "clip" }] }] },
        { kind: "audio", clips: [{ sourceRef: { path: "/music.m4a", guid: "music" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] },
    ],
})

const render = (extra: Partial<FedVideoRender> = {}): FedVideoRender => ({
    portId: "out-image", assetRef: "assets/r.mp4", matteRef: "", sourceGuid: "rendered",
    width: FED_W, height: FED_H, fps: FED_FPS, duration: 2, graphHash: "", ...extra,
})

describe("Filters on video: what a Render plays", () => {
    test("the render's picture, and the source's sound as it plays live", () => {
        const out = renderedFedVideo(live(), render(), "/tmp/r.mp4")
        expect(out.filters).toBeUndefined()
        const picture = out.tracks[0].clips[0]
        expect(picture.sourceRef.path).toBe("/tmp/r.mp4")
        expect(picture.sourceRef.guid).toBe("rendered")
        expect(picture.sourceRef.hasAudio).toBe(false)
        // The source clip's own sound and the audio track, as audio only.
        const sound = out.tracks.slice(1).flatMap(t => t.clips.map(c => `${t.kind}:${c.kind ?? ""}:${c.sourceRef.guid}:${c.filters ? "filtered" : "plain"}`))
        expect(sound).toEqual(["audio:audio:src:plain", "audio:audio:music:plain"])
    })

    test("a silent source leaves only the audio track; a matte rides the picture", () => {
        const out = renderedFedVideo(live(false), render({ matteRef: "assets/m.mp4" }), "/tmp/r.mp4", "/tmp/m.mp4")
        expect(out.tracks.slice(1).flatMap(t => t.clips.map(c => c.sourceRef.guid))).toEqual(["music"])
        expect(out.tracks[0].clips[0].sourceRef.mattePath).toBe("/tmp/m.mp4")
        expect(out.tracks[0].clips[0].sourceRef.matteRef).toBe("assets/m.mp4")
    })

    test("the stale cue: the node's own edit and an upstream edit; not its render, label or place", () => {
        const nodes: GraphHashNode[] = [
            { id: "p", type: "videoProxy", params: { sourcePath: "/a.mp4" } },
            { id: "i", type: "invert", params: { channels: "rgb" } },
        ]
        const conns = [{ fromNodeId: "p", fromPortId: "p-out-video", toNodeId: "i", toPortId: "i-in-image" }]
        const base = computeFedRenderHash("i", nodes, conns, signingPortId)
        const withParams = (id: string, params: Record<string, unknown>) =>
            nodes.map(n => n.id === id ? { ...n, params: { ...n.params, ...params } } : n)
        expect(base.length > 0).toBe(true)
        expect(computeFedRenderHash("i", withParams("i", { [RENDERED_VIDEO_PARAM]: render() }), conns, signingPortId)).toBe(base)
        expect(computeFedRenderHash("i", nodes.map(n => ({ ...n, label: "Renamed", x: 400 })), conns, signingPortId)).toBe(base)
        expect(computeFedRenderHash("i", withParams("i", { channels: "r" }), conns, signingPortId) !== base).toBe(true)
        expect(computeFedRenderHash("i", withParams("p", { sourcePath: "/b.mp4" }), conns, signingPortId) !== base).toBe(true)
        expect(computeFedRenderHash("gone", nodes, conns, signingPortId)).toBe("")
    })
})

interface Rig {
    pipe: UsePipelineResult
    render: (nodeId: string) => void
    graphRef: React.MutableRefObject<Graph>
    persisted: Array<{ nodeId: string; paramKey: string; value: unknown }>
    /** A param edit the way the board applies one. */
    edit: (nodeId: string, paramKey: string, value: unknown) => void
}
let rig: Rig | null = null

/** The App's Render wiring in small: usePipeline over a document's assets,
 *  the Render hook on its engine, a paramChange the way the board applies
 *  it, and the filter's in-body preview. */
function RenderRig({ graph, previewOf, doc }: { graph: Graph; previewOf: string; doc?: DocumentHandle }) {
    const assets = useRef(new Map<string, ArrayBuffer>()).current
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0, readAsset: (ref) => doc ? doc.readAsset(ref) : assets.get(ref) ?? null })
    const graphRef = useRef(graph)
    const persisted = useRef<Rig["persisted"]>([]).current
    const docHandleRef = useRef<unknown>(doc ?? stagesLikeWrites({
        writeAsset: (id: string, _kind: string, bytes: ArrayBuffer) => { assets.set(`assets/${id}`, bytes); return true },
    }))
    const dispatchGraphActionRef = useRef((a: { type: string; nodeId?: string; paramKey?: string; value?: unknown }) => {
        if (a.type !== "paramChange" || !a.nodeId || !a.paramKey) return
        persisted.push({ nodeId: a.nodeId, paramKey: a.paramKey, value: a.value })
        const g = graphRef.current
        graphRef.current = { ...g, nodes: g.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
        pipe.updateNodeParams(a.nodeId, { [a.paramKey]: a.value } as never)
    })
    const { handleFedFilterRenderFromNode } = useFedFilterRender({
        pipelineEngine: pipe.engine, graphRef, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never,
    })
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    rig = {
        pipe, render: handleFedFilterRenderFromNode, graphRef, persisted,
        edit: (nodeId, paramKey, value) => dispatchGraphActionRef.current({ type: "paramChange", nodeId, paramKey, value }),
    }
    return (
        <View style={{ position: "absolute", left: 40, top: 40 }}>
            <NodePreview nodeId={previewOf} playbackStore={pipe.playbackStore} size={96} videoFed />
        </View>
    )
}

// Undefined: the preview draws no picture yet (previewPixel).
const isCyan = (p?: number[]) => !!p && p[1] > 200 && p[2] > 200 && p[0] < p[1] - 100
// The red frame inverted in red only.
const isDarkRed = (p?: number[]) => !!p && p[0] > 25 && p[0] < 100 && p[1] < 40 && p[2] < 40

const graphOf = (nodes: ExecutableNode[], connections: ReturnType<typeof wire>[]): Graph =>
    ({ nodes, connections } as unknown as Graph)

/** Render `nodeId` and wait for its render to land on the node. */
async function renderNode(nodeId: string): Promise<FedVideoRender> {
    const r = rig!
    await r.pipe.execute()
    // This press's render, not one the node held before it.
    const before = r.persisted.length
    r.render(nodeId)
    let landed: FedVideoRender | undefined
    await settle(`${nodeId}'s Render`, () => {
        landed = r.persisted.slice(before).find(p => p.nodeId === nodeId && p.paramKey === RENDERED_VIDEO_PARAM)?.value as FedVideoRender | undefined
        return !!landed
    }, { budgetMs: 20000, intervalMs: 16, diagnose: () => ({ persisted: r.persisted.length }) })
    await r.pipe.execute()
    return landed!
}

/** A decoded frame's probe pixel. */
async function framePixel(path: string, x: number): Promise<number[]> {
    const frame = await new Promise<{ textureId: string } | null>(res => magerie.video.thumbnail(path, 0.5, 0, res))
    expect(frame !== null).toBe(true)
    try {
        return pixelOf(frame!.textureId, false, x)
    } finally {
        magerie.gpu?.releaseTexture(frame!.textureId)
    }
}

describeIf(isGPUAvailable(), "Filters on video: Render", () => {
    test("an Invert's Render records its live video; the filter plays it until an edit, and previews live throughout", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const graph = graphOf([proxyNode(await redVideo()), execNode("invert", "invert", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="invert" />)
        const done = await renderNode("invert")
        expect(done.assetRef.startsWith("assets/")).toBe(true)
        // Opaque: one stream, no matte.
        expect(done.matteRef).toBe("")
        expect([done.width, done.height, done.fps, done.duration]).toEqual([FED_W, FED_H, FED_FPS, 2])

        const out = videoOut(rig!.pipe.engine, "invert", "out-image")
        expect(out.filters ?? []).toEqual([])
        const clip = out.tracks[0].clips[0]
        expect(clip.sourceRef.guid).toBe(done.sourceGuid)
        expect(clip.sourceRef.mattePath).toBeUndefined()
        // The render holds the filtered picture: red inverted is cyan (two
        // H.264 trips lift its red a little).
        const px = await framePixel(clip.sourceRef.path, 20)
        expect(`cyan ${isCyan(px) ? "yes" : px.join(",")}`).toBe("cyan yes")
        // The output plays the render; the preview still runs the live step
        // on the source's frame (a render serves playback only).
        const stored = () => rig!.pipe.playbackStore.getSnapshot().nodeVideoOutputs.get("invert") ?? ""
        await settle("the store plays the render", () => stored().includes(done.sourceGuid) && !stored().includes('"filters":[{'))
        const previewed = JSON.parse(rig!.pipe.playbackStore.fedLiveVideo("invert") ?? "{}") as VideoCompositionDesc
        expect((previewed.filters ?? []).length, "the preview's video carries the live step").toBe(1)
        expect(previewed.tracks?.[0]?.clips[0]?.sourceRef.guid === done.sourceGuid, "the preview's video is the render").toBe(false)
        for (let i = 0; i < 3; i++) { flushAll(); advanceFrames(1); await Promise.resolve() }
        let shown: number[] | undefined
        await settle("the live frame in the preview", () => isCyan(shown = previewPixel("invert")),
            { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: shown?.join(",") ?? "no picture" }) })
        // What it records stays live underneath, for the next Render.
        expect((rig!.pipe.engine.fedFilterLiveVideo("invert", "out-image")?.filters ?? []).length).toBe(1)

        const g = rig!.graphRef.current
        expect(computeFedRenderHash("invert", g.nodes, g.connections, signingPortId)).toBe(done.graphHash)
        const edited = g.nodes.map(n => n.id === "invert" ? { ...n, params: { ...n.params, channels: "r" } } : n)
        expect(computeFedRenderHash("invert", edited, g.connections, signingPortId) !== done.graphHash).toBe(true)

        // Edited, the render stops matching what feeds it: the output is
        // the live video again, until the next Render.
        rig!.edit("invert", "channels", "r")
        await rig!.pipe.execute()
        const after = videoOut(rig!.pipe.engine, "invert", "out-image")
        expect((after.filters ?? []).length, "the live step").toBe(1)
        expect(after.tracks[0].clips[0].sourceRef.guid === done.sourceGuid, "still plays the render").toBe(false)
    })

    // #1494: the system failed the source's reader partway, the bake took it
    // for the end of the file and repeated its last frame to the end.
    test("a source reader that fails partway stops the Render, which says why and keeps no file", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        if (!magerie.video._failFrameReadsForTests(-1)) return skip(missing("read-failure"))
        const graph = graphOf([proxyNode(await redVideo()), execNode("invert", "invert", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="invert" />)
        await rig!.pipe.execute()
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-video-render")
        const files = () => {
            const listed = magerie.fs.readDir(dir)
            return listed.ok ? listed.value.map(e => e.name).sort() : []
        }
        const filesBefore = files()
        const known = new Set(magerie.progress.getSnapshot().map(e => e.id))
        const entry = () => magerie.progress.getSnapshot().find(e => !known.has(e.id) && e.label === "Rendering invert")
        try {
            magerie.video._failFrameReadsForTests(6)
            rig!.render("invert")
            await settle("the Render ends", () => entry()?.status === "failed" || rig!.persisted.length > 0,
                { budgetMs: 20000, intervalMs: 16, diagnose: () => JSON.stringify(entry() ?? null) })
            expect(rig!.persisted.length).toBe(0)
            expect(entry()?.error ?? "").toMatch(/^Render failed - the source video could not be read at \d+\.\d\d s: failed by a test$/)
            // Liveness: it failed partway, with frames already written.
            expect((entry()?.current ?? 0) > 0).toBe(true)
            expect(files()).toEqual(filesBefore)
        } finally {
            magerie.video._failFrameReadsForTests(-1)
            const e = entry()
            if (e) magerie.progress.clear(e.id)
        }
    })

    // #1070: back at the value it was rendered at, the filter plays its
    // render again, an output with no live step; the preview still redraws.
    test("an edit back to the rendered value redraws the preview, though the output plays the render", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const graph = graphOf([proxyNode(await redVideo()), execNode("invert", "invert", { channels: "rgb" })],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="invert" />)
        const done = await renderNode("invert")
        const playsRender = () => {
            const out = videoOut(rig!.pipe.engine, "invert", "out-image")
            return (out.filters ?? []).length === 0 && out.tracks[0].clips[0].sourceRef.guid === done.sourceGuid
        }
        let shown: number[] | undefined
        const opts = { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: shown?.join(",") ?? "no picture" }) }
        await settle("the rendered value's picture", () => isCyan(shown = previewPixel("invert")), opts)
        rig!.edit("invert", "channels", "r")
        await rig!.pipe.execute()
        // Liveness: the edit left the render and reached the preview.
        expect(playsRender(), "edited, the output is live").toBe(false)
        await settle("the edited picture", () => isDarkRed(shown = previewPixel("invert")), opts)
        rig!.edit("invert", "channels", "rgb")
        await rig!.pipe.execute()
        expect(playsRender(), "back at the rendered value, the output plays the render").toBe(true)
        await settle("the rendered value's picture again", () => isCyan(shown = previewPixel("invert")), opts)
    })

    // #1068: a Render waits outside the document until the next save.
    test("a Render leaves the saved file untouched until the next save, and plays at once", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        if (!hasArchive() || !magerie.blobstore) return skip(missing("archive"))
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-render-staging-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, "doc.mage")
        // As App does with the session folder.
        setAssetStagingDir(dir)
        const created = createDocument(path, "Render")
        if (!created.ok) throw new Error(created.error.message)
        const doc = created.value
        const fileHolds = (id: string) => {
            const store = magerie.blobstore!.openReadOnly(path)!
            try { return store.hasAsset(id) } finally { store.close() }
        }
        try {
            expect(doc.save().ok).toBe(true)
            const graph = graphOf([proxyNode(await redVideo()), execNode("invert", "invert", {})],
                [wire("c1", "proxy", "out-video", "invert", "in-image")])
            mountTestHarness(<RenderRig graph={graph} previewOf="invert" doc={doc} />)
            const done = await renderNode("invert")
            const id = assetIdFromRef(done.assetRef)!
            // Liveness: the render landed and the filter plays it.
            const out = videoOut(rig!.pipe.engine, "invert", "out-image")
            expect(out.tracks[0].clips[0].sourceRef.guid, "the output plays the render").toBe(done.sourceGuid)
            expect(doc.hasAsset(id), "the document reads the render").toBe(true)
            expect(fileHolds(id), "the saved file is untouched before a save").toBe(false)
            doc.updateGraph(rig!.graphRef.current as never)
            expect(doc.save().ok).toBe(true)
            expect(fileHolds(id), "the save moves the render in").toBe(true)
        } finally {
            doc.close()
            setAssetStagingDir(null)
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("a Color Key's Render writes a matte: the keyed half reads transparent", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const graph = graphOf(
            [proxyNode(await redGreenVideo()), execNode("key", "colorKey", { keyColor: "#c80000", tolerance: 0.3, softness: 0 })],
            [wire("c1", "proxy", "out-video", "key", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="key" />)
        const done = await renderNode("key")
        expect(done.matteRef.startsWith("assets/")).toBe(true)
        const clip = videoOut(rig!.pipe.engine, "key", "out-image").tracks[0].clips[0]
        expect(clip.sourceRef.matteRef).toBe(done.matteRef)
        const mattePath = clip.sourceRef.mattePath!
        expect(!!mattePath).toBe(true)
        // The matte's luma is the alpha: cut on the red half, kept on the green.
        const [cut, kept] = [await framePixel(mattePath, 20), await framePixel(mattePath, 48)]
        expect(`cut ${cut[0] < 40 ? "dark" : cut[0]}, kept ${kept[0] > 200 ? "white" : kept[0]}`).toBe("cut dark, kept white")
    })
})

/** A grey clip, `width` x `height`: Levels' Input White lifts it, Output
 *  White dims it. */
async function greyVideo(width = FED_W, height = FED_H): Promise<string> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-filters-on-video")
    magerie.fs.mkdir(dir, true)
    return writeTestVideo(magerie.fs.join(dir, `grey-${width}x${height}-${Date.now()}.mp4`), solidFrame(width, height, [60, 60, 60]),
        { width, height, fps: FED_FPS, frames: 2 * FED_FPS })
}

/** Within an H.264 trip of `want` on the red channel; a render's own frame
 *  has been through one more trip than the preview (`tolerance`). A preview
 *  with no picture yet reads nothing: its empty background (66) is within a
 *  trip of the grey clip (60). */
const reads = (px: number[] | undefined, want: number, tolerance = 16) =>
    !px ? `no picture (want ${want})`
        : Math.abs(px[0] - want) <= tolerance ? "as wanted" : `${px.join(",")} (want ${want})`
/** A render's frame: one trip more. */
const RENDER_TRIP = 24

/** The live preview's probe pixel once it reads `want`, else what it shows. */
async function previewReads(nodeId: string, want: number): Promise<string> {
    let shown: number[] | undefined
    for (let i = 0; i < 3; i++) { flushAll(); advanceFrames(1); await Promise.resolve() }
    try {
        await settle(`${nodeId}'s preview at ${want}`, () => reads(shown = previewPixel(nodeId), want) === "as wanted",
            { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: shown?.join(",") ?? "no picture" }) })
    } catch {
        // The verdict below names what it showed.
    }
    return reads(shown, want)
}

/** Levels on one 0..255 value, as its kernel maps it (gamma 1, blacks 0). */
const levelsOf = (v: number, inputWhite: number, outputWhite: number) =>
    Math.round(Math.min(1, v / 255 / inputWhite) * outputWhite * 255)

describeIf(isGPUAvailable(), "Filters on video: the Render is the preview", () => {
    // Grey through Levels: Input White 0.31 lifts it, Output White 0.18
    // dims it. The clip decodes a little off the grey written (H.264), so
    // what it should read is worked out from the clip as decoded.
    const cases: Array<{ name: string; inputWhite: number; outputWhite: number }> = [
        { name: "Input White", inputWhite: 0.31, outputWhite: 1 },
        { name: "Output White", inputWhite: 1, outputWhite: 0.18 },
        { name: "Input and Output White", inputWhite: 0.31, outputWhite: 0.18 },
    ]
    for (const c of cases) {
        test(`Levels' ${c.name}, set before the press, bakes as the preview shows it`, async () => {
            if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
            const path = await greyVideo()
            const want = levelsOf((await framePixel(path, 20))[0], c.inputWhite, c.outputWhite)
            const graph = graphOf([proxyNode(path), execNode("levels", "levels", { inputWhite: c.inputWhite, outputWhite: c.outputWhite })],
                [wire("c1", "proxy", "out-video", "levels", "in-image")])
            mountTestHarness(<RenderRig graph={graph} previewOf="levels" />)
            await rig!.pipe.execute()
            expect(await previewReads("levels", want), "the live preview").toBe("as wanted")
            await renderNode("levels")
            const clip = videoOut(rig!.pipe.engine, "levels", "out-image").tracks[0].clips[0]
            expect(reads(await framePixel(clip.sourceRef.path, 20), want, RENDER_TRIP), "the render's frame").toBe("as wanted")
        })
    }

    test("Levels' Input White edited after mount, before the press, bakes too", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const path = await greyVideo()
        const grey = (await framePixel(path, 20))[0]
        const graph = graphOf([proxyNode(path), execNode("levels", "levels", {})],
            [wire("c1", "proxy", "out-video", "levels", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="levels" />)
        await rig!.pipe.execute()
        expect(await previewReads("levels", grey), "the gate: the clip as it is").toBe("as wanted")
        rig!.edit("levels", "inputWhite", 0.31)
        await rig!.pipe.execute()
        const want = levelsOf(grey, 0.31, 1)
        expect(await previewReads("levels", want), "the live preview after the edit").toBe("as wanted")
        await renderNode("levels")
        const clip = videoOut(rig!.pipe.engine, "levels", "out-image").tracks[0].clips[0]
        expect(reads(await framePixel(clip.sourceRef.path, 20), want, RENDER_TRIP), "the render's frame").toBe("as wanted")
    })

    // A chain, so Levels, Blur and HSL run as one region step
    // on the tail, on the 64x36 clip; Render pressed on the tail, then on
    // Levels with the chain below it.
    for (const pressOn of ["hsl", "levels"] as const) {
        test(`in a chain Levels > Blur > HSL, Input White edited after mount bakes on ${pressOn === "hsl" ? "the tail's" : "Levels'"} Render`, async () => {
            if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
            const path = await greyVideo(64, 36)
            const grey = (await framePixel(path, 20))[0]
            const proxy = execNode("proxy", "videoProxy", {
                sourcePath: path, sourceGuid: "grey-chain", duration: 2, fps: FED_FPS, width: 64, height: 36,
                rotation: 0, hasAudio: false, codec: "avc1",
            })
            const graph = graphOf(
                [proxy, execNode("levels", "levels", {}), execNode("blur", "blur", { radius: 1 }), execNode("hsl", "hslAdjust", {})],
                [wire("c1", "proxy", "out-video", "levels", "in-image"), wire("c2", "levels", "out-image", "blur", "in-image"),
                    wire("c3", "blur", "out-image", "hsl", "in-image")])
            mountTestHarness(<RenderRig graph={graph} previewOf={pressOn} />)
            await rig!.pipe.execute()
            expect(await previewReads(pressOn, grey), "the gate: the clip as it is").toBe("as wanted")
            rig!.edit("levels", "inputWhite", 0.31)
            await rig!.pipe.execute()
            const want = levelsOf(grey, 0.31, 1)
            expect(await previewReads(pressOn, want), "the live preview after the edit").toBe("as wanted")
            await renderNode(pressOn)
            const clip = videoOut(rig!.pipe.engine, pressOn, "out-image").tracks[0].clips[0]
            expect(reads(await framePixel(clip.sourceRef.path, 20), want, RENDER_TRIP), "the render's frame").toBe("as wanted")
        })
    }

    test("below a fresh Render on Levels, the tail plays from that render and previews from the source", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const path = await greyVideo(64, 36)
        const proxy = execNode("proxy", "videoProxy", {
            sourcePath: path, sourceGuid: "grey-chain-fresh", duration: 2, fps: FED_FPS, width: 64, height: 36,
            rotation: 0, hasAudio: false, codec: "avc1",
        })
        const graph = graphOf(
            [proxy, execNode("levels", "levels", { inputWhite: 0.31 }), execNode("blur", "blur", { radius: 1 }), execNode("hsl", "hslAdjust", {})],
            [wire("c1", "proxy", "out-video", "levels", "in-image"), wire("c2", "levels", "out-image", "blur", "in-image"),
                wire("c3", "blur", "out-image", "hsl", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="hsl" />)
        await rig!.pipe.execute()
        const levels = await renderNode("levels")
        const played = videoOut(rig!.pipe.engine, "hsl", "out-image")
        expect(played.tracks[0].clips[0].sourceRef.guid, "the tail plays from Levels' render").toBe(levels.sourceGuid)
        const live = rig!.pipe.engine.fedFilterLiveVideo("hsl", "out-image")
        expect(live?.tracks[0].clips[0].sourceRef.guid, "the tail's live video starts at the source").toBe("grey-chain-fresh")
        const previewed = JSON.parse(rig!.pipe.playbackStore.fedLiveVideo("hsl") ?? "{}") as VideoCompositionDesc
        expect(previewed.tracks?.[0]?.clips[0]?.sourceRef.guid, "the tail's preview starts at the source").toBe("grey-chain-fresh")
    })

    // The same chain with a Render on Levels made before the edit: that
    // render is stale once Input White moves, so nothing may show or bake it.
    for (const pressOn of ["hsl", "levels"] as const) {
        test(`a Render on Levels made before the edit: ${pressOn === "hsl" ? "the tail" : "Levels"} shows and bakes the edit, not that render`, async () => {
            if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
            const path = await greyVideo(64, 36)
            const grey = (await framePixel(path, 20))[0]
            const proxy = execNode("proxy", "videoProxy", {
                sourcePath: path, sourceGuid: "grey-chain-stale", duration: 2, fps: FED_FPS, width: 64, height: 36,
                rotation: 0, hasAudio: false, codec: "avc1",
            })
            const graph = graphOf(
                [proxy, execNode("levels", "levels", {}), execNode("blur", "blur", { radius: 1 }), execNode("hsl", "hslAdjust", {})],
                [wire("c1", "proxy", "out-video", "levels", "in-image"), wire("c2", "levels", "out-image", "blur", "in-image"),
                    wire("c3", "blur", "out-image", "hsl", "in-image")])
            mountTestHarness(<RenderRig graph={graph} previewOf={pressOn} />)
            await rig!.pipe.execute()
            const first = await renderNode("levels")
            expect(reads(await framePixel(videoOut(rig!.pipe.engine, "levels", "out-image").tracks[0].clips[0].sourceRef.path, 20), grey, RENDER_TRIP),
                "the gate: Levels' first render is the clip as it is").toBe("as wanted")
            rig!.edit("levels", "inputWhite", 0.31)
            await rig!.pipe.execute()
            const g = rig!.graphRef.current
            expect(computeFedRenderHash("levels", g.nodes, g.connections, signingPortId) === first.graphHash, "Levels' render is stale").toBe(false)
            const want = levelsOf(grey, 0.31, 1)
            expect(await previewReads(pressOn, want), "the preview after the edit").toBe("as wanted")
            await renderNode(pressOn)
            const clip = videoOut(rig!.pipe.engine, pressOn, "out-image").tracks[0].clips[0]
            expect(reads(await framePixel(clip.sourceRef.path, 20), want, RENDER_TRIP), "the render's frame").toBe("as wanted")
        })
    }

    test("a clip under the writer's 48 px floor is scaled up to it, its shape kept, not padded", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        // A file made elsewhere: the Windows writer pads anything under 48 px
        // with black (its encoder's floor), so greyVideo(64, 36) is 64x48 there.
        const small = repoPath("js/tests/fixtures/video/grey-64x36.mp4")
        const proxy = execNode("proxy", "videoProxy", {
            sourcePath: small, sourceGuid: "grey-small", duration: 2, fps: FED_FPS, width: 64, height: 36,
            rotation: 0, hasAudio: false, codec: "avc1",
        })
        const graph = graphOf([proxy, execNode("invert", "invert", {})], [wire("c1", "proxy", "out-video", "invert", "in-image")])
        mountTestHarness(<RenderRig graph={graph} previewOf="invert" />)
        const done = await renderNode("invert")
        // 36 up to 48 is a third larger: 64 goes to 85.3, even 86.
        expect([done.width, done.height]).toEqual([86, 48])
        const clip = videoOut(rig!.pipe.engine, "invert", "out-image").tracks[0].clips[0]
        const frame = await new Promise<{ textureId: string; width: number; height: number } | null>(res => magerie.video.thumbnail(clip.sourceRef.path, 0.5, 0, res))
        expect(frame !== null).toBe(true)
        try {
            expect([frame!.width, frame!.height]).toEqual([86, 48])
            // The grey inverted, to the bottom row: no black band.
            const px = readTexture(frame!.textureId)
            const want = 255 - (await framePixel(small, 20))[0]
            for (const y of [4, 24, 44]) {
                const p = px.at(43, y)
                expect(`row ${y}: ${reads([p.r, p.g, p.b, p.a], want, RENDER_TRIP)}`).toBe(`row ${y}: as wanted`)
            }
        } finally {
            magerie.gpu?.releaseTexture(frame!.textureId)
        }
    })
})

// A filter whose first output is not an image has no preview (nodeHasPreview).
const NO_PREVIEW = "test:fedNoPreview"
nodeRegistry.register({
    type: NO_PREVIEW,
    displayName: "No Preview Filter",
    description: "A filter whose first output is a number",
    category: "FILTERS",
    // A follower says so (port review B4): fed, the test's claim means something.
    capabilities: { followsInput: true },
    ports: {
        inputs: [{ id: "in-image", name: "Input", type: "image" }],
        outputs: [{ id: "out-count", name: "Count", type: "number" }, { id: "out-image", name: "Output", type: "image" }],
    },
    parameters: { on: { type: "checkbox", label: "On", description: "Unused", default: false } },
    getDefaultParams: () => ({ on: false }),
    execute: async (_params: unknown, context: ExecutionContext): Promise<PortOutput[]> => {
        const input = context.getInput("in-image")
        return input ? [{ portId: "out-image", output: input }] : []
    },
} as never)

// A source of a video with no file behind it: Image to Video, not rendered.
function boardGraph(invertParams?: Record<string, unknown>, wired = true): Graph {
    const nodes = [
        createGraphNode({ type: "videoRender", x: 40, y: 60, id: "src" }),
        createGraphNode({ type: "invert", x: 340, y: 60, id: "i1", params: invertParams }),
        createGraphNode({ type: "invert", x: 340, y: 460, id: "x1" }),
    ]
    const connections = wired ? [{ id: "c1", fromNodeId: "src", fromPortId: "src-out-video", toNodeId: "i1", toPortId: "i1-in-image" }] : []
    return { nodes, connections }
}

function mountBoard(graph: Graph, onAction?: (a: { type: string; nodeId?: string; buttonKey?: string }) => void): void {
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} onAction={onAction} />
        </ContextMenuProvider>,
    )
    flushAll()
    advanceFrames(2)
}

// Where Render is offered on the board (the node menu, the Monitor) is
// render-offer.test.tsx.
describe("Filters on video: Render on the board", () => {
    test("rendered from another graph than now feeds it, the stale dot shows; rendered from this one, none", () => {
        mountBoard(boardGraph({ [RENDERED_VIDEO_PARAM]: render({ graphHash: "another graph" }) }))
        expectElement("node-stale-dot-i1").toBeVisible()

        const fresh = boardGraph()
        const hash = computeFedRenderHash("i1", fresh.nodes, fresh.connections, signingPortId)
        mountBoard(boardGraph({ [RENDERED_VIDEO_PARAM]: render({ graphHash: hash }) }))
        // Liveness: the fed node is up.
        expectElement("node-preview-i1").toBeVisible()
        expect(elementExists("node-stale-dot-i1")).toBe(false)
    })

    test("a fed filter with no preview carries no Render row either", () => {
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "videoRender", x: 40, y: 60, id: "src" }),
                createGraphNode({ type: NO_PREVIEW as never, x: 340, y: 60, id: "np" }),
            ],
            connections: [{ id: "c1", fromNodeId: "src", fromPortId: "src-out-video", toNodeId: "np", toPortId: "np-in-image" }],
        }
        mountBoard(graph)
        expectElement("node-np").toBeVisible()
        expect(elementExists("node-preview-np")).toBe(false)
        expect(elementExists("fed-render-button-np")).toBe(false)
        const errors = auditLayout("node-np").filter(i => i.severity === "error")
        expect(errors.map(e => e.message)).toEqual([])
    })

    test("unwired, a render the node still holds shows no dot", () => {
        mountBoard(boardGraph({ [RENDERED_VIDEO_PARAM]: render({ graphHash: "another graph" }) }, false))
        expectElement("node-preview-i1").toBeVisible()
        expect(elementExists("node-stale-dot-i1")).toBe(false)
    })
})
