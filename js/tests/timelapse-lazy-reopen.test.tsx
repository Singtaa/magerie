// A reopened document's recordings stay in the document until asked for
// (#766 P2-5).
//
// A reopen used to copy every segment of every recording into the segment
// folder and park each manifest (with the unsealed tail, up to ~8 MB) in the
// JS heap, used or not: at 2048^2, three 300-stroke recordings held 8.5 MB in
// JS and copied 106 MB per open. Now a reopen parks a source per recording,
// and the recording loads at its first use. Pinned here:
//  - a reopen holds no bytes and copies no segment;
//  - the first paint brings the recording in, byte-exact (off the main
//    thread, timelapse-first-paint-resume.test);
//  - a save into the same document writes nothing for it and keeps it;
//  - a Save As carries it: the new document holds every asset and becomes
//    its owner, so it still loads with the old document closed;
//  - the first autosave copies the segments off the main thread, deferring
//    until they land, and a crash after it recovers every recording with
//    the original document deleted;
//  - an autosave that cannot wait (mustComplete) copies inline.

import React from "react"
import { describe, test, expect, afterEach, flushAll, mountWithProviders, getText, settle } from "./framework"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { videoTimelapseNode } from "../src/nodes"
import type { GraphNode } from "../src/node-graph/types"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { createDocument, openDocumentForEdit, openRecoveredArchive } from "../src/document"
import type { DocumentHandle, RecoveredArchive } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import {
    bakeTimelapseRecordings, restoreTimelapseRecordings, copyParkedTimelapseSegments, crashedTimelapseDir, recoveryGapsText,
} from "../src/app"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses,
    hasPendingTimelapse, pendingTimelapseByteSize, getPendingTimelapseSource,
    getPendingTimelapseInfo,
} from "../src/canvas"
import { parkRecordingsFromDocument, timelapseResumesLanded, timelapseInfosLanded } from "./test-helpers"
import type { NativeStrokeSession } from "../src/canvas"
import type { CanvasStrokeOpts } from "../src/magerie"

const NODES = ["imgA", "imgB"]
const SEAL = 4 * 1024
const STROKES = 24

function graph(): Graph {
    return { nodes: NODES.map((id, i) => createGraphNode({ type: "image", id, x: i * 300, y: 0, params: {} as never })), connections: [] } as unknown as Graph
}

const strokeOpts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

function paint(session: NativeStrokeSession, layer: string, seed: number): void {
    for (let i = 0; i < STROKES; i++) {
        session.begin(layer, strokeOpts(i + seed))
        session.dab(8 + ((i + seed) * 13) % 48, 8 + ((i + seed) * 29) % 48, 6, 1, 0)
        session.commit()
    }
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
    const d = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-lazy-test")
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

/** A session instance as the app lays it out: segments in
 *  `<root>/timelapse`, the autosave archive in `<root>/backups`. */
function freshInstance(): { folder: string; archivePath: string } {
    const root = magerie.fs.join(dir(), unique("instance"))
    const folder = magerie.fs.join(root, "timelapse")
    magerie.fs.mkdir(folder, true)
    magerie.fs.mkdir(magerie.fs.join(root, "backups"), true)
    magerie.canvas!.setTimelapseSegmentFolder(folder)
    return { folder, archivePath: magerie.fs.join(magerie.fs.join(root, "backups"), "doc.mage") }
}

function segmentFiles(folder: string): number {
    const list = magerie.fs.readDir(folder)
    return list.ok ? list.value.filter(e => e.name.endsWith(".tlseg")).length : 0
}

type Shape = { frames: number; byteSize: number; times: number[] }

function timelapseNode(params: Record<string, unknown>): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x: 40, y: 40,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height, label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        params: { ...(videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>), ...params },
    } as unknown as GraphNode
}

// The node reads the session registry and the parked recordings at render,
// so the host re-renders on demand; the node itself can change between.
let rerenderHost: (() => void) | null = null
function NodeHost({ host }: { host: { node: GraphNode } }) {
    const [, setTick] = React.useState(0)
    rerenderHost = () => setTick(t => t + 1)
    return (
        <VideoTimelapseNode node={host.node} getScale={() => 1} isSelected={false} upstreamImageId="imgA"
            chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />
    )
}

describe("timelapse recordings stay in the document until asked for (#766 P2-5)", () => {
    const sessions: NativeStrokeSession[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const id of NODES) unregisterPaintSession(id)
        for (const s of sessions.splice(0)) s.release()
        for (const h of handles.splice(0)) h.close()
        clearPendingTimelapses()
        magerie.canvas!.setTimelapseSegmentBytes(null)
        magerie.canvas!.setTimelapseSegmentFolder(null)
    })

    function reopen(path: string): DocumentHandle {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value)
        restoreTimelapseRecordings(opened.value.document, opened.value)
        return opened.value
    }

    /** The autosave's archive: no segments, each parked manifest by name. */
    function autosave(archivePath: string): void {
        const archive = createDocument(archivePath, "lazy-archive")
        if (!archive.ok) throw new Error(archive.error.message)
        archive.value.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), archive.value, { manifestOnly: true })
        expect(archive.value.save().ok).toBe(true)
        const types = archive.value.document.assets.map(a => a.type)
        expect(types.includes("timelapseSegment")).toBe(false)
        expect(types.filter(t => t === "timelapseRef").length).toBe(NODES.length)
        archive.value.close()
    }

    /** The next launch's Restore of a crashed instance's archive. */
    function recover(archivePath: string): RecoveredArchive["missing"] {
        const opened = openRecoveredArchive(archivePath, getNodeRegistry(), null)
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value.handle)
        restoreTimelapseRecordings(opened.value.handle.document, opened.value.handle, { segmentFolder: crashedTimelapseDir(archivePath) })
        return opened.value.missing
    }

    /** A session for `id`, once its recording has landed in it. */
    async function firstPaint(id: string): Promise<NativeStrokeSession> {
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        registerPaintSession(id, session)
        expect(await timelapseResumesLanded([id])).toBe(true)
        return session
    }

    test("a reopen holds no bytes and copies no segment", () => {
        const { path, recorded } = savedBoard()
        const folder = freshFolder()
        reopen(path)
        for (const id of NODES) {
            expect(hasPendingTimelapse(id)).toBe(true)
            expect(getPendingTimelapseSource(id) !== undefined).toBe(true)
        }
        expect(segmentFiles(folder)).toBe(0)
        // The History popover's size is the recording's, not its manifest's.
        const sizes = NODES.reduce((t, id) => t + pendingTimelapseByteSize(id), 0)
        expect(sizes).toBeGreaterThan(recorded / 2)
    })

    test("the first paint loads it, byte-exact", async () => {
        const { path, want } = savedBoard()
        const folder = freshFolder()
        reopen(path)
        const session = await firstPaint(NODES[1])
        expect(hasPendingTimelapse(NODES[1])).toBe(false)
        expect(sameFrames(frames(session), want.get(NODES[1])!)).toBe(true)
        // Only what was asked for came into the folder: the other node's
        // recording is still parked in the document.
        expect(segmentFiles(folder)).toBeGreaterThan(0)
        expect(hasPendingTimelapse(NODES[0])).toBe(true)
    })

    test("a save into the same document writes nothing for it and keeps it", async () => {
        const { path, want } = savedBoard()
        const folder = freshFolder()
        const opened = reopen(path)
        const before = opened.document.assets.map(a => `${a.id}:${a.hash}`).sort().join(",")
        opened.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), opened)
        opened.gcOrphanAssets()
        expect(opened.save().ok).toBe(true)
        expect(opened.document.assets.map(a => `${a.id}:${a.hash}`).sort().join(",")).toBe(before)
        expect(segmentFiles(folder)).toBe(0)
        opened.close()
        handles.splice(handles.indexOf(opened), 1)

        freshFolder()
        reopen(path)
        expect(sameFrames(frames(await firstPaint(NODES[0])), want.get(NODES[0])!)).toBe(true)
    })

    test("a Save As carries it: the new document owns it once the old one closes", async () => {
        const { path, want } = savedBoard()
        const folder = freshFolder()
        const old = reopen(path)
        // useDocumentSave's Save As: every asset into the new document, the
        // old handle closed, then the bakes into the new one.
        const asPath = magerie.fs.join(dir(), `${unique("saveas")}.mage`)
        const created = createDocument(asPath, "lazy-as")
        if (!created.ok) throw new Error(created.error.message)
        const next = created.value
        handles.push(next)
        for (const asset of old.document.assets) {
            const data = old.readAsset(asset.id)
            if (data) next.writeAsset(asset.id, asset.type, data)
        }
        old.close()
        handles.splice(handles.indexOf(old), 1)
        next.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), next)
        next.gcOrphanAssets()
        expect(next.save().ok).toBe(true)
        expect(segmentFiles(folder)).toBe(0)
        // The old document is gone too: the recording loads from the new one.
        magerie.fs.delete(path)
        expect(sameFrames(frames(await firstPaint(NODES[0])), want.get(NODES[0])!)).toBe(true)
    })

    // A document that lost a segment (saved by a build with the restored-
    // recording bug, golden --crash A): its copy fails. A failed copy is
    // left to the save; it used to start again on every ask, so every
    // autosave deferred on "still copying" until the forced bake (golden
    // --crash B) and re-read the whole file each tick.
    test("a copy that fails stays failed: the autosave stops waiting for it", async () => {
        const { path } = savedBoard()
        const edit = openDocumentForEdit(path, getNodeRegistry())
        if (!edit.ok) throw new Error(edit.error.message)
        const seg = edit.value.document.assets.find(x => x.type === "timelapseSegment")!
        edit.value.deleteAsset(seg.id)
        expect(edit.value.save().ok).toBe(true)
        expect(edit.value.document.assets.some(x => x.id === seg.id)).toBe(false)
        edit.value.close()

        freshFolder()
        reopen(path)
        expect(copyParkedTimelapseSegments()).toBe(false)   // liveness: a copy started
        await settle("copyParkedTimelapseSegments()", () => copyParkedTimelapseSegments(), { budgetMs: 3000 })
    })

    test("the first autosave copies off the main thread; a crash then recovers with the original deleted", async () => {
        const { path, want } = savedBoard()
        const crashed = freshInstance()
        const opened = reopen(path)
        // The copy runs on the task queue: the first ask is still running.
        expect(copyParkedTimelapseSegments()).toBe(false)
        await settle("copyParkedTimelapseSegments()", () => copyParkedTimelapseSegments(), { budgetMs: 10000 })
        expect(segmentFiles(crashed.folder)).toBeGreaterThan(0)
        autosave(crashed.archivePath)

        // The crash, then the user deletes the original.
        opened.close()
        handles.splice(handles.indexOf(opened), 1)
        clearPendingTimelapses()
        magerie.fs.delete(path)
        expect(magerie.fs.exists(path)).toBe(false)

        // The next launch: an empty folder of its own; recovery names the
        // crashed session's.
        freshFolder()
        expect(recover(crashed.archivePath)).toEqual({ layers: 0, recordings: 0, assets: 0 })
        for (const id of NODES) {
            expect(sameFrames(frames(await firstPaint(id)), want.get(id)!)).toBe(true)
        }
    })

    test("a manifest gone from the crashed folder: the board recovers without that recording, and says so", async () => {
        const { path, want } = savedBoard()
        const crashed = freshInstance()
        const opened = reopen(path)
        await settle("copyParkedTimelapseSegments()", () => copyParkedTimelapseSegments(), { budgetMs: 10000 })
        autosave(crashed.archivePath)
        const lost = opened.document.assets.find(a => a.id === `timelapse-${NODES[0]}`)!.hash
        opened.close()
        handles.splice(handles.indexOf(opened), 1)
        clearPendingTimelapses()
        const manifest = magerie.fs.join(crashed.folder, `${lost}.tlman`)
        expect(magerie.fs.exists(manifest)).toBe(true)
        magerie.fs.delete(manifest)

        freshFolder()
        const missing = recover(crashed.archivePath)
        expect(missing).toEqual({ layers: 0, recordings: 1, assets: 0 })
        expect(recoveryGapsText(missing)).toBe("1 recording couldn't be restored.")
        expect(hasPendingTimelapse(NODES[0])).toBe(false)
        expect(hasPendingTimelapse(NODES[1])).toBe(true)
        expect(sameFrames(frames(await firstPaint(NODES[1])), want.get(NODES[1])!)).toBe(true)
    })

    test("a document whose path holds # and % still copies in the background", async () => {
        // The copy opens the .mage as a SQLite URI, where those characters
        // end or escape the path: unescaped, the copy failed every time.
        const { path } = savedBoard()
        const odd = magerie.fs.join(dir(), `${unique("odd")} #1 100%.mage`)
        const bytes = magerie.fs.readFileBuffer(path)
        expect(bytes.ok).toBe(true)
        if (bytes.ok) magerie.fs.writeFileBuffer(odd, bytes.value)
        const folder = freshFolder()
        reopen(odd)
        await settle("copyParkedTimelapseSegments()", () => copyParkedTimelapseSegments(), { budgetMs: 10000 })
        expect(segmentFiles(folder)).toBeGreaterThan(0)
    })

    test("an autosave that cannot wait copies inline", () => {
        const { path } = savedBoard()
        const folder = freshFolder()
        reopen(path)
        const archivePath = magerie.fs.join(dir(), `${unique("archive-now")}.mage`)
        const archive = createDocument(archivePath, "lazy-archive-now")
        if (!archive.ok) throw new Error(archive.error.message)
        handles.push(archive.value)
        archive.value.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), archive.value, { manifestOnly: true })
        expect(archive.value.save().ok).toBe(true)
        for (const id of NODES) expect(archive.value.document.assets.some(a => a.id === `timelapse-${id}`)).toBe(true)
        expect(segmentFiles(folder)).toBeGreaterThan(0)
    })

    test("the Timelapse node of a reopened canvas shows its recording, and a bake from before is not stale (#766 P2-7)", async () => {
        // Mounting resets the native world, so it comes before any session.
        const host = { node: timelapseNode({}) }
        mountWithProviders(<NodeHost host={host} />)
        flushAll()
        const { path, shapes } = savedBoard()
        const live = shapes.get("imgA")!
        // Baked from the recording as it was painted (the node's own hash).
        host.node = timelapseNode({
            assetRef: "assets/baked", width: 64, height: 64, lastBakeAt: 1,
            bakeUpstreamId: "imgA", bakePacing: "fit", bakeHistoryHash: `rec:${live.frames}:${live.byteSize}`,
        })
        // Liveness: nothing parked yet, so no history and the bake reads stale.
        rerenderHost!()
        flushAll()
        expect(getText("timelapse-frames-tl1")).toBe("No paint history yet")
        expect(!!magerie.findElementByTestId("timelapse-stale-dot-tl1")).toBe(true)

        const folder = freshFolder()
        reopen(path)
        rerenderHost!()
        flushAll()
        // Read off the main thread (timelapse-reads-off-main.test).
        expect(await timelapseInfosLanded(["imgA"])).toBe(true)
        flushAll()
        expect(getText("timelapse-coverage-tl1")).toBe(`Covers the whole session (${live.frames - 1} steps)`)
        expect(getText("timelapse-frames-tl1").includes("frames @")).toBe(true)
        expect(!magerie.findElementByTestId("timelapse-stale-dot-tl1")).toBe(true)
        // As drawn reads the same clock the bake would.
        expect(getPendingTimelapseInfo("imgA")!.timesMs).toEqual(live.times)
        // From the manifest alone: nothing loaded, no segment copied.
        expect(segmentFiles(folder)).toBe(0)
    })

    test("a parked recording reads the same as the live session", async () => {
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        session.startTimelapseRecording()
        paint(session, session.addLayer(), 7)
        const bytes = session.serializeTimelapse()!
        const parked = parkRecordingsFromDocument({ imgA: bytes })
        expect(await timelapseInfosLanded(["imgA"])).toBe(true)
        const info = getPendingTimelapseInfo("imgA")!
        expect(info.frames).toBe(session.timelapseFrameCount())
        expect(info.byteSize).toBe(session.timelapseByteSize())
        expect(info.stale).toBe(session.timelapseIsStale())
        expect(info.timesMs).toEqual(session.timelapseEventTimesMs())
        clearPendingTimelapses()
        parked.dispose()
    })

    /** Record both nodes, save a document, and return each node's
     *  reference frames (from its recording session, kept alive) and its
     *  log's shape as the session reported it. */
    function savedBoard(): { path: string; want: Map<string, Uint8Array[]>; recorded: number; shapes: Map<string, Shape> } {
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const refs = new Map<string, NativeStrokeSession>()
        const shapes = new Map<string, Shape>()
        let recorded = 0
        NODES.forEach((id, n) => {
            const session = createNativeStrokeSession(64, 64)!
            sessions.push(session)
            session.startTimelapseRecording()
            paint(session, session.addLayer(), n * 100)
            registerPaintSession(id, session)
            refs.set(id, session)
            // The count read flushes first, so the bytes are the whole log, not
            // what happened to land by the last commit (#1288).
            const shape = { frames: session.timelapseFrameCount(), byteSize: session.timelapseByteSize(), times: session.timelapseEventTimesMs() }
            recorded += shape.byteSize
            shapes.set(id, shape)
        })
        const path = magerie.fs.join(dir(), `${unique("board")}.mage`)
        const created = createDocument(path, "lazy")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        handle.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), handle)
        handle.gcOrphanAssets()
        const saved = handle.save()
        if (!saved.ok) throw new Error(saved.error.message)
        // Liveness: the recordings are segmented into the document.
        expect(handle.document.assets.filter(a => a.type === "timelapseSegment").length).toBeGreaterThan(NODES.length)
        handle.close()
        const want = new Map<string, Uint8Array[]>()
        for (const id of NODES) {
            unregisterPaintSession(id)
            want.set(id, frames(refs.get(id)!))
        }
        return { path, want, recorded, shapes }
    }
})
