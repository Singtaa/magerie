// The working copy (B1 of docs/working-copy-design.md).
//
// A document on a network volume is copied to a local working folder when it
// opens; SQLite only ever opens the copy, and a save copies the file back to
// the share in one rename, after checking the share file is still the one
// this window last saw. Here the "share" is a folder in the temp dir and the
// working copy is forced on for it; the volume rule itself is
// volume-kind.test.tsx, and the real share run is the opt-in two-machine one.
//
// Another writer is played by hand: a second handle on the share file
// committing in place (an older build, the Mac end of a shared setup, a sqlite3
// shell), or a file renamed over it (another machine's copy-back).

import { describe, describeIf, test, expect, beforeEach, afterEach, settle } from "./framework"
import { hasNativeFS } from "../src/fs"
import { isWindowsPlatform } from "../src/utils"
import { createDocument, openDocumentForEdit, openDocumentReadOnly } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { WorkingCopyOpenResult, WorkingCopyCopyBack, WorkingCopyClose } from "../src/magerie"

const wc = () => magerie.document!.workingCopy

function open(path: string, progress?: (done: number, total: number) => void): Promise<WorkingCopyOpenResult> {
    return new Promise(resolve => wc().open(path, progress ?? null, resolve))
}

function copyBack(store: string, force = false): Promise<WorkingCopyCopyBack> {
    return new Promise(resolve => wc().copyBack(store, force, resolve))
}

function close(store: string, discard = false): Promise<WorkingCopyClose> {
    return new Promise(resolve => wc().close(store, discard, resolve))
}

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

function fileBytes(path: string): Uint8Array {
    const r = magerie.fs.readFileBuffer(path)
    if (!r.ok) throw new Error(`${path}: ${r.error.message}`)
    return new Uint8Array(r.value)
}

/** Whether the document at `path` holds asset `id`, read without writing. */
function holds(path: string, id: string): boolean {
    const r = openDocumentReadOnly(path)
    if (!r.ok) throw new Error(r.error.message)
    const has = r.value.hasAsset(id)
    r.value.close()
    return has
}

/** One commit through a handle: an asset and the manifest. */
function commit(h: DocumentHandle, id: string, seed: number): void {
    expect(h.writeAsset(id, "importedImage", bytes(4096, seed))).toBe(true)
    expect(h.save().ok).toBe(true)
}

describeIf(hasNativeFS(), "working copy: open, copy-back, the check", () => {
    let dir = ""
    let share = ""
    let doc = ""
    const opened: string[] = []

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `working-copy-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        share = magerie.fs.join(dir, "share")
        expect(magerie.fs.mkdir(share).ok).toBe(true)
        wc()._setRootForTests(magerie.fs.join(dir, "working"))
        wc()._setForcedForTests(true)
        doc = magerie.fs.join(share, "Main.mage")
        const made = createDocument(doc, "Main")
        if (!made.ok) throw new Error(made.error.message)
        commit(made.value, "first", 1)
        made.value.close()
    })

    afterEach(async () => {
        // First: a close waits behind a snapshot held at the gate.
        wc()._gateSnapshotsForTests(null)
        for (const store of opened.splice(0)) await close(store, true)
        wc()._setSnapshotDelayForTests(0)
        wc()._setForcedForTests(null)
        magerie.fs.deleteRecursive(dir)
    })

    async function openCopy(): Promise<WorkingCopyOpenResult> {
        const r = await open(doc)
        expect(r.reason).toBe("")
        expect(r.ok).toBe(true)
        opened.push(r.storePath)
        return r
    }

    function edit(store: string): DocumentHandle {
        const r = openDocumentForEdit(store)
        if (!r.ok) throw new Error(r.error.message)
        return r.value
    }

    test("forced, any folder wants one; unforced, the temp folder does not", () => {
        expect(wc().wanted(doc)).toBe(true)
        wc()._setForcedForTests(null)
        expect(wc().wanted(doc)).toBe(false)
    })

    test("unforced, a document on a local volume opens in place: no copy, no folder", async () => {
        wc()._setForcedForTests(null)
        const r = await open(doc)
        expect(r.ok).toBe(true)
        expect(r.inPlace).toBe(true)
        expect(r.storePath).toBe(doc)
        expect(wc().isWorkingCopy(doc)).toBe(false)
        expect(magerie.fs.exists(wc().root()) && (magerie.fs.readDir(wc().root()) as { ok: true; value: unknown[] }).value.length > 0).toBe(false)
        // And a save onto a new local path makes nothing either.
        const made = await new Promise<WorkingCopyOpenResult>(resolve => wc().create(magerie.fs.join(share, "New.mage"), resolve))
        expect(made.inPlace).toBe(true)
        expect(made.storePath).toBe(magerie.fs.join(share, "New.mage"))
    })

    test("a reload or a quit forgets them: a folder the share holds goes, one with a commit it lacks stays", async () => {
        const synced = await openCopy()
        const h1 = edit(synced.storePath)
        commit(h1, "landed", 4)
        expect((await copyBack(synced.storePath)).outcome).toBe("landed")
        h1.close()
        const other = magerie.fs.join(share, "Other.mage")
        const made = createDocument(other, "Other")
        if (!made.ok) throw new Error(made.error.message)
        commit(made.value, "o", 5)
        made.value.close()
        const unsynced = await open(other)
        opened.push(unsynced.storePath)
        const h2 = edit(unsynced.storePath)
        commit(h2, "local only", 6)
        h2.close()
        // Liveness: both folders are there, both registered.
        expect(magerie.fs.exists(synced.folder)).toBe(true)
        expect(magerie.fs.exists(unsynced.folder)).toBe(true)
        wc()._forgetAllForTests()
        // Target: only the share-held one went.
        expect(magerie.fs.exists(unsynced.folder) ? "kept" : "deleted").toBe("kept")
        expect(magerie.fs.exists(synced.folder) ? "kept" : "deleted").toBe("deleted")
        expect(wc().isWorkingCopy(unsynced.storePath)).toBe(false)
        // Left for recovery, so the test clears it.
        magerie.fs.deleteRecursive(unsynced.folder)
    })

    test("forced, an open is not in place", async () => {
        const r = await openCopy()
        expect(r.inPlace).toBe(false)
    })

    test("open copies the document into a working folder of its own, with progress", async () => {
        const seen: Array<[number, number]> = []
        const r = await open(doc, (done, total) => seen.push([done, total]))
        expect(r.ok).toBe(true)
        opened.push(r.storePath)
        expect(r.storePath.startsWith(wc().root())).toBe(true)
        expect(r.storePath).not.toBe(doc)
        expect(magerie.fs.basename(r.storePath)).toBe("Main.mage")
        expect(fileBytes(doc)).toEqual(fileBytes(r.storePath))
        expect(wc().isWorkingCopy(r.storePath)).toBe(true)
        expect(wc().documentPathOf(r.storePath)).toBe(doc)
        // The share file as copied: its SQLite change counter, size, time.
        expect(r.share.exists).toBe(true)
        expect(r.share.changeCounter > 0).toBe(true)
        expect(r.share.size).toBe((magerie.fs.stat(doc) as { ok: true; value: { size: number } }).value.size)
        // The record a crash leaves for recovery.
        const record = magerie.fs.readFile(magerie.fs.join(r.folder, "source.json"))
        expect(record.ok).toBe(true)
        if (record.ok) expect(JSON.parse(record.value).document).toBe(doc)
        // Progress ends at the whole file.
        expect(seen.length > 0).toBe(true)
        const [done, total] = seen[seen.length - 1]
        expect(done).toBe(total)
        expect(total).toBe(r.share.size)
    })

    test("a document that is not there opens nothing and leaves no folder", async () => {
        const r = await open(magerie.fs.join(share, "Missing.mage"))
        expect(r.ok).toBe(false)
        expect(r.reason).toBe("the document is not there")
        const left = magerie.fs.readDir(wc().root())
        expect(left.ok ? left.value.length : 0).toBe(0)
    })

    test("a save's copy-back lands: the share holds the working copy, and the next one checks against it", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        commit(h, "mine-1", 2)
        const first = await copyBack(r.storePath)
        expect(first.reason).toBe("")
        expect(first.outcome).toBe("landed")
        expect(fileBytes(r.storePath)).toEqual(fileBytes(doc))
        expect(first.share.changeCounter > r.share.changeCounter).toBe(true)
        expect(holds(doc, "mine-1")).toBe(true)
        // Nothing beside the document but the document.
        const beside = magerie.fs.readDir(share, { includeHidden: true })
        expect(beside.ok ? beside.value.map(e => e.name).sort() : []).toEqual(["Main.mage"])
        commit(h, "mine-2", 3)
        const second = await copyBack(r.storePath)
        expect(second.outcome).toBe("landed")
        expect(holds(doc, "mine-2")).toBe(true)
        h.close()
    })

    test("a commit in place on the share since the open: the copy-back refuses, and the share keeps it", async () => {
        const r = await openCopy()
        // The other writer, in place on the share file.
        const peer = edit(doc)
        commit(peer, "theirs", 9)
        peer.close()
        const h = edit(r.storePath)
        commit(h, "mine", 2)
        const back = await copyBack(r.storePath)
        // Target: their write is still there.
        expect(holds(doc, "theirs") && !holds(doc, "mine") ? "theirs stands" : "theirs lost").toBe("theirs stands")
        expect(back.outcome).toBe("conflict")
        expect(back.share.changeCounter > r.share.changeCounter).toBe(true)
        // And the temp file is gone.
        const beside = magerie.fs.readDir(share, { includeHidden: true })
        expect(beside.ok ? beside.value.map(e => e.name).sort() : []).toEqual(["Main.mage"])
        // The working copy keeps the work.
        expect(holds(r.storePath, "mine")).toBe(true)
        h.close()
    })

    test("another machine's copy-back since the open (a file renamed over it): the copy-back refuses", async () => {
        const r = await openCopy()
        const other = magerie.fs.join(share, "other.mage")
        const made = createDocument(other, "Other")
        if (!made.ok) throw new Error(made.error.message)
        commit(made.value, "theirs", 9)
        made.value.close()
        // Windows' rename takes no file in the way: the other machine's
        // replace is a delete and a rename here (the identity changes all the
        // same, which is what the check reads).
        if (isWindowsPlatform()) expect(magerie.fs.delete(doc).ok).toBe(true)
        expect(magerie.fs.rename(other, doc).ok).toBe(true)
        const h = edit(r.storePath)
        commit(h, "mine", 2)
        const back = await copyBack(r.storePath)
        // Target: their file is still there.
        expect(holds(doc, "theirs") ? "theirs stands" : "theirs lost").toBe("theirs stands")
        expect(back.outcome).toBe("conflict")
        h.close()
    })

    test("Replace Their Version lands over a conflict", async () => {
        const r = await openCopy()
        const peer = edit(doc)
        commit(peer, "theirs", 9)
        peer.close()
        const h = edit(r.storePath)
        commit(h, "mine", 2)
        expect((await copyBack(r.storePath)).outcome).toBe("conflict")
        const forced = await copyBack(r.storePath, true)
        expect(forced.outcome).toBe("landed")
        expect(holds(doc, "mine")).toBe(true)
        expect(holds(doc, "theirs")).toBe(false)
        // And the next copy-back checks against what it put there.
        commit(h, "mine-2", 3)
        expect((await copyBack(r.storePath)).outcome).toBe("landed")
        h.close()
    })

    test("saves during a copy-back queue: one more runs, and the share ends on the newest", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        // Another document's copy-back first: the upload lane is shared, so
        // this one's starts late, as under a full run's load (#929).
        const otherDoc = magerie.fs.join(share, "Other.mage")
        const made = createDocument(otherDoc, "Other")
        if (!made.ok) throw new Error(made.error.message)
        commit(made.value, "other-1", 5)
        made.value.close()
        const other = await open(otherDoc)
        expect(other.ok).toBe(true)
        opened.push(other.storePath)
        const oh = edit(other.storePath)
        commit(oh, "other-2", 6)
        wc()._setSnapshotDelayForTests(150)
        const ahead = copyBack(other.storePath)
        commit(h, "save-1", 2)
        // Its snapshot waits at the gate holding its read lock, however late
        // it starts. The saves below then wait for that lock, so they belong
        // to the queued copy-back; and nothing yields once the gate opens, so
        // the first copy-back cannot finish before they queue.
        wc()._gateSnapshotsForTests(r.storePath)
        const a = copyBack(r.storePath)
        await settle("the first copy-back's snapshot", () => wc()._snapshotHeldForTests(r.storePath), { budgetMs: 5000 })
        wc()._gateSnapshotsForTests(null)
        commit(h, "save-2", 3)
        const b = copyBack(r.storePath)
        commit(h, "save-3", 4)
        const c = copyBack(r.storePath)
        expect(wc().busy(r.storePath) ? "busy" : "idle").toBe("busy")
        const [ra, rb, rc] = await Promise.all([a, b, c])
        expect([ra.outcome, rb.outcome, rc.outcome]).toEqual(["landed", "landed", "landed"])
        // The steps time the copy-back: its snapshot held the 150 ms, and a
        // landing ran every step.
        expect(ra.steps.snapshot >= 150 ? "snapshot timed" : `snapshot ${ra.steps.snapshot} ms`).toBe("snapshot timed")
        const steps = [ra.steps.write, ra.steps.check, ra.steps.rename]
        expect(steps.every(ms => ms >= 0) ? "every step timed" : `steps ${steps.join(", ")}`).toBe("every step timed")
        // The two queued saves went as one copy-back, of a newer snapshot.
        expect(rb.uploaded).toBe(rc.uploaded)
        expect(rc.uploaded > ra.uploaded ? "a newer snapshot" : `the same snapshot (${ra.uploaded}, then ${rc.uploaded})`).toBe("a newer snapshot")
        expect(wc().busy(r.storePath) ? "busy" : "idle").toBe("idle")
        expect(holds(doc, "save-3") ? "the share has save-3" : "no save-3 on the share").toBe("the share has save-3")
        expect(fileBytes(r.storePath), "the share's bytes").toEqual(fileBytes(doc))
        expect((await ahead).outcome).toBe("landed")
        oh.close()
        h.close()
    })

    test("an open while another document's copy-back runs does not wait behind it", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        commit(h, "slow", 2)
        wc()._setSnapshotDelayForTests(800)
        let landed = false
        const back = copyBack(r.storePath).then(x => { landed = true; return x })
        const other = magerie.fs.join(share, "Other.mage")
        const made = createDocument(other, "Other")
        if (!made.ok) throw new Error(made.error.message)
        commit(made.value, "o", 3)
        made.value.close()
        const second = await open(other)
        expect(second.ok).toBe(true)
        opened.push(second.storePath)
        // Target: the second open came back first.
        expect(landed).toBe(false)
        expect((await back).outcome).toBe("landed")
        h.close()
    })

    test("a commit during the snapshot waits for it instead of failing, and the copy-back is whole", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        commit(h, "before", 2)
        wc()._setSnapshotDelayForTests(400)
        const back = copyBack(r.storePath)
        // Inside the snapshot's read transaction.
        await new Promise(res => setTimeout(res, 150))
        const t = Date.now()
        commit(h, "during", 3)
        const waited = Date.now() - t
        const landed = await back
        expect(landed.outcome).toBe("landed")
        // It waited for the snapshot (liveness: the snapshot really held it).
        expect(waited > 100).toBe(true)
        // The share holds the state before that commit, whole.
        expect(holds(doc, "before")).toBe(true)
        expect(holds(doc, "during")).toBe(false)
        wc()._setSnapshotDelayForTests(0)
        expect((await copyBack(r.storePath)).outcome).toBe("landed")
        expect(holds(doc, "during")).toBe(true)
        h.close()
    })

    test("close after the last copy-back landed deletes the working folder", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        commit(h, "mine", 2)
        expect((await copyBack(r.storePath)).outcome).toBe("landed")
        h.close()
        opened.splice(opened.indexOf(r.storePath), 1)
        const closed = await close(r.storePath)
        // Target: nothing is left in working/.
        expect(magerie.fs.exists(r.folder) ? "left" : "gone").toBe("gone")
        expect(closed.deleted).toBe(true)
        expect(closed.synced).toBe(true)
        // The share held it already: no copy-back at the close.
        expect(closed.copyBack).toBe(null)
        expect(wc().isWorkingCopy(r.storePath)).toBe(false)
    })

    test("a commit with no copy-back after it: close copies it back first, then deletes", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        commit(h, "copied", 2)
        expect((await copyBack(r.storePath)).outcome).toBe("landed")
        // An autosave, or a migration at open: committed, never copied back.
        commit(h, "unsynced", 3)
        h.close()
        opened.splice(opened.indexOf(r.storePath), 1)
        const closed = await close(r.storePath)
        // Target: the share holds that commit before the folder went.
        expect(holds(doc, "unsynced") ? "on the share" : "lost").toBe("on the share")
        // The close found the share behind and copied back.
        expect(closed.copyBack?.outcome).toBe("landed")
        expect(closed.deleted).toBe(true)
        expect(magerie.fs.exists(r.folder)).toBe(false)
    })

    test("close after a refused copy-back keeps the folder for recovery; discard deletes it", async () => {
        const r = await openCopy()
        const peer = edit(doc)
        commit(peer, "theirs", 9)
        peer.close()
        const h = edit(r.storePath)
        commit(h, "mine", 2)
        expect((await copyBack(r.storePath)).outcome).toBe("conflict")
        h.close()
        opened.splice(opened.indexOf(r.storePath), 1)
        const kept = await close(r.storePath)
        // Target: the work the share does not hold is still on this disk.
        expect(magerie.fs.exists(r.folder) && holds(r.storePath, "mine") ? "kept" : "deleted").toBe("kept")
        // The close tried once more, checked, and their version still stands.
        expect(kept.copyBack?.outcome).toBe("conflict")
        expect(kept.deleted).toBe(false)
        expect(kept.synced).toBe(false)
        expect(holds(doc, "theirs")).toBe(true)
        // Still registered, so the caller can ask, then close again.
        expect(wc().isWorkingCopy(r.storePath)).toBe(true)
        const discarded = await close(r.storePath, true)
        expect(discarded.deleted).toBe(true)
        expect(discarded.copyBack).toBe(null)
        expect(magerie.fs.exists(r.folder)).toBe(false)
        expect(holds(doc, "theirs")).toBe(true)
    })

    test("close waits for a copy-back under way, then deletes", async () => {
        const r = await openCopy()
        const h = edit(r.storePath)
        commit(h, "mine", 2)
        wc()._setSnapshotDelayForTests(200)
        const back = copyBack(r.storePath)
        h.close()
        opened.splice(opened.indexOf(r.storePath), 1)
        const closed = close(r.storePath)
        expect((await back).outcome).toBe("landed")
        expect((await closed).deleted).toBe(true)
        expect(holds(doc, "mine")).toBe(true)
        expect(magerie.fs.exists(r.folder)).toBe(false)
    })
})
