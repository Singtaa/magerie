// A reopened recording's manifest is read off the main thread.
//
// Two reads of a parked recording's manifest (up to ~8 MB) ran on the main
// thread against the open document: the Timelapse node's peek of it at its
// first render (frames, size, pacing times, for its stale dot), and every
// autosave, which loaded the recording to write its manifest into the
// archive. Now the peek runs on a worker (canvas.peekTimelapseAsync), the
// node reading as not yet known, never as stale, until it lands; and the
// autosave names the manifest the off-thread segment copy wrote beside the
// segments (`<hash>.tlman`), so a backup writes a hash, not MBs. Counted on
// the open document's file only: the autosave writes its own archive on the
// main thread, by design until saves leave it. The kept manifest (up to a
// segment, 8 MB) goes once a session takes the recording.

import React from "react"
import { describe, test, expect, afterEach, flushAll, mountWithProviders, getText, settle } from "./framework"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { videoTimelapseNode, getNodeRegistry } from "../src/nodes"
import type { GraphNode } from "../src/node-graph/types"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { bakeTimelapseRecordings, restoreTimelapseRecordings, copyParkedTimelapseSegments } from "../src/app"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses } from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import type { CanvasStrokeOpts } from "../src/magerie"
import { timelapseResumesLanded } from "./test-helpers"

const NODE = "imgA"
const SEAL = 4 * 1024
const STROKES = 24
const READ_DELAY_MS = 200

function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: NODE, x: 0, y: 0, params: {} as never })], connections: [] } as unknown as Graph
}

const strokeOpts = (i: number): CanvasStrokeOpts => ({
    size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
})

const dir = () => {
    const d = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-reads-test")
    magerie.fs.mkdir(d, true)
    return d
}
const unique = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
const fileName = (path: string) => path.split("/").pop()!

function freshFolder(): string {
    const f = magerie.fs.join(dir(), unique("segs"))
    magerie.fs.mkdir(f, true)
    magerie.canvas!.setTimelapseSegmentFolder(f)
    return f
}

function timelapseNode(params: Record<string, unknown>): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x: 40, y: 40,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height, label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        params: { ...(videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>), ...params },
    } as unknown as GraphNode
}

let rerenderHost: (() => void) | null = null
function NodeHost({ host }: { host: { node: GraphNode } }) {
    const [, setTick] = React.useState(0)
    rerenderHost = () => setTick(t => t + 1)
    return (
        <VideoTimelapseNode node={host.node} getScale={() => 1} isSelected={false} upstreamImageId={NODE}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />
    )
}

describe("a reopened recording's manifest is read off the main thread", () => {
    const sessions: NativeStrokeSession[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        magerie.blobstore!.setReadDelayForTests(null)
        magerie.blobstore!.countThreadIoForTests(false)
        unregisterPaintSession(NODE)
        for (const s of sessions.splice(0)) s.release()
        for (const h of handles.splice(0)) h.close()
        clearPendingTimelapses()
        magerie.canvas!.setTimelapseSegmentBytes(null)
        magerie.canvas!.setTimelapseSegmentFolder(null)
    })

    /** A saved document whose node has a segmented recording, and the
     *  recording's shape as the live session had it. */
    function savedBoard(): { path: string; frames: number; byteSize: number } {
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        session.startTimelapseRecording()
        const layer = session.addLayer()
        for (let i = 0; i < STROKES; i++) {
            session.begin(layer, strokeOpts(i))
            session.dab(8 + (i * 13) % 48, 8 + (i * 29) % 48, 6, 1, 0)
            session.commit()
        }
        registerPaintSession(NODE, session)
        const shape = { frames: session.timelapseFrameCount(), byteSize: session.timelapseByteSize() }
        const path = magerie.fs.join(dir(), `${unique("board")}.mage`)
        const created = createDocument(path, "tl-reads")
        if (!created.ok) throw new Error(created.error.message)
        created.value.updateGraph(graphToDocumentGraph(graph()))
        bakeTimelapseRecordings(graph(), created.value)
        expect(created.value.save().ok).toBe(true)
        // Liveness: segmented into the document.
        expect(created.value.document.assets.some(a => a.type === "timelapseSegment")).toBe(true)
        created.value.close()
        unregisterPaintSession(NODE)
        return { path, ...shape }
    }

    function reopen(path: string): DocumentHandle {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value)
        restoreTimelapseRecordings(opened.value.document, opened.value)
        return opened.value
    }

    test("the Timelapse node's first render reads nothing from the document, and a bake from before never reads stale", async () => {
        // Mounting resets the native world, so it comes before any session.
        const host = { node: timelapseNode({}) }
        mountWithProviders(<NodeHost host={host} />)
        flushAll()
        const { path, frames, byteSize } = savedBoard()
        host.node = timelapseNode({
            assetRef: "assets/baked", width: 64, height: 64, lastBakeAt: 1,
            bakeUpstreamId: NODE, bakePacing: "fit", bakeHistoryHash: `rec:${frames}:${byteSize}`,
        })
        freshFolder()
        reopen(path)
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        magerie.blobstore!.countThreadIoForTests(true, fileName(path))
        rerenderHost!()
        flushAll()
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        // Not known yet is not stale.
        expect(!magerie.findElementByTestId("timelapse-stale-dot-tl1")).toBe(true)
        // Then it lands, and reads as the recording.
        const want = `Covers the whole session (${frames - 1} steps)`
        await settle("the coverage readout", () => getText("timelapse-coverage-tl1") === want, { budgetMs: 10000 })
        expect(!magerie.findElementByTestId("timelapse-stale-dot-tl1")).toBe(true)
    })

    test("an autosave after the segment copy landed reads nothing from the open document, and names the manifest the copy wrote", async () => {
        const { path } = savedBoard()
        const folder = freshFolder()
        const opened = reopen(path)
        await settle("copyParkedTimelapseSegments()", () => copyParkedTimelapseSegments(), { budgetMs: 10000 })

        const archivePath = magerie.fs.join(dir(), `${unique("archive")}.mage`)
        const archive = createDocument(archivePath, "tl-reads-archive")
        if (!archive.ok) throw new Error(archive.error.message)
        handles.push(archive.value)
        archive.value.updateGraph(graphToDocumentGraph(graph()))
        magerie.blobstore!.countThreadIoForTests(true, fileName(path))
        bakeTimelapseRecordings(graph(), archive.value, { manifestOnly: true })
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        expect(archive.value.save().ok).toBe(true)
        const hash = opened.document.assets.find(a => a.id === `timelapse-${NODE}`)!.hash
        expect(archive.value.document.assets.find(a => a.id === `timelapse-${NODE}`)?.type).toBe("timelapseRef")
        expect(archive.value.readAssetText(`timelapse-${NODE}`)).toBe(hash)
        const kept = magerie.fs.readFileBuffer(magerie.fs.join(folder, `${hash}.tlman`))
        const original = opened.readAsset(`timelapse-${NODE}`)
        expect(kept.ok && original !== null).toBe(true)
        if (kept.ok) expect(new Uint8Array(kept.value).join(",") === new Uint8Array(original!).join(",")).toBe(true)
    })

    test("the manifest the copy kept goes once a session resumes the recording", async () => {
        const { path } = savedBoard()
        freshFolder()
        const opened = reopen(path)
        await settle("copyParkedTimelapseSegments()", () => copyParkedTimelapseSegments(), { budgetMs: 10000 })
        const hash = opened.document.assets.find(a => a.id === `timelapse-${NODE}`)!.hash
        // Liveness: kept for the autosave.
        expect(magerie.canvas!.copiedTimelapseManifest(path, NODE, hash) !== null).toBe(true)
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        registerPaintSession(NODE, session)
        expect(await timelapseResumesLanded([NODE])).toBe(true)
        expect(magerie.canvas!.copiedTimelapseManifest(path, NODE, hash)).toBe(null)
    })
})
