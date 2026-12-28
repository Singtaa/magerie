// A document's owner file between two machines, for real.
//
// Opt-in, on both machines at once:
//   MAGERIE_OWNER_PEER_DIR   a new, empty folder: the same one, by each
//                            machine's own path to it (the Mac's local path,
//                            Windows' \\Mac\... path)
//   MAGERIE_OWNER_PEER_SIDE  "a" on one machine, "b" on the other
// Each case runs both ways round. The two sides meet through marker files in
// the folder (a Windows client sees a new file there about 5 s late, so every
// wait is long). The [OWNER-2M] lines are the measurement, printed and
// written to <dir>/<side>.log; the assertions are what phase 1 promises:
//   held     an open on the other machine is refused and names that
//            machine, as its OS reports it; once it closes, an open goes
//            through. Before the stale-name fix (WindowsFileSystem.cpp,
//            GoneOnServer) Windows was refused for 9-14 s after the Mac
//            closed it, contents and all: held-a failed on the real share
//            2026-10-19 (the SMB client kept the deleted name)
//   lost     Open Anyway on one machine tells the other window, once
//   stale    a machine gone quiet past the stale time is taken over, and its
//            own close then leaves the new owner's file alone
// What it deletes are the owner files the releases delete; the folder goes
// to the Trash afterwards.
//
// A rehearsal on one machine: MAGERIE_OWNER_PEER_AS=<a machine name> on each
// side makes two processes there name two machines. The real run leaves it
// unset, so each side names itself as its OS does.

import { describe, test, expect, skip, wallSleep, optIn } from "./framework"
import { createDocument } from "../src/document"
import type { DocumentOwnerClaim, DocumentOwnerHolder } from "../src/magerie"

const DIR = magerie.getenv?.("MAGERIE_OWNER_PEER_DIR") ?? ""
const SIDE = magerie.getenv?.("MAGERIE_OWNER_PEER_SIDE") ?? ""
const OTHER_SIDE = SIDE === "a" ? "b" : "a"
const ON = DIR !== "" && (SIDE === "a" || SIDE === "b")
const AS = magerie.getenv?.("MAGERIE_OWNER_PEER_AS") ?? ""
const OFF = optIn("MAGERIE_OWNER_PEER_DIR", "a new, empty shared folder, and MAGERIE_OWNER_PEER_SIDE=a|b, on both machines at once")
const WAIT_MS = 180_000
const CASE_MS = 600_000

const join = (name: string) => magerie.fs.join(DIR, name)

const lines: string[] = []
function log(line: string): void {
    const at = `${new Date().toISOString().slice(11, 23)}Z`
    lines.push(`${at} ${line}`)
    console.log(`[OWNER-2M] ${SIDE}: ${line}`)
    magerie.fs.writeFile(join(`${SIDE}.log`), lines.join("\n") + "\n")
}

function mark(name: string, content = "1"): void {
    expect(magerie.fs.writeFile(join(name), content).ok).toBe(true)
}

async function until(name: string): Promise<string> {
    const start = Date.now()
    while (Date.now() - start < WAIT_MS) {
        const read = magerie.fs.readFile(join(name))
        if (read.ok && read.value !== "") return read.value
        await wallSleep(200)
    }
    throw new Error(`the other machine never wrote ${name}`)
}

function claim(path: string, takeOver = false): Promise<DocumentOwnerClaim> {
    return new Promise(resolve => magerie.document!.claimOwner(path, takeOver, resolve))
}

function release(path: string): Promise<boolean> {
    return new Promise(resolve => magerie.document!.releaseOwner(path, resolve))
}

function me(): { machine: string; pid: number; window: string; held: string[] } {
    return magerie.document!._ownersForTests()
}

function ownerOf(path: string): { machine: string; window: string } | null {
    const read = magerie.fs.readFile(magerie.document!.ownerFilePath(path))
    if (!read.ok) return null
    try { return JSON.parse(read.value) } catch { return null }
}

function describeClaim(c: DocumentOwnerClaim): string {
    const who = c.holder ? `${JSON.stringify(c.holder.machine)} pid ${c.holder.pid}` : "nobody readable"
    return `${c.outcome}${c.outcome === "held" ? ` by ${who}` : ""}${c.tookOverStale ? " (took over stale)" : ""}${c.reason ? ` [${c.reason}]` : ""}`
}

/** Who the other machine is, as its OS reports it. */
let peer: { machine: string } = { machine: "" }

function newDocument(name: string): string {
    const path = join(`${name}.mage`)
    // Liveness of the run: a used folder would mix runs.
    expect(magerie.fs.exists(path)).toBe(false)
    const made = createDocument(path, name)
    if (!made.ok) throw new Error(made.error.message)
    expect(made.value.save().ok).toBe(true)
    made.value.close()
    return path
}

describe("a document's owner file between two machines (opt-in)", () => {
    test("each side names itself", { timeout: CASE_MS }, async () => {
        if (!ON) return skip(OFF)
        if (AS) expect(magerie.document!._setOwnerMachineForTests(AS)).toBe(true)
        const mine = me()
        mark(`${SIDE}.me`, JSON.stringify({ machine: mine.machine, pid: mine.pid }))
        peer = JSON.parse(await until(`${OTHER_SIDE}.me`))
        log(`this machine ${JSON.stringify(mine.machine)} pid ${mine.pid}; the other ${JSON.stringify(peer.machine)}; folder ${DIR}`)
        expect(mine.machine.length > 0).toBe(true)
        expect(peer.machine).not.toBe(mine.machine)
    })

    for (const owner of ["a", "b"]) {
        test(`held: ${owner} has it open, the other is refused and told who; after ${owner} closes it opens`, { timeout: CASE_MS }, async () => {
            if (!ON) return skip(OFF)
            magerie.document!._setOwnerTimingForTests(null)
            const name = `held-${owner}`
            if (SIDE === owner) {
                const path = newDocument(name)
                const got = await claim(path)
                log(`${name}: claim ${describeClaim(got)}`)
                expect(got.outcome).toBe("claimed")
                mark(`${name}.claimed`)
                await until(`${name}.checked`)
                const gone = await release(path)
                log(`${name}: released ${gone}`)
                expect(gone).toBe(true)
                mark(`${name}.released`, String(Date.now()))
                await until(`${name}.done`)
            } else {
                await until(`${name}.claimed`)
                const path = join(`${name}.mage`)
                const t = Date.now()
                const got = await claim(path)
                log(`${name}: claim while the other has it: ${describeClaim(got)} in ${Date.now() - t} ms`)
                expect(got.outcome).toBe("held")
                expect(got.holder?.machine).toBe(peer.machine)
                expect(got.sameMachine).toBe(false)
                mark(`${name}.checked`)
                const releasedAt = Number(await until(`${name}.released`))
                const t2 = Date.now()
                const after = await claim(path)
                log(`${name}: claim after the other closed (${t2 - releasedAt} ms after, by the two clocks): ${describeClaim(after)} in ${Date.now() - t2} ms`)
                expect(after.outcome).toBe("claimed")
                expect(ownerOf(path)?.window).toBe(me().window)
                expect(await release(path)).toBe(true)
                mark(`${name}.done`)
            }
        })
    }

    for (const owner of ["a", "b"]) {
        test(`lost: ${owner} has it open, the other opens anyway, ${owner} is told once`, { timeout: CASE_MS }, async () => {
            if (!ON) return skip(OFF)
            magerie.document!._setOwnerTimingForTests({ heartbeatMs: 2000 })
            const name = `lost-${owner}`
            try {
                if (SIDE === owner) {
                    const losses: Array<{ path: string; holder: DocumentOwnerHolder | null; at: number }> = []
                    magerie.document!.onOwnerLost((p, holder) => losses.push({ path: p, holder, at: Date.now() }))
                    const path = newDocument(name)
                    expect((await claim(path)).outcome).toBe("claimed")
                    mark(`${name}.claimed`)
                    const takenAt = Number(await until(`${name}.taken`))
                    const seen = Date.now()
                    while (losses.length === 0 && Date.now() - seen < 60_000) await wallSleep(100)
                    log(`${name}: told ${losses.length}x, ${losses.length ? `${losses[0].at - takenAt} ms after the take (by the two clocks), holder ${JSON.stringify(losses[0].holder?.machine)}` : "never"}`)
                    expect(losses.length).toBe(1)
                    expect(losses[0].path).toBe(path)
                    expect(losses[0].holder?.machine).toBe(peer.machine)
                    expect(me().held).toEqual([])
                    // Another beat's worth: still once.
                    await wallSleep(5000)
                    expect(losses.length).toBe(1)
                    mark(`${name}.told`)
                    await until(`${name}.done`)
                } else {
                    await until(`${name}.claimed`)
                    const path = join(`${name}.mage`)
                    const got = await claim(path, true)
                    log(`${name}: open anyway: ${describeClaim(got)}`)
                    expect(got.outcome).toBe("claimed")
                    mark(`${name}.taken`, String(Date.now()))
                    await until(`${name}.told`)
                    expect(ownerOf(path)?.window).toBe(me().window)
                    expect(await release(path)).toBe(true)
                    mark(`${name}.done`)
                }
            } finally {
                magerie.document!.onOwnerLost(null)
                magerie.document!._setOwnerTimingForTests(null)
            }
        })
    }

    for (const owner of ["a", "b"]) {
        test(`stale: ${owner} goes quiet, the other takes it over past the stale time, ${owner}'s close leaves it`, { timeout: CASE_MS }, async () => {
            if (!ON) return skip(OFF)
            const name = `stale-${owner}`
            try {
                if (SIDE === owner) {
                    // No heartbeat for an hour: a machine asleep.
                    magerie.document!._setOwnerTimingForTests({ heartbeatMs: 3_600_000 })
                    const path = newDocument(name)
                    expect((await claim(path)).outcome).toBe("claimed")
                    mark(`${name}.claimed`, String(Date.now()))
                    await until(`${name}.taken`)
                    const gone = await release(path)
                    log(`${name}: this side's close after the take: deleted ${gone}, the file names ${JSON.stringify(ownerOf(path)?.machine)}`)
                    expect(gone).toBe(false)
                    expect(ownerOf(path)?.machine).toBe(peer.machine)
                    mark(`${name}.closed`)
                    await until(`${name}.done`)
                } else {
                    magerie.document!._setOwnerTimingForTests({ staleMs: 15_000 })
                    const claimedAt = Number(await until(`${name}.claimed`))
                    const path = join(`${name}.mage`)
                    const first = await claim(path)
                    log(`${name}: claim while fresh: ${describeClaim(first)}`)
                    expect(first.outcome).toBe("held")
                    let got = first
                    const start = Date.now()
                    while (got.outcome === "held" && Date.now() - start < 90_000) {
                        await wallSleep(2000)
                        got = await claim(path)
                    }
                    log(`${name}: ${describeClaim(got)} ${Date.now() - claimedAt} ms after the other's claim (stale time 15000, by the two clocks)`)
                    expect(got.outcome).toBe("claimed")
                    expect(got.tookOverStale).toBe(true)
                    mark(`${name}.taken`)
                    await until(`${name}.closed`)
                    expect(ownerOf(path)?.window).toBe(me().window)
                    expect(await release(path)).toBe(true)
                    mark(`${name}.done`)
                }
            } finally {
                magerie.document!._setOwnerTimingForTests(null)
            }
        })
    }
})
