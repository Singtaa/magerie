// Video export control (#449 leg 1)
//
// Resolution/fps overrides are a pure descriptor rewrite (tiers = short side,
// aspect-preserving; custom = free raster), bitrate rides the settings JSON,
// and delivery presets fill sibling params via the select's alsoSet in ONE
// undoable commit (the #445 multi-key path).

import React from "react"
import { skip, describe, test, expect, mountTestHarness, click, getElement, getRect, elementExists, getText, settle, wallSleep, stubNative, missing, expectDialog } from "./framework"
import { writeTestVideo, solidFrame, videoExportSource } from "./test-helpers"
import { View, Text, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"
import { computeExportRaster, computeExportFps, applyExportOverrides } from "../src/video"
import type { VideoExporterParams } from "../src/video"
import { useVideoExport, confirmExportPath } from "../src/app"
import { videoExporterNode, videoExporterPresetFills, videoExporterContainerOptions, videoExporterCodecOptions } from "../src/nodes"
import { isWindowsPlatform } from "../src/utils"
import type { Graph } from "../src/node-graph/types"


describe("Export overrides (#449): raster + fps math", () => {
    test("tier means SHORT side and preserves aspect", () => {
        expect(computeExportRaster(1920, 1080, { resolution: "720" })).toEqual({ width: 1280, height: 720 })
        expect(computeExportRaster(1080, 1920, { resolution: "720" })).toEqual({ width: 720, height: 1280 })
        expect(computeExportRaster(1920, 1080, { resolution: "2160" })).toEqual({ width: 3840, height: 2160 })
        // Non-16:9 aspect survives (1350/1080 = 4:5 at tier 720 -> 720x900).
        expect(computeExportRaster(1080, 1350, { resolution: "720" })).toEqual({ width: 720, height: 900 })
    })

    test("no-ops return null: comp default, tier == short side, custom == comp", () => {
        expect(computeExportRaster(1280, 720, {})).toBe(null)
        expect(computeExportRaster(1280, 720, { resolution: "comp" })).toBe(null)
        expect(computeExportRaster(1280, 720, { resolution: "720" })).toBe(null)
        expect(computeExportRaster(1280, 720, { resolution: "custom", customWidth: 1280, customHeight: 720 })).toBe(null)
        expect(computeExportRaster(1280, 720, { resolution: "custom" })).toBe(null)  // missing dims
    })

    test("custom raster is even-clamped", () => {
        expect(computeExportRaster(1280, 720, { resolution: "custom", customWidth: 999, customHeight: 501 }))
            .toEqual({ width: 1000, height: 502 })
    })

    test("fps override: no-op on comp/equal/garbage, applies otherwise", () => {
        expect(computeExportFps(30, {})).toBe(null)
        expect(computeExportFps(30, { fps: "comp" })).toBe(null)
        expect(computeExportFps(30, { fps: "30" })).toBe(null)
        expect(computeExportFps(30, { fps: "60" })).toBe(60)
        expect(computeExportFps(30, { fps: "abc" })).toBe(null)
    })

    test("applyExportOverrides: byte-stable no-op, targeted rewrite, bad JSON passthrough", () => {
        const desc = JSON.stringify({ width: 1920, height: 1080, fps: 30, duration: 5, tracks: [{ clips: [] }] })
        // No-op returns the SAME string (no re-serialize).
        expect(applyExportOverrides(desc, { resolution: "comp", fps: "comp" })).toBe(desc)
        // Override rewrites raster + fps, leaves the rest intact.
        const out = JSON.parse(applyExportOverrides(desc, { resolution: "720", fps: "60" }))
        expect(out.width).toBe(1280)
        expect(out.height).toBe(720)
        expect(out.fps).toBe(60)
        expect(out.duration).toBe(5)
        expect(Array.isArray(out.tracks)).toBe(true)
        // Invalid JSON passes through untouched.
        expect(applyExportOverrides("not json", { resolution: "720" })).toBe("not json")
    })
})

describe("Export settings flow (#449): descriptor rewrite + bitrate ride the export call", () => {
    test("useVideoExport sends the rewritten descriptor and bitrateKbps", async () => {
        stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
        stubNative(magerie, "progress", { start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {}, isCancelled: () => false } as unknown as typeof magerie.progress)
        let capturedDesc = ""
        let capturedSettings = ""
        stubNative(magerie.video, "exportComposition", ((d: string, s: string, out: string, _p: unknown, done: (w: string) => void) => {
            capturedDesc = d; capturedSettings = s; done(out); return 7
        }) as typeof magerie.video.exportComposition)

        const params: Partial<VideoExporterParams> = {
            container: "mp4", codec: "hevc", quality: "high", filePath: "/tmp/exports/o.mp4",
            resolution: "720", fps: "60", bitrateKbps: 8000,
        }
        const graphRef = { current: { nodes: [{ id: "vx", type: "videoExporter", params }], connections: [] } }
        // The person's own earlier pick (export-path-confirm.test.tsx).
        confirmExportPath({ documentPath: null, nodeId: "vx" }, "/tmp/exports/o.mp4")
        const dispatchRef = { current: () => {} }
        const desc = JSON.stringify({ width: 1920, height: 1080, fps: 30, duration: 3, tracks: [{ clips: [] }] })
        const source = videoExportSource(new Map([["vx", desc]]))

        let handler: ((id: string) => void) | null = null
        function Probe() {
            const r = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: null } } as unknown as Parameters<typeof useVideoExport>[0])
            handler = r.handleVideoExportFromNode
            return null
        }
        mountTestHarness(<Probe />)
        handler!("vx")

        const sentDesc = JSON.parse(capturedDesc)
        expect(sentDesc.width).toBe(1280)
        expect(sentDesc.height).toBe(720)
        expect(sentDesc.fps).toBe(60)
        const sentSettings = JSON.parse(capturedSettings)
        expect(sentSettings.codec).toBe("hevc")
        expect(sentSettings.quality).toBe("high")
        expect(sentSettings.bitrateKbps).toBe(8000)
    })
})

// Presets: alsoSet fills sibling params in ONE undoable commit

function exporterGraph(): Graph {
    return {
        nodes: [{
            id: "vx",
            type: "videoExporter",
            x: 60, y: 60, width: 280, height: 560,
            label: "Exporter",
            inputs: [{ id: "vx-in-video", name: "Video", type: "video" }],
            outputs: [{ id: "vx-out-video", name: "Video", type: "video" }],
            params: videoExporterNode.getDefaultParams!() as unknown as Record<string, unknown>,
        }],
        connections: [],
    }
}

function PresetHarness() {
    const { graph, handleAction, undo } = useGraphActions(exporterGraph())
    const p = (graph.nodes.find(n => n.id === "vx")?.params ?? {}) as Partial<VideoExporterParams>
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="preset-harness-root" style={{ width: 1200, height: 900, backgroundColor: "#101020" }}>
                        <NodeGraph initialGraph={graph} onAction={handleAction} />
                        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                            <Text testID="debug-exporter-params">{`${p.preset ?? ""}|${p.resolution ?? ""}|${p.codec ?? ""}|${p.quality ?? ""}|${p.bitrateKbps ?? ""}`}</Text>
                        </View>
                        <Pressable testID="undo-btn" style={{ position: "absolute", top: 0, left: 0, width: 40, height: 20 }} onPress={undo}>
                            <Text style={{ color: "#fff" }}>undo</Text>
                        </Pressable>
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("Exporter presets (#449): alsoSet", () => {
    test("fills map covers EVERY preset option incl. Default (resets stock settings)", () => {
        const spec = videoExporterNode.parameters?.preset
        expect(spec?.type).toBe("select")
        if (spec?.type !== "select") return
        expect(spec.alsoSet).toBe(videoExporterPresetFills)
        expect(videoExporterPresetFills[""].resolution).toBe("comp")
        expect(videoExporterPresetFills[""].fps).toBe("comp")
        for (const opt of spec.options) {
            const fills = videoExporterPresetFills[opt.value]
            expect(fills).toBeTruthy()
            expect(typeof fills.resolution).toBe("string")
            expect(typeof fills.codec).toBe("string")
            expect(typeof fills.quality).toBe("string")
            expect(fills.bitrateKbps).toBe(0)  // presets reset a stale explicit bitrate
        }
    })

})

// Needs a mounted Exporter node; the definition-only case above does not.
describe("Exporter presets (#449): picking one in the UI", () => {
    test("picking a preset fills resolution/codec/quality; ONE undo reverts all", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<PresetHarness />)
        await settle("getRect('select-control-vx-preset-toggle').width > 0", () => getRect("select-control-vx-preset-toggle").width > 0)
        expect(getText("debug-exporter-params")).toBe("|comp|h264|medium|0")

        click("select-control-vx-preset-toggle")
        await settle("elementExists('node-dropdown-option-youtube-1080')", () => elementExists("node-dropdown-option-youtube-1080"))
        click("node-dropdown-option-youtube-1080")
        await settle("getText('debug-exporter-params') === 'youtube-1080|1080|h264|high|0'", () =>
            getText("debug-exporter-params") === "youtube-1080|1080|h264|high|0")

        click("undo-btn")   // ONE undo reverts the preset AND its fills
        await settle("getText('debug-exporter-params') === '|comp|h264|medium|0'", () =>
            getText("debug-exporter-params") === "|comp|h264|medium|0")
    })
})

// Leg 2 (#449): image formats + HEVC-alpha


describe("Export formats (#449 leg 2): options + flags", () => {
    test("container/codec options are platform-gated", () => {
        expect(videoExporterContainerOptions(true).map(o => o.value)).toEqual(["mp4", "gif", "png-seq"])
        expect(videoExporterContainerOptions(false).map(o => o.value)).toEqual(["mp4", "mov", "gif", "png-seq"])
        expect(videoExporterCodecOptions(true).map(o => o.value)).toEqual(["h264", "hevc"])
        expect(videoExporterCodecOptions(false).map(o => o.value)).toEqual(["h264", "hevc", "hevc-alpha"])
    })

    test("format guidance fills: gif caps fps, hevc-alpha forces MOV", () => {
        const container = videoExporterNode.parameters?.container
        expect(container?.type === "select" && container.alsoSet?.["gif"]?.fps).toBe("15")
        const codec = videoExporterNode.parameters?.codec
        expect(codec?.type === "select" && codec.alsoSet?.["hevc-alpha"]?.container).toBe("mov")
    })

    test("transparent override stamps __previewTransparent on the descriptor", () => {
        const desc = JSON.stringify({ width: 640, height: 360, fps: 30, duration: 2, tracks: [] })
        const out = JSON.parse(applyExportOverrides(desc, { transparent: true }))
        expect(out.__previewTransparent).toBe(true)
        expect(out.width).toBe(640)
        // Without the flag, untouched.
        expect(applyExportOverrides(desc, {})).toBe(desc)
    })

    test("useVideoExport: png-seq + hevc-alpha ride transparent; hevc-alpha forces mov", async () => {
        stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
        stubNative(magerie, "progress", { start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {}, isCancelled: () => false } as unknown as typeof magerie.progress)
        const calls: Array<{ d: string; s: string }> = []
        stubNative(magerie.video, "exportComposition", ((d: string, s: string, out: string, _p: unknown, done: (w: string) => void) => {
            calls.push({ d, s }); done(out); return 7
        }) as typeof magerie.video.exportComposition)

        const desc = JSON.stringify({ width: 640, height: 360, fps: 30, duration: 2, tracks: [] })
        const mkGraph = (params: Partial<VideoExporterParams>) =>
            ({ current: { nodes: [{ id: "vx", type: "videoExporter", params }], connections: [] } })
        const source = videoExportSource(new Map([["vx", desc]]))
        const dispatchRef = { current: () => {} }

        let handler: ((id: string) => void) | null = null
        let graphRef = mkGraph({ container: "png-seq", filePath: "/tmp/exports/seq.png" })
        // The person's own earlier picks (export-path-confirm.test.tsx).
        for (const p of ["/tmp/exports/seq.png", "/tmp/exports/a.mov", "/tmp/exports/g.gif"]) confirmExportPath({ documentPath: null, nodeId: "vx" }, p)
        function Probe() {
            const r = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: null } } as unknown as Parameters<typeof useVideoExport>[0])
            handler = r.handleVideoExportFromNode
            return null
        }
        mountTestHarness(<Probe />)
        handler!("vx")
        expect(JSON.parse(calls[0].s).container).toBe("png-seq")
        expect(JSON.parse(calls[0].d).__previewTransparent).toBe(true)

        graphRef.current = mkGraph({ container: "mp4", codec: "hevc-alpha", filePath: "/tmp/exports/a.mov" }).current
        if (isWindowsPlatform()) expectDialog({ kind: "alert", title: "Export Not Available" })
        handler!("vx")
        if (isWindowsPlatform()) {
            // No HEVC with alpha on Windows: refused before the engine
            // (#887, video-export-windows-formats.test.tsx).
            expect(calls.length).toBe(1)
        } else {
            expect(JSON.parse(calls[1].s).container).toBe("mov")      // forced despite mp4 param
            expect(JSON.parse(calls[1].s).codec).toBe("hevc-alpha")
            expect(JSON.parse(calls[1].d).__previewTransparent).toBe(true)
        }

        graphRef.current = mkGraph({ container: "gif", filePath: "/tmp/exports/g.gif" }).current
        const before = calls.length
        handler!("vx")
        expect(calls.length).toBe(before + 1)
        expect(JSON.parse(calls[before].s).container).toBe("gif")
        expect(JSON.parse(calls[before].d).__previewTransparent).toBe(undefined)   // GIF stays opaque
    })
})

// Real-engine e2e (Mac): synthesize a tiny source, export each format

const EW = 64
const EH = 36
const EFPS = 8
const EFRAMES = 8   // 1.0 s

const writeTinyVideo = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: EFRAMES })

function tinyDescriptor(path: string): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: EFRAMES / EFPS,
        tracks: [{ clips: [{ sourceRef: { path, guid: "gE" }, timelineStart: 0, duration: EFRAMES / EFPS, sourceIn: 0, speed: 1 }] }],
    })
}

async function runRealExport(desc: string, settings: Record<string, unknown>, outPath: string): Promise<string> {
    let written: string | undefined
    magerie.video.exportComposition(desc, JSON.stringify(settings), outPath,
        () => {}, (w: string) => { written = w })
    await settle("the export callback", () => written !== undefined, { budgetMs: 20000 })
    return written!
}

describe("Export formats (#449 leg 2): real engine e2e", () => {
    test("PNG sequence writes numbered frames; GIF writes one animated file; HEVC-alpha probes back", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-export-449")
        magerie.fs.mkdir(dir, true)
        const stamp = String(Date.now())
        const srcPath = await writeTinyVideo(magerie.fs.join(dir, `src-${stamp}.mp4`))
        expect(srcPath.length > 0).toBe(true)
        const desc = tinyDescriptor(srcPath)

        // PNG sequence (transparent-capable path; opaque source here).
        const seqBase = magerie.fs.join(dir, `seq-${stamp}.png`)
        const seqOut = await runRealExport(desc, { container: "png-seq", codec: "h264", quality: "medium", bitrateKbps: 0 }, seqBase)
        expect(seqOut).toBe(seqBase)
        const stem = seqBase.slice(0, -4)
        expect(magerie.fs.exists(`${stem}_00001.png`)).toBe(true)
        expect(magerie.fs.exists(`${stem}_${String(EFRAMES).padStart(5, "0")}.png`)).toBe(true)
        expect(magerie.fs.exists(`${stem}_${String(EFRAMES + 1).padStart(5, "0")}.png`)).toBe(false)

        // Animated GIF.
        const gifPath = magerie.fs.join(dir, `anim-${stamp}.gif`)
        const gifOut = await runRealExport(desc, { container: "gif", codec: "h264", quality: "medium", bitrateKbps: 0 }, gifPath)
        expect(gifOut).toBe(gifPath)
        expect(magerie.fs.exists(gifPath)).toBe(true)
        expect(magerie.fs.exists(`${gifPath}.tmp`)).toBe(false)   // tmp renamed away

        // HEVC with alpha: AVFoundation-only codec (no MF equivalent; PNG
        // sequence is the Windows transparency answer). Mac-only assertion.
        if (!isWindowsPlatform()) {
            const movPath = magerie.fs.join(dir, `alpha-${stamp}.mov`)
            const movOut = await runRealExport(desc, { container: "mov", codec: "hevc-alpha", quality: "medium", bitrateKbps: 0 }, movPath)
            expect(movOut).toBe(movPath)
            let info: { width: number; height: number; duration: number } | undefined
            magerie.video.probe(movPath, (i) => { info = i as never })
            await settle("info !== undefined", () => info !== undefined, { budgetMs: 8000 })
            expect(info!.width).toBe(EW)
            expect(info!.height).toBe(EH)
            expect(Math.abs(info!.duration - EFRAMES / EFPS) < 0.35).toBe(true)
        }
    })
})

// Leg 3 (#449): error taxonomy + cancel correctness (real engine)

async function runRealExportFull(desc: string, settings: Record<string, unknown>, outPath: string,
    onStarted?: (jobId: number) => void): Promise<{ written: string; error: string }> {
    let result: { written: string; error: string } | undefined
    const jobId = magerie.video.exportComposition(desc, JSON.stringify(settings), outPath,
        () => {}, (w: string, e?: string) => { result = { written: w, error: e ?? "" } })
    onStarted?.(jobId)
    await settle("the export callback", () => result !== undefined, { budgetMs: 20000 })
    return result!
}

describe("Export hardening (#449 leg 3): error taxonomy + cancel", () => {
    test("missing source fails with a source-class message, not a bare failure", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-export-449")
        magerie.fs.mkdir(dir, true)
        const outPath = magerie.fs.join(dir, `missing-${Date.now()}.mp4`)
        const desc = tinyDescriptor(magerie.fs.join(dir, "does-not-exist.mp4"))
        const { written, error } = await runRealExportFull(desc, { container: "mp4", codec: "h264", quality: "low", bitrateKbps: 0 }, outPath)
        expect(written).toBe("")
        expect(error.length > 0).toBe(true)
        expect(error.toLowerCase().includes("source")).toBe(true)
        expect(magerie.fs.exists(outPath)).toBe(false)
    })

    test("unwritable destination fails with an output-class message", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-export-449")
        magerie.fs.mkdir(dir, true)
        const stamp = String(Date.now())
        const srcPath = await writeTinyVideo(magerie.fs.join(dir, `src3-${stamp}.mp4`))
        expect(srcPath.length > 0).toBe(true)
        // A FILE where a parent folder should be: <file>/sub/out.mp4 cannot be
        // created, so the writer setup fails.
        const blocker = magerie.fs.join(dir, `blocker-${stamp}.txt`)
        magerie.fs.writeFile(blocker, "x")
        const outPath = magerie.fs.join(magerie.fs.join(blocker, "sub"), "out.mp4")
        const { written, error } = await runRealExportFull(tinyDescriptor(srcPath), { container: "mp4", codec: "h264", quality: "low", bitrateKbps: 0 }, outPath)
        expect(written).toBe("")
        expect(error.length > 0).toBe(true)
        expect(error.toLowerCase().includes("output")).toBe(true)
    })

    test("cancel unwinds cleanly: no error message, no partial file, no tmp", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-export-449")
        magerie.fs.mkdir(dir, true)
        const stamp = String(Date.now())
        const srcPath = await writeTinyVideo(magerie.fs.join(dir, `src4-${stamp}.mp4`))
        expect(srcPath.length > 0).toBe(true)
        // Stretch the 1 s source over a 120 s timeline (speed = source seconds
        // per timeline second) so the encode is long enough to cancel reliably.
        const desc = JSON.stringify({
            schemaVersion: 2, width: EW, height: EH, fps: 30, duration: 120,
            tracks: [{ clips: [{ sourceRef: { path: srcPath, guid: "gC" }, timelineStart: 0, duration: 120, sourceIn: 0, speed: 1 / 120 }] }],
        })
        const outPath = magerie.fs.join(dir, `cancelled-${stamp}.mp4`)
        const { written, error } = await runRealExportFull(desc, { container: "mp4", codec: "h264", quality: "low", bitrateKbps: 0 }, outPath,
            (jobId) => magerie.video.cancelExport(jobId))
        expect(written).toBe("")
        expect(error).toBe("")                                    // cancel is not an error
        expect(magerie.fs.exists(outPath)).toBe(false)            // no partial publish
        expect(magerie.fs.exists(`${outPath}.tmp`)).toBe(false)   // tmp swept
    })
})
