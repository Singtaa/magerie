// Video domain Phase 1 tests (#410)
//
// Covers: descriptor math (pure), Video Proxy / Video Monitor executors,
// the native engine end-to-end against the checked-in fixture
// (js/tests/fixtures/video/tiny.mp4: 64x36, 16 frames @ 8fps = 2.0s), and
// the node bodies mounted in a real NodeGraph.
//
// Native tests gate on magerie.video.isAvailable() so the suite passes on
// Windows while the Media Foundation engine is pending.

import React from "react"
import { skip, describe, test, expect, mountTestHarness, mountWithProviders, expectElement, auditLayout, getElement, getRect, fileDrop, click, flushAll, elementExists, settle, wallSleep, getText, repoPath, stubNative, missing } from "./framework"
import { actionLog, videoExportSource } from "./test-helpers"
import { NodeGraphWithProviders, getNodeGraphDebugState, selectNode } from "./node-graph-utils"
import { VideoProxyNode } from "../src/node-graph/video/VideoProxyNode"
import { makeSingleClipDescriptor, clipSourceTimeAt } from "../src/video"
import type { NodeOutput } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import type { VideoCompositionDesc, VideoSourceInfo, VideoTimelineParams } from "../src/video"
import { computeTimelineLaneLayout, videoTimelineHeight } from "../src/node-graph/videoNodeShared"
import { formatVideoTime, VIDEO_FILE_EXTENSIONS, AUDIO_FILE_EXTENSIONS, posterBucketFor, shouldSuffixAudioLabel } from "../src/video"
import { useVideoExport } from "../src/app"
import { importToastLabel } from "../src/node-graph/hooks"
import { hasIcon, View, TextInput, registerUiIcons } from "../src/components"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import { videoProxyNode, audioSourceNode, videoMonitorNode, videoTimelineNode, videoExporterNode, videoExporterContainerOptions } from "../src/nodes"
import type { ExecutionContext } from "../src/pipeline"
import type { VideoProxyParams, VideoMonitorParams } from "../src/video"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"


// Helpers

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

// Audio fixtures (#415): tiny-audio.mp4 (video + AAC tone), tiny-tone.m4a
// (audio-only).
function fixtureVideoPath(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}

const FIXTURE_INFO: VideoSourceInfo = {
    duration: 2,
    fps: 8,
    width: 64,
    height: 36,
    rotation: 0,
    hasAudio: false,
    codec: "avc1",
}

function makeContext(getInput: ExecutionContext["getInput"] = () => null): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "video-test-node",
        getInput,
        reportProgress: () => {},
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 1024, height: 1024 },
        time: 0,
        isPlaying: false,
        getState: <T,>(key: string): T | undefined => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T): void => { state.set(key, value) },
        getNodeState: <T,>(nodeId: string, key: string): T | undefined => state.get(`${nodeId}:${key}`) as T | undefined,
        setNodeState: <T,>(nodeId: string, key: string, value: T): void => { state.set(`${nodeId}:${key}`, value) },
        gpu: undefined as unknown as ExecutionContext["gpu"],
    }
}

/** Probed params over the REAL fixture. The path has to exist: an
 *  unresolvable source is empty at the graph level as of 2026-09-16
 *  (video-empty-proxy.test.tsx), so a synthetic "/tmp/example.mp4" would make
 *  every descriptor case here assert emptiness by accident. */
function proxyParams(overrides?: Partial<VideoProxyParams>): VideoProxyParams {
    return {
        sourcePath: fixturePath(),
        sourceGuid: "guid-1",
        proxyKey: "",
        proxyRef: "",
        proxyEnabled: true,
        proxyHeight: 540,
        ...FIXTURE_INFO,
        ...overrides,
    }
}

// Descriptor math

describe("video descriptor math", () => {
    test("single-clip descriptor covers the full source at speed 1", () => {
        const desc = makeSingleClipDescriptor({ path: "/v.mp4", guid: "g" }, FIXTURE_INFO)
        expect(desc.width).toBe(64)
        expect(desc.height).toBe(36)
        expect(desc.duration).toBe(2)
        expect(desc.tracks.length).toBe(1)
        const clip = desc.tracks[0].clips[0]
        expect(clip.timelineStart).toBe(0)
        expect(clip.duration).toBe(2)
        expect(clip.sourceIn).toBe(0)
        expect(clip.speed).toBe(1)
    })

    test("90/270 rotation swaps the raster dimensions", () => {
        const desc = makeSingleClipDescriptor({ path: "/v.mp4", guid: "g" }, { ...FIXTURE_INFO, rotation: 90 })
        expect(desc.width).toBe(36)
        expect(desc.height).toBe(64)
        const noSwap = makeSingleClipDescriptor({ path: "/v.mp4", guid: "g" }, { ...FIXTURE_INFO, rotation: 180 })
        expect(noSwap.width).toBe(64)
    })

    test("clipSourceTimeAt maps timeline time through sourceIn and speed", () => {
        const clip = { sourceRef: { path: "/v.mp4", guid: "g" }, timelineStart: 10, duration: 4, sourceIn: 3, speed: 2 }
        // 2s into the clip on the timeline = 3 + 2*2 = 7s into the source
        expect(clipSourceTimeAt(clip, 12)).toBe(7)
        expect(clipSourceTimeAt(clip, 10)).toBe(3)
    })

    test("ui-inspector icon is registered (#410 round 8)", () => {
        registerUiIcons()
        expect(hasIcon("ui-inspector")).toBe(true)
    })

    test("importToastLabel: single drop names its kind, multi collapses to a count (#410 round 6)", () => {
        expect(importToastLabel(["video"])).toBe("Importing video")
        expect(importToastLabel(["image"])).toBe("Importing image")
        expect(importToastLabel(["mage"])).toBe("Importing document")
        expect(importToastLabel(["video", "image"])).toBe("Importing 2 files")
        expect(importToastLabel(["video", "video", "image"])).toBe("Importing 3 files")
    })

    test("posterBucketFor: ladder up to 4096, capped at source, grow-only", () => {
        // Large node + large source climbs past 2048 to 4096 (capped at source).
        expect(posterBucketFor(3800, 4000, 512)).toBe(4000)
        expect(posterBucketFor(3800, 8000, 512)).toBe(4096)
        // Ladder step for a mid node.
        expect(posterBucketFor(1500, 4000, 512)).toBe(2048)
        // Capped at the source's intrinsic longest edge.
        expect(posterBucketFor(3800, 2000, 512)).toBe(2000)
        // Grow-only: never shrinks below the current bucket.
        expect(posterBucketFor(300, 4000, 2048)).toBe(2048)
        // Tiny source keeps the base bucket (no shrink).
        expect(posterBucketFor(135, 64, 512)).toBe(512)
    })

    test("shouldSuffixAudioLabel: audio clip off a VIDEO source gets ' Audio'; mp3-source + video clips don't (#415 A2c)", () => {
        expect(shouldSuffixAudioLabel("audio", "video")).toBe(true)    // linked-pair audio member (video source)
        expect(shouldSuffixAudioLabel("audio", "audio")).toBe(false)   // mp3 clip (audio source) - redundant
        expect(shouldSuffixAudioLabel(undefined, "video")).toBe(false) // the video clip itself
        expect(shouldSuffixAudioLabel("video", "video")).toBe(false)
        expect(shouldSuffixAudioLabel("audio", undefined)).toBe(false) // unresolved source
    })

    test("formatVideoTime", () => {
        expect(formatVideoTime(0)).toBe("0:00")
        expect(formatVideoTime(65)).toBe("1:05")
        expect(formatVideoTime(3671)).toBe("1:01:11")
    })

    test("video drop extensions include the AVFoundation basics + mkv (#418)", () => {
        expect(VIDEO_FILE_EXTENSIONS.includes(".mp4")).toBe(true)
        expect(VIDEO_FILE_EXTENSIONS.includes(".mov")).toBe(true)
        // mkv is accepted so the drop reaches the probe (which decides support;
        // AVFoundation can't read Matroska so it fails there with a toast).
        expect(VIDEO_FILE_EXTENSIONS.includes(".mkv")).toBe(true)
    })

    test("video exporter persists the chosen path via paramChange (#418 write-back pin)", () => {
        // One theory was that the video path-field's "no text" is a failed
        // write-back. This drives the PRODUCTION button->hook chain with the
        // native surfaces stubbed and asserts the exact paramChange that persists
        // filePath after a successful export - proving the write path is sound.
        stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
        stubNative(magerie, "progress", { start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {}, isCancelled: () => false } as unknown as typeof magerie.progress)
        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (p: string) => void) => cb("/tmp/exports/my video.mp4")) as typeof magerie.dialog.showSaveDialog)
        stubNative(magerie.video, "exportComposition", ((_d: string, _s: string, out: string, _p: unknown, done: (w: string) => void) => { done(out); return 7 }) as typeof magerie.video.exportComposition)

        const captured = actionLog<NodeGraphAction>()
        const graphRef = { current: { nodes: [{ id: "vx", type: "videoExporter", params: { container: "mp4", codec: "h264", quality: "medium", filePath: "" } }], connections: [] } }
        const dispatchRef = { current: captured.push }
        const source = videoExportSource(new Map([["vx", JSON.stringify({ tracks: [{ clips: [] }] })]]))

        let handler: ((id: string) => void) | null = null
        function Probe() {
            const r = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: null } } as unknown as Parameters<typeof useVideoExport>[0])
            handler = r.handleVideoExportFromNode
            return null
        }
        mountTestHarness(<Probe />)
        handler!("vx")

        const pc = captured.ofType("paramChange").find(a => a.paramKey === "filePath")
        expect(pc).toBeTruthy()
        expect(pc?.nodeId).toBe("vx")
        expect(pc?.value).toBe("/tmp/exports/my video.mp4")  // the chosen path persists, not "" / undefined
        expect(pc?.interim).toBe(false)                      // committed -> saved to .mage
    })

    test("videoExporter container options are platform-gated (#418)", () => {
        // Windows can't write MOV (Mac-only); GIF + PNG-seq ship on both now that
        // the Windows WIC image-format engine landed (#449 leg 2 Windows half).
        expect(videoExporterContainerOptions(true).map(o => o.value)).toEqual(["mp4", "gif", "png-seq"])
        expect(videoExporterContainerOptions(false).map(o => o.value)).toEqual(["mp4", "mov", "gif", "png-seq"])
    })

    test("audio drop extensions cover the AVFoundation audio basics (#415)", () => {
        for (const ext of [".mp3", ".m4a", ".wav", ".aac"]) expect(AUDIO_FILE_EXTENSIONS.includes(ext)).toBe(true)
    })

    test("makeSingleClipDescriptor: carries hasAudio + audio-only branch (#415)", () => {
        // Video source with audio -> schemaVersion 2, hasAudio on the sourceRef.
        const v = makeSingleClipDescriptor({ path: "/a.mp4", guid: "gV" }, { duration: 3, fps: 30, width: 640, height: 360, rotation: 0, hasAudio: true, codec: "avc1" })
        expect(v.schemaVersion).toBe(2)
        expect(v.width).toBe(640)
        expect(v.tracks[0].clips[0].sourceRef.hasAudio).toBe(true)
        expect(v.tracks[0].clips[0].kind).toBe(undefined)  // video clip
        // Audio-only source (zero raster) -> one audio-kind clip on an audio track.
        const a = makeSingleClipDescriptor({ path: "/t.m4a", guid: "gA" }, { duration: 2, fps: 0, width: 0, height: 0, rotation: 0, hasAudio: true, codec: "aac" })
        expect(a.width).toBe(2)
        expect(a.height).toBe(2)
        expect(a.tracks[0].kind).toBe("audio")
        expect(a.tracks[0].clips[0].kind).toBe("audio")
        expect(a.tracks[0].clips[0].duration).toBe(2)
    })
})

describe("timeline lane layout (#415 rev: uniform)", () => {
    test("uniform lanes: top = highest index; labels are 1-based", () => {
        const L = computeTimelineLaneLayout([{}, {}, {}], 48)
        // Track 2 (highest index) at the top (y 0); track 0 at the bottom.
        expect(L.laneTopForTrack(2)).toBe(0)
        expect(L.laneTopForTrack(1)).toBe(48)
        expect(L.laneTopForTrack(0)).toBe(96)
        expect(L.laneLabel(0)).toBe("1")
        expect(L.laneLabel(2)).toBe("3")
        expect(L.lanesHeight).toBe(3 * 48)  // no divider
    })

    test("trackAtY round-trips laneTopForTrack", () => {
        const L = computeTimelineLaneLayout([{}, {}, {}], 48)
        for (const ti of [0, 1, 2]) {
            expect(L.trackAtY(L.laneTopForTrack(ti) + 24)).toBe(ti)
        }
    })

    test("videoTimelineHeight = ruler + uniform lanes (no divider)", () => {
        expect(videoTimelineHeight([{}, {}])).toBe(22 + 2 * 48)
        expect(videoTimelineHeight([{}, {}, {}])).toBe(22 + 3 * 48)
    })
})

// Executors

describe("videoProxy executor", () => {
    test("outputs a single-clip descriptor from probed params", async () => {
        const result = await videoProxyNode.execute(proxyParams(), makeContext())
        expect(result.length).toBe(1)
        const out = result[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.tracks[0].clips[0].sourceRef.path).toBe(fixturePath())
        expect(out.descriptor.tracks[0].clips[0].sourceRef.guid).toBe("guid-1")
        expect(out.descriptor.duration).toBe(2)
    })

    test("proxyRef extracts to a temp file and rides the sourceRef only when enabled", async () => {
        // The embedded proxy bytes are extracted once to a temp file; the same
        // path is reused on a second execute (module-level Map).
        const bytes = magerie.fs.readFileBuffer(fixturePath())
        expect(bytes.ok).toBe(true)
        if (!bytes.ok) return
        const ctx: ExecutionContext = { ...makeContext(), readAsset: (ref) => (ref === "assets/p1" ? bytes.value : null) }
        // Beside its source: only while proxies are still made that way (#1536).
        stubNative(magerie.video, "proxyRecipe", () => 1)

        const out1 = (await videoProxyNode.execute(proxyParams({ proxyRef: "assets/p1", proxyEnabled: true }), ctx))[0].output
        if (out1.type !== "video") throw new Error("expected video output")
        const path1 = out1.descriptor.tracks[0].clips[0].sourceRef.proxyPath
        expect(typeof path1 === "string" && path1.length > 0).toBe(true)
        expect(magerie.fs.exists(path1 as string)).toBe(true)

        const out2 = (await videoProxyNode.execute(proxyParams({ proxyRef: "assets/p1", proxyEnabled: true }), ctx))[0].output
        if (out2.type !== "video") throw new Error("expected video output")
        expect(out2.descriptor.tracks[0].clips[0].sourceRef.proxyPath).toBe(path1)

        // Disabled -> the original source plays, no proxy path.
        const off = (await videoProxyNode.execute(proxyParams({ proxyRef: "assets/p1", proxyEnabled: false }), ctx))[0].output
        if (off.type !== "video") throw new Error("expected video output")
        expect(off.descriptor.tracks[0].clips[0].sourceRef.proxyPath).toBe(undefined)
    })

    test("migrateParams v1 -> v2 drops legacy shared-cache fields", () => {
        const migrated = videoProxyNode.migrateParams!(1, {
            sourcePath: "/v.mp4", proxyPath: "/cache/old.mp4", proxyFromCache: true,
            proxyEnabled: true, proxyHeight: 540,
        })
        expect(migrated.proxyPath).toBe(undefined)
        expect(migrated.proxyFromCache).toBe(undefined)
        expect(migrated.proxyRef).toBe("")
        expect(migrated.proxyEnabled).toBe(true)  // kept
        expect(migrated.proxyHeight).toBe(540)     // kept
    })

    test("outputs empty before probe metadata lands", async () => {
        const result = await videoProxyNode.execute(proxyParams({ duration: 0 }), makeContext())
        expect(result[0].output.type).toBe("empty")
        const noPath = await videoProxyNode.execute(proxyParams({ sourcePath: "" }), makeContext())
        expect(noPath[0].output.type).toBe("empty")
    })
})

describe("audioSource executor (#415 rev)", () => {
    test("empty without an assetRef or duration", async () => {
        expect((await audioSourceNode.execute(audioSourceNode.getDefaultParams(), makeContext()))[0].output.type).toBe("empty")
        expect((await audioSourceNode.execute({ assetRef: "assets/a", sourceGuid: "g", duration: 0, codec: "aac" }, makeContext()))[0].output.type).toBe("empty")
    })

    test("emits one audio-kind clip on a tiny raster, from the extracted asset", async () => {
        // Extract embeds -> a temp file: feed readAsset the fixture bytes.
        const bytes = magerie.fs.readFileBuffer(fixtureVideoPath("tiny-tone.m4a"))
        expect(bytes.ok).toBe(true)
        if (!bytes.ok) return
        const ctx: ExecutionContext = { ...makeContext(), readAsset: (ref) => (ref === "assets/tone" ? bytes.value : null) }
        const out = (await audioSourceNode.execute({ assetRef: "assets/tone", sourceGuid: "gT", duration: 2, codec: "aac" }, ctx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.schemaVersion).toBe(2)
        expect(out.descriptor.width).toBe(2)
        expect(out.descriptor.height).toBe(2)
        const clip = out.descriptor.tracks[0].clips[0]
        expect(clip.kind).toBe("audio")
        expect(clip.duration).toBe(2)
        expect(clip.sourceRef.guid).toBe("gT")
        expect(clip.sourceRef.hasAudio).toBe(true)
        expect(clip.sourceRef.path.endsWith(".m4a")).toBe(true)  // extracted temp path
    })

    test("empty when the asset can't be extracted (readAsset returns null)", async () => {
        const out = (await audioSourceNode.execute({ assetRef: "assets/missing", sourceGuid: "g", duration: 2, codec: "aac" }, makeContext()))[0].output
        expect(out.type).toBe("empty")
    })

    test("a Video Timeline resolves an Audio node's clip into an audio-kind descriptor clip (pins timeline -> monitor audio, #415 rev)", async () => {
        // The A1 'timeline -> monitor silent' break: the timeline must EMIT the
        // audio clip (with the Audio node's extracted path) so downstream mixes
        // it. Drive the real chain: Audio node executor -> timeline executor.
        const bytes = magerie.fs.readFileBuffer(fixtureVideoPath("tiny-tone.m4a"))
        expect(bytes.ok).toBe(true)
        if (!bytes.ok) return
        const audioCtx: ExecutionContext = { ...makeContext(), readAsset: (ref) => (ref === "assets/tone" ? bytes.value : null) }
        const audioOut = await audioSourceNode.execute({ assetRef: "assets/tone", sourceGuid: "gT", duration: 2, codec: "aac" }, audioCtx)
        const tlParams = { width: 64, height: 36, fps: 8, tracks: [
            { clips: [{ id: "a1", sourceGuid: "gT", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, kind: "audio" as const }] },
        ] }
        const tlCtx = makeContext((portId) => (portId === "in-video-1" ? audioOut[0].output : null))
        const out = (await videoTimelineNode.execute(tlParams, tlCtx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        const clip = out.descriptor.tracks[0].clips[0]
        expect(clip.kind).toBe("audio")
        expect(clip.sourceRef.guid).toBe("gT")
        expect(clip.sourceRef.path.endsWith(".m4a")).toBe(true)  // resolved to the Audio node's extracted path
    })
})

describe("videoMonitor executor", () => {
    test("passes its video input through", async () => {
        const desc = makeSingleClipDescriptor({ path: "/v.mp4", guid: "g" }, FIXTURE_INFO)
        const params: VideoMonitorParams = { loop: false }
        const result = await videoMonitorNode.execute(
            params,
            makeContext(() => ({ type: "video", descriptor: desc })),
        )
        const out = result[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.duration).toBe(2)
    })

    test("outputs empty without an input", async () => {
        const result = await videoMonitorNode.execute({ loop: false }, makeContext())
        expect(result[0].output.type).toBe("empty")
    })
})

describe("videoExporter executor", () => {
    const exporterParams = () => ({ container: "mp4" as const, codec: "h264" as const, quality: "medium" as const, filePath: "" })

    test("passes its video input through (chainable)", async () => {
        const desc = makeSingleClipDescriptor({ path: "/v.mp4", guid: "g" }, FIXTURE_INFO)
        const result = await videoExporterNode.execute(
            exporterParams(),
            makeContext(() => ({ type: "video", descriptor: desc })),
        )
        const out = result[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.duration).toBe(2)
    })

    test("outputs empty without an input", async () => {
        const result = await videoExporterNode.execute(exporterParams(), makeContext())
        expect(result[0].output.type).toBe("empty")
    })

    test("is registered as an OUTPUT node with in/out video ports", () => {
        expect(videoExporterNode.type).toBe("videoExporter")
        expect(videoExporterNode.category).toBe("OUTPUT")
        expect(videoExporterNode.ports.inputs.map(p => p.type)).toEqual(["video"])
        expect(videoExporterNode.ports.outputs.map(p => p.type)).toEqual(["video"])
        const defaults = videoExporterNode.getDefaultParams?.()
        expect(defaults).toEqual({
            container: "mp4", codec: "h264", quality: "medium", filePath: "",
            // Output overrides + preset (#449 leg 1); "comp"/0/"" = no override.
            preset: "", resolution: "comp", customWidth: 1920, customHeight: 1080,
            fps: "comp", bitrateKbps: 0,
        })
    })
})

// Registry-backed half: these mount a real Exporter node. The pure-executor
// cases above do not.
describe("videoExporter node body (registry-backed)", () => {

    test("filePath row shows its value + clear icon is centerY-aligned (#410 round 5 item1)", async () => {
        const graph: Graph = {
            nodes: [{
                id: "ve1", type: "videoExporter", x: 80, y: 80, width: 260, height: 170, label: "Exporter",
                inputs: [{ id: "ve1-in-video", name: "Video", type: "video" as const }],
                outputs: [{ id: "ve1-out-video", name: "Video", type: "video" as const }],
                params: { container: "mp4", codec: "h264", quality: "medium", filePath: "/tmp/exports/my-clip.mp4" },
            }],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        selectNode("ve1")  // param controls render for the selected node
        await settle("getRect('text-control-body-filePath').width > 0", () => getRect("text-control-body-filePath").width > 0)
        // The path value binds + displays (not an empty field).
        expect(getText("text-control-display-filePath").length > 0).toBe(true)
        // The clear × button is vertically centered on the field row.
        const body = getRect("text-control-body-filePath")
        const clear = getRect("text-control-clear-filePath")
        expect(Math.abs((clear.y + clear.height / 2) - (body.y + body.height / 2)) < 3).toBe(true)
    })

    test("readonly path field paints VISIBLE, vertically-centered ink (readPixel pin, #418)", async () => {
        // The layout harness lied before: rects were fine while glyphs never
        // painted. This asserts actual INK (light glyph pixels on the dark
        // field), for a short (fits) and a long (overflows) path, and that the
        // ink is vertically centered (not hugging the bottom).
        const probe = async (path: string): Promise<{ ink: number; inkCY: number; bodyCY: number; dispLeft: number }> => {
            const graph: Graph = { nodes: [{
                id: "ve1", type: "videoExporter", x: 80, y: 80, width: 300, height: 170, label: "Exporter",
                inputs: [{ id: "ve1-in-video", name: "Video", type: "video" as const }],
                outputs: [{ id: "ve1-out-video", name: "Video", type: "video" as const }],
                params: { container: "mp4", codec: "h264", quality: "medium", filePath: path },
            }], connections: [] }
            mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
            selectNode("ve1")
            await settle("the filePath display", () => getRect("text-control-display-filePath").width > 0)
            magerie.forceRender()
            const disp = getElement("text-control-display-filePath").getScreenRect()
            const body = getElement("text-control-body-filePath").getScreenRect()
            // Scan just the display sub-rect (leftmost columns) so we measure the
            // PATH glyphs, not the clear-× at the row's right edge.
            let ink = 0, minY = 1e9, maxY = -1, firstInkX = 1e9
            for (let y = Math.round(body.y) - 3; y < Math.round(body.y + body.height) + 3; y++) {
                for (let x = Math.round(disp.x); x < Math.round(disp.x + disp.width) - 24; x++) {
                    const p = magerie.readPixel(x, y)
                    if (p && p.r + p.g + p.b > 380) { ink++; minY = Math.min(minY, y); maxY = Math.max(maxY, y); firstInkX = Math.min(firstInkX, x) }
                }
            }
            return { ink, inkCY: (minY + maxY) / 2, bodyCY: body.y + body.height / 2, dispLeft: firstInkX - disp.x }
        }
        for (const path of ["out.mp4", "/tmp/exports/some/deep/folder/my-long-clip-name.mp4"]) {
            const r = await probe(path)
            expect(r.ink).toBeGreaterThan(20)                      // glyphs actually painted (not invisible)
            expect(Math.abs(r.inkCY - r.bodyCY)).toBeLessThan(6)   // vertically centered (not hugging bottom)
            expect(r.dispLeft).toBeLessThan(12)                    // starts at the left padding (not scrolled off)
        }
    })

    test("clear-× glyph ink is vertically centered in its button (readPixel pin, #418 r8)", async () => {
        // The centerY-rect assertion passed while the "×" INK sat ~1px low on
        // CoreText (its math-axis centre vs the ascent+descent box centre). This
        // measures the actual glyph ink, so an optical lean can't hide behind a
        // centered rect. Threshold 1.5px (skew was 1.0 before the translateY fix).
        const graph: Graph = { nodes: [{
            id: "ve1", type: "videoExporter", x: 80, y: 80, width: 300, height: 170, label: "Exporter",
            inputs: [{ id: "ve1-in-video", name: "Video", type: "video" as const }],
            outputs: [{ id: "ve1-out-video", name: "Video", type: "video" as const }],
            params: { container: "mp4", codec: "h264", quality: "medium", filePath: "out.mp4" },
        }], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        selectNode("ve1")
        await settle("the filePath clear button", () => getRect("text-control-clear-filePath").width > 0)
        magerie.forceRender()
        const b = getElement("text-control-clear-filePath").getScreenRect()
        let minY = 1e9, maxY = -1, ink = 0
        for (let yy = Math.round(b.y) - 3; yy < Math.round(b.y + b.height) + 3; yy++) {
            for (let xx = Math.round(b.x); xx < Math.round(b.x + b.width); xx++) {
                const p = magerie.readPixel(xx, yy)
                if (p && p.r + p.g + p.b > 250) { ink++; minY = Math.min(minY, yy); maxY = Math.max(maxY, yy) }
            }
        }
        expect(ink).toBeGreaterThan(10)                                  // the × actually painted
        const skew = (minY + maxY) / 2 - (b.y + b.height / 2)            // ink centre vs button centre
        expect(Math.abs(skew)).toBeLessThan(1.5)                        // no visible vertical lean
    })

    test("readonly field: selection firing before layout cannot blank the value (#418 race)", async () => {
        // Repro of the live-app race behind "path text is missing": the
        // imperative setSelection effect ran while the field was still
        // unlaid-out (width 0). The scroll math poisoned _scrollOffset to
        // ~the full text width, and the state was STABLE - every later
        // frame saw "cursor exactly at the left edge, nothing to fix", so
        // the value rendered permanently blank (no drag/resize/reload
        // recovers). Native now skips pre-layout scroll updates and
        // ceilings the scroll at tail-flush; either alone unsticks this.
        const LONG = "/Users/artist/Documents/tmp/Ggg.mp4"
        function RaceHarness() {
            const [w, setW] = React.useState(0)
            React.useEffect(() => {
                const t = setTimeout(() => setW(200), 30)
                return () => clearTimeout(t)
            }, [])
            return (
                <View style={{ position: "absolute", left: 40, top: 40, width: w, height: 26, overflow: "hidden", backgroundColor: "#202024" }}>
                    <TextInput
                        testID="race-field"
                        value={LONG}
                        editable={false}
                        selection={{ start: LONG.length, end: LONG.length }}
                        style={{ flex: 1, fontSize: 15, color: "#e8e8e8", backgroundColor: "transparent", paddingHorizontal: 0, paddingVertical: 0 }}
                    />
                </View>
            )
        }
        mountTestHarness(<RaceHarness />)
        await settle("getElement('race-field').getScreenRect().width >= 190", () => getElement("race-field").getScreenRect().width >= 190)
        magerie.forceRender()
        const r = getElement("race-field").getScreenRect()
        let ink = 0
        for (let y = Math.round(r.y); y < Math.round(r.y + r.height); y++) {
            for (let x = Math.round(r.x); x < Math.round(r.x + r.width); x++) {
                const p = magerie.readPixel(x, y)
                if (p && p.r + p.g + p.b > 380) ink++
            }
        }
        expect(ink).toBeGreaterThan(20)  // tail visible, not a blanked field
    })
})

// Native engine e2e (fixture)

describe("native video engine (fixture e2e)", () => {
    test("capabilities(): playback == isAvailable; full engines expose proxy + export (#411)", () => {
        const caps = magerie.video.capabilities()
        expect(typeof caps.playback).toBe("boolean")
        expect(typeof caps.proxy).toBe("boolean")
        expect(typeof caps.export).toBe("boolean")
        // isAvailable() is documented as == capabilities().playback (both engines).
        expect(caps.playback).toBe(magerie.video.isAvailable())
        // Engine-agnostic (no platform sniffing): a full-capability engine (Apple)
        // has proxy + export too; a playback-only engine (Windows W2) does not.
        // Whenever proxy is available, so are playback + export - and proxy always
        // implies playback.
        if (caps.proxy) expect(caps.playback && caps.export).toBe(true)
    })

    test("playback session: create, seek, play, destroy", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const desc = makeSingleClipDescriptor({ path: fixturePath(), guid: "fixture" }, FIXTURE_INFO)
        const sessionId = magerie.video.createSession(JSON.stringify(desc))
        expect(sessionId.length > 0).toBe(true)
        try {
            const st = magerie.video.getStatus(sessionId)
            expect(st).not.toBe(null)
            if (!st) return
            expect(st.textureId.length > 0).toBe(true)
            expect(st.width).toBe(64)
            expect(st.height).toBe(36)
            expect(Math.abs(st.duration - 2) < 0.05).toBe(true)

            // Coalesced seek lands on the App tick pump.
            magerie.video.seek(sessionId, 1.0)
            await settle("!!s && Math.abs(s.time - 1.0) < 0.15", () => {
                const s = magerie.video.getStatus(sessionId)
                return !!s && Math.abs(s.time - 1.0) < 0.15
            })

            // Play advances the clock (or runs to the end and pauses).
            magerie.video.play(sessionId)
            await settle("!!s && (s.time > 1.2 || (!s.playing && s.time >= 1.9))", () => {
                const s = magerie.video.getStatus(sessionId)
                return !!s && (s.time > 1.2 || (!s.playing && s.time >= 1.9))
            })
            magerie.video.pause(sessionId)
        } finally {
            magerie.video.destroySession(sessionId)
        }
        expect(magerie.video.getStatus(sessionId)).toBe(null)
    })

    test("createSession rejects garbage descriptors", () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        expect(magerie.video.createSession("not json")).toBe("")
        expect(magerie.video.createSession("{}")).toBe("")
    })

    test("multi-track: top track wins where clips overlap (#410 Phase 3A)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!magerie.gpu) return skip(missing("gpu"))
        const fx = fixturePath()
        // Bottom track spans the whole 2s (shows source ~0.1, blue-dominant);
        // top track overlays the first 0.5s from source 1.5 (green-dominant).
        const bottomClip = { sourceRef: { path: fx, guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }
        const topClip = { sourceRef: { path: fx, guid: "fx" }, timelineStart: 0, duration: 0.5, sourceIn: 1.5, speed: 1 }
        const twoTrack = { width: 64, height: 36, fps: 8, duration: 2, tracks: [{ clips: [bottomClip] }, { clips: [topClip] }] }
        const bottomOnly = { width: 64, height: 36, fps: 8, duration: 2, tracks: [{ clips: [bottomClip] }] }

        // Readback channel order is a platform seam (#206): Mac's ReadTextureData
        // returns raw BGRA bytes (B at +0, R at +2), while Windows channel-swaps
        // to RGBA (R at +0, B at +2). Unifying it would break the kernel-parity
        // baselines, so the TEST adapts. Green is index +1 on both. Sample the
        // center to avoid the fixture's top-left white scrub marker.
        const blueOff = isWindowsPlatform() ? 2 : 0
        const redOff = isWindowsPlatform() ? 0 : 2
        const readCenterAtSeek = async (json: string, t: number): Promise<{ blue: number; green: number; red: number }> => {
            const sid = magerie.video.createSession(json)
            expect(sid.length > 0).toBe(true)
            try {
                magerie.video.seek(sid, t)
                let out: { blue: number; green: number; red: number } | null = null
                await settle(`a decoded frame at ${t} s`, () => {
                    const s = magerie.video.getStatus(sid)
                    if (!s || !s.textureId) return false
                    const rb = magerie.gpu?.readbackTexture(s.textureId)
                    if (!rb || rb.width !== 64) return false
                    const i = (18 * rb.width + 32) * 4
                    const px = { blue: rb.data[i + blueOff], green: rb.data[i + 1], red: rb.data[i + redOff] }
                    if (px.blue < 20 && px.green < 20 && px.red < 20) return false  // wait for a real frame
                    out = px
                    return true
                }, { budgetMs: 6000 })
                return out!
            } finally {
                magerie.video.destroySession(sid)
            }
        }

        // Control: bottom-only at t=0.1 is blue-dominant.
        const ctrl = await readCenterAtSeek(JSON.stringify(bottomOnly), 0.1)
        expect(ctrl.blue > 140).toBe(true)

        // Two-track at t=0.1: the TOP clip wins -> green-dominant, blue suppressed.
        const top = await readCenterAtSeek(JSON.stringify(twoTrack), 0.1)
        expect(top.green > 140).toBe(true)
        expect(top.blue < 110).toBe(true)

        // Two-track at t=1.0: the top clip has ended -> the bottom still renders
        // (not black).
        const afterTop = await readCenterAtSeek(JSON.stringify(twoTrack), 1.0)
        expect(afterTop.blue > 20 || afterTop.green > 20 || afterTop.red > 20).toBe(true)
    })

    test("audio-KIND clip on a kind-less track adds NO video layer (#415 A2 clip-kind bug, as pixels)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!magerie.gpu) return skip(missing("gpu"))
        const fx = fixturePath()
        const blueOff = isWindowsPlatform() ? 2 : 0
        // A BLUE video clip (sourceIn 0) on track 0 + an audio-KIND clip whose
        // source is the SAME video file at the GREEN source time (1.5) on track 1.
        // Pre-fix, native gated video-vs-audio on the (now absent) TRACK kind, so
        // the audio-kind clip took the video path and its green frame overlaid the
        // blue (the user's "two videos"). Fixed: per-clip kind -> the audio clip
        // adds no video layer -> the frame stays BLUE.
        const videoClip = { sourceRef: { path: fx, guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }
        const audioKindClip = { sourceRef: { path: fx, guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 1.5, speed: 1, kind: "audio" as const }
        const desc = { width: 64, height: 36, fps: 8, duration: 2, tracks: [{ clips: [videoClip] }, { clips: [audioKindClip] }] }
        const sid = magerie.video.createSession(JSON.stringify(desc))
        expect(sid.length > 0).toBe(true)
        try {
            magerie.video.seek(sid, 0.1)
            let px = { blue: 0, green: 0 }
            await settle("a decoded frame at 0.1 s", () => {
                const s = magerie.video.getStatus(sid)
                if (!s || !s.textureId) return false
                const rb = magerie.gpu?.readbackTexture(s.textureId)
                if (!rb || rb.width !== 64) return false
                const i = (18 * rb.width + 32) * 4
                const p = { blue: rb.data[i + blueOff], green: rb.data[i + 1] }
                if (p.blue < 20 && p.green < 20) return false
                px = p
                return true
            }, { budgetMs: 6000 })
            expect(px.blue > 140).toBe(true)   // only the video clip contributes
            expect(px.green < 110).toBe(true)  // the audio-kind clip added NO green video layer
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    // #419 V1 transforms / fit / fades: native pixel e2e
    // Sample a session frame at seek time t. Waits for a decoded frame (center
    // has luminance) then reads the requested points. Channel order is a
    // platform seam (#206): sum-of-rgb "lum" is channel-order-invariant.
    async function sampleFrame(json: string, t: number, points: Array<[number, number]>): Promise<Array<{ lum: number }>> {
        const sid = magerie.video.createSession(json)
        if (!sid) throw new Error("createSession refused the descriptor")
        try {
            magerie.video.seek(sid, t)
            let out: Array<{ lum: number }> | null = null
            await settle(`a decoded frame at ${t} s`, () => {
                const s = magerie.video.getStatus(sid)
                if (!s || !s.textureId) return false
                const rb = magerie.gpu?.readbackTexture(s.textureId)
                if (!rb || rb.width < 32) return false
                const ci = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
                if (rb.data[ci] + rb.data[ci + 1] + rb.data[ci + 2] < 6) return false  // wait for a real frame
                out = points.map(([x, y]) => { const i = (y * rb.width + x) * 4; return { lum: rb.data[i] + rb.data[i + 1] + rb.data[i + 2] } })
                return true
            }, { budgetMs: 6000 })
            return out!
        } finally {
            magerie.video.destroySession(sid)
        }
    }
    function v1Desc(clipExtra: Record<string, unknown>, w = 64, h = 36) {
        return JSON.stringify({
            width: w, height: h, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: fixturePath(), guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, ...clipExtra }] }],
        })
    }

    test("transform scale 0.5 occupies the center; corners go black (#419 V1)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const s = await sampleFrame(v1Desc({ transform: { scale: 0.5 } }), 0.5, [[32, 18], [2, 2], [61, 2]])
        expect(s[0].lum).toBeGreaterThan(30)   // center: content
        expect(s[1].lum).toBeLessThan(15)       // top-left corner: black (shrunk to center)
        expect(s[2].lum).toBeLessThan(15)       // top-right corner: black
    })

    test("transform opacity 0.5 dims the frame vs opacity 1 (#419 V1)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const full = await sampleFrame(v1Desc({}), 0.5, [[32, 18]])
        const half = await sampleFrame(v1Desc({ transform: { opacity: 0.5 } }), 0.5, [[32, 18]])
        // Opacity meaningfully dims the frame (the exact factor depends on the
        // premul readback + compositing background, so assert the direction).
        expect(half[0].lum).toBeLessThan(full[0].lum - 30)
    })

    test("fadeIn=1s ramps opacity: frame at t=0.1 is dimmer than at t=1.5 (#419 V1)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const early = await sampleFrame(v1Desc({ fadeInSec: 1 }), 0.1, [[32, 18]])
        const late = await sampleFrame(v1Desc({ fadeInSec: 1 }), 1.5, [[32, 18]])
        expect(late[0].lum).toBeGreaterThan(early[0].lum * 2)   // ramp: ~0.1 opacity vs full
    })

    test("fill vs fit differ at the top edge on a non-matching aspect (#419 V1)", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        // 64x36 source into a 64x64 (square) render: fit letterboxes (black top
        // bar), fill crops to fill (content at the top edge).
        const fit = await sampleFrame(v1Desc({ fit: "fit" }, 64, 64), 0.5, [[32, 4]])
        const fill = await sampleFrame(v1Desc({ fit: "fill" }, 64, 64), 0.5, [[32, 4]])
        expect(fit[0].lum).toBeLessThan(15)          // fit: top letterbox bar is black
        expect(fill[0].lum).toBeGreaterThan(fit[0].lum + 15)  // fill: content reaches the top edge
    })

    test("audioPeaks: normalized envelope for an audio file, empty for a no-audio source (#415 A3)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        // tiny-tone.m4a has a real tone -> non-zero peaks in [0,1].
        let peaks: number[] | null = null
        magerie.video.audioPeaks(fixtureVideoPath("tiny-tone.m4a"), 64, (p) => { peaks = p })
        await settle("peaks !== null", () => peaks !== null, { budgetMs: 6000 })
        const pk = peaks as unknown as number[]
        expect(pk.length).toBe(64)
        expect(pk.every(v => v >= 0 && v <= 1)).toBe(true)
        expect(pk.some(v => v > 0.01)).toBe(true)   // a tone has audible amplitude
        // tiny.mp4 has NO audio -> empty envelope.
        let none: number[] | null = null
        magerie.video.audioPeaks(fixturePath(), 64, (p) => { none = p })
        await settle("none !== null", () => none !== null, { budgetMs: 6000 })
        expect((none as unknown as number[]).length).toBe(0)
    })

    test("setSessionVolume is callable on a session (playback-only, no throw) (#415 A3)", () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const desc = { width: 64, height: 36, fps: 8, duration: 2, tracks: [{ clips: [{ sourceRef: { path: fixturePath(), guid: "g" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }] }
        const sid = magerie.video.createSession(JSON.stringify(desc))
        expect(sid.length > 0).toBe(true)
        magerie.video.setSessionVolume(sid, 0.5)
        magerie.video.setSessionVolume(sid, 0)         // mute
        magerie.video.setSessionVolume("bogus", 0.5)   // unknown session: no-op, no throw
        magerie.video.destroySession(sid)
    })

    test("audio-only session: creates, has ~2s duration, and plays (#415)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        // Tiny raster + one audio-kind clip (the videoProxy UI branch builds this).
        const tone = fixtureVideoPath("tiny-tone.m4a")
        const desc = {
            schemaVersion: 2, width: 2, height: 2, fps: 0, duration: 2,
            tracks: [{ kind: "audio", clips: [{ sourceRef: { path: tone, guid: "tone" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, kind: "audio", volume: 1 }] }],
        }
        const sid = magerie.video.createSession(JSON.stringify(desc))
        expect(sid.length > 0).toBe(true)
        try {
            const st = magerie.video.getStatus(sid)
            expect(st).not.toBe(null)
            if (!st) return
            expect(Math.abs(st.duration - 2) < 0.1).toBe(true)
            magerie.video.play(sid)
            await settle("!!s && (s.time > 0.5 || (!s.playing && s.time >= 1.9))", () => {
                const s = magerie.video.getStatus(sid)
                return !!s && (s.time > 0.5 || (!s.playing && s.time >= 1.9))
            }, { budgetMs: 6000 })
            magerie.video.pause(sid)
        } finally {
            magerie.video.destroySession(sid)
        }
    })

    test("mixed A/V composition (video audio + audio clip at volume 0.5) creates + plays (#415)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        // A video track (its embedded audio plays) + an audio track with a 0.5-
        // gain clip. Exercises the descriptor -> AVAudioMix wiring end to end;
        // the actual per-clip loudness is a human-ear check (noted in the ping).
        const av = fixtureVideoPath("tiny-audio.mp4")
        const tone = fixtureVideoPath("tiny-tone.m4a")
        const desc = {
            schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
            tracks: [
                { clips: [{ sourceRef: { path: av, guid: "av" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] },
                { kind: "audio", clips: [{ sourceRef: { path: tone, guid: "tone" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, kind: "audio", volume: 0.5 }] },
            ],
        }
        const sid = magerie.video.createSession(JSON.stringify(desc))
        expect(sid.length > 0).toBe(true)
        try {
            const st = magerie.video.getStatus(sid)
            expect(st).not.toBe(null)
            if (!st) return
            expect(st.width).toBe(64)
            expect(Math.abs(st.duration - 2) < 0.15).toBe(true)
            magerie.video.play(sid)
            await settle("!!s && (s.time > 0.5 || (!s.playing && s.time >= 1.9))", () => {
                const s = magerie.video.getStatus(sid)
                return !!s && (s.time > 0.5 || (!s.playing && s.time >= 1.9))
            }, { budgetMs: 6000 })
            magerie.video.pause(sid)
        } finally {
            magerie.video.destroySession(sid)
        }
    })
})

// Node bodies on the board

function makeVideoGraph(proxyParamsOverride?: Partial<VideoProxyParams>): Graph {
    return {
        nodes: [
            {
                id: "vp1",
                type: "videoProxy",
                x: 60,
                y: 80,
                width: 240,
                height: 135,
                label: "Video Proxy",
                inputs: [],
                outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                params: { ...proxyParams({ sourcePath: "/nonexistent/gone.mp4" }), ...proxyParamsOverride },
            },
            {
                id: "vm1",
                type: "videoMonitor",
                x: 400,
                y: 80,
                width: 320,
                height: 180,
                label: "Video Monitor",
                inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
                outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
                params: { loop: false },
            },
        ],
        connections: [],
    }
}

describe("video node bodies", () => {
    test("proxy shows missing-file state with a Relink button", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={makeVideoGraph()} />)
        await settle("!!getElement('video-missing-vp1')", () => !!getElement("video-missing-vp1"))
        expectElement("video-missing-vp1").toBeVisible()
        expectElement("video-relink-vp1").toBeVisible()
        expectElement("video-missing-vp1").toBeInsideOf("node-vp1")
    })

    test("monitor transport is hidden until the node is selected/hovered", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={makeVideoGraph()} />)
        expectElement("video-monitor-empty-vm1").toBeVisible()
        // Overlay transport fades out (opacity 0) when unselected + unhovered.
        expectElement("video-transport-vm1").not.toBeVisible()

        // Selecting the node reveals it (poll to ride out the opacity fade).
        expect(selectNode("vm1")).toBe(true)
        const isVisible = (id: string) => {
            try { expectElement(id).toBeVisible(); return true } catch { return false }
        }
        await settle("isVisible('video-transport-vm1')", () => isVisible("video-transport-vm1"))
        expectElement("video-transport-vm1").toBeInsideOf("node-vm1")
        expectElement("video-play-vm1").toBeVisible()
        expectElement("video-time-vm1").toBeVisible()
        const errors = auditLayout("node-graph").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    test("monitor volume: mute commits the muted param + setSessionVolume(0); pill audits clean (#415 A3)", async () => {
        const actions = actionLog<NodeGraphAction>()
        const volCalls: Array<{ sid: string; v: number }> = []
        stubNative(magerie.video, "setSessionVolume", ((sid: string, v: number) => { volCalls.push({ sid, v }) }) as typeof magerie.video.setSessionVolume)
        mountTestHarness(<NodeGraphWithProviders initialGraph={makeVideoGraph()} onAction={actions.push} />)
        expect(selectNode("vm1")).toBe(true)
        const isVisible = (id: string) => { try { expectElement(id).toBeVisible(); return true } catch { return false } }
        await settle("isVisible('video-monitor-mute-vm1')", () => isVisible("video-monitor-mute-vm1"))
        // Mute -> the muted param commits.
        actions.clear()
        volCalls.length = 0
        click("video-monitor-mute-vm1")
        flushAll()
        const mute = actions.ofType("paramChange").filter(a => a.paramKey === "muted").pop()
        expect(mute?.value).toBe(true)
        // Any setSessionVolume the effect issued used muted ? 0 : volume in
        // [0,1] (the empty-monitor fixture has no session, so this is a
        // tolerant guard; the native callable path is pinned separately).
        expect(volCalls.every(c => c.v >= 0 && c.v <= 1)).toBe(true)
        // The volume control sits inside the transport pill; layout is clean.
        expectElement("video-monitor-volume-vm1").toBeInsideOf("video-transport-vm1")
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("dropping an .mp4 creates a probed Video Proxy node (production drop path)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const dropped: GraphNode[] = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [], connections: [] }}
                onAction={a => { if (a.type === "addNodes") dropped.push(...a.nodes) }}
            />
        )
        const accepted = fileDrop("node-graph", [fixturePath()])
        expect(accepted).toBe(true)

        // The drop flow is async (probe on a worker + chunked commit); the
        // new node auto-selects on completion.
        const nodeId = { value: "" }
        await settle("the dropped node selected", () => {
            const sel = getNodeGraphDebugState().selectedNodeIds
            if (sel.length === 1) {
                nodeId.value = sel[0]
                return true
            }
            return false
        })
        // Wait out the layout flush after the commit before asserting.
        await settle("the new node laid out", () => {
            const rect = getRect(`node-${nodeId.value}`)
            return rect.width > 0 && rect.height > 0
        })
        expectElement(`node-${nodeId.value}`).toBeVisible()

        // Probed metadata landed in one commit: the chip shows real values.
        await settle("the metadata chip", () => getText(`video-meta-${nodeId.value}`).length > 0)
        const meta = getText(`video-meta-${nodeId.value}`)
        expect(meta.includes("0:02")).toBe(true)
        expect(meta.includes("64×36")).toBe(true)
        expect(meta.includes("8fps")).toBe(true)

        // The node is LIVE, not just drawn. Everything above renders from the
        // custom VideoProxyNode body, which is keyed on node.type in the
        // node-graph layer and does not consult the registry - so it would all
        // pass for a committed node with NO ports (nodeFactory warns and
        // returns empty arrays), a raw "videoProxy" label instead of the display
        // name, and no executor. Assert what the registry supplies:
        // the ports. (The label no longer shows
        // it: a drop names its node for the file, file-drop-names.test.tsx.)
        const node = dropped.find(n => n.id === nodeId.value)
        expect(node?.type).toBe("videoProxy")
        expect(node?.label).toBe("tiny")
        expect(node?.outputs.length).toBe(1)
        expect(node?.outputs[0].type).toBe("video")
        expect(node?.outputs[0].id).toBe(`${nodeId.value}-out-video`)
    })

    test("dropping an .m4a creates a probed Audio node (#415 rev)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        // A REAL document, because audio is always embedded
        // and a failed embed now fails the drop. This harness used to run
        // without one and relied on the reference fallback, so it asserted a
        // node that held a filesystem path in assetRef - a node the executor
        // could never resolve. Green, and describing something broken.
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-audio-drop-test")
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, `audio-drop-${Date.now()}.mage`), "audio-drop")
        if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
        const dropped: GraphNode[] = []
        mountTestHarness(
            <DocumentProvider handle={created.value}>
                <NodeGraphWithProviders
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={a => { if (a.type === "addNodes") dropped.push(...a.nodes) }}
                />
            </DocumentProvider>
        )
        expect(fileDrop("node-graph", [fixtureVideoPath("tiny-tone.m4a")])).toBe(true)
        // The drop auto-selects the new node on completion (async: probe + commit).
        const nodeId = { value: "" }
        await settle("the dropped .m4a's node selected", () => {
            const sel = getNodeGraphDebugState().selectedNodeIds
            if (sel.length === 1) { nodeId.value = sel[0]; return true }
            return false
        })
        // It's the dedicated Audio node body (not a Video Proxy) with a probed
        // duration, and the bytes are IN the document.
        await settle("the Audio node's duration", () => getRect(`audio-source-duration-${nodeId.value}`).width > 0)
        expect(getText(`audio-source-duration-${nodeId.value}`)).toBe("0:02")
        expectElement(`audio-source-name-${nodeId.value}`).toBeVisible()

        // Same liveness gate as the .mp4 case: the body above draws from
        // node.type, the ports come from the registry. The label is the file's.
        const node = dropped.find(n => n.id === nodeId.value)
        expect(node?.type).toBe("audioSource")
        expect(node?.label).toBe("tiny-tone")
        const ref = (node?.params as { assetRef?: string } | undefined)?.assetRef ?? ""
        expect(ref.startsWith("assets/")).toBe(true)
        expect(node?.outputs.length).toBe(1)
        expect(node?.outputs[0].type).toBe("video")
        expect(node?.outputs[0].id).toBe(`${nodeId.value}-out-video`)
    })

    test("proxy loads a poster for a readable file", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={makeVideoGraph({ sourcePath: fixturePath() })} />
        )
        // Wait for the element AND a flushed layout pass (rect starts 0x0 on
        // the frame the async poster lands).
        await settle("the poster laid out", () => {
            const rect = getRect("video-poster-vp1")
            return rect.width > 0 && rect.height > 0
        })
        expectElement("video-poster-vp1").toHaveNonZeroSize()
        const meta = getText("video-meta-vp1")
        expect(meta.includes("0:02")).toBe(true)
        expect(meta.includes("64×36")).toBe(true)
    })
})

// Proxy workflow (Phase 2)

describe("proxy workflow", () => {
    test("createProxy transcodes a cached, findable, probeable proxy", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        // Redirect the cache so we never touch the real user Caches dir.
        magerie.video.setProxyCacheDir(magerie.fs.join(magerie.fs.tempDir, "magerie-proxy-test"))
        const fx = fixturePath()

        let done = false
        let resultPath = ""
        const progresses: number[] = []
        magerie.video.createProxy(fx, 540, (f) => { progresses.push(f) }, (p) => { resultPath = p; done = true })

        await settle("createProxy to finish", () => done, { budgetMs: 15000 })
        expect(resultPath.length > 0).toBe(true)
        expect(magerie.fs.exists(resultPath)).toBe(true)
        // Finding it again by key: video-proxy-cache.test.tsx (#1086).
        expect(progresses.some((f) => f > 0 && f <= 1)).toBe(true)

        // The proxy is a real, probeable clip: same duration + dims (source is
        // already <= 540 tall, so its size is preserved).
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(resultPath, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - 2) < 0.15).toBe(true)
        expect(info.width).toBe(64)
        expect(info.height).toBe(36)
    })

    // #1085: a clip at or above the size Windows decodes on the GPU (640x360),
    // WITH a sound track, failed partway or never finished. The 64x36 clip
    // above is below that size, so it never took that path.
    test("a clip big enough for GPU decode, with sound, gets a proxy (#1085)", { timeout: 40000 }, async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        magerie.video.setProxyCacheDir(magerie.fs.join(magerie.fs.tempDir, `magerie-proxy-1085-${Date.now()}`))
        const fx = repoPath("js/tests/fixtures/video/dxva-audio-640x368.mp4")
        let resultPath: string | undefined
        let progress = 0
        const job = magerie.video.createProxy(fx, 540, (f) => { progress = f }, (p) => { resultPath = p })
        try {
            await settle("the proxy to finish", () => resultPath !== undefined, { budgetMs: 30000 })
        } finally {
            if (resultPath === undefined) magerie.video.cancelProxy(job)
        }
        expect(resultPath, `a proxy is written (last progress ${progress.toFixed(2)})`).not.toBe("")
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(resultPath!, (i) => { info = i })
        await settle("the proxy's probe", () => info !== undefined)
        expect(info).not.toBe(null)
        if (!info) return
        // The whole clip, picture and sound: not cut short where the read stopped.
        expect(Math.abs(info.duration - 10) < 0.2, `duration ${info.duration}`).toBe(true)
        expect(info.hasAudio, "the proxy keeps the sound").toBe(true)
        expect([info.width, info.height]).toEqual([640, 368])
    })

    test("Optimize badge (zap icon) reports optimized-on in the pill row (not the body) when a proxy is set", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={makeVideoGraph({ sourcePath: fixturePath(), proxyRef: "assets/p1", proxyEnabled: true })} />
        )
        // The badge is an icon now; its state rides the off-screen mirror.
        await settle("the optimized-on state", () => getText("video-proxy-state-vp1") === "optimized-on")
        expectElement("video-proxy-chip-vp1").toHaveNonZeroSize()
        // The badge lives in the title pill row now, not inside the node body.
        expectElement("video-proxy-chip-vp1").not.toBeInsideOf("node-vp1")
    })

    test("Optimize badge (zap icon) reports idle when no proxy exists", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={makeVideoGraph({ sourcePath: fixturePath() })} />
        )
        await settle("getText('video-proxy-state-vp1') === 'idle'", () => getText("video-proxy-state-vp1") === "idle")
        expectElement("video-proxy-chip-vp1").toHaveNonZeroSize()
    })

    test("Optimize badge click toggles the settings panel (resolution picker + Optimize action)", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={makeVideoGraph({ sourcePath: fixturePath() })} />
        )
        await settle("getText('video-proxy-state-vp1') === 'idle'", () => getText("video-proxy-state-vp1") === "idle")
        expect(elementExists("video-optimize-panel-vp1")).toBe(false)

        click("video-optimize-badge-vp1")
        flushAll()
        // Note: pill-row chrome renders below the node body's rect, so
        // toBeVisible()'s ancestor-clip walk false-positives here (same reason
        // the badge tests above assert size, not visibility). Interactivity is
        // proven by the click-driven tests below.
        expectElement("video-optimize-panel-vp1").toHaveNonZeroSize()
        // All four resolution segments render; the default (540) is selected.
        for (const h of [240, 360, 540, 720]) {
            expectElement(`video-optimize-res-${h}-vp1`).toHaveNonZeroSize()
        }
        expect(getText("video-optimize-selected-vp1")).toBe("540")
        // No proxy yet: the panel offers the Optimize action, not the toggle.
        expectElement("video-optimize-run-vp1").toHaveNonZeroSize()
        expect(elementExists("video-optimize-toggle-vp1")).toBe(false)
        expect(auditLayout("video-optimize-panel-vp1").filter(i => i.severity === "error")).toHaveLength(0)

        click("video-optimize-badge-vp1")
        flushAll()
        expect(elementExists("video-optimize-panel-vp1")).toBe(false)
    })

    test("panel resolution pick updates proxyHeight and clears the existing proxy", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={makeVideoGraph({ sourcePath: fixturePath(), proxyRef: "assets/p1", proxyEnabled: true })} />
        )
        await settle("getText('video-proxy-state-vp1') === 'optimized-on'", () => getText("video-proxy-state-vp1") === "optimized-on")

        click("video-optimize-badge-vp1")
        flushAll()
        // Proxy exists: the panel offers the playback toggle, not the action.
        expectElement("video-optimize-toggle-vp1").toHaveNonZeroSize()
        expect(elementExists("video-optimize-run-vp1")).toBe(false)

        click("video-optimize-res-720-vp1")
        flushAll()
        // The height committed and the stale 540p proxy was discarded, so the
        // badge reverts to idle and the panel back to the Optimize action.
        expect(getText("video-optimize-selected-vp1")).toBe("720")
        expect(getText("video-proxy-state-vp1")).toBe("idle")
        expectElement("video-optimize-run-vp1").toHaveNonZeroSize()
        expect(elementExists("video-optimize-toggle-vp1")).toBe(false)
    })

    test("panel toggle flips optimized playback without discarding the proxy", async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={makeVideoGraph({ sourcePath: fixturePath(), proxyRef: "assets/p1", proxyEnabled: true })} />
        )
        await settle("getText('video-proxy-state-vp1') === 'optimized-on'", () => getText("video-proxy-state-vp1") === "optimized-on")

        click("video-optimize-badge-vp1")
        flushAll()
        click("video-optimize-toggle-vp1")
        flushAll()
        expect(getText("video-proxy-state-vp1")).toBe("optimized-off")
        click("video-optimize-toggle-vp1")
        flushAll()
        expect(getText("video-proxy-state-vp1")).toBe("optimized-on")
    })

    test("panel resolution pick commits as ONE batched entry (proxyHeight + the proxy cleared), not separate paramChanges", () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        // Bare mount with spy callbacks: assert the pick routes through the
        // batched onParamsChange (one history entry) so a single Cmd+Z restores
        // the old proxy at its OLD height. Two separate onParamChange calls (the
        // pre-fix shape) would let one undo resurrect the proxy under the new
        // height - a mislabeled proxy.
        const singleWrites: Array<{ paramKey: string; value: unknown }> = []
        const batchedWrites: Array<Array<{ paramKey: string; value: unknown }>> = []
        const node: GraphNode = {
            id: "vpX",
            type: "videoProxy",
            x: 40,
            y: 40,
            width: 240,
            height: 135,
            label: "Video Proxy",
            inputs: [],
            outputs: [{ id: "vpX-out-video", name: "Video", type: "video" }],
            params: { ...proxyParams({ sourcePath: fixturePath(), proxyRef: "assets/p1", proxyEnabled: true, proxyHeight: 540 }) },
        }
        mountWithProviders(
            <VideoProxyNode
                node={node}
                getScale={() => 1}
                isSelected={false}
                chrome={{ onSelect: () => {}, onMove: () => {} }}
                onParamChange={(_id, paramKey, value) => singleWrites.push({ paramKey, value })}
                onParamsChange={(_id, entries) => batchedWrites.push(entries)}
            />
        )
        flushAll()
        click("video-optimize-badge-vpX")
        flushAll()
        click("video-optimize-res-720-vpX")
        flushAll()
        // Exactly one batched commit, carrying BOTH writes together.
        expect(batchedWrites).toHaveLength(1)
        expect(batchedWrites[0]).toEqual([
            { paramKey: "proxyHeight", value: 720 },
            { paramKey: "proxyKey", value: "" },
            { paramKey: "proxyRef", value: "" },
        ])
        // And NOT as two separate single-key paramChanges.
        expect(singleWrites.filter(e => e.paramKey === "proxyHeight" || e.paramKey === "proxyKey" || e.paramKey === "proxyRef")).toHaveLength(0)
    })

    test("fit-transform: a proxy smaller than the descriptor raster fills the frame (#410 quadrant bug)", async () => {
        // Playback-only (createSession + readback; no proxy creation), and its
        // channelAt uses max(r,g,b) so it's channel-order-invariant - so it runs
        // on Windows W2 as a parity proof (#411), not just Mac.
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        if (!magerie.gpu) return skip(missing("gpu"))
        // Descriptor raster is 128x72 (2x the fixture) while the actual clip
        // frames are 64x36 - exactly the proxy situation. The auto-built
        // composition left the frame in the top-left quadrant (other 3 black);
        // the manual aspect-fit instructions must fill the whole 128x72 frame.
        const desc: VideoCompositionDesc = {
            width: 128,
            height: 72,
            fps: 8,
            duration: 2,
            tracks: [{
                clips: [{
                    sourceRef: { path: fixturePath(), guid: "fixture" },
                    timelineStart: 0,
                    duration: 2,
                    sourceIn: 0,
                    speed: 1,
                }],
            }],
        }
        const sessionId = magerie.video.createSession(JSON.stringify(desc))
        expect(sessionId.length > 0).toBe(true)
        try {
            magerie.video.seek(sessionId, 1.0)
            const channelAt = (rb: { width: number; data: Uint8Array }, x: number, y: number) => {
                const i = (y * rb.width + x) * 4
                return Math.max(rb.data[i], rb.data[i + 1], rb.data[i + 2])
            }
            // Poll until a decoded frame has been pumped into the session texture
            // (top-left quadrant carries pixels in BOTH the buggy and fixed
            // builds, so it's the "a frame is present" signal).
            let rb: { width: number; height: number; data: Uint8Array } | undefined
            await settle("channelAt(r, 32, 18) > 20", () => {
                const s = magerie.video.getStatus(sessionId)
                if (!s || !s.textureId) return false
                const r = magerie.gpu?.readbackTexture(s.textureId)
                if (!r || r.width !== 128 || r.height !== 72) return false
                rb = r
                return channelAt(r, 32, 18) > 20
            }, { budgetMs: 6000 })
            if (!rb) return
            // The center of the bottom-right quadrant was pure black before the
            // fix (frame stranded unscaled in the top-left); the aspect-fit
            // instructions must fill the whole 128x72 frame.
            expect(channelAt(rb, 96, 54) > 20).toBe(true)
        } finally {
            magerie.video.destroySession(sessionId)
        }
    })
})

// #896: a proxy made for a source the node has moved off ends its progress. Before: clear() on the still-active "Making proxy" entry
// did nothing (the registry clears only an ended entry), so the entry stayed
// active for good.
describe("a proxy discarded mid-make ends its progress (#896)", () => {
    test("the source changes while the proxy is made: nothing is committed and nothing is left active", () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-896-proxy")
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, `proxy-${Date.now()}.mage`), "proxy")
        if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
        const floor = Math.max(0, ...magerie.progress.getSnapshot().map(e => e.id))
        const started = () => magerie.progress.getSnapshot().filter(e => e.id > floor).map(e => `${e.label}:${e.status}`)
        const v = magerie.video as unknown as Record<string, unknown>
        const realCreateProxy = v.createProxy
        let finish: ((path: string, key: string) => void) | null = null
        v.createProxy = (_path: string, _height: number, _onProgress: unknown, onDone: (path: string, key: string) => void) => { finish = onDone; return 7 }
        const commits: string[] = []
        let setSource: (path: string) => void = () => {}
        function Host() {
            const [sourcePath, set] = React.useState(fixturePath())
            setSource = set
            const node: GraphNode = {
                id: "vp896", type: "videoProxy", x: 40, y: 40, width: 240, height: 135, label: "Video Proxy",
                inputs: [],
                outputs: [{ id: "vp896-out-video", name: "Video", type: "video" }],
                params: { ...proxyParams({ sourcePath }) },
            }
            return <VideoProxyNode node={node} getScale={() => 1} isSelected={false} chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={(_id, key) => { commits.push(key) }} />
        }
        try {
            mountWithProviders(<DocumentProvider handle={created.value}><Host /></DocumentProvider>)
            flushAll()
            click("video-optimize-badge-vp896")
            flushAll()
            click("video-optimize-run-vp896")
            flushAll()
            // Liveness: the make started, and its entry is running.
            expect(finish !== null).toBe(true)
            expect(started()).toEqual(["Making proxy:active"])

            setSource(fixtureVideoPath("tiny-frag.mp4"))
            flushAll()
            const made = magerie.fs.join(dir, `made-${Date.now()}.mp4`)
            expect(magerie.fs.writeFile(made, "a proxy").ok).toBe(true)
            finish!(made, "1000-1-0123456789abcdef0123456789abcdef")
            flushAll()

            // The old source's proxy is not the node's (#1086: it stays in the
            // cache, trimmed like any other), and its entry ends.
            expect(commits, "no proxy committed").toEqual([])
            expect(started()).toEqual([])
        } finally {
            v.createProxy = realCreateProxy
            mountTestHarness(<View />)
            created.value.close()
        }
    })
})

// Composition export (Phase 4, #410)

describe("composition export (fixture e2e)", () => {
    // The 2-track fixture composition from the multi-track test: a bottom clip
    // spanning 2s and a top clip over the first 0.5s.
    function twoTrackDesc() {
        const fx = fixturePath()
        const bottomClip = { sourceRef: { path: fx, guid: "fx" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }
        const topClip = { sourceRef: { path: fx, guid: "fx" }, timelineStart: 0, duration: 0.5, sourceIn: 1.5, speed: 1 }
        return { width: 64, height: 36, fps: 8, duration: 2, tracks: [{ clips: [bottomClip] }, { clips: [topClip] }] }
    }
    function outPath(name: string): string {
        return magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "magerie-export-test"), name)
    }
    async function runExport(descJson: string, settings: object, out: string): Promise<{ result: string; progresses: number[] }> {
        magerie.fs.delete(out)  // clean any prior run
        let done = false
        let result = ""
        const progresses: number[] = []
        magerie.video.exportComposition(descJson, JSON.stringify(settings), out,
            (f) => progresses.push(f), (p) => { result = p; done = true })
        await settle("exportComposition to finish", () => done, { budgetMs: 15000 })
        return { result, progresses }
    }

    test("exports a 2-track composition to a probeable file", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const out = outPath("out.mp4")
        const { result, progresses } = await runExport(
            JSON.stringify(twoTrackDesc()), { container: "mp4", codec: "h264", quality: "medium" }, out)
        expect(result).toBe(out)
        expect(magerie.fs.exists(out)).toBe(true)
        expect(progresses.some(f => f > 0 && f <= 1)).toBe(true)

        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - 2) < 0.15).toBe(true)
        expect(info.width).toBe(64)
        expect(info.height).toBe(36)
        expect(info.codec).toBe("avc1")
    })

    test("exports a composition with audio to a file that probes hasAudio (#414/#415)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const av = fixtureVideoPath("tiny-audio.mp4")
        const desc = {
            schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: av, guid: "av" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        }
        const out = outPath("out-audio.mp4")
        const { result } = await runExport(
            JSON.stringify(desc), { container: "mp4", codec: "h264", quality: "medium" }, out)
        expect(result).toBe(out)
        expect(magerie.fs.exists(out)).toBe(true)
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info).not.toBe(null)
        if (!info) return
        expect(info.hasAudio).toBe(true)   // the AVAudioMix output carried audio through
    })

    test("a FADED audio clip builds its ramp mix + exports audible (#419 V1)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        // fadeInSec/fadeOutSec on an audio clip drive AVAudioMix volume ramps.
        // RMS-per-window is not readable on Mac here, so this pins that the ramp
        // mix BUILDS without crashing and the audio survives to the export
        // (probe hasAudio); the descriptor-carries-fields is pinned by the
        // executor test.
        // A VIDEO-with-audio clip (so the export produces a video file); the
        // fades ramp BOTH its opacity and its embedded-audio gain.
        const av = fixtureVideoPath("tiny-audio.mp4")
        const desc = {
            schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path: av, guid: "av" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, volume: 0.9, fadeInSec: 0.5, fadeOutSec: 0.5 }] }],
        }
        const out = outPath("out-faded-audio.mp4")
        const { result } = await runExport(JSON.stringify(desc), { container: "mp4", codec: "h264", quality: "medium" }, out)
        expect(result).toBe(out)
        expect(magerie.fs.exists(out)).toBe(true)
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info?.hasAudio).toBe(true)   // the ramped mix built + carried audio through
    })

    test("audio-kind (mp3) clip through the executor exports audible - not skipped (#415 A2 clip-kind regression)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        // Build the descriptor THROUGH the real videoTimeline executor: a kind-less
        // track with a VIDEO clip (tiny.mp4) + a kind-less track with an AUDIO-kind
        // clip (tiny-tone.m4a via an Audio node). Pre-fix, native gated on the
        // absent TRACK kind, so the audio-kind clip took the video path -> its
        // source has no video track -> vts.count==0 -> continue -> the audio was
        // SKIPPED (silent). The executor-only test passed on the broken binary
        // because it never reached native; this drives the whole chain.
        const bytes = magerie.fs.readFileBuffer(fixtureVideoPath("tiny-tone.m4a"))
        expect(bytes.ok).toBe(true)
        if (!bytes.ok) return
        const audioCtx: ExecutionContext = { ...makeContext(), readAsset: (ref) => (ref === "assets/tone" ? bytes.value : null) }
        const audioOut = await audioSourceNode.execute({ assetRef: "assets/tone", sourceGuid: "gT", duration: 1, codec: "aac" }, audioCtx)
        const videoIn: NodeOutput = { type: "video", descriptor: { width: 64, height: 36, fps: 8, duration: 1, tracks: [{ clips: [{ sourceRef: { path: fixturePath(), guid: "gV" }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] }] } }
        const tlParams: VideoTimelineParams = {
            width: 64, height: 36, fps: 8,
            tracks: [
                { clips: [{ id: "v1", sourceGuid: "gV", timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] },
                { clips: [{ id: "a1", sourceGuid: "gT", timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, kind: "audio" }] },
            ],
        }
        const tlCtx = makeContext((portId) => portId === "in-video-1" ? videoIn : portId === "in-video-2" ? audioOut[0].output : null)
        const built = (await videoTimelineNode.execute(tlParams, tlCtx))[0].output
        if (built.type !== "video") throw new Error("expected video")

        const out = outPath("out-mp3-clip.mp4")
        const { result } = await runExport(JSON.stringify(built.descriptor), { container: "mp4", codec: "h264", quality: "medium" }, out)
        expect(result).toBe(out)
        expect(magerie.fs.exists(out)).toBe(true)
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info?.hasAudio).toBe(true)   // the mp3 audio-kind clip was NOT skipped by the native clip-kind gate
    })

    test("reads ORIGINAL media, ignoring poisoned proxy paths", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        // Poison every clip's proxyPath: export uses originals, so it succeeds;
        // if it used proxies it would fail on the missing files.
        const desc = twoTrackDesc()
        for (const t of desc.tracks) {
            for (const c of t.clips) (c.sourceRef as { proxyPath?: string }).proxyPath = "/nonexistent/bogus.mp4"
        }
        const out = outPath("poisoned.mp4")
        const { result } = await runExport(JSON.stringify(desc), { container: "mp4", codec: "h264", quality: "low" }, out)
        expect(result).toBe(out)
        expect(magerie.fs.exists(out)).toBe(true)
    })

    // #611: the chosen output path can contain SPACES - the Save dialog hands
    // back whatever the user typed, and "my video.mp4" is the obvious name.
    // Nothing shells out, but the path crosses into NSURL/AVAssetWriter (Mac)
    // and the MF sink-writer (Windows), where a file URL built by string
    // concatenation instead of fileURLWithPath: is nil for a spaced path and
    // fine for every path the other tests use. Spaced FOLDER and spaced
    // FILENAME, exported for real and probed back.
    test("exports to a path whose folder AND filename contain spaces (#611)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const out = magerie.fs.join(magerie.fs.join(magerie.fs.tempDir, "magerie export test"), "my video.mp4")
        const { result } = await runExport(
            JSON.stringify(twoTrackDesc()), { container: "mp4", codec: "h264", quality: "medium" }, out)
        expect(result).toBe(out)
        expect(magerie.fs.exists(out)).toBe(true)

        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info).not.toBe(null)
        if (!info) return
        expect(info.width).toBe(64)
        expect(info.height).toBe(36)
        expect(Math.abs(info.duration - 2) < 0.15).toBe(true)
    })

    test("cancel immediately -> onDone('') and no file left behind", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        const out = outPath("cancelled.mp4")
        magerie.fs.delete(out)
        let done = false
        let result = "unset"
        const jobId = magerie.video.exportComposition(
            JSON.stringify(twoTrackDesc()), JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out,
            () => {}, (p) => { result = p; done = true })
        magerie.video.cancelExport(jobId)  // before the encode loop can finish
        await settle("the cancelled export's callback", () => done, { budgetMs: 15000 })
        expect(result).toBe("")
        expect(magerie.fs.exists(out)).toBe(false)
    })

    test("HEVC smoke: hevc produces an hvc-family codec (gated on encoder support)", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        // Windows has no MOV writer and refuses a MOV export (#887): HEVC in MP4 there.
        const container = isWindowsPlatform() ? "mp4" : "mov"
        const out = outPath(`out-hevc.${container}`)
        const { result } = await runExport(
            JSON.stringify(twoTrackDesc()), { container, codec: "hevc", quality: "medium" }, out)
        // No HEVC encoder on this machine: the writer refuses the input.
        if (result === "") return skip(missing("hevc-encoder"))
        expect(magerie.fs.exists(out)).toBe(true)
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        if (!info) throw new Error("the probe could not read the HEVC export")
        expect(info.codec.startsWith("hvc")).toBe(true)
    })
})

// Frame-by-frame export (Phase V2, #419)
describe("native frame export (#419 V2)", () => {
    function solid(w: number, h: number, r: number, g: number, b: number): Uint8Array {
        const a = new Uint8Array(w * h * 4)
        for (let i = 0; i < w * h; i++) { a[i * 4] = r; a[i * 4 + 1] = g; a[i * 4 + 2] = b; a[i * 4 + 3] = 255 }
        return a
    }
    function centerRGB(rb: { width: number; height: number; data: Uint8Array }): [number, number, number] {
        const i = ((Math.floor(rb.height / 2) * rb.width) + Math.floor(rb.width / 2)) * 4
        return [rb.data[i], rb.data[i + 1], rb.data[i + 2]]
    }

    test("bake 8 frames of two solid colors -> probe duration/fps + early/late thumbnails differ", async () => {
        if (!magerie.video.isAvailable() || typeof magerie.gpu?.createTextureFromRGBA !== "function") return skip(missing("video", "gpu"))
        const W = 64, H = 48, FPS = 8, N = 8
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-frameexport-test")
        magerie.fs.mkdir(dir, true)
        const out = magerie.fs.join(dir, "bake.mp4")
        magerie.fs.delete(out)

        const exportId = magerie.video.createFrameExport(out, W, H, FPS)
        expect(exportId.length > 0).toBe(true)

        // First half red, second half blue -> a real frame sequence to pin.
        const redTex = magerie.gpu.createTextureFromRGBA(solid(W, H, 230, 20, 20), W, H)
        const blueTex = magerie.gpu.createTextureFromRGBA(solid(W, H, 20, 20, 230), W, H)
        for (let i = 0; i < N; i++) {
            expect(magerie.video.appendFrameExport(exportId, i < N / 2 ? redTex : blueTex)).toBe(true)
        }
        magerie.gpu.releaseTexture(redTex)
        magerie.gpu.releaseTexture(blueTex)

        let donePath: string | undefined
        magerie.video.finishFrameExport(exportId, (p) => { donePath = p })
        await settle("donePath !== undefined", () => donePath !== undefined, { budgetMs: 8000 })
        expect((donePath ?? "").length > 0).toBe(true)
        expect(magerie.fs.exists(out)).toBe(true)

        // Probe: ~1.0s at ~8fps, exact raster.
        let info: Parameters<Parameters<typeof magerie.video.probe>[1]>[0] | undefined
        magerie.video.probe(out, (i) => { info = i })
        await settle("info !== undefined", () => info !== undefined)
        expect(info).not.toBe(null)
        if (!info) return
        expect(Math.abs(info.duration - N / FPS) < 0.3).toBe(true)
        expect(Math.abs(info.fps - FPS) < 1.5).toBe(true)
        expect(info.width).toBe(W)
        expect(info.height).toBe(H)

        // Early frame is red-dominant, late frame blue-dominant (real sequencing).
        const thumbAt = (t: number) => new Promise<{ textureId: string; width: number; height: number } | null>(
            (res) => magerie.video.thumbnail(out, t, 32, res))
        const early = await thumbAt(0.05)
        const late = await thumbAt(0.95)
        expect(early).not.toBe(null)
        expect(late).not.toBe(null)
        if (!early || !late) return
        const ea = magerie.gpu.readbackTexture(early.textureId)!
        const la = magerie.gpu.readbackTexture(late.textureId)!
        const [er, , eb] = centerRGB(ea)
        const [lr, , lb] = centerRGB(la)
        expect(er > eb + 40).toBe(true)   // early: red-dominant
        expect(lb > lr + 40).toBe(true)   // late: blue-dominant
        magerie.gpu.releaseTexture(early.textureId)
        magerie.gpu.releaseTexture(late.textureId)
        magerie.fs.delete(out)
    })

    test("createFrameExport rejects bad args; append/finish tolerate an unknown id", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        expect(magerie.video.createFrameExport("", 64, 48, 30)).toBe("")
        expect(magerie.video.createFrameExport("/tmp/x.mp4", 0, 48, 30)).toBe("")
        expect(magerie.video.appendFrameExport("fx-nope", "tex-nope")).toBe(false)
        let done = false
        magerie.video.finishFrameExport("fx-nope", (p) => { expect(p).toBe(""); done = true })
        await settle("the finishFrameExport callback", () => done)
        magerie.video.cancelFrameExport("fx-nope")   // no throw
    })
})

// Wired-but-unrendered empty state (imageArray P3 field report): a monitor
// fed by a bake-style source (Flipbook / Frames to Video before Render)
// showed "Connect a video" even though the wire was fine, reading as broken.
// Wired, it says it has no video yet; only a source that names itself
// pending gets a Render offer (#1060, flipbook-into-filter.test).
describe("monitor empty state distinguishes wired vs unwired", () => {
    test("unwired says Connect; wired-but-empty says No video yet", async () => {
        const unwired = makeVideoGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={unwired} />)
        expect(getText("video-monitor-empty-vm1")).toBe("Connect a video")

        const wired = makeVideoGraph()
        wired.connections = [{ id: "c1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" }]
        mountTestHarness(<NodeGraphWithProviders initialGraph={wired} />)
        expect(getText("video-monitor-empty-vm1")).toBe("No video yet.")
    })
})
