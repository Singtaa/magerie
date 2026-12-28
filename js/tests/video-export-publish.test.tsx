// #872: a finished export is put in place without ever losing the render.
//
// Every export writes a temp file beside its destination, then publishes it.
// The publish used to delete the destination first and then move the temp
// in, and when the move failed it deleted the temp too: a previous export
// another program held on Windows (a player, the thumbnailer, antivirus)
// threw away a render that could have taken minutes. On the Mac the delete
// removed whatever was at the path, a whole folder included.
//
// Now one replace puts the render in place (on Windows it waits out a short
// hold, #866), and a destination it still cannot replace is left as it was:
// the render is kept beside it as "<name> (2).<ext>" and the person is told
// where. A folder there is not a holder: Windows keeps the render beside it
// at once, without waiting out #866's bound for a hold that never ends.

import React from "react"
import { skip, describe, describeIf, test, expect, mountTestHarness, wallSleep, settle, stubNative, missing } from "./framework"
import { writeTestVideo, solidFrame, videoExportSource } from "./test-helpers"
import { useVideoExport, confirmExportPath } from "../src/app"
import type { VideoExporterParams } from "../src/video"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()
const EW = 64
const EH = 36
const EFPS = 8
const EFRAMES = 8   // 1.0 s

function freshDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-872-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

function names(dir: string): string {
    const listed = magerie.fs.readDir(dir)
    return listed.ok ? listed.value.map(e => e.name).sort().join(" | ") : `(unreadable: ${listed.error.message})`
}

// A frame export of `EFRAMES` solid red frames to `path`; the written path,
// "" when it failed.
const frameExport = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: EFRAMES })

function tinyDescriptor(path: string): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: EFRAMES / EFPS,
        tracks: [{ clips: [{ sourceRef: { path, guid: "g872" }, timelineStart: 0, duration: EFRAMES / EFPS, sourceIn: 0, speed: 1 }] }],
    })
}

async function compositionExport(desc: string, outPath: string): Promise<{ written: string; error: string }> {
    let result: { written: string; error: string } | undefined
    magerie.video.exportComposition(desc, JSON.stringify({ container: "mp4", codec: "h264", quality: "low", bitrateKbps: 0 }), outPath,
        () => {}, (w: string, e?: string) => { result = { written: w, error: e ?? "" } })
    await settle("the export callback", () => result !== undefined, { budgetMs: 20000 })
    return result!
}

async function sourceClip(): Promise<string> {
    return frameExport(magerie.fs.join(freshDir("src"), "src.mp4"))
}

// PNG sequences (#879)

const SEQ_SETTINGS = JSON.stringify({ container: "png-seq", codec: "h264", quality: "low", bitrateKbps: 0 })

// "<dir>/shot.png" -> "<dir>/shot_00003.png".
function frameName(base: string, n: number): string {
    return `${base.slice(0, -4)}_${String(n).padStart(5, "0")}.png`
}

// A previous export's frames, 1..count, each holding a line of text: what a
// re-export must never lose. Returns their paths.
function previousSequence(base: string, count: number): string[] {
    const frames: string[] = []
    for (let n = 1; n <= count; n++) {
        const path = frameName(base, n)
        expect(magerie.fs.writeFile(path, `previous ${n}`).ok).toBe(true)
        frames.push(path)
    }
    return frames
}

function isPrevious(path: string, n: number): boolean {
    const read = magerie.fs.readFile(path)
    return read.ok && read.value === `previous ${n}`
}

// The previous frames no longer as they were, by number.
function changedFrames(frames: string[]): number[] {
    return frames.map((path, i) => isPrevious(path, i + 1) ? 0 : i + 1).filter(n => n > 0)
}

async function sequenceExport(desc: string, base: string, onProgress?: (jobId: number) => void): Promise<{ written: string; error: string }> {
    let result: { written: string; error: string } | undefined
    const jobId: number = magerie.video.exportComposition(desc, SEQ_SETTINGS, base,
        () => { onProgress?.(jobId) }, (w: string, e?: string) => { result = { written: w, error: e ?? "" } })
    await settle("the export callback", () => result !== undefined, { budgetMs: 20000 })
    return result!
}

/** What this run has written to its log on Windows (the test-mode capture,
 *  windows-test-mode-capture.test.tsx). */
function testLog(): string {
    const fromEnv = magerie.getenv ? magerie.getenv("MAGERIE_TEST_LOG") : ""
    const read = magerie.fs.readFile(fromEnv !== "" ? fromEnv : "magerie_test_output.txt")
    return read.ok ? read.value : ""
}

describeIf(WINDOWS, "A folder at an export's destination is not waited on (Windows)", () => {
    // MoveFileEx onto a folder fails with ERROR_ACCESS_DENIED, the error a
    // holder gives, so the publish waited out the hold bound (about 250 ms)
    // and then logged a replace that "could not" happen, before keeping the
    // render beside it.
    test("a frame export onto a folder keeps the render beside it at once, and says why", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = freshDir("frames-folder-nowait")
        const folder = magerie.fs.join(dir, "frames.mp4")
        magerie.fs.mkdir(folder, true)
        const before = testLog().length

        const written = await frameExport(folder)

        expect(written).toBe(magerie.fs.join(dir, "frames (2).mp4"))
        const lines = testLog().slice(before).split("\n").filter(l => l.includes("[fs] publish") && l.includes("frames.mp4"))
        // Liveness: the publish logged where the render went, and why.
        expect(lines.filter(l => l.includes("a folder has that name")).length).toBe(1)
        expect(lines.filter(l => l.includes("held by another handle"))).toEqual([])
    })
}, { platformGated: !WINDOWS })

describe("An export never loses its render to a destination it cannot replace (#872)", () => {
    // A folder at the destination is the one thing no replace can take on
    // either platform. Before: Windows deleted the render; the Mac deleted
    // the folder and everything in it.
    test("a composition export onto a folder keeps the folder and the render beside it", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await sourceClip()
        expect(src.length > 0).toBe(true)
        const dir = freshDir("comp-folder")
        const folder = magerie.fs.join(dir, "taken.mp4")
        magerie.fs.mkdir(folder, true)
        expect(magerie.fs.writeFile(magerie.fs.join(folder, "keep.txt"), "keep").ok).toBe(true)

        const { written, error } = await compositionExport(tinyDescriptor(src), folder)

        expect(magerie.fs.exists(magerie.fs.join(folder, "keep.txt"))).toBe(true)
        expect(written.length > 0 ? written : `nothing written: ${error}`).toBe(magerie.fs.join(dir, "taken (2).mp4"))
        // The render, and no temp file left behind.
        expect(names(dir)).toBe("taken (2).mp4 | taken.mp4")
    })

    test("a frame export onto a folder keeps the folder and the render beside it", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = freshDir("frames-folder")
        const folder = magerie.fs.join(dir, "frames.mp4")
        magerie.fs.mkdir(folder, true)
        expect(magerie.fs.writeFile(magerie.fs.join(folder, "keep.txt"), "keep").ok).toBe(true)

        const written = await frameExport(folder)

        expect(magerie.fs.exists(magerie.fs.join(folder, "keep.txt"))).toBe(true)
        expect(written).toBe(magerie.fs.join(dir, "frames (2).mp4"))
        expect(names(dir)).toBe("frames (2).mp4 | frames.mp4")
    })
})

// The case the issue names: the person's previous export is open in another
// program (a player keeps it open for as long as it plays). The replace
// waits out a short hold (#866); this one outlasts it.
describeIf(WINDOWS, "An export onto a previous export another program holds (#872, Windows)", () => {
    test("the previous export is left as it was and the render is kept beside it", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await sourceClip()
        expect(src.length > 0).toBe(true)
        const dir = freshDir("held")
        const previous = magerie.fs.join(dir, "final.mp4")
        expect(magerie.fs.writeFile(previous, "the previous export").ok).toBe(true)
        // As a player opens it: shares reading, not writing or deleting.
        expect(magerie.fs._holdFileForTests(previous, "read", 8000)).toBe(true)

        const { written, error } = await compositionExport(tinyDescriptor(src), previous)

        expect(written.length > 0 ? written : `nothing written: ${error}`).toBe(magerie.fs.join(dir, "final (2).mp4"))
        const kept = magerie.fs.readFile(previous)
        expect(kept.ok ? kept.value : "").toBe("the previous export")
        expect(names(dir)).toBe("final (2).mp4 | final.mp4")
    })
}, { platformGated: !WINDOWS })

// #879: a PNG sequence has no single publish step. Its frames used to go
// straight to their final names, and a cancel or a failed frame deleted every
// frame written so far: on a re-export, frames that had already replaced the
// previous export's. The previous sequence was left with a hole and the new
// one was gone.
describe("A PNG-sequence re-export never loses the previous export's frames (#879)", () => {
    test("a re-export cancelled part-way leaves every previous frame as it was", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await sourceClip()
        expect(src.length > 0).toBe(true)
        const dir = freshDir("seq-cancel")
        const base = magerie.fs.join(dir, "shot.png")
        const previous = previousSequence(base, 40)
        // The 1 s clip over 120 s at 30 fps: 3600 frames, long enough to
        // cancel part-way. Progress is first reported after frame 1 is written.
        const desc = JSON.stringify({
            schemaVersion: 2, width: EW, height: EH, fps: 30, duration: 120,
            tracks: [{ clips: [{ sourceRef: { path: src, guid: "g879" }, timelineStart: 0, duration: 120, sourceIn: 0, speed: 1 / 120 }] }],
        })
        let progressed = false
        const result = await sequenceExport(desc, base, (jobId) => {
            if (progressed) return
            progressed = true
            magerie.video.cancelExport(jobId)
        })

        // Liveness: frames were written, and the cancel took.
        expect(progressed).toBe(true)
        expect(result).toEqual({ written: "", error: "" })
        expect(changedFrames(previous)).toEqual([])
        // Nothing of the cancelled export is left behind.
        expect(names(dir)).toBe(previous.map(p => magerie.fs.basename(p)).sort().join(" | "))
    })

    test("a re-export that meets a folder at one frame's name keeps the previous frames, and that frame beside it", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await sourceClip()
        expect(src.length > 0).toBe(true)
        const dir = freshDir("seq-folder")
        const base = magerie.fs.join(dir, "shot.png")
        const previous = previousSequence(base, EFRAMES)
        // No replace can take a folder (#872), so frame 5 cannot go in place.
        const folder = frameName(base, 5)
        expect(magerie.fs.delete(folder).ok).toBe(true)
        magerie.fs.mkdir(folder, true)
        expect(magerie.fs.writeFile(magerie.fs.join(folder, "keep.txt"), "keep").ok).toBe(true)

        const { written, error } = await sequenceExport(tinyDescriptor(src), base)

        // The export finishes and names the frame it kept beside its name.
        expect(written.length > 0 ? written : `nothing written: ${error}`).toBe(magerie.fs.join(dir, "shot_00005 (2).png"))
        expect(magerie.fs.exists(magerie.fs.join(folder, "keep.txt"))).toBe(true)
        // Every other frame is the new export's.
        expect(changedFrames(previous)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
        expect(names(dir)).toBe([...previous.map(p => magerie.fs.basename(p)), "shot_00005 (2).png"].sort().join(" | "))
    })
})

// The case the issue names: a viewer has one of the previous frames open.
// WIC opens a frame file itself, not through the fs layer, so #866's wait did
// not apply and the frame failed the export.
describeIf(WINDOWS, "A PNG-sequence re-export onto a frame another program holds (#879, Windows)", () => {
    test("the held frame is left as it was, its new one is kept beside it, and the rest are replaced", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const src = await sourceClip()
        expect(src.length > 0).toBe(true)
        const dir = freshDir("seq-held")
        const base = magerie.fs.join(dir, "shot.png")
        const previous = previousSequence(base, EFRAMES)
        // As a viewer opens it: shares reading, not writing or deleting.
        expect(magerie.fs._holdFileForTests(previous[2], "read", 8000)).toBe(true)

        const { written, error } = await sequenceExport(tinyDescriptor(src), base)

        expect(written.length > 0 ? written : `nothing written: ${error}`).toBe(magerie.fs.join(dir, "shot_00003 (2).png"))
        expect(changedFrames(previous)).toEqual([1, 2, 4, 5, 6, 7, 8])
        expect(names(dir)).toBe([...previous.map(p => magerie.fs.basename(p)), "shot_00003 (2).png"].sort().join(" | "))
    })
}, { platformGated: !WINDOWS })

describe("The Video Exporter tells the person where a kept render went (#872)", () => {
    type Alert = { title: string; message: string }

    // useVideoExport with the engine answering `keptAt` for any export, the
    // alerts it raised, and the filePath it stored.
    function exportWith(filePath: string, keptAt: (requested: string) => string, chosen = "", container = "mp4") {
        const alerts: Alert[] = []
        const stored: unknown[] = []
        let exports = 0
        stubNative(magerie.video, "capabilities", (() => ({ playback: true, proxy: true, export: true })) as typeof magerie.video.capabilities)
        stubNative(magerie, "progress", { start: () => 1, update: () => {}, done: () => {}, fail: () => {}, clear: () => {}, isCancelled: () => false } as unknown as typeof magerie.progress)
        stubNative(magerie.video, "exportComposition", ((_d: string, _s: string, out: string, _p: unknown, done: (w: string) => void) => {
            exports++; done(keptAt(out)); return 7
        }) as typeof magerie.video.exportComposition)
        stubNative(magerie.dialog, "showAlert", ((o: Alert) => { alerts.push({ title: o.title, message: o.message }) }) as typeof magerie.dialog.showAlert)
        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (p: string) => void) => { cb(chosen) }) as typeof magerie.dialog.showSaveDialog)

        const params: Partial<VideoExporterParams> = { container: container as VideoExporterParams["container"], codec: "h264", quality: "medium", filePath }
        // A stored path is the person's own earlier pick (export-path-confirm.test.tsx).
        if (filePath) confirmExportPath({ documentPath: null, nodeId: "vx" }, filePath)
        const graphRef = { current: { nodes: [{ id: "vx", type: "videoExporter", params }], connections: [] } }
        const dispatchRef = { current: (a: { paramKey?: string; value?: unknown }) => { if (a.paramKey === "filePath") stored.push(a.value) } }
        const desc = JSON.stringify({ width: 64, height: 36, fps: 8, duration: 1, tracks: [{ clips: [] }] })
        const source = videoExportSource(new Map([["vx", desc]]))

        let handler: ((id: string) => void) | null = null
        function Probe() {
            const r = useVideoExport({ ...source, documentName: "doc", graphRef, dispatchGraphActionRef: dispatchRef, documentPathRef: { current: null } } as unknown as Parameters<typeof useVideoExport>[0])
            handler = r.handleVideoExportFromNode
            return null
        }
        mountTestHarness(<Probe />)
        handler!("vx")
        return { alerts, stored, exports }
    }

    const aside = (p: string) => p.replace(/\.mp4$/, " (2).mp4")

    test("a render kept beside its destination raises an alert naming both files", () => {
        const { alerts } = exportWith("/tmp/exports/final.mp4", aside)
        expect(alerts.length).toBe(1)
        expect(alerts[0].message.includes("final.mp4")).toBe(true)
        expect(alerts[0].message.includes("final (2).mp4")).toBe(true)
    })

    test("an export that lands where it was asked raises no alert", () => {
        const { alerts, exports } = exportWith("/tmp/exports/final.mp4", (p) => p)
        // Liveness: the export ran, and the engine answered the path asked for.
        expect(exports).toBe(1)
        expect(alerts.length).toBe(0)
    })

    test("a PNG sequence with a frame kept beside its name says frames, and names the first one (#879)", () => {
        const { alerts } = exportWith("/tmp/exports/shot.png", () => "/tmp/exports/shot_00005 (2).png", "", "png-seq")
        expect(alerts.length).toBe(1)
        expect(alerts[0].message.includes("frames")).toBe(true)
        expect(alerts[0].message.includes("shot_00005 (2).png")).toBe(true)
        // Not the base name, which is no file of its own.
        expect(alerts[0].message.includes("shot.png could not")).toBe(false)
    })

    test("the node keeps the destination the person chose, not the kept name", () => {
        const { alerts, stored } = exportWith("", aside, "/tmp/exports/chosen.mp4")
        expect(alerts.length).toBe(1)
        expect(stored).toEqual(["/tmp/exports/chosen.mp4"])
    })
})
