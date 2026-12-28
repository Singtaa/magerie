// Saving and opening a segmented timelapse recording (#766 P1-4,
// docs/archive/design/timelapse-segments-design.md).
//
// The save writes natively: each sealed segment the document lacks as
// tlseg-<node>-<sha256>, then the v3 manifest timelapse-<node>. Opening
// imports the segments into the segment folder and parks the manifest.
// Pinned here, at a lowered seal threshold so a small canvas seals:
//  - save, reopen with the segment FILES gone, load: byte-exact replay (the
//    segments really came out of the document);
//  - a repeat save after more strokes writes only the new segments: with an
//    already-saved segment's file deleted, it still succeeds;
//  - an old single-blob (v2) recording opens and converts on the next save;
//  - a purge, then a save, removes the manifest and every segment;
//  - orphan GC keeps a live node's segments and sweeps a deleted node's;
//  - a document saves at the current schema (2.8.0 since meshes; segments
//    came with 2.7.0).

import { describe, test, expect, afterEach } from "./framework"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { createDocument, openDocumentForEdit, CURRENT_SCHEMA_VERSION } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { bakeTimelapseRecordings, restoreTimelapseRecordings } from "../src/app"
import { timelapseResumesLanded, readInlineTimelapse, writeTimelapseBlob } from "./test-helpers"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession,
    clearPendingTimelapses, getPendingTimelapse,
} from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import type { CanvasStrokeOpts } from "../src/magerie"

const NODE = "imgSeg"
const SEAL = 4 * 1024
const NO_SEAL = 1024 * 1024 * 1024

function imageGraph(): Graph {
    const node = createGraphNode({ type: "image", id: NODE, x: 0, y: 0, params: {} as never })
    return { nodes: [node], connections: [] } as unknown as Graph
}

const strokeOpts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

function paint(session: NativeStrokeSession, layer: string, from: number, n: number): void {
    for (let i = from; i < from + n; i++) {
        session.begin(layer, strokeOpts(i))
        session.dab(8 + (i * 13) % 48, 8 + (i * 29) % 48, 6, 1, 0)
        session.commit()
    }
}

function framePixels(render: (i: number) => string, index: number): Uint8Array {
    const tex = render(index)
    expect(tex.length).toBeGreaterThan(0)
    return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
}

function segmentAssets(handle: DocumentHandle): string[] {
    return handle.document.assets.filter(a => a.type === "timelapseSegment").map(a => a.id).sort()
}

function newDocPath(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-segments-test")
    magerie.fs.mkdir(dir, true)
    return magerie.fs.join(dir, `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`)
}

function deleteSegmentFile(assetId: string): void {
    const hash = assetId.slice(-64)
    const path = magerie.fs.join(magerie.canvas!.timelapseSegments().folder, `${hash}.tlseg`)
    if (magerie.fs.exists(path)) magerie.fs.delete(path)
    expect(magerie.fs.exists(path)).toBe(false)
}

describe("timelapse segments in the document (#766 P1-4)", () => {
    const sessions: NativeStrokeSession[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        unregisterPaintSession(NODE)
        for (const s of sessions.splice(0)) s.release()
        for (const h of handles.splice(0)) h.close()
        clearPendingTimelapses()
        magerie.canvas!.setTimelapseSegmentBytes(null)
    })

    function recordSession(sealBytes: number, strokes: number): { session: NativeStrokeSession; layer: string } {
        magerie.canvas!.setTimelapseSegmentBytes(sealBytes)
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        session.startTimelapseRecording()
        const layer = session.addLayer()
        paint(session, layer, 0, strokes)
        expect(session.timelapseFrameCount()).toBe(strokes + 1)
        return { session, layer }
    }

    function saveNew(tag: string, session: NativeStrokeSession): { path: string; handle: DocumentHandle } {
        const path = newDocPath(tag)
        const created = createDocument(path, tag)
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        handles.push(handle)
        handle.updateGraph(graphToDocumentGraph(imageGraph()))
        registerPaintSession(NODE, session)
        bakeTimelapseRecordings(imageGraph(), handle)
        handle.gcOrphanAssets()
        const saved = handle.save()
        if (!saved.ok) throw new Error(saved.error.message)
        return { path, handle }
    }

    function reopen(path: string): DocumentHandle {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value)
        return opened.value
    }

    test("save, reopen without the segment files, load: byte-exact", () => {
        const plain = recordSession(NO_SEAL, 30).session
        const { session } = recordSession(SEAL, 30)
        const { path, handle } = saveNew("roundtrip", session)
        const segs = segmentAssets(handle)
        expect(segs.length).toBe(session.timelapseStorage().segments)
        expect(segs.length).toBeGreaterThan(1)
        expect(handle.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(CURRENT_SCHEMA_VERSION).toBe("2.11.0")
        // The manifest is small: the segments carry the bytes.
        const manifest = handle.readAsset(`timelapse-${NODE}`)!
        expect(manifest.byteLength).toBeLessThan(session.timelapseByteSize())
        expect(new DataView(manifest).getUint32(4, true)).toBe(4)
        handle.close()
        handles.splice(handles.indexOf(handle), 1)

        // The files go: only the document can bring the segments back.
        unregisterPaintSession(NODE)
        for (const id of segs) deleteSegmentFile(id)

        const opened = reopen(path)
        restoreTimelapseRecordings(opened.document, opened)
        const parked = getPendingTimelapse(NODE)
        expect(parked !== undefined).toBe(true)
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const loaded = createNativeStrokeSession(64, 64)!
        sessions.push(loaded)
        expect(loaded.loadTimelapse(parked!)).toBe(true)
        expect(loaded.timelapseFrameCount()).toBe(plain.timelapseFrameCount())
        for (let i = 0; i < plain.timelapseFrameCount(); i++) {
            expect(framePixels(j => loaded.renderTimelapseFrame(j), i)).toEqual(framePixels(j => plain.renderTimelapseFrame(j), i))
        }
    })

    test("a repeat save writes only the new segments", () => {
        const { session, layer } = recordSession(SEAL, 20)
        const { handle } = saveNew("repeat", session)
        const before = segmentAssets(handle)
        expect(before.length).toBeGreaterThan(1)
        // If the save rewrote a segment the document already has, it would
        // read it from the folder and fail on this one.
        deleteSegmentFile(before[0])

        paint(session, layer, 20, 20)
        expect(session.timelapseFrameCount()).toBe(41)
        bakeTimelapseRecordings(imageGraph(), handle)
        expect(handle.save().ok).toBe(true)
        const after = segmentAssets(handle)
        expect(after.length).toBeGreaterThan(before.length)
        for (const id of before) expect(after.includes(id)).toBe(true)
        expect(after.length).toBe(session.timelapseStorage().segments)
    })

    test("an old single-blob recording opens and converts on the next save", async () => {
        const plain = recordSession(NO_SEAL, 24).session
        // Serialize writes a v4 manifest now: the v2 blob a build before
        // segments wrote, from its events.
        const blob = writeTimelapseBlob(readInlineTimelapse(plain.serializeTimelapse()!)!, 2)
        const path = newDocPath("v2")
        const created = createDocument(path, "v2")
        if (!created.ok) throw new Error(created.error.message)
        const old = created.value
        old.updateGraph(graphToDocumentGraph(imageGraph()))
        const buf = blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) as ArrayBuffer
        expect(old.writeAsset(`timelapse-${NODE}`, "timelapse", buf)).toBe(true)
        expect(old.save().ok).toBe(true)
        old.close()

        const opened = reopen(path)
        restoreTimelapseRecordings(opened.document, opened)
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        registerPaintSession(NODE, session)   // brings the parked v2 blob in
        expect(await timelapseResumesLanded([NODE])).toBe(true)
        expect(session.timelapseFrameCount()).toBe(plain.timelapseFrameCount())
        bakeTimelapseRecordings(imageGraph(), opened)
        expect(opened.save().ok).toBe(true)
        const manifest = opened.readAsset(`timelapse-${NODE}`)!
        expect(new DataView(manifest).getUint32(4, true)).toBe(4)
        expect(segmentAssets(opened).length).toBeGreaterThan(1)
        for (let i = 0; i < plain.timelapseFrameCount(); i++) {
            expect(framePixels(j => session.renderTimelapseFrame(j), i)).toEqual(framePixels(j => plain.renderTimelapseFrame(j), i))
        }
    })

    test("purge then save removes the manifest and every segment", () => {
        const { session } = recordSession(SEAL, 20)
        const { handle } = saveNew("purge", session)
        expect(segmentAssets(handle).length).toBeGreaterThan(1)
        session.purgeTimelapse()
        expect(session.timelapseFrameCount()).toBe(0)
        bakeTimelapseRecordings(imageGraph(), handle)
        expect(handle.hasAsset(`timelapse-${NODE}`)).toBe(false)
        expect(segmentAssets(handle)).toEqual([])
    })

    test("orphan GC keeps a live node's segments and sweeps a deleted node's", () => {
        const { session } = recordSession(SEAL, 20)
        const { handle } = saveNew("gc", session)
        const segs = segmentAssets(handle)
        expect(segs.length).toBeGreaterThan(1)
        handle.gcOrphanAssets()
        expect(segmentAssets(handle)).toEqual(segs)
        handle.updateGraph(graphToDocumentGraph({ nodes: [], connections: [] } as unknown as Graph))
        const removed = handle.gcOrphanAssets()
        for (const id of segs) expect(removed.includes(id)).toBe(true)
        expect(segmentAssets(handle)).toEqual([])
    })
})
