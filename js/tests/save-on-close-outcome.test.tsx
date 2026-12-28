// Save on close reports what the save did (#821 item 1).
//
// A native save request (Windows' quit prompt "Save", NSDocument's save on
// close) runs useDocumentSave's handleNativeSaveRequest, which saves and then
// calls magerie.document.completeSave(success). Native closes the window on
// true and keeps it open on false. The handler passed true whatever the save
// returned, so a save that failed (folder gone, disk full) closed the window
// with the work unsaved.
//
// Driven through the real hook, with completeSave and the save dialog stubbed:
//  - a titled document whose folder cannot hold the file: completeSave(false);
//  - an untitled one whose dialog picks such a path: completeSave(false);
//  - liveness: the same handler on a writable path completes true.
//
// And a Save pressed while a Save As waits its turn writes the new file: it
// kept the path of the press and went back over the old one (#1237).

import React, { useRef } from "react"
import { describeIf, test, expect, afterEach, mountTestHarness, flushAll, settle, stubNative, expectDialog } from "./framework"
import { hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { createBakeLayerCache, useDocumentSave } from "../src/app"
import type { UseDocumentSaveResult } from "../src/app"
import type { Graph } from "../src/node-graph"
import { hasNativeFS } from "../src/fs"

// A save prepares its target on a worker first (document/workingCopy.ts), so
// each test waits until native is told: no fixed wait covers it, and a
// completion left running would land in the next test's stub.

type SaveDialog = typeof magerie.dialog.showSaveDialog

describeIf(hasArchive() && hasNativeFS() && magerie.document !== undefined, "save on close completes with the save's outcome (#821)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function setup(filePath: string | null): { api: { current: UseDocumentSaveResult | null }; completions: boolean[] } {
        const api: { current: UseDocumentSaveResult | null } = { current: null }
        const completions: boolean[] = []
        stubNative(magerie.document!, "completeSave", (success: boolean) => { completions.push(success) })
        function Harness() {
            const graphRef = useRef<Graph>({ nodes: [], connections: [] } as unknown as Graph)
            const docHandleRef = useRef<DocumentHandle | null>(null)
            api.current = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef, setDocHandle: (h) => { docHandleRef.current = h; if (h) handles.push(h) },
                documentNameRef: useRef("Close test"), filePathRef: useRef<string | null>(filePath),
                setFilePath: () => {}, setIsDirty: () => {}, addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null), getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
            })
            return null
        }
        mountTestHarness(<Harness />)
        flushAll()
        return { api, completions }
    }

    /** A temp dir and, inside it, a path no file can be created at: its
     *  parent is a regular file. */
    function paths(tag: string): { good: string; bad: string } {
        const fs = magerie.fs
        const dir = fs.join(fs.tempDir, `magerie-close-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        fs.mkdir(dir, true)
        const blocker = fs.join(dir, "blocker")
        magerie.fs.writeFile(blocker, "not a folder")
        return { good: fs.join(dir, "doc.mage"), bad: fs.join(blocker, "doc.mage") }
    }

    test("a titled document: a writable path completes true, a failing save completes false", async () => {
        const { good, bad } = paths("titled")
        const ok = setup(good)
        ok.api.current!.handleNativeSaveRequest()
        await settle("native told of the save", () => ok.completions.length > 0, { budgetMs: 5000 })
        expect(magerie.fs.exists(good)).toBe(true)
        expect(ok.completions).toEqual([true])

        const failing = setup(bad)
        expectDialog({ kind: "alert", title: "Save Failed" })
        failing.api.current!.handleNativeSaveRequest()
        await settle("native told of the save", () => failing.completions.length > 0, { budgetMs: 5000 })
        expect(magerie.fs.exists(bad)).toBe(false)
        expect(failing.completions).toEqual([false])
    })

    // Pressed in the Save As's own turn, or in the claim before its write; and
    // the close's Save, which asks for the open document's file.
    for (const [press, when] of [["Save", "in its turn"], ["Save", "at once"], ["the close's Save", "at once"]] as const) test(`${press} pressed ${when} behind a Save As writes the Save As file, not the one before it (#1237)`, async () => {
        stubNative(magerie.document!, "completeSave", () => {})
        const a = paths("queued").good
        const c = magerie.fs.join(paths("queued-as").good, "..", "copy.mage")
        const api: { current: UseDocumentSaveResult | null } = { current: null }
        const saved: string[] = []
        // The save queue asks this first in each save's turn.
        let inTurn: (() => void) | null = null
        const docHandle: { current: DocumentHandle | null } = { current: null }
        const filePath: { current: string | null } = { current: a }
        function Harness() {
            const graphRef = useRef<Graph>({ nodes: [], connections: [] } as unknown as Graph)
            api.current = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef: docHandle, setDocHandle: (h) => { docHandle.current = h; if (h) handles.push(h) },
                documentNameRef: useRef("Queue test"), filePathRef: filePath,
                setFilePath: (p) => { filePath.current = p; if (p) saved.push(p) }, setIsDirty: () => {}, addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null), getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
                bakeCache: createBakeLayerCache(),
                layerFilesReady: () => { const now = inTurn; inTurn = null; now?.(); return false },
                claimDocument: () => new Promise<boolean>(resolve => { setTimeout(() => resolve(true), 50) }),
            })
            return null
        }
        mountTestHarness(<Harness />)
        flushAll()
        api.current!.handleSaveDocument()
        await settle("the first save", () => saved.length === 1, { budgetMs: 5000 })

        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (p: string) => void) => cb(c)) as SaveDialog)
        const save = () => press === "Save" ? api.current!.handleSaveDocument() : api.current!.handleNativeSaveRequest()
        if (when === "in its turn") inTurn = save
        api.current!.handleSaveDocumentAs()
        if (when === "at once") save()
        await settle("the Save As and the Save", () => saved.length === 3, { budgetMs: 5000 })
        expect(saved).toEqual([a, c, c])
        expect(docHandle.current?.documentPath).toBe(c)
    })

    test("an untitled document: the dialog's path fails, completeSave(false)", async () => {
        const { bad } = paths("untitled")
        let asked = 0
        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (p: string) => void) => { asked++; cb(bad) }) as SaveDialog)
        const { api, completions } = setup(null)
        expectDialog({ kind: "alert", title: "Save Failed" })
        api.current!.handleNativeSaveRequest()
        await settle("native told of the save", () => completions.length > 0, { budgetMs: 5000 })
        expect(asked).toBe(1)
        expect(magerie.fs.exists(bad)).toBe(false)
        expect(completions).toEqual([false])
    })
})
