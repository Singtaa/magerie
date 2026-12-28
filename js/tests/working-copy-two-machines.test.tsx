// The working copy between two machines, for real.
//
// Opt-in, on both machines at once:
//   MAGERIE_WC_PEER_DIR   a new, empty folder: the same one, by each machine's
//                         own path to it (the Mac's local path, Windows'
//                         \\Mac\... path)
//   MAGERIE_WC_PEER_SIDE  "host" on the machine whose disk holds the folder,
//                         "share" on the one that reaches it over the network
// The setup: the file on the Mac's disk, so the host opens it in place and
// the share side through a working copy, each as the volume decides (the
// first test checks it did). The torn cases of the SMB run, with B on:
//   w  the host's save is under way (a write transaction held) when the
//      share's copy-back lands
//   r  the host has it open when the share's copy-back lands
//   s  the share has it open, the host saves, then the share saves
//   x  the host saves while the share's copy-back is under way, about 6 s
//      before its check
//   x-near  the same, under a second before the check: Windows keeps file
//      metadata for up to 10 s, so the identity read must not be served
//      from it
// Each must end refused or clean, never torn, and a commit the share never
// got is never reported saved: the copy-back refuses, or the host's store
// sees the file moved (SQLite then refuses its writes; the save asks).
// The [WC-2M] lines are the measurement, printed and written to
// <dir>/<side>.log. Afterwards run PRAGMA integrity_check on every .mage by
// hand, on the host.
//
// A rehearsal on one machine: MAGERIE_WC_PEER_FORCE=1 on the share side gives
// it working copies on a local folder.
//
// What it deletes are its own working folders; the folder goes to the Trash
// afterwards.

import { describe, test, expect, skip, wallSleep, optIn } from "./framework"
import { createDocument, openDocumentForEdit, openDocumentReadOnly } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { WorkingCopyCopyBack, WorkingCopyOpenResult } from "../src/magerie"

const DIR = magerie.getenv?.("MAGERIE_WC_PEER_DIR") ?? ""
const SIDE = magerie.getenv?.("MAGERIE_WC_PEER_SIDE") ?? ""
const FORCE = magerie.getenv?.("MAGERIE_WC_PEER_FORCE") === "1"
const OTHER_SIDE = SIDE === "host" ? "share" : "host"
const ON = DIR !== "" && (SIDE === "host" || SIDE === "share")
const OFF = optIn("MAGERIE_WC_PEER_DIR", "a new, empty shared folder, and MAGERIE_WC_PEER_SIDE=host|share, on both machines at once")
const WAIT_MS = 180_000
const CASE_MS = 600_000
// The first meeting: the two machines start minutes apart.
const MEET_MS = 900_000

const wc = () => magerie.document!.workingCopy
const join = (name: string) => magerie.fs.join(DIR, name)

const lines: string[] = []
function log(line: string): void {
    const at = `${new Date().toISOString().slice(11, 23)}Z`
    lines.push(`${at} ${line}`)
    console.log(`[WC-2M] ${SIDE}: ${line}`)
    magerie.fs.writeFile(join(`${SIDE}.log`), lines.join("\n") + "\n")
}

function mark(name: string, content = "1"): void {
    expect(magerie.fs.writeFile(join(name), content).ok).toBe(true)
}

async function until(name: string, waitMs = WAIT_MS): Promise<string> {
    const start = Date.now()
    while (Date.now() - start < waitMs) {
        const read = magerie.fs.readFile(join(name))
        if (read.ok && read.value !== "") return read.value
        await wallSleep(200)
    }
    throw new Error(`the other machine never wrote ${name}`)
}

function bytes(seed: number): ArrayBuffer {
    const b = new Uint8Array(64 << 10)
    for (let i = 0; i < b.length; i++) b[i] = ((i + seed) * 2654435761) >>> 24
    return b.buffer
}

function commit(h: DocumentHandle, id: string, seed: number): boolean {
    return h.writeAsset(id, "importedImage", bytes(seed)) && h.save().ok
}

/** The host's: the file opens, and every asset it lists reads back whole. */
function whole(path: string): { ok: boolean; assets: string[]; why: string } {
    const r = openDocumentReadOnly(path)
    if (!r.ok) return { ok: false, assets: [], why: r.error.message }
    const assets = r.value.document.assets.map(a => a.id)
    const unreadable = assets.filter(id => !r.value.readAsset(id))
    r.value.close()
    return { ok: unreadable.length === 0, assets, why: unreadable.length ? `unreadable ${unreadable.join(", ")}` : "" }
}

function newDocument(name: string): string {
    const path = join(`${name}.mage`)
    // Liveness of the run: a used folder would mix runs.
    expect(magerie.fs.exists(path)).toBe(false)
    const made = createDocument(path, name)
    if (!made.ok) throw new Error(made.error.message)
    expect(commit(made.value, "base", 1)).toBe(true)
    made.value.close()
    return path
}

/** The share side's working copy of `name`, and a handle on it. */
async function openShare(name: string): Promise<{ store: string; h: DocumentHandle }> {
    const r = await new Promise<WorkingCopyOpenResult>(resolve => wc().open(join(`${name}.mage`), null, resolve))
    log(`${name}: open ${r.ok ? (r.inPlace ? "IN PLACE" : `working copy, share counter ${r.share.changeCounter}`) : `failed: ${r.reason}`}`)
    expect(r.ok).toBe(true)
    expect(r.inPlace).toBe(false)
    const opened = openDocumentForEdit(r.storePath)
    if (!opened.ok) throw new Error(opened.error.message)
    return { store: r.storePath, h: opened.value }
}

function copyBack(store: string): Promise<WorkingCopyCopyBack> {
    return new Promise(resolve => wc().copyBack(store, false, resolve))
}

async function closeShare(s: { store: string; h: DocumentHandle }): Promise<void> {
    s.h.close()
    await new Promise<void>(resolve => wc().close(s.store, true, () => resolve()))
}

function describeBack(r: WorkingCopyCopyBack, ms: number): string {
    const { snapshot, write, check, rename } = r.steps
    return `${r.outcome}${r.reason ? ` (${r.reason})` : ""} in ${ms} ms (snapshot ${snapshot}, write ${write}, check ${check}, rename ${rename}), share counter now ${r.share.changeCounter}`
}

/** The host's, after its commit at `since`: watches for the share's upload
 *  file beside `<name>.mage` until the share's `<name>.uploaded`, and
 *  returns that. The file goes just after the share's identity check, so
 *  when it went bounds the commit-to-check gap by the host's clock alone. */
async function watchUpload(name: string, since: number): Promise<string> {
    const prefix = `.~${name}.mage.upload-`
    let seen = -1
    let gone = -1
    while (Date.now() - since < WAIT_MS) {
        const done = magerie.fs.readFile(join(`${name}.uploaded`))
        const list = magerie.fs.readDir(DIR, { includeHidden: true })
        const there = list.ok && list.value.some(e => e.name.startsWith(prefix))
        const at = Date.now() - since
        if (there && seen < 0) seen = at
        if (!there && seen >= 0 && gone < 0) gone = at
        if (done.ok && done.value !== "") {
            log(seen < 0
                ? `${name}: the share's upload file was never seen (it came and went between looks)`
                : `${name}: the share's upload file appeared ${seen} ms after the host's commit and went at ${gone} ms, just after the share's check (the host's clock)`)
            return done.value
        }
        await wallSleep(5)
    }
    throw new Error(`the other machine never wrote ${name}.uploaded`)
}

describe("the working copy between two machines (opt-in, B1)", () => {
    test("each side opens as its volume says: the share side through a working copy, the host in place", { timeout: MEET_MS + CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (SIDE === "share" && FORCE) wc()._setForcedForTests(true)
        const probe = join("probe.mage")
        const kind = magerie.fs.volumeOf(DIR)
        const wanted = wc().wanted(probe)
        log(`folder ${DIR}: volume ${kind}, working copy ${wanted}${FORCE ? " (forced)" : ""}`)
        expect(wanted).toBe(SIDE === "share")
        mark(`${SIDE}.ready`)
        await until(`${OTHER_SIDE}.ready`, MEET_MS)
    })

    test("w: the host's save is under way when the share's copy-back lands", { timeout: CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (SIDE === "host") {
            const path = newDocument("w")
            mark("w.made")
            await until("w.committed")
            const store = magerie.blobstore!.open(path)!
            expect(store.begin()).toBe(true)
            expect(store.writeAsset("host-w", "importedImage", bytes(2))).toBe(true)
            mark("w.held")
            const outcome = await until("w.uploaded")
            const committed = store.commit()
            const moved = store.hasMoved?.() ?? false
            if (!committed) store.rollback()
            store.close()
            const w = whole(path)
            log(`w: the share's copy-back ${outcome}; the host's commit ${committed ? "went through" : "refused"}, moved ${moved}; the file ${w.ok ? "whole" : `TORN: ${w.why}`}, assets ${w.assets.join(",")}`)
            expect(w.ok).toBe(true)
            // Never reported saved while the share holds something else.
            if (outcome === "landed") expect(!committed || moved ? "caught" : "lost unseen").toBe("caught")
            else expect(w.assets).toContain("host-w")
            mark("w.done")
        } else {
            await until("w.made")
            const s = await openShare("w")
            expect(commit(s.h, "share-w", 3)).toBe(true)
            mark("w.committed")
            await until("w.held")
            const t = Date.now()
            const back = await copyBack(s.store)
            log(`w: copy-back while the host holds its write lock: ${describeBack(back, Date.now() - t)}`)
            expect(back.outcome === "failed" ? `failed: ${back.reason}` : "landed or refused").toBe("landed or refused")
            mark("w.uploaded", back.outcome)
            await until("w.done")
            await closeShare(s)
        }
    })

    test("r: the host has it open when the share's copy-back lands", { timeout: CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (SIDE === "host") {
            const path = newDocument("r")
            const opened = openDocumentForEdit(path)
            if (!opened.ok) throw new Error(opened.error.message)
            mark("r.open")
            const outcome = await until("r.uploaded")
            const moved = opened.value.hasMoved()
            const saved = commit(opened.value, "host-r", 4)
            opened.value.close()
            const w = whole(path)
            log(`r: the share's copy-back ${outcome}; the host's handle moved ${moved}, its next save ${saved ? "went through" : "refused"}; the file ${w.ok ? "whole" : `TORN: ${w.why}`}, assets ${w.assets.join(",")}`)
            expect(w.ok).toBe(true)
            if (outcome === "landed") expect(!saved || moved ? "caught" : "lost unseen").toBe("caught")
            mark("r.done")
        } else {
            await until("r.open")
            const s = await openShare("r")
            expect(commit(s.h, "share-r", 5)).toBe(true)
            const t = Date.now()
            const back = await copyBack(s.store)
            log(`r: copy-back while the host has it open: ${describeBack(back, Date.now() - t)}`)
            expect(back.outcome).toBe("landed")
            mark("r.uploaded", back.outcome)
            await until("r.done")
            await closeShare(s)
        }
    })

    test("s: the share has it open, the host saves, then the share saves", { timeout: CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (SIDE === "host") {
            const path = newDocument("s")
            mark("s.made")
            await until("s.open")
            const opened = openDocumentForEdit(path)
            if (!opened.ok) throw new Error(opened.error.message)
            expect(commit(opened.value, "host-s", 6)).toBe(true)
            opened.value.close()
            mark("s.wrote", String(Date.now()))
            const outcome = await until("s.uploaded")
            const w = whole(path)
            log(`s: the share's copy-back ${outcome}; the file ${w.ok ? "whole" : `TORN: ${w.why}`}, assets ${w.assets.join(",")}`)
            expect(w.ok).toBe(true)
            // Target: the host's save stands.
            expect(w.assets.includes("host-s") ? "host's save stands" : "host's save lost").toBe("host's save stands")
            mark("s.done")
        } else {
            await until("s.made")
            const s = await openShare("s")
            mark("s.open")
            const wroteAt = Number(await until("s.wrote"))
            expect(commit(s.h, "share-s", 7)).toBe(true)
            const t = Date.now()
            const back = await copyBack(s.store)
            log(`s: copy-back ${t - wroteAt} ms after the host's save (by the two clocks): ${describeBack(back, Date.now() - t)}`)
            expect(back.outcome).toBe("conflict")
            // The work stays in the working copy.
            expect(s.h.hasAsset("share-s")).toBe(true)
            mark("s.uploaded", back.outcome)
            await until("s.done")
            await closeShare(s)
        }
    })

    test("x: the host saves while the share's copy-back is under way", { timeout: CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (SIDE === "host") {
            const path = newDocument("x")
            mark("x.made")
            await until("x.uploading")
            const opened = openDocumentForEdit(path)
            if (!opened.ok) throw new Error(opened.error.message)
            expect(commit(opened.value, "host-x", 8)).toBe(true)
            opened.value.close()
            const committedAt = Date.now()
            mark("x.wrote", String(committedAt))
            const outcome = await watchUpload("x", committedAt)
            const w = whole(path)
            log(`x: the share's copy-back ${outcome}; the file ${w.ok ? "whole" : `TORN: ${w.why}`}, assets ${w.assets.join(",")}`)
            expect(w.ok).toBe(true)
            expect(w.assets.includes("host-x") ? "host's save stands" : "host's save lost").toBe("host's save stands")
            mark("x.done")
        } else {
            await until("x.made")
            const s = await openShare("x")
            expect(commit(s.h, "share-x", 9)).toBe(true)
            // The snapshot holds 6 s: the host's save lands before the check.
            wc()._setSnapshotDelayForTests(6000)
            const t = Date.now()
            // Timed on its own: the marker below can take seconds to show
            // through Windows' cache of names it found missing.
            const back = copyBack(s.store).then(r => ({ r, ms: Date.now() - t }))
            mark("x.uploading", String(t))
            const wroteAt = Number(await until("x.wrote"))
            const seenMs = Date.now() - t
            const { r, ms } = await back
            wc()._setSnapshotDelayForTests(0)
            log(`x: the host saved ${wroteAt - t} ms into the copy-back (by the two clocks), its marker seen here at ${seenMs} ms: ${describeBack(r, ms)}`)
            expect(r.outcome).toBe("conflict")
            mark("x.uploaded", r.outcome)
            await until("x.done")
            await closeShare(s)
        }
    })

    test("x-near: the host saves under a second before the share's copy-back checks", { timeout: CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (SIDE === "host") {
            const path = newDocument("xn")
            mark("xn.made")
            await until("xn.uploading")
            const opened = openDocumentForEdit(path)
            if (!opened.ok) throw new Error(opened.error.message)
            expect(commit(opened.value, "host-xn", 8)).toBe(true)
            opened.value.close()
            const committedAt = Date.now()
            mark("xn.wrote", String(committedAt))
            const outcome = await watchUpload("xn", committedAt)
            const w = whole(path)
            log(`x-near: the share's copy-back ${outcome}; the file ${w.ok ? "whole" : `TORN: ${w.why}`}, assets ${w.assets.join(",")}`)
            expect(w.ok).toBe(true)
            expect(w.assets.includes("host-xn") ? "host's save stands" : "host's save lost").toBe("host's save stands")
            mark("xn.done")
        } else {
            await until("xn.made")
            const s = await openShare("xn")
            expect(commit(s.h, "share-xn", 9)).toBe(true)
            // The snapshot holds 0.8 s: the host's save lands just before the check.
            wc()._setSnapshotDelayForTests(800)
            const t = Date.now()
            // Timed on its own: the marker below can take seconds to show
            // through Windows' cache of names it found missing.
            const back = copyBack(s.store).then(r => ({ r, ms: Date.now() - t }))
            mark("xn.uploading", String(t))
            const wroteAt = Number(await until("xn.wrote"))
            const seenMs = Date.now() - t
            const { r, ms } = await back
            wc()._setSnapshotDelayForTests(0)
            log(`x-near: the host saved ${wroteAt - t} ms into the copy-back (by the two clocks), its marker seen here at ${seenMs} ms: ${describeBack(r, ms)}`)
            expect(r.outcome).toBe("conflict")
            mark("xn.uploaded", r.outcome)
            await until("xn.done")
            await closeShare(s)
        }
    })
})
