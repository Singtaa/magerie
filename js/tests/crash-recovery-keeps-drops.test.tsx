// A crash keeps what was dropped, pasted or rendered since the last save
// (#1081). Recovery opens only the backup archive; the crashed draft or
// document file is never read. A dropped picture in an Untitled document
// lived only in the draft, so the recovered board had lost it. Staged
// assets now wait in the instance's staging folder, which outlives the
// crash; the archive names the ones its graph references and recovery
// copies them in.

import { describeIf, test, expect, afterEach } from "./framework"
import { createDraftDocument, createDocument, openRecoveredArchive, hasArchive, embedFileToHandle, setAssetStagingDir, SessionManager, generateSessionDocId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { writeRecoveryArchive } from "../src/app"
import { assetIdFromRef } from "../src/assets"
import { hasNativeFS } from "../src/fs"
import type { Graph } from "../src/node-graph"

const PICTURE = [137, 80, 78, 71, 1, 2, 3]

describeIf(hasArchive() && hasNativeFS(), "a crash keeps what was dropped since the last save (#1081)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A crashed instance's folders, as the session lays them out. */
    function instance() {
        const root = magerie.fs.join(magerie.fs.tempDir, `magerie-crash-drop-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(root)
        const at = (name: string) => {
            const dir = magerie.fs.join(root, name)
            magerie.fs.mkdir(dir, true)
            return dir
        }
        const folders = { root, drafts: at("drafts"), backups: at("backups"), staging: at("staging"), recovered: at("recovered") }
        setAssetStagingDir(folders.staging)
        return folders
    }

    function dropPicture(doc: DocumentHandle, dir: string): string {
        const file = magerie.fs.join(dir, "dropped.png")
        expect(magerie.fs.writeFileBuffer(file, new Uint8Array(PICTURE).buffer as ArrayBuffer).ok).toBe(true)
        const ref = embedFileToHandle(doc, file)
        expect(ref !== null, "the drop embeds").toBe(true)
        return ref!
    }

    function boardShowing(ref: string): Graph {
        return {
            nodes: [{ id: "img", type: "image", x: 0, y: 0, width: 200, height: 200, label: "Image", inputs: [], outputs: [], params: { assetRef: ref } }],
            connections: [],
        } as unknown as Graph
    }

    /** The autosave's archive of `doc` showing `graph`. */
    function backUp(doc: DocumentHandle, graph: Graph, backups: string): string {
        const path = magerie.fs.join(backups, `doc-${Date.now()}.mage`)
        const built = writeRecoveryArchive(path, {
            name: "Board", graph, position: {}, staged: doc,
            paint: { getInstanceState: () => undefined, getInstanceStateKeys: () => [], options: { freshDocument: true } },
        })
        if (!built.ok) throw new Error(built.error.message)
        return path
    }

    function recover(archive: string, into: string): DocumentHandle {
        return recoverWithGaps(archive, into).handle
    }

    function recoverWithGaps(archive: string, into: string): { handle: DocumentHandle; lost: number } {
        const opened = openRecoveredArchive(archive, undefined, into)
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value.handle)
        return { handle: opened.value.handle, lost: opened.value.missing.assets }
    }

    /** The process dies holding `doc`: the OS lets go of its files, and
     *  nothing runs close(), so its staging files in `stagingDir` stay. In
     *  one process the handle must really let go: Windows refuses to delete
     *  or overwrite a file still open, which a dead process's never is. */
    function killHolding(doc: DocumentHandle, stagingDir: string): void {
        const kept = stagingFiles(stagingDir).map(name => {
            const path = magerie.fs.join(stagingDir, name)
            const bytes = magerie.fs.readFileBuffer(path)
            if (!bytes.ok) throw new Error(`killHolding: ${bytes.error.message}`)
            return { path, bytes: bytes.value }
        })
        const at = handles.indexOf(doc)
        if (at >= 0) handles.splice(at, 1)
        doc.close()
        for (const k of kept) {
            const put = magerie.fs.writeFileBuffer(k.path, k.bytes)
            if (!put.ok) throw new Error(`killHolding: ${put.error.message}`)
        }
    }

    /** An Untitled draft showing a dropped picture, backed up, then killed. */
    function crashedUntitled(f: ReturnType<typeof instance>) {
        const created = createDraftDocument("Untitled", f.drafts)
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        const ref = dropPicture(created.value, f.root)
        const graph = boardShowing(ref)
        created.value.updateGraph(graph as never)
        const archive = backUp(created.value, graph, f.backups)
        killHolding(created.value, f.staging)
        return { ref, graph, archive }
    }

    function stagingFiles(dir: string): string[] {
        const listed = magerie.fs.readDir(dir)
        if (!listed.ok) return []
        return (listed.value as Array<string | { name: string }>).map(e => typeof e === "string" ? e : e.name).filter(n => n.endsWith(".mage"))
    }

    test("a picture dropped into an Untitled document comes back after a crash", () => {
        const f = instance()
        const created = createDraftDocument("Untitled", f.drafts)
        if (!created.ok) throw new Error(created.error.message)
        const draft = created.value
        handles.push(draft)
        const ref = dropPicture(draft, f.root)
        const graph = boardShowing(ref)
        draft.updateGraph(graph as never)
        // Liveness: before the crash the draft shows it.
        expect([...new Uint8Array(draft.readAsset(ref)!)], "the draft reads the drop").toEqual(PICTURE)
        const archive = backUp(draft, graph, f.backups)
        // The crash: nothing closes the draft; recovery reads the archive.
        const recovered = recover(archive, f.recovered)
        expect(recovered.readAsset(assetIdFromRef(ref)!) !== null, "the recovered board still has the dropped picture").toBe(true)
        expect([...new Uint8Array(recovered.readAsset(ref)!)]).toEqual(PICTURE)
    })

    test("a picture dropped into a saved document since its save comes back after a crash", () => {
        const f = instance()
        const created = createDocument(magerie.fs.join(f.root, "doc.mage"), "Saved")
        if (!created.ok) throw new Error(created.error.message)
        const doc = created.value
        handles.push(doc)
        expect(doc.save().ok).toBe(true)
        const ref = dropPicture(doc, f.root)
        const graph = boardShowing(ref)
        doc.updateGraph(graph as never)
        const archive = backUp(doc, graph, f.backups)
        const recovered = recover(archive, f.recovered)
        expect([...new Uint8Array(recovered.readAsset(ref) ?? new ArrayBuffer(0))], "the recovered board has the drop").toEqual(PICTURE)
    })

    test("a staging file gone at recovery: the board opens and the picture shows as missing", () => {
        const f = instance()
        const { ref, archive } = crashedUntitled(f)
        const files = stagingFiles(f.staging)
        // Liveness: the drop was staged, in one file.
        expect(files.length, "one staging file").toBe(1)
        expect(magerie.fs.delete(magerie.fs.join(f.staging, files[0])).ok, "the staging file is deleted").toBe(true)
        const { handle, lost } = recoverWithGaps(archive, f.recovered)
        expect(handle.document.graph.nodes.length, "the board opens").toBe(1)
        expect(handle.readAsset(ref), "the picture is missing").toBe(null)
        expect(handle.hasAsset(ref)).toBe(false)
        expect(lost, "recovery reports it").toBe(1)
    })

    test("a damaged staging file at recovery: the board opens and the picture shows as missing", () => {
        const f = instance()
        const { ref, archive } = crashedUntitled(f)
        const files = stagingFiles(f.staging)
        expect(files.length, "one staging file").toBe(1)
        const garbage = new Uint8Array(4096).fill(0x5a).buffer as ArrayBuffer
        expect(magerie.fs.writeFileBuffer(magerie.fs.join(f.staging, files[0]), garbage).ok).toBe(true)
        const { handle, lost } = recoverWithGaps(archive, f.recovered)
        expect(handle.document.graph.nodes.length, "the board opens").toBe(1)
        expect(handle.readAsset(ref), "the picture is missing").toBe(null)
        expect(lost, "recovery reports it").toBe(1)
    })

    test("a recovered drop survives a second crash", () => {
        const f = instance()
        const { ref, graph, archive } = crashedUntitled(f)
        const first = recover(archive, f.recovered)
        // Liveness: the first recovery has it.
        expect(first.readAsset(ref) !== null, "the first recovery has the drop").toBe(true)
        const again = recover(backUp(first, graph, f.backups), f.recovered)
        expect([...new Uint8Array(again.readAsset(ref) ?? new ArrayBuffer(0))], "the second recovery has it too").toEqual(PICTURE)
    })

    test("a crashed instance's staging file is kept while its crash is offered, and goes when the crash is resolved", async () => {
        const rootDir = magerie.fs.join(magerie.fs.tempDir, `magerie-crash-staging-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(rootDir)
        const crashed = new SessionManager({ autoSaveInterval: 0, rootDir })
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await crashed.initialize()
            await crashed.startSession()
            const staging = magerie.fs.join(crashed.getSessionDir(), "staging")
            setAssetStagingDir(staging)
            const created = createDraftDocument("Untitled", crashed.getDraftsDir())
            if (!created.ok) throw new Error(created.error.message)
            const draft = created.value
            const ref = dropPicture(draft, rootDir)
            const graph = boardShowing(ref)
            draft.updateGraph(graph as never)
            const id = generateSessionDocId()
            let archive = ""
            crashed.setBackupCallback((docId, stem) => {
                if (docId !== id) return null
                archive = backUp(draft, graph, magerie.fs.dirname(stem))
                return { document: draft.document, viewport: { x: 0, y: 0, scale: 1 }, backedUpAt: new Date().toISOString(), archivePath: archive }
            })
            crashed.trackDocument(id, "Untitled", null, { x: 0, y: 0, scale: 1 }, true)
            await crashed._triggerAutoSaveTickForTests()
            const file = stagingFiles(staging).map(n => magerie.fs.join(staging, n))[0] ?? ""
            // Killed: no close, no Stop. The staging file stays on disk.
            killHolding(draft, staging)
            crashed.dispose()

            await next.initialize()
            const crash = await next.checkForCrash()
            setAssetStagingDir(magerie.fs.join(next.getSessionDir(), "staging"))
            const keptWhileOffered = file !== "" && magerie.fs.exists(file)
            const recovered = recover(archive, next.getDraftsDir())
            const restored = recovered.readAsset(ref) !== null
            await next.clearCrashState()
            await next.startSession()
            const goneAfter = !magerie.fs.exists(file)
            const stillReads = recovered.readAsset(ref) !== null
            await next.endSession()

            expect([
                `crash offered: ${crash.recoverableDocuments.length}`,
                `staging file kept while offered: ${keptWhileOffered}`,
                `restored: ${restored}`,
                `crashed staging file gone once the crash is resolved: ${goneAfter}`,
                `the recovered board still reads it: ${stillReads}`,
            ]).toEqual([
                "crash offered: 1",
                "staging file kept while offered: true",
                "restored: true",
                "crashed staging file gone once the crash is resolved: true",
                "the recovered board still reads it: true",
            ])
        } finally {
            next.dispose()
        }
    })
})
