// A document on a share, through the app's own open and save (B1 of
// docs/working-copy-design.md).
//
// working-copy.test.tsx pins the native registry. This drives the hooks
// index.tsx mounts (useDocumentLifecycle, useDocumentOwner, useDocumentOpen,
// useDocumentSave), with the working copy forced on for a "share" folder in
// the temp dir:
//  - Open Recent opens a local working copy; the app's path stays the
//    share's, and the share file is not written;
//  - Cmd+S commits locally, then copies back; until that lands the title
//    says "Saving to <share>...", and the modified dot and quit sheet stay
//    (a quit stops the copy-back), but switching documents does not ask;
//  - the save-on-close sheet's Save closes the window only once the share
//    holds the save;
//  - a peer's commit since the open: the save asks, Cancel keeps theirs and
//    says "Not saved to <share>", Replace Their Version lands ours;
//  - Save As onto a share path makes its own working copy, so SQLite never
//    opens the share file;
//  - a document switch while a copy-back runs: the working copy goes once it
//    lands, and the owner file stays until then;
//  - in place on the Mac: a file another machine renamed over this one asks
//    at the next save, never a bare save error; renamed over while the save
//    runs, it asks after it;
//  - the title bar's status line beside the name.

import React, { useMemo, useRef } from "react"
import { View, Text } from "magerie-react"
import {
    describeIf, test, expect, beforeEach, afterEach, flushAll, mountTestHarness,
    getText, getRect, expectElement, auditLayout, settle, stubNative, repoPath,
} from "./framework"
import { useDocumentOpen, useDocumentOwner, useDocumentSave } from "../src/app"
import type { ApplyOpenedDocumentActions, UseDocumentOpenResult, UseDocumentSaveResult } from "../src/app"
import {
    createDocument, openDocumentForEdit, openDocumentReadOnly, hasArchive, useDocumentLifecycle,
    uploadStatusWords, conflictPromptWords, shareName, whenWorkingCopySettled,
} from "../src/document"
import type { DocumentHandle, UseDocumentLifecycleResult } from "../src/document"
import type { Graph } from "../src/node-graph"
import { hasNativeFS } from "../src/fs"
import { TitleBar } from "../src/panels"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { isWindowsPlatform } from "../src/utils"

const wc = () => magerie.document!.workingCopy

// Opens, copy-backs and prompts cross worker threads and the file system.
const WAIT = { budgetMs: 8000 }

function bytes(n: number, seed: number): ArrayBuffer {
    const out = new Uint8Array(n)
    let x = seed >>> 0 || 1
    for (let i = 0; i < n; i++) {
        x ^= x << 13; x >>>= 0
        x ^= x >>> 17
        x ^= x << 5; x >>>= 0
        out[i] = x & 0xff
    }
    return out.buffer
}

/** The document at `path` as a reader sees it, without writing it. */
function readBack(path: string): { name: string; assets: string[] } {
    const r = openDocumentReadOnly(path)
    if (!r.ok) throw new Error(r.error.message)
    const out = { name: r.value.document.meta.name, assets: r.value.document.assets.map(a => a.id).sort() }
    r.value.close()
    return out
}

function identity(path: string): string {
    const st = magerie.fs.stat(path)
    if (!st.ok) return "missing"
    const buf = magerie.fs.readFileBuffer(path)
    let sum = 0
    if (buf.ok) for (const b of new Uint8Array(buf.value)) sum = (sum * 31 + b) >>> 0
    return `${st.value.size}:${st.value.modifiedAt}:${sum}`
}

interface Answers { titles: string[]; messages: string[]; buttons: string[][]; next: number[] }

describeIf(hasArchive() && hasNativeFS() && !!magerie.document?.workingCopy, "a document on a share, through the app's open and save", () => {
    let dir = ""
    let share = ""
    let doc = ""
    let api: { current: { life: UseDocumentLifecycleResult; open: UseDocumentOpenResult; save: UseDocumentSaveResult } | null } = { current: null }
    let answers: Answers = { titles: [], messages: [], buttons: [], next: [] }
    // The window's modified dot (and its save-on-close sheet), as last set.
    let nativeDirty = false

    function newDocument(path: string, name: string, asset?: string): void {
        const made = createDocument(path, name)
        if (!made.ok) throw new Error(made.error.message)
        if (asset) expect(made.value.writeAsset(asset, "importedImage", bytes(4096, asset.length))).toBe(true)
        expect(made.value.save().ok).toBe(true)
        made.value.close()
    }

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `wc-doc-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        share = magerie.fs.join(dir, "share")
        expect(magerie.fs.mkdir(share, true).ok).toBe(true)
        wc()._setRootForTests(magerie.fs.join(dir, "working"))
        wc()._setForcedForTests(true)
        doc = magerie.fs.join(share, "Main.mage")
        newDocument(doc, "Main", "first")
        answers = { titles: [], messages: [], buttons: [], next: [] }
        stubNative(magerie.dialog, "showAlert", ((o: { title: string; message: string; buttons?: string[] }, cb?: (i: number) => void) => {
            answers.titles.push(o.title)
            answers.messages.push(o.message)
            answers.buttons.push(o.buttons ?? [])
            const choice = answers.next.shift() ?? 0
            setTimeout(() => cb?.(choice), 0)
        }) as typeof magerie.dialog.showAlert)
        nativeDirty = false
        stubNative(magerie.document!, "setDirty", (edited: boolean) => {
            nativeDirty = edited
        })
        api = mountApp()
    })

    afterEach(async () => {
        const life = api.current?.life
        const open = life?.docHandleRef.current?.documentPath
        life?.closeDocHandle()
        flushAll()
        // Its close (a copy-back, the folder's delete) finishes before the
        // test's folder goes.
        const settling = open ? whenWorkingCopySettled(open) : null
        if (settling) await settling
        wc()._setSnapshotDelayForTests(0)
        wc()._setForcedForTests(null)
        for (const path of magerie.document!._ownersForTests().held) magerie.document!.releaseOwner(path)
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    function mountApp(): typeof api {
        const ref: typeof api = { current: null }
        function App() {
            const updateSettingsRef = useRef(null)
            const life = useDocumentLifecycle({ initialName: "Main", readStoredRecents: () => [], updateSettingsRef })
            const owner = useDocumentOwner(life.filePath)
            const graphRef = useRef<Graph>({ nodes: [], connections: [] } as unknown as Graph)
            const noop = () => {}
            const applyActions = useMemo(() => ({
                updateGraphRef: noop, setInitialView: noop, openSubgraphPath: noop, bumpDocumentKey: noop,
                purgeRemovedInstanceStates: noop, setPipelineGraph: noop, restoreCanvasData: noop,
                setInitialBrushSlotIds: noop, seedActionBar: noop,
                setDocumentName: life.setDocumentName, setFilePath: life.setFilePath, setIsDirty: life.setIsDirty,
                addRecentDocument: life.addRecentDocument,
            }) as unknown as ApplyOpenedDocumentActions, [life.setDocumentName, life.setFilePath, life.setIsDirty, life.addRecentDocument])
            const open = useDocumentOpen({
                applyActions, setDocHandle: life.setDocHandle, docHandleRef: life.docHandleRef,
                closeDocHandle: life.closeDocHandle, isDirtyRef: life.isDirtyRef, setPendingAction: () => {},
                removeRecentDocument: life.removeRecentDocument,
                claimDocument: owner.claimDocument, abandonClaim: owner.abandonClaim, setUpload: life.setUpload,
            })
            const save = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef: life.docHandleRef, setDocHandle: life.setDocHandle,
                documentNameRef: life.documentNameRef, filePathRef: life.filePathRef, setFilePath: life.setFilePath,
                setIsDirty: life.setIsDirty, setUpload: life.setUpload, addRecentDocument: life.addRecentDocument,
                markGraphSavedRef: useRef<(() => void) | null>(null), getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
                claimDocument: owner.claimDocument, abandonClaim: owner.abandonClaim,
            })
            ref.current = { life, open, save }
            return (
                <View testID="root" style={{ width: 1280, height: 800 }}>
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="wc-status">{life.upload ? uploadStatusWords(life.upload) : "none"}</Text>
                    </View>
                </View>
            )
        }
        mountTestHarness(<App />)
        flushAll()
        return ref
    }

    const app = () => api.current!
    const status = () => getText("wc-status")
    const handle = (): DocumentHandle | null => app().life.docHandleRef.current

    async function openShareDoc(path = doc): Promise<DocumentHandle> {
        app().open.handleOpenRecent(path)
        flushAll()
        await settle("the open", () => handle()?.documentPath === path && app().life.filePath === path, WAIT)
        return handle()!
    }

    function rename(name: string): void {
        app().life.setDocumentName(name)
        flushAll()
    }

    test("Open Recent opens a local working copy; the app's path is the share's, and the share file is not written", async () => {
        const before = identity(doc)
        const h = await openShareDoc()
        expect(h.filePath.startsWith(wc().root())).toBe(true)
        expect(h.filePath).not.toBe(doc)
        expect(h.documentPath).toBe(doc)
        expect(app().life.filePath).toBe(doc)
        // The owner file sits beside the share file, not the working copy.
        expect(magerie.fs.exists(magerie.document!.ownerFilePath(doc))).toBe(true)
        expect(magerie.fs.exists(magerie.document!.ownerFilePath(h.filePath))).toBe(false)
        expect(identity(doc)).toBe(before)
        expect(status()).toBe("none")
    })

    test("Cmd+S commits locally, then copies back: until it lands the title says Saving to <share>... and the window keeps its modified dot", async () => {
        await openShareDoc()
        rename("Saved Here")
        wc()._setSnapshotDelayForTests(400)
        app().save.handleSaveDocument()
        flushAll()
        await settle("the copy-back to start", () => status() === `Saving to ${shareName(doc)}...`, WAIT)
        if (!isWindowsPlatform()) expect(status()).toBe("Saving to share...")
        // Saved locally, not yet on the share: the dot and the quit sheet
        // stay, since a quit would stop the copy-back.
        expect(app().life.isDirty).toBe(false)
        expect(nativeDirty).toBe(true)
        // A switch to another document does not ask: its close waits for it.
        expect(app().life.isDirtyRef.current).toBe(false)
        expect(readBack(doc).name).toBe("Main")
        await settle("the copy-back to land", () => status() === "none", WAIT)
        expect(nativeDirty).toBe(false)
        // Target: the share holds the save.
        expect(readBack(doc).name).toBe("Saved Here")
        expect(answers.titles).toEqual([])
    })

    test("the save-on-close sheet's Save closes the window only once the share holds the save", async () => {
        await openShareDoc()
        rename("Before Quit")
        wc()._setSnapshotDelayForTests(400)
        const told: boolean[] = []
        stubNative(magerie.document!, "completeSave", (success: boolean) => {
            told.push(success)
        })
        // What the sheet's Save calls.
        app().save.handleNativeSaveRequest()
        flushAll()
        await settle("the copy-back to start", () => status().startsWith("Saving to"), WAIT)
        // Liveness: the local commit is done.
        expect(readBack(handle()!.filePath).name).toBe("Before Quit")
        // Target: the window is not told to close while the share lacks it.
        expect(told.length === 0 ? "held" : "closed early").toBe("held")
        await settle("the window to be told", () => told.length === 1, WAIT)
        expect(told).toEqual([true])
        expect(readBack(doc).name).toBe("Before Quit")
    })

    test("a peer's commit since the open: the save asks; Cancel keeps theirs and says Not saved; Replace Their Version lands ours", async () => {
        await openShareDoc()
        // The other writer, in place on the share file.
        const peer = openDocumentForEdit(doc)
        if (!peer.ok) throw new Error(peer.error.message)
        expect(peer.value.writeAsset("theirs", "importedImage", bytes(4096, 9))).toBe(true)
        expect(peer.value.save().ok).toBe(true)
        peer.value.close()
        rename("Mine")

        answers.next.push(2)   // Cancel
        app().save.handleSaveDocument()
        flushAll()
        await settle("the conflict prompt", () => answers.titles.length === 1, WAIT)
        const words = conflictPromptWords(doc)
        expect(answers.titles[0]).toBe(words.title)
        expect(answers.messages[0]).toBe(words.message)
        expect(answers.buttons[0]).toEqual(["Save As...", "Replace Their Version", "Cancel"])
        if (!isWindowsPlatform()) expect(words.title).toBe("Changed on share")
        await settle("Not saved", () => status() === `Not saved to ${shareName(doc)}`, WAIT)
        expect(app().life.isDirtyRef.current).toBe(true)
        // Their write stands; ours is only in the working copy.
        expect(readBack(doc).assets).toContain("theirs")
        expect(readBack(doc).name).toBe("Main")
        expect(readBack(handle()!.filePath).name).toBe("Mine")

        answers.next.push(1)   // Replace Their Version
        app().save.handleSaveDocument()
        flushAll()
        await settle("the second prompt", () => answers.titles.length === 2, WAIT)
        await settle("Replace to land", () => status() === "none", WAIT)
        expect(readBack(doc).name).toBe("Mine")
        expect(readBack(doc).assets).not.toContain("theirs")
        expect(app().life.isDirtyRef.current).toBe(false)
    })

    test("an old board on a share: the open changes nothing, and the first save keeps the old file there", async () => {
        const old = magerie.fs.join(share, "Old.mage")
        expect(magerie.fs.copy(repoPath("js/tests/fixtures/paint-save/pre-m7-board.mage"), old).ok).toBe(true)
        const kept = magerie.fs.join(share, "Old (old copy).mage")
        const sha = (path: string) => {
            const r = magerie.fs.readFileBuffer(path)
            return r.ok ? magerie.crypto!.sha256(r.value) : "missing"
        }
        const before = sha(old)
        const h = await openShareDoc(old)
        expect(sha(old), "the share file").toBe(before)
        expect(sha(h.filePath), "the working copy").toBe(before)

        rename("Old, renamed")
        app().save.handleSaveDocument()
        flushAll()
        await settle("the first save lands on the share", () => sha(old) !== before && status() === "none", WAIT)
        expect(sha(kept), "the old file").toBe(before)
        expect(magerie.fs.exists(h.filePath.replace(/\.mage$/, " (old copy).mage")), "none in the working folder").toBe(false)

        rename("Old, twice")
        app().save.handleSaveDocument()
        flushAll()
        await settle("the second save lands", () => readBack(old).name === "Old, twice" && status() === "none", WAIT)
        expect(magerie.fs.exists(magerie.fs.join(share, "Old (old copy 2).mage")), "one copy, once").toBe(false)
    })

    test("a save never replaces a newer Magerie's file on a share", async () => {
        await openShareDoc()
        const newer = magerie.fs.join(share, "Newer.mage")
        expect(magerie.fs.copy(repoPath("js/tests/fixtures/blobstore-v1/future-v3.mage"), newer).ok).toBe(true)
        const before = identity(newer)
        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (path: string) => void) => {
            setTimeout(() => cb(newer), 0)
        }) as typeof magerie.dialog.showSaveDialog)
        app().save.handleSaveDocumentAs()
        flushAll()
        await settle("the save is refused", () => answers.titles.includes("Save Failed"), WAIT)
        expect(answers.messages.at(-1)).toContain("a newer Magerie made the file there")
        expect(identity(newer)).toBe(before)
        expect(app().life.filePath).toBe(doc)
    })

    test("Save As onto a share path makes its own working copy and copies it back", async () => {
        const first = await openShareDoc()
        const firstFolder = magerie.fs.dirname(first.filePath)
        const before = identity(doc)
        const target = magerie.fs.join(share, "Copy.mage")
        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (path: string) => void) => {
            setTimeout(() => cb(target), 0)
        }) as typeof magerie.dialog.showSaveDialog)
        rename("Copy")
        app().save.handleSaveDocumentAs()
        flushAll()
        await settle("the Save As", () => app().life.filePath === target, WAIT)
        const h = handle()!
        expect(h.documentPath).toBe(target)
        expect(h.filePath.startsWith(wc().root())).toBe(true)
        await settle("its copy-back", () => status() === "none" && magerie.fs.exists(target), WAIT)
        expect(readBack(target).name).toBe("Copy")
        // The first document stays as it was, and its working copy is gone.
        expect(identity(doc)).toBe(before)
        await settle("the first working copy to go", () => !magerie.fs.exists(firstFolder), WAIT)
    })

    test("Save As through the native save request, an edit, then File > Save: both land on the share", async () => {
        await openShareDoc()
        const target = magerie.fs.join(share, "Native.mage")
        const told: boolean[] = []
        stubNative(magerie.document!, "completeSave", (success: boolean) => {
            told.push(success)
        })
        rename("First Save")
        // What NSDocument's save panel and its File > Save each call.
        app().save.handleNativeSaveRequest(target)
        flushAll()
        await settle("the Save As to be told", () => told.length === 1, WAIT)
        expect(told).toEqual([true])
        expect(readBack(target).name).toBe("First Save")
        rename("Second Save")
        app().save.handleNativeSaveRequest(target)
        flushAll()
        await settle("File > Save to be told", () => told.length === 2, WAIT)
        // Target: the second save reached the share too.
        expect(readBack(target).name === "Second Save" ? "on the share" : "not on the share").toBe("on the share")
        expect(told).toEqual([true, true])
        expect(answers.titles).toEqual([])
    })

    test("a document switch while a copy-back runs: the working copy goes once it lands, and the owner file stays until then", async () => {
        const second = magerie.fs.join(share, "Second.mage")
        newDocument(second, "Second")
        const first = await openShareDoc()
        const folder = magerie.fs.dirname(first.filePath)
        rename("Switched Away")
        wc()._setSnapshotDelayForTests(600)
        app().save.handleSaveDocument()
        flushAll()
        await settle("the copy-back to start", () => status().startsWith("Saving to"), WAIT)
        // In place, so its open does not wait behind the copy-back on the
        // working copies' worker.
        wc()._setForcedForTests(false)
        app().open.handleOpenRecent(second)
        flushAll()
        await settle("the second open", () => app().life.filePath === second, WAIT)
        // Liveness: the copy-back is still on its way.
        expect(magerie.fs.exists(folder) ? "on its way" : "gone").toBe("on its way")
        expect(readBack(doc).name).toBe("Main")
        // Target: nobody can open the share file in between.
        expect(magerie.fs.exists(magerie.document!.ownerFilePath(doc)) ? "held" : "released").toBe("held")
        await settle("the first working copy to go", () => !magerie.fs.exists(folder), WAIT)
        expect(readBack(doc).name).toBe("Switched Away")
        await settle("the first owner file to go", () => !magerie.fs.exists(magerie.document!.ownerFilePath(doc)), WAIT)
    })
})

describeIf(hasArchive() && hasNativeFS() && !isWindowsPlatform(), "in place: a file another machine renamed over this one", () => {
    const dirs: string[] = []
    afterEach(() => {
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    test("renamed over while the save runs: asked after it, and Replace Their Version lands ours", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `wc-moved-during-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, "Main.mage")
        const made = createDocument(path, "Main")
        if (!made.ok) throw new Error(made.error.message)
        expect(made.value.save().ok).toBe(true)
        const other = magerie.fs.join(dir, ".upload")
        const theirs = createDocument(other, "Theirs")
        if (!theirs.ok) throw new Error(theirs.error.message)
        expect(theirs.value.save().ok).toBe(true)
        theirs.value.close()
        const handleRef = { current: made.value as DocumentHandle | null }
        const nameRef = { current: "Mine" }
        // Another machine's copy-back lands inside this save's transaction
        // (the board position is read there).
        let renameDuringSave = false
        let renamed = false
        let saveApi: UseDocumentSaveResult | null = null
        function Harness() {
            const graphRef = useRef<Graph>({ nodes: [], connections: [] } as unknown as Graph)
            saveApi = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef: handleRef, setDocHandle: (h) => { handleRef.current = h },
                documentNameRef: nameRef, filePathRef: useRef<string | null>(path),
                setFilePath: () => {}, setIsDirty: () => {}, addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null), getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
                getBoardView: () => {
                    if (renameDuringSave && !renamed) renamed = magerie.fs.rename(other, path).ok
                    return undefined
                },
            })
            return null
        }
        mountTestHarness(<Harness />)
        flushAll()
        const titles: string[] = []
        const next: number[] = [2]
        stubNative(magerie.dialog, "showAlert", ((o: { title: string }, cb?: (i: number) => void) => {
            titles.push(o.title)
            const choice = next.shift() ?? 2
            setTimeout(() => cb?.(choice), 0)
        }) as typeof magerie.dialog.showAlert)
        renameDuringSave = true
        const out = saveApi!.saveToPath(path, { nodes: [], connections: [] } as unknown as Graph)
        // Liveness: the rename landed inside the save, after the check before it.
        expect(renamed).toBe(true)
        // Target: not reported saved; the person is asked.
        expect(out.ok ? "reported saved" : "not saved").toBe("not saved")
        await settle("the prompt", () => titles.length === 1, WAIT)
        expect(titles[0]).toBe(conflictPromptWords(path).title)
        expect(readBack(path).name).toBe("Theirs")
        next.push(1)   // Replace Their Version
        renameDuringSave = false
        saveApi!.saveToPath(path, { nodes: [], connections: [] } as unknown as Graph)
        await settle("the second prompt", () => titles.length === 2, WAIT)
        await settle("ours over theirs", () => readBack(path).name === "Mine", WAIT)
        // The Replace closed the old handle.
        expect(handleRef.current).not.toBe(made.value)
        handleRef.current!.close()
    })

    test("the next save asks (Save As, Replace Their Version, Cancel), never a bare save error", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `wc-moved-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, "Main.mage")
        const made = createDocument(path, "Main")
        if (!made.ok) throw new Error(made.error.message)
        expect(made.value.save().ok).toBe(true)
        const handleRef = { current: made.value as DocumentHandle | null }
        const nameRef = { current: "Mine" }
        let saveApi: UseDocumentSaveResult | null = null
        function Harness() {
            const graphRef = useRef<Graph>({ nodes: [], connections: [] } as unknown as Graph)
            saveApi = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef: handleRef, setDocHandle: (h) => { handleRef.current = h },
                documentNameRef: nameRef, filePathRef: useRef<string | null>(path),
                setFilePath: () => {}, setIsDirty: () => {}, addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null), getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
            })
            return null
        }
        mountTestHarness(<Harness />)
        flushAll()

        // Another machine's copy-back: a whole file renamed over this one.
        const other = magerie.fs.join(dir, ".upload")
        const theirs = createDocument(other, "Theirs")
        if (!theirs.ok) throw new Error(theirs.error.message)
        expect(theirs.value.save().ok).toBe(true)
        theirs.value.close()
        expect(magerie.fs.rename(other, path).ok).toBe(true)
        // Liveness: SQLite sees the move.
        expect(made.value.hasMoved()).toBe(true)

        const titles: string[] = []
        const next: number[] = [2]
        stubNative(magerie.dialog, "showAlert", ((o: { title: string }, cb?: (i: number) => void) => {
            titles.push(o.title)
            const choice = next.shift() ?? 2
            setTimeout(() => cb?.(choice), 0)
        }) as typeof magerie.dialog.showAlert)
        const out = saveApi!.saveToPath(path, { nodes: [], connections: [] } as unknown as Graph)
        expect(out.ok).toBe(false)
        await settle("the prompt", () => titles.length === 1, WAIT)
        // Target: the conflict prompt, not "Save Failed".
        expect(titles[0]).toBe(conflictPromptWords(path).title)
        expect(readBack(path).name).toBe("Theirs")

        next.push(1)   // Replace Their Version
        saveApi!.saveToPath(path, { nodes: [], connections: [] } as unknown as Graph)
        await settle("the second prompt", () => titles.length === 2, WAIT)
        await settle("ours over theirs", () => readBack(path).name === "Mine", WAIT)
        expect(handleRef.current).not.toBe(made.value)
        expect(handleRef.current!.hasMoved()).toBe(false)
        handleRef.current!.close()
    })
}, { platformGated: isWindowsPlatform() })

describeIf(typeof magerie !== "undefined", "the title bar's status beside the document name", () => {
    test("the words", () => {
        const d = "/Volumes/Mac/Main.mage"
        expect(uploadStatusWords({ kind: "copying", documentPath: d, done: 40, total: 100 })).toBe("Copying from Mac... 40%")
        expect(uploadStatusWords({ kind: "uploading", documentPath: d })).toBe("Saving to Mac...")
        expect(uploadStatusWords({ kind: "failed", documentPath: d, reason: "gone" })).toBe("Not saved to Mac")
        expect(uploadStatusWords({ kind: "conflict", documentPath: d })).toBe("Not saved to Mac")
        expect(conflictPromptWords(d)).toEqual({
            title: "Changed on Mac",
            message: "Someone else saved Main.mage since you opened it. Your changes are still here.",
            buttons: ["Save As...", "Replace Their Version", "Cancel"],
        })
        expect(shareName("\\\\Mac\\Videos\\Main.mage")).toBe("Mac")
        expect(shareName("Z:\\Main.mage")).toBe("Z:")
    })

    test("shows, reads, and sits in the pill to the name's right", () => {
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 600 }}>
                        <TitleBar documentName="Main" isDirty={false} documentStatus="Saving to Mac..." onAction={() => {}} />
                    </View>
                </ThemeProvider>
            </SettingsProvider>,
        )
        flushAll()
        expect(getText("titlebar-document-status")).toBe("Saving to Mac...")
        expectElement("titlebar-document-status").toBeVisible()
        expectElement("titlebar-document-status").toMeetWCAG("AA")
        expectElement("titlebar-document-status").toBeInsideOf("harness-root")
        expectElement("titlebar-document-status").toNotBeTruncated()
        const name = getRect("titlebar-document-name")
        const st = getRect("titlebar-document-status")
        expect(st.x >= name.x + name.width).toBe(true)
        // titlebar-playback-expand is width 0 while playback is idle, on
        // purpose (titlebar-buttons.test.tsx).
        const errors = auditLayout("harness-root")
            .filter(i => i.severity === "error" && i.testId !== "titlebar-playback-expand")
        expect(JSON.stringify(errors, null, 2)).toBe("[]")
    })
})
