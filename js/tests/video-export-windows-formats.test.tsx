// Video Exporter on Windows: a MOV or HEVC (Alpha) setting is refused, with
// a reason, never written as something else (#887).
//
// Windows has no QuickTime writer and no HEVC with alpha, so its Container and
// Codec selects offer neither. A .mage made on a Mac can still carry them, and
// the export used to go ahead: MP4 bytes in a .mov file, HEVC (Alpha) as H.264
// with no transparency, and nothing said. Drives the production hook with the
// native surfaces stubbed (the video-export-agent-path rig).

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, stubNative, scratchFolder, removeScratchFolder } from "./framework"
import { useVideoExport } from "../src/app"
import { isWindowsPlatform } from "../src/utils"
import { videoExporterUnavailableReason } from "../src/nodes"
import { videoExportSource } from "./test-helpers"

interface Captured { type: string; paramKey?: string; value?: unknown }
interface Alert { title: string; message: string }

interface Rig {
    press: (args?: Record<string, unknown>) => void
    exports: string[]
    alerts: Alert[]
    dialogs: () => number
    results: () => Array<{ path?: string; error?: string }>
}

function rig(params: Record<string, unknown>): Rig {
    const exports: string[] = []
    const alerts: Alert[] = []
    let dialogCount = 0
    stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
    stubNative(magerie, "progress", {
        start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {},
        isCancelled: () => false,
    } as unknown as typeof magerie.progress)
    stubNative(magerie.dialog, "showSaveDialog", (() => { dialogCount++ }) as typeof magerie.dialog.showSaveDialog)
    stubNative(magerie.dialog, "showAlert", ((o: { title: string; message: string }) => {
        alerts.push({ title: o.title, message: o.message })
    }) as typeof magerie.dialog.showAlert)
    stubNative(magerie.video, "exportComposition", ((_d: string, _s: string, out: string) => {
        exports.push(out)
        return 7
    }) as typeof magerie.video.exportComposition)

    const captured: Captured[] = []
    const graphRef = { current: { nodes: [{ id: "vx", type: "videoExporter", params: { container: "mp4", codec: "h264", quality: "medium", filePath: "", ...params } }], connections: [] } }
    const dispatchRef = { current: (a: Captured) => captured.push(a) }
    const source = videoExportSource(new Map([["vx", JSON.stringify({ width: 1920, height: 1080, fps: 30, duration: 2, tracks: [{ clips: [] }] })]]))

    let handler: ((id: string, args?: Record<string, unknown>) => void) | null = null
    function Probe() {
        const r = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: null } } as unknown as Parameters<typeof useVideoExport>[0])
        handler = r.handleVideoExportFromNode
        return null
    }
    mountTestHarness(<Probe />)
    return {
        press: args => handler!("vx", args),
        exports, alerts,
        dialogs: () => dialogCount,
        results: () => captured.filter(a => a.type === "paramChange" && a.paramKey === "exportResult")
            .map(a => a.value as { path?: string; error?: string }),
    }
}

/** Outside every denied root (on Windows %TEMP% sits under AppData). */
function withScratchDir(body: (dir: string) => void) {
    const dir = scratchFolder("magerie-887")
    magerie.fs.mkdir(dir, true)
    try { body(dir) } finally { removeScratchFolder(dir) }
}

describeIf(isWindowsPlatform(), "Video Exporter on Windows refuses what it cannot write (#887)", () => {
    test("an MP4 export from the same rig goes ahead (the rig reaches the engine)", () => {
        withScratchDir(dir => {
            const r = rig({})
            const out = magerie.fs.join(dir, "clip.mp4")
            r.press({ path: out })
            expect(r.exports).toEqual([out])
            expect(r.results().length).toBe(0)
        })
    })

    test("a stored MOV container: an agent's press is refused with the reason, nothing is encoded", () => {
        withScratchDir(dir => {
            const r = rig({ container: "mov" })
            r.press({ path: magerie.fs.join(dir, "clip.mov") })
            const res = r.results()
            expect(res.length).toBe(1)
            expect(res[0].path).toBe(undefined)
            expect(res[0].error ?? "").toContain("MOV is not available on Windows")
            expect(r.exports.length).toBe(0)
        })
    })

    test("a stored HEVC (Alpha) codec: an agent's press is refused with the reason, nothing is encoded", () => {
        withScratchDir(dir => {
            const r = rig({ codec: "hevc-alpha", container: "mov" })
            r.press({ path: magerie.fs.join(dir, "clip.mov") })
            const res = r.results()
            expect(res.length).toBe(1)
            expect(res[0].error ?? "").toContain("HEVC (Alpha)")
            expect(res[0].error ?? "").toContain("PNG Sequence")
            expect(r.exports.length).toBe(0)
        })
    })

    test("a person's press with a stored .mov path: an alert says why, no dialog, nothing is encoded", () => {
        const r = rig({ container: "mov", filePath: magerie.fs.join(magerie.fs.homeDir, "clip.mov") })
        r.press()
        expect(r.alerts.length).toBe(1)
        expect(r.alerts[0].title).toBe("Export Not Available")
        expect(r.alerts[0].message).toContain("MOV is not available on Windows")
        expect(r.dialogs()).toBe(0)
        expect(r.exports.length).toBe(0)
    })

    test("a person's press with no stored path: the refusal comes before the save dialog", () => {
        const r = rig({ codec: "hevc-alpha", container: "mov" })
        r.press()
        expect(r.alerts.length).toBe(1)
        expect(r.alerts[0].message).toContain("HEVC (Alpha)")
        expect(r.dialogs()).toBe(0)
        expect(r.exports.length).toBe(0)
    })
}, { platformGated: magerie.platform !== "windows" })

describe("videoExporterUnavailableReason: the rule, either platform (#887)", () => {
    test("Windows: MOV and HEVC (Alpha) have a reason; MP4, GIF and PNG Sequence do not", () => {
        const win = { windows: true }
        expect(videoExporterUnavailableReason({ container: "mov", codec: "h264" }, win)).toBe("MOV is not available on Windows. Set Container to MP4.")
        expect(videoExporterUnavailableReason({ container: "mov", codec: "hevc-alpha" }, win) ?? "").toContain("HEVC (Alpha) and MOV are not available on Windows")
        for (const container of ["mp4", "gif", "png-seq"]) {
            for (const codec of ["h264", "hevc"]) expect(videoExporterUnavailableReason({ container, codec }, win)).toBe(null)
        }
        expect(videoExporterUnavailableReason({}, win)).toBe(null)
    })

    test("macOS writes them all", () => {
        expect(videoExporterUnavailableReason({ container: "mov", codec: "hevc-alpha" }, { windows: false })).toBe(null)
        expect(videoExporterUnavailableReason({ container: "mov", codec: "h264" }, { windows: false })).toBe(null)
    })
})
