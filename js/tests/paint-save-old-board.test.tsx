// A board saved before #922 M7 opens and saves byte for byte after it.
// fixtures/paint-save/pre-m7-board.mage was written by the paint save as it
// was before M7 (the JS-heap PNG caches, frames encoded in JS): an Image
// node with two painted layers and a three-frame Flipbook, opaque
// whole-pixel marks so a decode and an encode give the same bytes back. The
// production App opens a copy, the Flipbook's frames load, and File > Save
// writes it through today's paths (the frames from their layer files). Every
// layer and frame asset in the saved file is then the fixture's, byte for
// byte.
//
// The fixture is a layout-1 file, which Magerie up to 0.1.34 reads and
// layout 2 it does not: opening it changes nothing on disk, and the first
// save keeps the file as it was beside it (#1516).

import { describe, test, expect, afterEach, settle, repoPath, stubNative, getText } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { openDocumentForEdit } from "../src/document"
import { getFlipbookSessions, hasPendingFlipbookFrameBytes } from "../src/canvas"
import { getNodeRegistry } from "../src/nodes"

const FIXTURE = "js/tests/fixtures/paint-save/pre-m7-board.mage"
const FLIPBOOK = "fb-pre-m7"
const FRAMES = ["frame-pre-1", "frame-pre-2", "frame-pre-3"]

const oldCopyOf = (path: string) => path.replace(/\.mage$/, " (old copy).mage")

function sha(path: string): string {
    const r = magerie.fs.readFileBuffer(path)
    return r.ok ? magerie.crypto!.sha256(r.value) : "missing"
}

/** Each layer and frame asset of a .mage: id -> SHA-256 of its bytes. */
function paintAssets(path: string): { hashes: Map<string, string>; storedOnce: boolean } {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    if (!opened.ok) throw new Error(opened.error.message)
    try {
        const hashes = new Map<string, string>()
        for (const a of opened.value.document.assets) {
            if (a.type !== "canvasData") continue
            const bytes = opened.value.readAsset(a.id)
            hashes.set(a.id, bytes ? magerie.crypto!.sha256(bytes) : "unreadable")
        }
        return { hashes, storedOnce: opened.value.document.meta.picturesStoredOnce === true }
    } finally {
        opened.value.close()
    }
}

describe("a board saved before #922 M7 saves byte for byte after it", () => {
    const copies: string[] = []
    // The App claimed the copy's owner file, and keeps it past unmount: let
    // it go (its file goes on a worker) before the copy does.
    afterEach(async () => {
        for (const p of copies.splice(0)) {
            await new Promise<boolean>(resolve => magerie.document!.releaseOwner(p, resolve))
            for (const file of [p, oldCopyOf(p)]) if (magerie.fs.exists(file)) magerie.fs.delete(file)
        }
    })

    test("File > Save keeps every layer and frame of the old board, byte for byte", async () => {
        const fixture = repoPath(FIXTURE)
        const read = magerie.fs.readFileBuffer(fixture)
        if (!read.ok) throw new Error(`the fixture at ${fixture}: ${read.error}`)
        const copy = magerie.fs.join(magerie.fs.tempDir, `magerie-pre-m7-${Date.now()}.mage`)
        copies.push(copy)
        magerie.fs.writeFileBuffer(copy, read.value)
        const before = paintAssets(copy)
        const fileBefore = sha(copy)
        expect(fileBefore, "reading its assets changed nothing").toBe(sha(fixture))
        // Liveness: the fixture holds the two layers and three frames, and
        // predates store-once, so the save stamps it (how its end is seen).
        expect([...before.hashes.keys()].filter(id => id.startsWith("canvas-")).length, "layers").toBe(2)
        expect(FRAMES.every(f => before.hashes.has(`flipbook-${FLIPBOOK}-${f}.png`)), "frames").toBe(true)
        expect(before.storedOnce).toBe(false)

        mountProductionApp({ document: copy })
        await settle("the Flipbook's frames load", () => {
            const store = getFlipbookSessions(FLIPBOOK)
            return !!store && FRAMES.every(f => store.frames.has(f) && !hasPendingFlipbookFrameBytes(FLIPBOOK, f))
        }, { pump: "frames", budgetMs: 10_000 })
        expect(sha(copy), "open in the app, the file is as it was").toBe(fileBefore)
        expect(magerie.fs.exists(oldCopyOf(copy)), "no copy before a save").toBe(false)

        expect(magerie.injectDocumentCommand("save"), "File > Save").toBe(true)
        await settle("the save lands", () => paintAssets(copy).storedOnce, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })

        const after = paintAssets(copy)
        for (const [id, hash] of before.hashes) expect(after.hashes.get(id), id).toBe(hash)
        expect(sha(oldCopyOf(copy)), "the old file, kept beside it").toBe(fileBefore)
    })

    test("a newer Magerie's file opened at the start is named, never shown as an empty board or saved over", async () => {
        const read = magerie.fs.readFileBuffer(repoPath("js/tests/fixtures/blobstore-v1/future-v3.mage"))
        if (!read.ok) throw new Error("the fixture")
        const copy = magerie.fs.join(magerie.fs.tempDir, `magerie-newer-${Date.now()}.mage`)
        copies.push(copy)
        magerie.fs.writeFileBuffer(copy, read.value)
        const before = sha(copy)
        const said: string[] = []
        stubNative(magerie.dialog, "showAlert", ((o: { title: string; message: string }, done?: (i: number) => void) => {
            said.push(o.message)
            done?.(0)
        }) as typeof magerie.dialog.showAlert)
        mountProductionApp({ document: copy })
        await settle("the open is refused", () => said.length > 0, { pump: "frames", budgetMs: 10_000 })
        const name = copy.split(/[\\/]/).pop()
        expect(said[0]).toBe(`"${name}" was made by a newer Magerie. Update this one to open it. This is a new board.`)
        expect(getText("titlebar-document-name"), "a new board, under a name of its own").toMatch(/^•? ?Board \d+$/)
        expect(sha(copy), "the file is untouched").toBe(before)
    })
})

// One window, two documents: the window's NSDocument follows the open file,
// and so must the file date it checks a Save against. Open A and save it
// (the date is A's), then open B, written after that save, and save: B's
// file is newer than A's date, so a date left behind asked "changed by
// another application" and saved nothing until answered.
describe("a Save after switching to a newer document", () => {
    const copies: string[] = []
    afterEach(async () => {
        for (const p of copies.splice(0)) {
            await new Promise<boolean>(resolve => magerie.document!.releaseOwner(p, resolve))
            for (const file of [p, oldCopyOf(p)]) if (magerie.fs.exists(file)) magerie.fs.delete(file)
        }
    })

    /** A fresh copy of the fixture, which predates store-once: a save stamps
     *  it, which is how a save's end is seen. */
    function freshCopy(name: string): string {
        const read = magerie.fs.readFileBuffer(repoPath(FIXTURE))
        if (!read.ok) throw new Error(`the fixture: ${read.error}`)
        const copy = magerie.fs.join(magerie.fs.tempDir, `magerie-switch-${name}-${Date.now()}.mage`)
        copies.push(copy)
        magerie.fs.writeFileBuffer(copy, read.value)
        expect(paintAssets(copy).storedOnce, `${name} unstamped`).toBe(false)
        return copy
    }

    async function openAndSave(copy: string, label: string): Promise<void> {
        mountProductionApp({ document: copy })
        await settle(`${label}'s frames load`, () => {
            const store = getFlipbookSessions(FLIPBOOK)
            return !!store && FRAMES.every(f => store.frames.has(f) && !hasPendingFlipbookFrameBytes(FLIPBOOK, f))
        }, { pump: "frames", budgetMs: 10_000 })
        expect(magerie.injectDocumentCommand("save"), "File > Save").toBe(true)
        await settle(`${label}'s save lands`, () => paintAssets(copy).storedOnce, { pump: "frames", budgetMs: 15_000, intervalMs: 50 })
    }

    test("File > Save writes B without asking about another application", async () => {
        // Liveness: A's save lands, so the window holds A's file date.
        await openAndSave(freshCopy("a"), "A")
        // B is written after A's save: newer than the date A left.
        await openAndSave(freshCopy("b"), "B")
    })
})
