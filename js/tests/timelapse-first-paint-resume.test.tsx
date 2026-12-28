// The first paint on a canvas whose recording is parked in its document never
// waits on reading it (a first-stroke hang on Windows, a .mage on another
// machine over SMB, every launch since #766 P1-4). The recording is copied
// into the segment folder off the main thread and goes ahead of the strokes
// made meanwhile. Every test runs on a slow store, as a document on a
// network share is: each asset read waits READ_DELAY_MS first, on the main
// thread and the copy's worker alike. Pinned here:
//  - the first stroke returns before a single read could, at every launch;
//  - the recording lands ahead of it, byte for byte what a load at the first
//    paint gave, the new part's Base dropped;
//  - a stale recording keeps that Base, as the Bridge a restart records;
//  - a save while it is on its way holds all of it, and the next launch's
//    first stroke does not wait either;
//  - an autosave defers until it lands; one that cannot wait settles it, and
//    a crash then recovers all of it with the original deleted;
//  - a purge while it is on its way drops it with the log;
//  - the Timelapse node shows the parked recording until it lands.

import React from "react"
import { describe, test, expect, afterEach, flushAll, mountWithProviders, getText, settle } from "./framework"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { videoTimelapseNode } from "../src/nodes"
import type { GraphNode } from "../src/node-graph/types"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { bakeTimelapseRecordings, restoreTimelapseRecordings, copyParkedTimelapseSegments } from "../src/app"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses,
    hasPendingTimelapse, isTimelapseResuming, armTimelapseRecording, offerTimelapseSources,
} from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import { timelapseInfosLanded } from "./test-helpers"
import type { CanvasStrokeOpts } from "../src/magerie"

const NODE = "imgA"
const PICTURE = "picture-imgA.png"
const SEAL = 1024
const STROKES = 12
const READ_DELAY_MS = 200
// Under one read: the first stroke reads nothing from the document.
const FIRST_STROKE_BUDGET_MS = 150

function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: NODE, x: 0, y: 0, params: {} as never })], connections: [] } as unknown as Graph
}

const strokeOpts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

function stroke(session: NativeStrokeSession, layer: string, seed: number): void {
    session.begin(layer, strokeOpts(seed))
    session.dab(8 + (seed * 13) % 48, 8 + (seed * 29) % 48, 6, 1, 0)
    session.commit()
}

function frames(session: NativeStrokeSession): Uint8Array[] {
    const out: Uint8Array[] = []
    for (let i = 0; i < session.timelapseFrameCount(); i++) {
        const tex = session.renderTimelapseFrame(i)
        expect(tex.length).toBeGreaterThan(0)
        out.push(new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data))
    }
    return out
}

function sameFrames(a: Uint8Array[], b: Uint8Array[]): boolean {
    if (a.length !== b.length) return false
    for (let f = 0; f < a.length; f++) {
        if (a[f].length !== b[f].length) return false
        for (let i = 0; i < a[f].length; i++) if (a[f][i] !== b[f][i]) return false
    }
    return true
}

const dir = () => {
    const d = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-resume-test")
    magerie.fs.mkdir(d, true)
    return d
}
const unique = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`

/** A fresh, empty segment folder: a new launch's. */
function freshFolder(): string {
    const f = magerie.fs.join(dir(), unique("segs"))
    magerie.fs.mkdir(f, true)
    magerie.canvas!.setTimelapseSegmentFolder(f)
    return f
}

function timelapseNode(): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x: 40, y: 40,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height, label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        params: videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>,
    } as unknown as GraphNode
}

// The node reads the session registry and the parked recordings at render,
// so the host re-renders on demand.
let rerenderHost: (() => void) | null = null
function NodeHost() {
    const [, setTick] = React.useState(0)
    rerenderHost = () => setTick(t => t + 1)
    return (
        <VideoTimelapseNode node={timelapseNode()} getScale={() => 1} isSelected={false} upstreamImageId={NODE}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />
    )
}

function coverage(): string {
    rerenderHost!()
    flushAll()
    return getText("timelapse-coverage-tl1")
}

interface Board {
    path: string
    /** The session that recorded it, still recording: the reference. */
    ref: NativeStrokeSession
    refLayer: string
    segments: number
}

describe("the first paint does not wait on a parked recording", () => {
    const sessions: NativeStrokeSession[] = []
    const handles: DocumentHandle[] = []
    const paths: string[] = []
    afterEach(async () => {
        magerie.blobstore!.setReadDelayForTests(null)
        try {
            // A copy still running would hold a worker into the next test.
            await settle("the segment copies", () => paths.every(p => magerie.canvas!.copyTimelapseSegments(p, NODE) !== "running"))
        } finally {
            paths.splice(0)
            unregisterPaintSession(NODE)
            for (const s of sessions.splice(0)) s.release()
            for (const h of handles.splice(0)) h.close()
            clearPendingTimelapses()
            magerie.canvas!.setTimelapseSegmentBytes(null)
            magerie.canvas!.setTimelapseSegmentFolder(null)
        }
    })

    function reopen(path: string): DocumentHandle {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value)
        paths.push(path)
        restoreTimelapseRecordings(opened.value.document, opened.value)
        return opened.value
    }

    function close(handle: DocumentHandle): void {
        handle.close()
        handles.splice(handles.indexOf(handle), 1)
    }

    /** Every read from here on waits; liveness: one does. */
    function slowStore(handle: DocumentHandle): void {
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        const t0 = Date.now()
        magerie.blobstore!.countThreadIoForTests(true)
        expect(handle.readAsset(PICTURE) !== null).toBe(true)
        expect(Date.now() - t0).toBeGreaterThanOrEqual(READ_DELAY_MS - 5)
        // Liveness for the count the first paint asserts is zero.
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        expect(io.statements).toBeGreaterThan(0)
        expect(io.readBytes).toBeGreaterThan(0)
    }

    /** As usePainting makes a session at the first paint: the canvas shows
     *  the board's pixels (here the reference's), then the session
     *  registers, arms and is offered the node's pictures; then one stroke.
     *  Returns how long all of it took. */
    function firstPaint(board: Board, handle: DocumentHandle, seed: number): { session: NativeStrokeSession; layer: string; ms: number } {
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        const layer = session.addLayer()
        expect(magerie.canvas!.clonePixels(board.ref.canvasId, board.refLayer, session.canvasId, layer)).toBe(true)
        const t0 = Date.now()
        magerie.blobstore!.countThreadIoForTests(true)
        registerPaintSession(NODE, session)
        armTimelapseRecording(session, {})
        offerTimelapseSources(session, [PICTURE], handle)
        stroke(session, layer, seed)
        const ms = Date.now() - t0
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        // Not one statement on the main thread, cached or not.
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        return { session, layer, ms }
    }

    /** Record the node, optionally pause and paint on unrecorded (a stale
     *  log), and save a document holding the recording in many segments. */
    function savedBoard(options: { stale?: boolean } = {}): Board {
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const ref = createNativeStrokeSession(64, 64)!
        sessions.push(ref)
        ref.startTimelapseRecording()
        const refLayer = ref.addLayer()
        for (let i = 0; i < STROKES; i++) stroke(ref, refLayer, i)
        if (options.stale) {
            ref.stopTimelapseRecording()
            for (let i = 0; i < 3; i++) stroke(ref, refLayer, 500 + i)
            expect(ref.timelapseIsStale()).toBe(true)
        }
        registerPaintSession(NODE, ref)
        const path = magerie.fs.join(dir(), `${unique("board")}.mage`)
        const created = createDocument(path, "resume")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        // A picture the node shows: the first paint offers it.
        expect(handle.writeAsset(PICTURE, "importedImage", new Uint8Array(32 * 1024).fill(7).buffer)).toBe(true)
        handle.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), handle)
        const saved = handle.save()
        if (!saved.ok) throw new Error(saved.error.message)
        const segments = handle.document.assets.filter(a => a.type === "timelapseSegment").length
        // Liveness: a load at the first paint would make many slow reads.
        expect(segments).toBeGreaterThanOrEqual(4)
        handle.close()
        unregisterPaintSession(NODE)
        return { path, ref, refLayer, segments }
    }

    test("the first stroke does not wait, and the recording lands ahead of it byte for byte", async () => {
        const board = savedBoard()
        freshFolder()
        const opened = reopen(board.path)
        slowStore(opened)
        const { session, ms } = firstPaint(board, opened, 900)
        expect(ms).toBeLessThan(FIRST_STROKE_BUDGET_MS)
        // Liveness: the stroke beat the copy.
        expect(isTimelapseResuming(NODE)).toBe(true)
        // The autosave waits for it, as for any parked copy.
        expect(copyParkedTimelapseSegments()).toBe(false)
        stroke(board.ref, board.refLayer, 900)

        await settle("!isTimelapseResuming(NODE)", () => !isTimelapseResuming(NODE), { budgetMs: 20000 })
        expect(hasPendingTimelapse(NODE)).toBe(false)
        expect(copyParkedTimelapseSegments()).toBe(true)
        const want = frames(board.ref)
        // The new part's Base went: the parked log ended on those pixels.
        expect(session.timelapseFrameCount()).toBe(want.length)
        expect(sameFrames(frames(session), want)).toBe(true)
        expect(session.timelapseIsStale()).toBe(false)
    })

    test("a stale recording keeps the new part's Base, as the Bridge a restart records", async () => {
        const board = savedBoard({ stale: true })
        freshFolder()
        const opened = reopen(board.path)
        slowStore(opened)
        const { session, ms } = firstPaint(board, opened, 901)
        expect(ms).toBeLessThan(FIRST_STROKE_BUDGET_MS)
        expect(isTimelapseResuming(NODE)).toBe(true)
        // The reference as a load at the first paint left it: restarting a
        // stale log records the Bridge, then the stroke.
        const parkedFrames = board.ref.timelapseFrameCount()
        board.ref.startTimelapseRecording()
        stroke(board.ref, board.refLayer, 901)

        await settle("!isTimelapseResuming(NODE)", () => !isTimelapseResuming(NODE), { budgetMs: 20000 })
        const want = frames(board.ref)
        expect(want.length).toBe(parkedFrames + 2)
        expect(sameFrames(frames(session), want)).toBe(true)
        expect(session.timelapseIsStale()).toBe(false)
    })

    test("a save while it is on its way holds all of it, and the next launch's first stroke does not wait either", async () => {
        const board = savedBoard()
        freshFolder()
        const opened = reopen(board.path)
        slowStore(opened)
        const { session } = firstPaint(board, opened, 902)
        stroke(board.ref, board.refLayer, 902)
        // Liveness: the save meets it on its way.
        expect(isTimelapseResuming(NODE)).toBe(true)
        opened.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), opened)
        opened.gcOrphanAssets()
        expect(opened.save().ok).toBe(true)
        expect(isTimelapseResuming(NODE)).toBe(false)
        expect(sameFrames(frames(session), frames(board.ref))).toBe(true)
        close(opened)
        unregisterPaintSession(NODE)

        // The next launch: a segment folder of its own, the same slow store.
        freshFolder()
        const again = reopen(board.path)
        const second = firstPaint(board, again, 903)
        expect(second.ms).toBeLessThan(FIRST_STROKE_BUDGET_MS)
        expect(isTimelapseResuming(NODE)).toBe(true)
        stroke(board.ref, board.refLayer, 903)
        await settle("!isTimelapseResuming(NODE)", () => !isTimelapseResuming(NODE), { budgetMs: 20000 })
        expect(sameFrames(frames(second.session), frames(board.ref))).toBe(true)
    })

    test("an autosave that cannot wait settles it, and a crash then recovers all of it", async () => {
        const board = savedBoard()
        const folder = freshFolder()
        const opened = reopen(board.path)
        slowStore(opened)
        firstPaint(board, opened, 904)
        stroke(board.ref, board.refLayer, 904)
        // The autosave defers on it: its archive names this folder's segments.
        expect(copyParkedTimelapseSegments()).toBe(false)
        // Past the defer cap (mustComplete) it does not wait: the archive's
        // bake settles it inline, and the archive holds the manifest only.
        const archivePath = magerie.fs.join(dir(), `${unique("archive")}.mage`)
        const archive = createDocument(archivePath, "resume-archive")
        if (!archive.ok) throw new Error(archive.error.message)
        archive.value.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), archive.value, { manifestOnly: true })
        expect(archive.value.save().ok).toBe(true)
        expect(isTimelapseResuming(NODE)).toBe(false)
        expect(archive.value.document.assets.some(a => a.id === `timelapse-${NODE}`)).toBe(true)
        expect(archive.value.document.assets.some(a => a.type === "timelapseSegment")).toBe(false)
        archive.value.close()

        // The crash, then the user deletes the original.
        close(opened)
        unregisterPaintSession(NODE)
        clearPendingTimelapses()
        magerie.fs.delete(board.path)
        expect(magerie.fs.exists(board.path)).toBe(false)

        // The next launch recovers the archive, with the crashed folder.
        freshFolder()
        const recovered = openDocumentForEdit(archivePath, getNodeRegistry())
        if (!recovered.ok) throw new Error(recovered.error.message)
        handles.push(recovered.value)
        paths.push(archivePath)
        restoreTimelapseRecordings(recovered.value.document, recovered.value, { segmentFolder: folder })
        const back = firstPaint(board, recovered.value, 905)
        expect(back.ms).toBeLessThan(FIRST_STROKE_BUDGET_MS)
        stroke(board.ref, board.refLayer, 905)
        await settle("!isTimelapseResuming(NODE)", () => !isTimelapseResuming(NODE), { budgetMs: 20000 })
        expect(sameFrames(frames(back.session), frames(board.ref))).toBe(true)
    })

    test("the autosave's copy of a file that holds another recording than the document names is not done", async () => {
        const board = savedBoard()
        freshFolder()
        paths.push(board.path)
        // A hash no manifest in the file has: the file changed under the
        // document (another writer, a stale copy of a share file).
        const notNamed = "0".repeat(64)
        await settle("the copy against an unnamed manifest to end", () => magerie.canvas!.copyTimelapseSegments(board.path, NODE, "", notNamed) !== "running", { budgetMs: 20000 })
        // Target: every segment copied, but of a manifest the document does
        // not name, so not "done".
        expect(magerie.canvas!.copyTimelapseSegments(board.path, NODE, "", notNamed)).toBe("failed")
        // Liveness: the same copy through the autosave, with the hash the
        // reopened document names, is done.
        const other = savedBoard()
        reopen(other.path)
        await settle("the autosave's copy of the parked recording", () => copyParkedTimelapseSegments(), { budgetMs: 20000 })
        expect(magerie.canvas!.copyTimelapseSegments(other.path, NODE)).toBe("done")
    })

    test("a purge while it is on its way drops it with the log", async () => {
        const board = savedBoard()
        freshFolder()
        const opened = reopen(board.path)
        slowStore(opened)
        const { session } = firstPaint(board, opened, 906)
        expect(isTimelapseResuming(NODE)).toBe(true)
        session.purgeTimelapse()
        expect(isTimelapseResuming(NODE)).toBe(false)
        expect(hasPendingTimelapse(NODE)).toBe(false)
        // The copy landing later puts nothing back.
        await settle("magerie.canvas!.copyTimelapseSegments(board.path, NODE) !== 'running'", () => magerie.canvas!.copyTimelapseSegments(board.path, NODE) !== "running", { budgetMs: 20000 })
        expect(session.timelapseFrameCount()).toBe(0)
        // And the next save deletes the recording.
        magerie.blobstore!.setReadDelayForTests(null)
        opened.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), opened)
        opened.gcOrphanAssets()
        expect(opened.save().ok).toBe(true)
        expect(opened.document.assets.some(a => a.id === `timelapse-${NODE}`)).toBe(false)
    })

    test("the Timelapse node shows the parked recording until it lands", async () => {
        // Mounting resets the native world, so it comes before any session.
        mountWithProviders(<NodeHost />)
        flushAll()
        const board = savedBoard()
        const parked = board.ref.timelapseFrameCount()
        freshFolder()
        const opened = reopen(board.path)
        // Read off the main thread (timelapse-reads-off-main.test).
        expect(await timelapseInfosLanded([NODE])).toBe(true)
        expect(coverage()).toBe(`Covers the whole session (${parked - 1} steps)`)
        slowStore(opened)
        firstPaint(board, opened, 907)
        expect(isTimelapseResuming(NODE)).toBe(true)
        // Not the new part alone (its Base and one stroke).
        expect(coverage()).toBe(`Covers the whole session (${parked - 1} steps)`)
        await settle("!isTimelapseResuming(NODE)", () => !isTimelapseResuming(NODE), { budgetMs: 20000 })
        expect(coverage()).toBe(`Covers the whole session (${parked} steps)`)
    })
})
