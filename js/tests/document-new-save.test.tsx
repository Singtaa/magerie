// File > New in place, then File > Save (#1072, macOS). New gives the window
// an untitled board, so the window's NSDocument must be untitled too: a Save
// then asks for a path (the save panel), and the file that was open before
// New is never written. Under --test nobody answers NSDocument's own panel,
// so File > Save answers false on an untitled document, as on Windows: the
// caller Saves As instead. A Save As to a new path then holds the new board,
// and the earlier file keeps its bytes.

import { describeIf, test, expect, afterEach, settle, repoPath, stubNative, getText } from "./framework"
import { mountProductionApp, addNoiseNode } from "./test-helpers"
import { openDocumentForEdit } from "../src/document"
import { getFlipbookSessions, hasPendingFlipbookFrameBytes } from "../src/canvas"
import { getNodeRegistry } from "../src/nodes"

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

describeIf(magerie.platform === "macos", "File > Save after File > New", () => {
    const paths: string[] = []
    afterEach(async () => {
        for (const p of paths.splice(0)) {
            await new Promise<boolean>(resolve => magerie.document!.releaseOwner(p, resolve))
            if (magerie.fs.exists(p)) magerie.fs.delete(p)
        }
    })

    test("asks for a path and leaves the earlier file as it was", async () => {
        const read = magerie.fs.readFileBuffer(repoPath(FIXTURE))
        if (!read.ok) throw new Error(`the fixture: ${read.error}`)
        const a = magerie.fs.join(magerie.fs.tempDir, `magerie-new-save-a-${Date.now()}.mage`)
        const c = magerie.fs.join(magerie.fs.tempDir, `magerie-new-save-c-${Date.now()}.mage`)
        paths.push(a, c)
        magerie.fs.writeFileBuffer(a, read.value)

        // Each save NSDocument hands the JS layer, and how it ended: where a
        // Save that writes nothing stops.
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
        // Liveness: File > Save on A reaches the JS layer and lands.
        const aSha = fileSha(a)
        expect(magerie.injectDocumentCommand("save"), "File > Save on A").toBe(true)
        await settle("A's save lands", () => completes.length === 1, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
        expect(completes[0], trail()).toBe(true)
        expect(requests, trail()).toEqual([a])
        const savedSha = fileSha(a)
        expect(savedSha, "A's save wrote A").not.toBe(aSha)

        expect(magerie.injectMenuCommand("app.newDocument").routed, "File > New").toBe(true)
        // A new board takes the next distinct name, "Board N" (named boards).
        await settle("the new board", () => !getFlipbookSessions(FLIPBOOK) && /^Board \d+$/.test(getText("titlebar-document-name")),
            { pump: "frames", budgetMs: 5_000 })
        const noise = await addNoiseNode()
        await settle("the new board is dirty", () => /^• Board \d+$/.test(getText("titlebar-document-name")), { pump: "frames", budgetMs: 2_000 })

        // The target: the window's document is untitled, so File > Save
        // would put up the panel. Where it runs instead, the trail says how
        // far it got.
        const ranSave = magerie.injectDocumentCommand("save")
        if (ranSave) {
            await settle("the Save on the new board ends", () => completes.length === 2, { pump: "frames", budgetMs: 5_000, intervalMs: 50 }).catch(() => {})
        }
        expect(ranSave, `File > Save on the new board runs on A's file: ${trail()}, A ${fileSha(a) === savedSha ? "unchanged" : "rewritten"}`).toBe(false)
        expect(fileSha(a), "A's bytes").toBe(savedSha)

        // Save As holds the new board, and A still has its own.
        expect(magerie.injectDocumentCommand("saveAs", c), "Save As").toBe(true)
        await settle("the Save As lands", () => magerie.fs.exists(c) && completes.length === 2, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
        expect(completes[1], trail()).toBe(true)
        expect(savedNodeIds(c), "the new board in C").toContain(noise)
        expect(savedNodeIds(a), "A keeps its board").not.toContain(noise)
        expect(fileSha(a), "A's bytes after the Save As").toBe(savedSha)
    })
}, { platformGated: magerie.platform !== "macos" })
