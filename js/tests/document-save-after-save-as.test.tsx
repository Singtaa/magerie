// File > Save after a Save As writes the board (#1127). On the Mac a Save As
// re-points the window's NSDocument at the new file, and the next File > Save
// must write that file like any other Save, with no NSDocument sheet left on
// the window: it asked "This document has been renamed" and wrote nothing.
// Through NSDocument's own routes: saveDocument: for File > Save,
// saveToURL:... NSSaveAsOperation for the Save As (what NSDocument calls once
// its panel returns the path). Windows keeps no document object of its own
// (the JS layer's path is the record), and runs the same claim through its
// menu commands and the save dialog's answer.

import { describe, describeIf, test, expect, expectDialog, afterEach, settle, repoPath, stubNative, getText } from "./framework"
import { mountProductionApp, addNoiseNode } from "./test-helpers"
import { openDocumentForEdit } from "../src/document"
import { getFlipbookSessions, hasPendingFlipbookFrameBytes } from "../src/canvas"
import { getNodeRegistry } from "../src/nodes"
import { isWindowsPlatform } from "../src/utils"

const FIXTURE = "js/tests/fixtures/paint-save/pre-m7-board.mage"
const FLIPBOOK = "fb-pre-m7"
const FRAMES = ["frame-pre-1", "frame-pre-2", "frame-pre-3"]

function fileSha(path: string): string {
    const read = magerie.fs.readFileBuffer(path)
    if (!read.ok) throw new Error(`${path}: ${read.error}`)
    return magerie.crypto!.sha256(read.value)
}

/** The node ids a .mage's root board holds. */
function savedNodeIds(path: string): string[] {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    if (!opened.ok) throw new Error(opened.error.message)
    try {
        return opened.value.document.graph.nodes.map(n => n.id)
    } finally {
        opened.value.close()
    }
}

const dirty = () => getText("titlebar-document-name").startsWith("•")

describe("File > Save after a Save As (#1127)", () => {
    const paths: string[] = []
    afterEach(async () => {
        // A sheet a red run leaves up: its Cancel, so the window takes the next test.
        if (magerie.injectDocumentCommand("closePrompt")) magerie.injectDocumentCommand("closePrompt", "cancel")
        for (const p of paths.splice(0)) {
            await new Promise<boolean>(resolve => magerie.document!.releaseOwner(p, resolve))
            if (magerie.fs.exists(p)) magerie.fs.delete(p)
        }
    })

    test("writes the edit to the Save As file, and no sheet is left", async () => {
        const read = magerie.fs.readFileBuffer(repoPath(FIXTURE))
        if (!read.ok) throw new Error(`the fixture: ${read.error}`)
        const a = magerie.fs.join(magerie.fs.tempDir, `magerie-saveas-a-${Date.now()}.mage`)
        const c = magerie.fs.join(magerie.fs.tempDir, `magerie-saveas-c-${Date.now()}.mage`)
        paths.push(a, c)
        magerie.fs.writeFileBuffer(a, read.value)

        // Each save NSDocument hands the JS layer, and how it ended (the Mac's
        // route; Windows saves from its menu commands): the trail a red prints.
        const doc = magerie.document!
        const requests: string[] = []
        const completes: boolean[] = []
        const onSaveRequested = doc.onSaveRequested.bind(doc)
        const completeSave = doc.completeSave.bind(doc)
        stubNative(doc, "onSaveRequested", (cb: (p?: string) => void) => onSaveRequested((p?: string) => { requests.push(p ?? ""); cb(p) }))
        stubNative(doc, "completeSave", (ok: boolean) => { completes.push(ok); completeSave(ok) })
        const trail = () => `requests ${JSON.stringify(requests)}, completes ${JSON.stringify(completes)}`

        mountProductionApp({ document: a })
        await settle("A's frames load", () => {
            const store = getFlipbookSessions(FLIPBOOK)
            return !!store && FRAMES.every(f => store.frames.has(f) && !hasPendingFlipbookFrameBytes(FLIPBOOK, f))
        }, { pump: "frames", budgetMs: 10_000 })

        // Liveness: an edit and File > Save on A land.
        await addNoiseNode()
        await settle("A is dirty", dirty, { pump: "frames", budgetMs: 2_000 })
        const aSha = fileSha(a)
        expect(magerie.injectDocumentCommand("save"), "File > Save on A").toBe(true)
        await settle("A's save lands", () => !dirty() && fileSha(a) !== aSha, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })

        // Save As C. On Windows it shows the save dialog the command answered
        // in advance; declared, so a second dialog (from the Save on C) fails.
        if (isWindowsPlatform()) expectDialog({ kind: "save", title: "Save Document" })
        expect(magerie.injectDocumentCommand("saveAs", c), "Save As").toBe(true)
        await settle("the Save As lands", () => magerie.fs.exists(c) && !dirty(), { pump: "frames", budgetMs: 15_000, intervalMs: 50 })

        // The target: another edit, and File > Save writes it to C.
        const noise = await addNoiseNode()
        await settle("C is dirty", dirty, { pump: "frames", budgetMs: 2_000 })
        const cSha = fileSha(c)
        const ran = magerie.injectDocumentCommand("save")
        await settle("the Save on C lands", () => !dirty() && fileSha(c) !== cSha, { pump: "frames", budgetMs: 8_000, intervalMs: 50 }).catch(() => {})
        const reading = { ran, wroteC: fileSha(c) !== cSha, clean: !dirty(), sheet: magerie.injectDocumentCommand("closePrompt") }
        expect(JSON.stringify(reading), trail()).toBe(JSON.stringify({ ran: true, wroteC: true, clean: true, sheet: false }))
        expect(savedNodeIds(c), "C holds the edit").toContain(noise)
    })

    // Both platforms, each through its own route (#1237).
    test("a Save pressed right behind a Save As leaves the file before it alone", async () => {
        const read = magerie.fs.readFileBuffer(repoPath(FIXTURE))
        if (!read.ok) throw new Error(`the fixture: ${read.error}`)
        const a = magerie.fs.join(magerie.fs.tempDir, `magerie-savebehind-a-${Date.now()}.mage`)
        const c = magerie.fs.join(magerie.fs.tempDir, `magerie-savebehind-c-${Date.now()}.mage`)
        paths.push(a, c)
        magerie.fs.writeFileBuffer(a, read.value)
        // The Mac tells NSDocument how each save ended.
        const doc = magerie.document!
        let ended = 0
        const completeSave = doc.completeSave.bind(doc)
        stubNative(doc, "completeSave", (ok: boolean) => { completeSave(ok); ended++ })
        mountProductionApp({ document: a })
        await settle("A's frames load", () => {
            const store = getFlipbookSessions(FLIPBOOK)
            return !!store && FRAMES.every(f => store.frames.has(f) && !hasPendingFlipbookFrameBytes(FLIPBOOK, f))
        }, { pump: "frames", budgetMs: 10_000 })
        const first = await addNoiseNode()
        await settle("A is dirty", dirty, { pump: "frames", budgetMs: 2_000 })
        const aSha = fileSha(a)

        // Pressed once the file is chosen: on Windows the dialog's answer
        // comes a turn after the command.
        let pressed = false
        const pressSave = () => { pressed = magerie.injectDocumentCommand("save") }
        if (isWindowsPlatform()) {
            expectDialog({ kind: "save", title: "Save Document" })
            const showSaveDialog = magerie.dialog.showSaveDialog.bind(magerie.dialog)
            stubNative(magerie.dialog, "showSaveDialog", ((o, cb) => showSaveDialog(o, p => { cb(p); pressSave() })) as typeof showSaveDialog)
        }
        expect(magerie.injectDocumentCommand("saveAs", c), "Save As").toBe(true)
        if (!isWindowsPlatform()) pressSave()
        await settle("the Save As lands", () => pressed && magerie.fs.exists(c) && !dirty(), { pump: "frames", budgetMs: 15_000, intervalMs: 50 })

        // Saves run in order, so once one more has landed the one behind the
        // Save As has too, wherever it went.
        const second = await addNoiseNode()
        await settle("C is dirty", dirty, { pump: "frames", budgetMs: 2_000 })
        expect(magerie.injectDocumentCommand("save"), "the next Save").toBe(true)
        await settle("the next Save lands", () => !dirty() && savedNodeIds(c).includes(second) && (isWindowsPlatform() || ended === 3), { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
        expect(savedNodeIds(c)).toContain(first)
        expect(fileSha(a), "the file before the Save As").toBe(aSha)
    })
})

// The Mac's NSDocument takes the Save As file a main-queue turn after the save
// ends. A File > Save already queued by then runs first (#1237).
describeIf(!isWindowsPlatform(), "File > Save queued around a Save As (#1237)", () => {
    const paths: string[] = []
    afterEach(async () => {
        if (magerie.injectDocumentCommand("closePrompt")) magerie.injectDocumentCommand("closePrompt", "cancel")
        for (const p of paths.splice(0)) {
            await new Promise<boolean>(resolve => magerie.document!.releaseOwner(p, resolve))
            if (magerie.fs.exists(p)) magerie.fs.delete(p)
        }
    })

    // "ends": queued right behind the Save As's end. "starts": right behind its start.
    for (const when of ["ends", "starts"] as const) test(`one queued as a Save As ${when} goes to the Save As file, and the file before it is left alone`, async () => {
        const read = magerie.fs.readFileBuffer(repoPath(FIXTURE))
        if (!read.ok) throw new Error(`the fixture: ${read.error}`)
        const a = magerie.fs.join(magerie.fs.tempDir, `magerie-savequeued-a-${Date.now()}.mage`)
        const c = magerie.fs.join(magerie.fs.tempDir, `magerie-savequeued-c-${Date.now()}.mage`)
        paths.push(a, c)
        magerie.fs.writeFileBuffer(a, read.value)

        const doc = magerie.document!
        const requests: string[] = []
        let completes = 0
        let queued = false
        const onSaveRequested = doc.onSaveRequested.bind(doc)
        const completeSave = doc.completeSave.bind(doc)
        stubNative(doc, "onSaveRequested", (cb: (p?: string) => void) => onSaveRequested((p?: string) => { requests.push(p ?? ""); cb(p) }))
        stubNative(doc, "completeSave", (ok: boolean) => {
            completeSave(ok)
            // The Save lands on the main queue right behind the Save As's end.
            if (++completes === 1 && when === "ends") queued = magerie.injectDocumentCommand("save")
        })

        mountProductionApp({ document: a })
        await settle("A's frames load", () => {
            const store = getFlipbookSessions(FLIPBOOK)
            return !!store && FRAMES.every(f => store.frames.has(f) && !hasPendingFlipbookFrameBytes(FLIPBOOK, f))
        }, { pump: "frames", budgetMs: 10_000 })
        const noise = await addNoiseNode()
        await settle("A is dirty", dirty, { pump: "frames", budgetMs: 2_000 })
        const aSha = fileSha(a)

        expect(magerie.injectDocumentCommand("saveAs", c), "Save As").toBe(true)
        if (when === "starts") queued = magerie.injectDocumentCommand("save")
        await settle("both saves end", () => completes >= 2, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
        expect(queued).toBe(true)
        expect(requests).toEqual([c, c])
        expect(fileSha(a)).toBe(aSha)
        expect(savedNodeIds(c)).toContain(noise)
        expect(dirty()).toBe(false)
        expect(magerie.injectDocumentCommand("closePrompt"), "no sheet is left").toBe(false)
    })

    // The window leaves the board as the Save As ends, with a Save waiting
    // behind it: to an untitled board, or to another file.
    for (const to of ["an untitled board", "another file"] as const) test(`one still waiting when the window goes to ${to} is dropped, and the next goes to the window's own file`, async () => {
        const read = magerie.fs.readFileBuffer(repoPath(FIXTURE))
        if (!read.ok) throw new Error(`the fixture: ${read.error}`)
        const [a, c, d] = ["a", "c", "d"].map(n => magerie.fs.join(magerie.fs.tempDir, `magerie-saveleft-${n}-${Date.now()}.mage`))
        paths.push(a, c, d)
        magerie.fs.writeFileBuffer(a, read.value)

        const doc = magerie.document!
        const requests: string[] = []
        let ended = 0
        const onSaveRequested = doc.onSaveRequested.bind(doc)
        const completeSave = doc.completeSave.bind(doc)
        const setFilePath = doc.setFilePath.bind(doc)
        stubNative(doc, "onSaveRequested", (cb: (p?: string) => void) => onSaveRequested((p?: string) => { requests.push(p ?? ""); cb(p) }))
        stubNative(doc, "completeSave", (ok: boolean) => {
            ended++
            // Told just before the save's end, or just after it.
            if (ended === 1 && to === "another file") setFilePath(d)
            completeSave(ok)
            if (ended === 1 && to === "an untitled board") setFilePath("")
        })
        mountProductionApp({ document: a })
        await settle("A's frames load", () => {
            const store = getFlipbookSessions(FLIPBOOK)
            return !!store && FRAMES.every(f => store.frames.has(f) && !hasPendingFlipbookFrameBytes(FLIPBOOK, f))
        }, { pump: "frames", budgetMs: 10_000 })
        await addNoiseNode()
        await settle("A is dirty", dirty, { pump: "frames", budgetMs: 2_000 })

        expect(magerie.injectDocumentCommand("saveAs", c), "Save As").toBe(true)
        expect(magerie.injectDocumentCommand("save"), "the Save behind it").toBe(true)
        await settle("the Save As ends", () => ended >= 1, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
        if (to === "an untitled board") setFilePath(d)
        expect(magerie.injectDocumentCommand("save"), "the next Save").toBe(true)
        await settle("the next Save ends", () => ended >= 2, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
        expect(requests).toEqual([c, d])
    })
}, { platformGated: isWindowsPlatform() })
