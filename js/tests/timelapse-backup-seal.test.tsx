// A crash backup's archive names each recording's segments, not its tail's
// bytes. Writing the inline tail into every fresh archive was 19 of a 44 ms
// manifest save on Windows (2.19 MB after 100 strokes, #922 lane8f). The
// backup seals a tail of 1/32 segment or more (256 KB at the shipped 8 MB),
// and index.tsx defers the bake until the segment's file lands, as it does
// for layer files.
//
// Pinned, with real archives and a fake instance's segment folder:
//  - sealed for a backup, the archive's manifest inlines no bytes;
//  - a tail under the floor stays inline: an idle backup seals nothing;
//  - a backup never names a segment whose file was not written: with the
//    folder unwritable its events go inline, and recovery loads byte-exact;
//  - every segment a backup names outlives what the session does next: a
//    purge, more strokes, a save into the document, another backup.

import { describe, test, expect, afterEach } from "./framework"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { buildDocumentFile, createDocument, openRecoveredArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { bakeTimelapseRecordings, restoreTimelapseRecordings, crashedTimelapseDir, sealTimelapsesForBackup } from "../src/app"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession,
    clearPendingTimelapses, getPendingTimelapse,
} from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import type { CanvasStrokeOpts } from "../src/magerie"
import { timelapseManifestLayout } from "./test-helpers"

const NODE = "imgSeal"
const S = 96
const SEGMENT = 64 * 1024
const FLOOR = SEGMENT / 32
const EVENT_HEAD = 44
const SEGMENT_RECORD = 68

const graph = (): Graph =>
    ({ nodes: [createGraphNode({ type: "image", id: NODE, x: 0, y: 0, params: {} as never })], connections: [] }) as unknown as Graph

// A per-test colour salt: this test's segments hash differently from any
// other test's, so no folder already holds them.
function strokeOpts(i: number, salt: number): CanvasStrokeOpts {
    return {
        size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
        color: { r: ((i * 37 + salt) % 255) / 255, g: ((i * 91 + salt * 7) % 255) / 255, b: ((i * 53 + salt * 13) % 255) / 255, a: 1 },
    }
}

function paint(s: NativeStrokeSession, layer: string, from: number, count: number, salt: number): void {
    for (let i = from; i < from + count; i++) {
        s.begin(layer, strokeOpts(i, salt))
        s.dab(10 + (i * 13) % 70, 10 + (i * 29) % 70, 9, 1, 0)
        s.dab(20 + (i * 17) % 66, 16 + (i * 23) % 66, 9, 1, 0)
        s.commit()
    }
}

/** Paint until the tail holds `bytes` or more; the next stroke index. */
function paintTail(s: NativeStrokeSession, layer: string, from: number, bytes: number, salt: number): number {
    for (let i = from; i < from + 400; i++) {
        land()
        if (s.timelapseStorage().residentBytes >= bytes) return i
        paint(s, layer, i, 1, salt)
    }
    throw new Error("the tail never grew")
}

/** Run app frames until no capture or segment write is on its way. */
function land(): void {
    for (let i = 0; i < 4000; i++) {
        magerie.forceRender()
        if (!magerie.canvas!.timelapseCaptureStats().pendingWork) return
        const t0 = Date.now()
        while (Date.now() - t0 < 1) { /* let the GPU and the workers move */ }
    }
    throw new Error("timelapse work never landed")
}

function framePixels(session: NativeStrokeSession, index: number): Uint8Array {
    const tex = session.renderTimelapseFrame(index)
    expect(tex.length).toBeGreaterThan(0)
    return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
}

/** Payload bytes a manifest carries inline. */
function inlineBytes(manifest: ArrayBuffer): number {
    const at = timelapseManifestLayout(manifest)!
    return manifest.byteLength - at.eventsAt - at.events * EVENT_HEAD
}

/** The segment hashes a manifest names. */
function namedSegments(manifest: ArrayBuffer): string[] {
    const at = timelapseManifestLayout(manifest)!
    const bytes = new Uint8Array(manifest)
    const out: string[] = []
    for (let i = 0; i < at.segments; i++) {
        const o = at.segmentsAt + i * SEGMENT_RECORD
        out.push(String.fromCharCode(...bytes.subarray(o, o + 64)))
    }
    return out
}

describe("timelapse sealed for a crash backup (#922 lane8f)", () => {
    const sessions: NativeStrokeSession[] = []
    const handles: DocumentHandle[] = []
    const dirs: string[] = []
    afterEach(() => {
        unregisterPaintSession(NODE)
        for (const s of sessions.splice(0)) s.release()
        for (const h of handles.splice(0)) h.close()
        clearPendingTimelapses()
        magerie.canvas!.setTimelapseSegmentBytes(null)
        magerie.canvas!.setTimelapseSegmentFolder(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A fake instance, <root>/{backups,timelapse}, recording into its
     *  folder (a file where `unwritable`): SEGMENT-byte segments. */
    function instance(tag: string, salt: number, unwritable = false) {
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-seal-${tag}-${Date.now()}-${salt}`)
        dirs.push(root)
        const backups = magerie.fs.join(root, "backups")
        magerie.fs.mkdir(backups, true)
        const folder = magerie.fs.join(root, "timelapse")
        if (unwritable) magerie.fs.writeFile(folder, "not a folder")
        magerie.canvas!.setTimelapseSegmentFolder(folder)
        magerie.canvas!.setTimelapseSegmentBytes(SEGMENT)
        const session = createNativeStrokeSession(S, S)!
        sessions.push(session)
        session.startTimelapseRecording()
        const layer = session.addLayer()
        registerPaintSession(NODE, session)
        return { root, backups, folder, session, layer }
    }

    /** The autosave as index.tsx runs it: seal, wait for the segment files,
     *  then a fresh manifest-only archive. */
    function backup(backups: string, tag: string): { path: string; manifest: ArrayBuffer } {
        land()
        for (let i = 0; sealTimelapsesForBackup(graph()) > 0; i++) {
            if (i > 4000) throw new Error("segment writes never landed")
            land()
        }
        const path = magerie.fs.join(backups, `doc-${tag}-${Date.now()}.mage`)
        let manifest: ArrayBuffer | null = null
        const built = buildDocumentFile(path, tag, handle => {
            handle.updateGraph(graphToDocumentGraph(graph()))
            bakeTimelapseRecordings(graph(), handle, { manifestOnly: true })
            manifest = handle.readAsset(`timelapse-${NODE}`)
            return handle.save()
        })
        if (!built.ok) throw new Error(built.error.message)
        if (!manifest) throw new Error("the archive has no manifest")
        return { path, manifest }
    }

    test("sealed for a backup, the archive's manifest inlines no bytes", () => {
        const { backups, session, layer } = instance("sealed", 11)
        paintTail(session, layer, 0, FLOOR, 11)
        const before = session.timelapseStorage().segments
        const { manifest } = backup(backups, "sealed")
        // Liveness: the backup sealed the tail.
        expect(session.timelapseStorage().segments - before).toBe(1)
        expect(inlineBytes(manifest)).toBe(0)
    })

    test("a tail under the floor stays inline: an idle backup seals nothing", () => {
        const { backups, session, layer } = instance("floor", 13)
        const next = paintTail(session, layer, 0, FLOOR, 13)
        backup(backups, "first")
        const sealed = session.timelapseStorage().segments
        expect(backup(backups, "idle").manifest.byteLength).toBeGreaterThan(0)
        paint(session, layer, next, 1, 13)
        land()
        // Liveness: a tail, under the floor.
        const tail = session.timelapseStorage().residentBytes
        expect({ tail: tail > 0, underFloor: tail < FLOOR }).toEqual({ tail: true, underFloor: true })
        const { manifest } = backup(backups, "one-stroke")
        expect({ segments: session.timelapseStorage().segments, inline: inlineBytes(manifest) > 0 })
            .toEqual({ segments: sealed, inline: true })
    })

    test("a backup never names a segment whose file was not written", () => {
        // The folder's path is a file: every segment write fails.
        const { root, backups, session, layer } = instance("unwritable", 17, true)
        magerie.canvas!.setTimelapseSegmentBytes(2 * 1024)
        paint(session, layer, 0, 24, 17)
        const { path, manifest } = backup(backups, "unwritable")
        const storage = session.timelapseStorage()
        // Liveness: segments sealed, none written.
        expect({ sealed: storage.segments > 1, written: storage.writtenSegments }).toEqual({ sealed: true, written: 0 })
        expect(namedSegments(manifest)).toEqual([])

        const relaunch = magerie.fs.join(root + "-relaunch", "timelapse")
        dirs.push(root + "-relaunch")
        magerie.canvas!.setTimelapseSegmentFolder(relaunch)
        unregisterPaintSession(NODE)
        const opened = openRecoveredArchive(path, getNodeRegistry(), null)
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value.handle)
        restoreTimelapseRecordings(opened.value.handle.document, opened.value.handle, { segmentFolder: crashedTimelapseDir(path) })
        const loaded = createNativeStrokeSession(S, S)!
        sessions.push(loaded)
        expect(loaded.loadTimelapse(getPendingTimelapse(NODE)!)).toBe(true)
        expect(loaded.timelapseFrameCount()).toBe(session.timelapseFrameCount())
        for (let i = 0; i < loaded.timelapseFrameCount(); i++) {
            expect(framePixels(loaded, i)).toEqual(framePixels(session, i))
        }
    })

    test("every segment a backup names outlives what the session does next", () => {
        const { root, backups, folder, session, layer } = instance("outlives", 19)
        magerie.canvas!.setTimelapseSegmentBytes(4 * 1024)
        paint(session, layer, 0, 30, 19)
        const named = namedSegments(backup(backups, "first").manifest)
        // Liveness: the backup names several segment files.
        expect(named.length).toBeGreaterThan(1)

        paint(session, layer, 30, 6, 19)
        session.purgeTimelapse()
        paint(session, layer, 36, 12, 19)
        const docPath = magerie.fs.join(root, "Board.mage")
        const doc = createDocument(docPath, "board")
        if (!doc.ok) throw new Error(doc.error.message)
        handles.push(doc.value)
        doc.value.updateGraph(graphToDocumentGraph(graph()))
        land()
        bakeTimelapseRecordings(graph(), doc.value)
        expect(doc.value.save().ok).toBe(true)
        backup(backups, "second")

        const missing = named.filter(hash => !magerie.fs.exists(magerie.fs.join(folder, `${hash}.tlseg`)))
        expect(missing).toEqual([])
    })
})
