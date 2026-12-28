// Two openers of one .mage, measured where it lives.
//
// Opt-in: MAGERIE_SHARED_MAGE_DIR=<a new, empty folder, e.g. on a network
// share>. It records what the store does when a document is open twice and
// both save: refused cleanly, corrupt, or silently last-writer-wins. Locally
// (APFS, 2026-10-19) every write by either opener was refused cleanly while
// both were open; SQLite's own
// guidance says its locks may not hold over a network file system. The
// [SHARED-MAGE] lines are the measurement, printed and written to
// <dir>/<case>.log; the assertions are only what must hold whatever the
// locks do: the file reopens, and every asset it lists reads back.
//
// Nothing here deletes a file: every name is new, so the folder must start
// empty and goes to the Trash afterwards.
//
// MAGERIE_SHARED_MAGE_PEER=1 adds four cases across two machines (the
// file on the Mac, opened from Windows as well). A peer on the machine that
// has the folder locally answers each through marker files, with the
// sqlite3 CLI on <dir>/<case>.mage:
//   w  peer holds the write lock (BEGIN IMMEDIATE + a write) from <case>.ready
//      until <case>.done; touches <case>.held, then <case>.released.
//   r  peer holds a read lock (BEGIN + a SELECT), as an open document does;
//      same markers.
//   x  this side holds the write lock from <case>.ready; the peer tries a
//      write, logs the outcome, touches <case>.probed.
//   s  this side holds the document open; the peer tries a write, logs it,
//      touches <case>.probed.
// The peer then runs PRAGMA integrity_check on every file.
//
// MAGERIE_SHARED_MAGE_ANSWER=1 makes this run that peer, with Magerie in place
// of the sqlite3 CLI (Magerie on both ends). Run it on the machine that has
// the folder locally, with the same MAGERIE_SHARED_MAGE_DIR by its local
// path; the opener tests skip. Magerie has no read transaction to hold
// (begin() is BEGIN IMMEDIATE), so for r this side has the document open as
// Magerie does (openDocumentForEdit) in place of the CLI's BEGIN + SELECT;
// locally that alone refused the opener's commit (rehearsal, 2026-10-19).
// Afterwards, run PRAGMA integrity_check on every file by hand.

import { describe, test, expect, skip, wallSleep, optIn } from "./framework"
import { createDocument, openDocumentForEdit, embedBufferToHandle } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { BlobStoreHandle } from "../src/magerie"
import { getNodeRegistry } from "../src/nodes"

const DIR = magerie.getenv?.("MAGERIE_SHARED_MAGE_DIR") ?? ""
const PEER = magerie.getenv?.("MAGERIE_SHARED_MAGE_PEER") === "1"
const ANSWER = magerie.getenv?.("MAGERIE_SHARED_MAGE_ANSWER") === "1"
const PEER_WAIT_MS = 120000

function picture(seed: number): ArrayBuffer {
    const b = new Uint8Array(64 << 10)
    for (let i = 0; i < b.length; i++) b[i] = ((i + seed) * 2654435761) >>> 24
    return b.buffer
}

function graphOf(nodes: Array<{ id: string; ref: string; label: string; x: number }>): never {
    const params = getNodeRegistry().get("image")!.getDefaultParams() as unknown as Record<string, unknown>
    return {
        nodes: nodes.map(n => ({ id: n.id, type: "image", x: n.x, y: 0, width: 240, height: 180, label: n.label, params: { ...params, assetRef: n.ref } })),
        connections: [], annotations: [],
    } as never
}

function outcome(r: { ok: true } | { ok: false; error: { code: string; message: string } }): string {
    return r.ok ? "ok" : `${r.error.code}: ${r.error.message}`
}

/** Reopen and check what must hold: it opens, and every listed asset reads. */
function reopenedState(path: string): string {
    const c = openDocumentForEdit(path, getNodeRegistry())
    expect(c.ok).toBe(true)
    if (!c.ok) return `reopen failed: ${c.error.code} ${c.error.message}`
    const h = c.value
    const unreadable = h.document.assets.filter(a => h.readAsset(a.id) === null).map(a => a.id)
    expect(unreadable).toEqual([])
    const nodes = h.document.graph.nodes.map(n => {
        const ref = String((n.params as { assetRef?: string }).assetRef ?? "")
        return `${n.id} "${n.label}" x=${n.x} ${h.hasAsset(ref) ? "asset present" : "ASSET MISSING"}`
    })
    h.close()
    return `nodes [${nodes.join("; ")}], ${unreadable.length} unreadable`
}

/** A case's log: printed, and written to <dir>/<name>.log when it ends. */
function caseLog(name: string): { log: (line: string) => void; write: () => void } {
    const lines: string[] = []
    return {
        log: (line) => {
            lines.push(line)
            console.log(`[SHARED-MAGE] ${name}: ${line}`)
        },
        write: () => { magerie.fs!.writeFile(magerie.fs!.join(DIR, `${name}.log`), lines.join("\n") + "\n") },
    }
}

/** A new document at <dir>/<name>.mage with one embedded picture, saved. */
function fresh(name: string): { handle: DocumentHandle; path: string; x: string } {
    const path = magerie.fs!.join(DIR, `${name}.mage`)
    // Liveness of the run: nothing is deleted, so a used folder would mix runs.
    expect(magerie.fs!.exists(path)).toBe(false)
    const made = createDocument(path, name)
    expect(made.ok).toBe(true)
    if (!made.ok) throw new Error(made.error.message)
    const x = embedBufferToHandle(made.value, picture(1), "png")!
    made.value.updateGraph(graphOf([{ id: "n1", ref: x, label: "one", x: 0 }]))
    expect(made.value.save().ok).toBe(true)
    return { handle: made.value, path, x }
}

function mark(name: string): void {
    expect(magerie.fs!.writeFile(magerie.fs!.join(DIR, name), "1").ok).toBe(true)
}

async function until(name: string): Promise<boolean> {
    const at = magerie.fs!.join(DIR, name)
    const start = Date.now()
    while (!magerie.fs!.exists(at) && Date.now() - start < PEER_WAIT_MS) await wallSleep(100)
    return magerie.fs!.exists(at)
}

/** Cases w and r: the peer holds a lock while this side embeds and saves. */
async function saveWhilePeerHolds(name: string): Promise<void> {
    const { log, write } = caseLog(name)
    const made = fresh(name)
    const A = made.handle
    mark(`${name}.ready`)
    const held = await until(`${name}.held`)
    log(`the peer holds it: ${held}`)
    expect(held).toBe(true)
    A.updateGraph(graphOf([{ id: "n1", ref: made.x, label: "edited while held", x: 80 }]))
    const t1 = Date.now()
    const embedded = embedBufferToHandle(A, picture(4), "png")
    log(`embed while held: ${embedded ? "ok" : "refused"} in ${Date.now() - t1} ms`)
    const t2 = Date.now()
    log(`save while held: ${outcome(A.save())} in ${Date.now() - t2} ms, dirty=${A.isDirty}`)
    mark(`${name}.done`)
    log(`the peer let go: ${await until(`${name}.released`)}`)
    A.updateGraph(graphOf([{ id: "n1", ref: made.x, label: "after release", x: 90 }]))
    log(`save after release: ${outcome(A.save())}`)
    A.close()
    log(`file: ${reopenedState(made.path)}`)
    write()
}

describe("two openers of one .mage where it lives (opt-in)", () => {
    test("two handles save in turn", () => {
        if (!DIR || ANSWER) return skip(optIn("MAGERIE_SHARED_MAGE_DIR", "a new, empty folder (on a network share to measure SMB)"))
        const { log, write } = caseLog("two-handles")
        const made = fresh("two-handles")
        made.handle.close()
        const a = openDocumentForEdit(made.path, getNodeRegistry()), b = openDocumentForEdit(made.path, getNodeRegistry())
        expect(a.ok && b.ok).toBe(true)
        if (!a.ok || !b.ok) return
        const A = a.value, B = b.value
        log(`folder ${DIR}`)
        const y = embedBufferToHandle(A, picture(2), "png")
        log(`A embeds with B open: ${y ? "ok" : "refused"}`)
        A.updateGraph(graphOf([{ id: "n1", ref: made.x, label: "one", x: 0 }, ...(y ? [{ id: "nA", ref: y, label: "added by A", x: 300 }] : [])]))
        A.gcOrphanAssets()
        log(`A saves: ${outcome(A.save())}; file: ${reopenedState(made.path)}`)
        B.updateGraph(graphOf([{ id: "n1", ref: made.x, label: "renamed by B", x: 0 }]))
        const gone = B.gcOrphanAssets()
        log(`B renames n1 (its GC removed [${gone.join(", ")}]) and saves: ${outcome(B.save())}; file: ${reopenedState(made.path)}`)
        B.close()
        A.updateGraph(graphOf([{ id: "n1", ref: made.x, label: "one", x: 50 }, ...(y ? [{ id: "nA", ref: y, label: "added by A", x: 300 }] : [])]))
        log(`B closes, A moves n1 and saves: ${outcome(A.save())}; file: ${reopenedState(made.path)}`)
        A.close()
        write()
    })

    const peerSkip = optIn("MAGERIE_SHARED_MAGE_PEER", "MAGERIE_SHARED_MAGE_DIR and MAGERIE_SHARED_MAGE_PEER=1, with the peer running on the other machine")

    test("w: a save while the peer holds the write lock", { timeout: 300000 }, async () => {
        if (!DIR || !PEER || ANSWER) return skip(peerSkip)
        await saveWhilePeerHolds("w")
    })

    test("r: a save while the peer has it open (a read lock)", { timeout: 300000 }, async () => {
        if (!DIR || !PEER || ANSWER) return skip(peerSkip)
        await saveWhilePeerHolds("r")
    })

    test("x: the peer writes while this side holds the write lock", { timeout: 300000 }, async () => {
        if (!DIR || !PEER || ANSWER) return skip(peerSkip)
        const { log, write } = caseLog("x")
        const made = fresh("x")
        made.handle.close()
        const other = magerie.blobstore!.open(made.path)!
        const began = other.begin()
        log(`this side holds the write lock: ${began}`)
        expect(began).toBe(true)
        mark("x.ready")
        log(`the peer tried: ${await until("x.probed")} (its outcome is in its log)`)
        other.rollback()
        other.close()
        mark("x.done")
        log(`file: ${reopenedState(made.path)}`)
        write()
    })

    test("s: the peer writes while this side has the document open", { timeout: 300000 }, async () => {
        if (!DIR || !PEER || ANSWER) return skip(peerSkip)
        const { log, write } = caseLog("s")
        const made = fresh("s")
        const A = made.handle
        // As an open document holds it.
        log(`open, its asset listed: ${A.hasAsset(made.x)}`)
        mark("s.ready")
        log(`the peer tried: ${await until("s.probed")} (its outcome is in its log)`)
        A.updateGraph(graphOf([{ id: "n1", ref: made.x, label: "saved after the peer", x: 70 }]))
        log(`save after the peer's write: ${outcome(A.save())}`)
        A.close()
        mark("s.done")
        log(`file: ${reopenedState(made.path)}`)
        write()
    })
})

describe("the peer for w r x s, with Magerie (opt-in)", () => {
    /** Another writer, as one Magerie save is: a transaction with a write. */
    function tryWrite(store: BlobStoreHandle, name: string): string {
        const t = Date.now()
        const began = store.begin()
        if (!began) return `begin refused in ${Date.now() - t} ms`
        const wrote = store.writeAssetText(`other-writer-${name}`, "text", name)
        const committed = store.commit()
        if (!committed) store.rollback()
        return `write ${wrote ? "ok" : "refused"}, commit ${committed ? "ok" : "refused"} in ${Date.now() - t} ms`
    }

    test("answers the other machine's w r x s", { timeout: 1_800_000 }, async () => {
        if (!DIR || !ANSWER) return skip(optIn("MAGERIE_SHARED_MAGE_ANSWER", "MAGERIE_SHARED_MAGE_DIR (this machine's local path) and MAGERIE_SHARED_MAGE_ANSWER=1, with the openers running on the other machine"))
        const { log, write } = caseLog("peer")
        const at = (name: string) => magerie.fs!.join(DIR, name)
        const patient = async (name: string) => {
            const start = Date.now()
            while (!magerie.fs!.exists(at(name)) && Date.now() - start < 1_500_000) await wallSleep(100)
            return magerie.fs!.exists(at(name))
        }
        log(`peer up on ${DIR}`)

        // w: hold the write lock, as a save in flight does.
        expect(await patient("w.ready")).toBe(true)
        const w = magerie.blobstore!.open(at("w.mage"))!
        const t = Date.now()
        const began = w.begin()
        const wrote = began && w.writeAssetText("other-writer-w", "text", "w")
        log(`w: begin ${began}, write ${wrote} in ${Date.now() - t} ms; holding`)
        mark("w.held")
        expect(await until("w.done")).toBe(true)
        log(`w: commit ${w.commit()}`)
        w.close()
        mark("w.released")

        // r: open as a Magerie document is (no lock between statements).
        expect(await until("r.ready")).toBe(true)
        const r = openDocumentForEdit(at("r.mage"), getNodeRegistry())
        log(`r: open ${r.ok ? "ok" : r.error.message}`)
        mark("r.held")
        expect(await until("r.done")).toBe(true)
        if (r.ok) r.value.close()
        mark("r.released")

        // x: the other side holds the write lock; write anyway.
        expect(await until("x.ready")).toBe(true)
        const x = magerie.blobstore!.open(at("x.mage"))!
        log(`x: ${tryWrite(x, "x")}`)
        x.close()
        mark("x.probed")
        expect(await until("x.done")).toBe(true)

        // s: the other side has it open; write, as a save from here would.
        expect(await until("s.ready")).toBe(true)
        const sStore = magerie.blobstore!.open(at("s.mage"))!
        log(`s: ${tryWrite(sStore, "s")}`)
        sStore.close()
        mark("s.probed")
        expect(await until("s.done")).toBe(true)

        for (const name of ["two-handles", "w", "r", "x", "s"]) {
            if (!magerie.fs!.exists(at(`${name}.mage`))) continue
            try {
                log(`${name}: ${reopenedState(at(`${name}.mage`))}`)
            } catch (e) {
                log(`${name}: ${String(e)}`)
            }
        }
        log("peer done")
        write()
    })
})
