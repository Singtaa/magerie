// Autosave and crash recovery of a segmented timelapse (#766 P1-4,
// docs/archive/design/timelapse-segments-design.md "Autosave").
//
// An autosave archive carries each recording's MANIFEST only; the segments
// stay in the session's segment folder (<instance>/timelapse), which lives as
// long as the archive (<instance>/backups/...). Recovery imports them from the
// crashed instance's folder into this one before that dir is removed (#734).
// Pinned, with real archives in a fake instance dir:
//  - the archive has the manifest and no segment assets;
//  - recovery through openRecoveredArchive + restore loads byte-exact, and
//    keeps doing so after the crashed instance dir is gone;
//  - the recovered draft's next real save writes the segments into it;
//  - so does a save or a Save As with the recording still parked (not
//    painted since the restore): the archive held the manifest only, so a
//    document that copied its assets does not hold the recording (golden
//    --crash A, the P2-5 lazy-recordings regression);
//  - a segment missing from the crashed folder drops the recording cleanly:
//    the load fails, the bytes stay parked, nothing throws;
//  - a copy that fails is reported, so recovery can keep the crashed folder
//    (#953);
//  - crashedTimelapseDir maps a backup path to its instance's folder.

import { describe, test, expect, afterEach } from "./framework"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { createDocument, openRecoveredArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { bakeTimelapseRecordings, restoreTimelapseRecordings, crashedTimelapseDir } from "../src/app"
import {
    createNativeStrokeSession, registerPaintSession, unregisterPaintSession,
    clearPendingTimelapses, getPendingTimelapse, hasPendingTimelapse,
} from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import type { CanvasStrokeOpts } from "../src/magerie"

const NODE = "imgRec"
const SEAL = 4 * 1024

function imageGraph(): Graph {
    const node = createGraphNode({ type: "image", id: NODE, x: 0, y: 0, params: {} as never })
    return { nodes: [node], connections: [] } as unknown as Graph
}

// A per-test colour salt, so this test's segments hash differently from any
// other test's and no folder already holds them.
function strokeOpts(i: number, salt: number): CanvasStrokeOpts {
    return {
        size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
        color: { r: ((i * 37 + salt) % 255) / 255, g: ((i * 91 + salt * 7) % 255) / 255, b: ((i * 53 + salt * 13) % 255) / 255, a: 1 },
    }
}

function framePixels(session: NativeStrokeSession, index: number): Uint8Array {
    const tex = session.renderTimelapseFrame(index)
    expect(tex.length).toBeGreaterThan(0)
    return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
}

function segmentFiles(folder: string): string[] {
    const listed = magerie.fs.readDir(folder)
    return listed.ok ? listed.value.map(e => e.name).filter(n => n.endsWith(".tlseg")) : []
}

describe("timelapse segments through autosave and recovery (#766 P1-4)", () => {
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

    // A fake crashed instance: <root>/<tag>/{backups,timelapse}; the session
    // records with its segment folder there and autosaves one archive.
    function crashedInstance(tag: string, strokes: number, salt: number) {
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-recovery-${tag}-${Date.now()}-${salt}`)
        dirs.push(root)
        const backups = magerie.fs.join(root, "backups")
        magerie.fs.mkdir(backups, true)
        magerie.canvas!.setTimelapseSegmentFolder(magerie.fs.join(root, "timelapse"))
        magerie.canvas!.setTimelapseSegmentBytes(SEAL)

        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        session.startTimelapseRecording()
        const layer = session.addLayer()
        for (let i = 0; i < strokes; i++) {
            session.begin(layer, strokeOpts(i, salt))
            session.dab(8 + (i * 13) % 48, 8 + (i * 29) % 48, 6, 1, 0)
            session.commit()
        }
        expect(session.timelapseFrameCount()).toBe(strokes + 1)
        registerPaintSession(NODE, session)

        // The autosave bake, as index.tsx runs it: a fresh archive.
        const archivePath = `${backups}/doc-${Date.now()}.mage`
        const created = createDocument(archivePath, tag)
        if (!created.ok) throw new Error(created.error.message)
        const archive = created.value
        archive.updateGraph(graphToDocumentGraph(imageGraph()))
        bakeTimelapseRecordings(imageGraph(), archive, { manifestOnly: true })
        expect(archive.save().ok).toBe(true)
        const segmentAssets = archive.document.assets.filter(a => a.type === "timelapseSegment").length
        const manifestBytes = archive.readAsset(`timelapse-${NODE}`)?.byteLength ?? 0
        archive.close()
        unregisterPaintSession(NODE)
        return { root, archivePath, session, segmentAssets, manifestBytes }
    }

    // This process's own session folder, as after a relaunch.
    function relaunchFolder(tag: string): string {
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-recovery-now-${tag}-${Date.now()}`)
        dirs.push(root)
        const folder = magerie.fs.join(root, "timelapse")
        magerie.canvas!.setTimelapseSegmentFolder(folder)
        return folder
    }

    test("the autosave archive holds the manifest only", () => {
        const c = crashedInstance("manifest", 30, 11)
        expect(c.session.timelapseStorage().segments).toBeGreaterThan(1)
        expect(c.segmentAssets).toBe(0)
        expect(c.manifestBytes).toBeGreaterThan(0)
        expect(c.manifestBytes).toBeLessThan(c.session.timelapseByteSize())
    })

    test("recovery imports the crashed session's segments and loads byte-exact", () => {
        const c = crashedInstance("recover", 30, 23)
        const folder = relaunchFolder("recover")
        const opened = openRecoveredArchive(c.archivePath, getNodeRegistry(), null)
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value.handle)
        restoreTimelapseRecordings(opened.value.handle.document, opened.value.handle, { segmentFolder: crashedTimelapseDir(c.archivePath) })
        expect(segmentFiles(folder).length)
            .toBe(c.session.timelapseStorage().segments)

        // The crashed instance dir goes (#734); the recording must not.
        magerie.fs.deleteRecursive(c.root)
        expect(magerie.fs.exists(c.root)).toBe(false)

        const parked = getPendingTimelapse(NODE)!
        const loaded = createNativeStrokeSession(64, 64)!
        sessions.push(loaded)
        expect(loaded.loadTimelapse(parked)).toBe(true)
        expect(loaded.timelapseFrameCount()).toBe(c.session.timelapseFrameCount())
        for (let i = 0; i < loaded.timelapseFrameCount(); i++) {
            expect(framePixels(loaded, i)).toEqual(framePixels(c.session, i))
        }

        // The recovered draft's next real save makes it self-contained.
        registerPaintSession(NODE, loaded)
        bakeTimelapseRecordings(imageGraph(), opened.value.handle)
        expect(opened.value.handle.save().ok).toBe(true)
        expect(opened.value.handle.document.assets.filter(a => a.type === "timelapseSegment").length)
            .toBe(loaded.timelapseStorage().segments)
    })

    /** Restore an archive as the app does, its recording left parked. */
    function restoreParked(tag: string, salt: number) {
        const c = crashedInstance(tag, 30, salt)
        relaunchFolder(tag)
        const opened = openRecoveredArchive(c.archivePath, getNodeRegistry(), null)
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value.handle)
        restoreTimelapseRecordings(opened.value.handle.document, opened.value.handle, { segmentFolder: crashedTimelapseDir(c.archivePath) })
        // The crashed instance dir goes once recovery is done (#734).
        magerie.fs.deleteRecursive(c.root)
        expect(hasPendingTimelapse(NODE)).toBe(true)   // liveness: parked, not painted
        return { c, recovered: opened.value.handle }
    }

    const segmentAssetCount = (h: DocumentHandle) =>
        h.document.assets.filter(a => a.type === "timelapseSegment").length

    test("a Save As of the restored board, not painted since, writes every segment", () => {
        const { c, recovered } = restoreParked("saveas", 41)
        // useDocumentSave's Save As: every asset into the new document, the
        // old handle closed, then the bakes into the new one.
        const asPath = magerie.fs.join(c.root + "-saved", "Saved.mage")
        dirs.push(c.root + "-saved")
        magerie.fs.mkdir(c.root + "-saved", true)
        const created = createDocument(asPath, "saved")
        if (!created.ok) throw new Error(created.error.message)
        const next = created.value
        handles.push(next)
        for (const asset of recovered.document.assets) {
            const data = recovered.readAsset(asset.id)
            if (data) next.writeAsset(asset.id, asset.type, data)
        }
        recovered.close()
        handles.splice(handles.indexOf(recovered), 1)
        next.updateGraph(graphToDocumentGraph(imageGraph()))
        bakeTimelapseRecordings(imageGraph(), next)
        next.gcOrphanAssets()
        expect(next.save().ok).toBe(true)
        expect(segmentAssetCount(next)).toBe(c.session.timelapseStorage().segments)
    })

    test("a save of the restored draft, not painted since, writes every segment", () => {
        const { c, recovered } = restoreParked("save", 43)
        bakeTimelapseRecordings(imageGraph(), recovered)
        expect(recovered.save().ok).toBe(true)
        expect(segmentAssetCount(recovered)).toBe(c.session.timelapseStorage().segments)
    })

    test("a segment missing from the crashed folder drops the recording cleanly", () => {
        const c = crashedInstance("missing", 30, 37)
        relaunchFolder("missing")
        const crashedFolder = crashedTimelapseDir(c.archivePath)
        const files = segmentFiles(crashedFolder)
        expect(files.length).toBeGreaterThan(1)
        magerie.fs.delete(magerie.fs.join(crashedFolder, files[0]))

        const opened = openRecoveredArchive(c.archivePath, getNodeRegistry(), null)
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value.handle)
        restoreTimelapseRecordings(opened.value.handle.document, opened.value.handle, { segmentFolder: crashedFolder })
        expect(hasPendingTimelapse(NODE)).toBe(true)
        const session = createNativeStrokeSession(64, 64)!
        sessions.push(session)
        registerPaintSession(NODE, session)
        // The load failed: no half log, and the bytes stay parked so the
        // document's recording is not destroyed by a later save.
        expect(session.timelapseFrameCount()).toBe(0)
        expect(hasPendingTimelapse(NODE)).toBe(true)
    })

    // #953: recovery deleted the crashed folder even when copying its
    // segments failed, and that folder held the recording's only copy.
    test("a segment copy that fails is reported to the restore", () => {
        const c = crashedInstance("copyfail", 30, 47)
        // This launch's folder cannot be made: a file sits where its parent goes.
        const blocker = magerie.fs.join(magerie.fs.tempDir, `magerie-tl-recovery-blocker-${Date.now()}`)
        expect(magerie.fs.writeFile(blocker, "not a folder").ok).toBe(true)
        try {
            magerie.canvas!.setTimelapseSegmentFolder(magerie.fs.join(blocker, "timelapse"))
            const opened = openRecoveredArchive(c.archivePath, getNodeRegistry(), null)
            if (!opened.ok) throw new Error(opened.error.message)
            handles.push(opened.value.handle)
            const missing = restoreTimelapseRecordings(opened.value.handle.document, opened.value.handle, { segmentFolder: crashedTimelapseDir(c.archivePath) })
            expect(`segments not copied: ${missing}`).toBe(`segments not copied: ${c.session.timelapseStorage().segments}`)
        } finally {
            magerie.fs.delete(blocker)
        }
    })

    test("crashedTimelapseDir maps a backup path to its instance's folder", () => {
        expect(crashedTimelapseDir("/tmp/magerie-session/instances/abc/backups/doc-1.mage"))
            .toBe("/tmp/magerie-session/instances/abc/timelapse")
        expect(crashedTimelapseDir("C:\\Temp\\magerie-session\\instances\\abc\\backups\\doc-1.mage"))
            .toBe("C:\\Temp\\magerie-session\\instances\\abc\\timelapse")
        expect(crashedTimelapseDir("C:\\Temp\\magerie-session\\instances\\abc\\backups/doc-1.mage"))
            .toBe("C:/Temp/magerie-session/instances/abc/timelapse")
    })
})
