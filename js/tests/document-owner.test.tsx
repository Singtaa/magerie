// The owner file beside the user's document.
//
// The same .mage open on two machines over SMB can be corrupted (SQLite's
// locks do not hold there), and an exclusive create does hold there, so the
// window that opens a document creates `.~<name>.owner` beside it and a
// second opener is asked first. Another machine is played here by writing its
// owner file by hand: the format is the native one (core/storage/
// DocumentOwner.cpp), and the two-machine run is the opt-in
// document-owner-two-machines test.
//
// Native first (claim, refuse, take over, stale, release, heartbeat, lost,
// no owner file at all), then the open as a person drives it: Open Recent
// through useDocumentOpen + useDocumentOwner, with the dialog index.tsx mounts.

import React, { useCallback, useRef, useState } from "react"
import { View } from "magerie-react"
import {
    describe, describeIf, test, expect, beforeEach, afterEach, flushAll, mountTestHarness,
    click, pressKey, getText, expectElement, auditLayout, settle, wallSleep, stubNative,
} from "./framework"
import { ConfirmDialog } from "../src/components"
import { useDocumentOpen, useDocumentOwner, heldPromptWords, lostPromptWords } from "../src/app"
import type { ApplyOpenedDocumentActions } from "../src/app"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { DocumentOwnerClaim, DocumentOwnerHolder } from "../src/magerie"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()

// Another machine, played by hand: a name no real machine here has (the
// Windows box is StudioPC, so that name would be this machine there).
const OTHER = "OtherMachine"


function claim(path: string, takeOver = false): Promise<DocumentOwnerClaim> {
    return new Promise(resolve => magerie.document!.claimOwner(path, takeOver, resolve))
}

function release(path: string): Promise<boolean> {
    return new Promise(resolve => magerie.document!.releaseOwner(path, resolve))
}

interface OwnerFile { app?: string; machine: string; pid: number; window: string; opened: number }

function ownerOf(docPath: string): OwnerFile | null {
    const read = magerie.fs.readFile(magerie.document!.ownerFilePath(docPath))
    if (!read.ok) return null
    try { return JSON.parse(read.value) as OwnerFile } catch { return null }
}

/** Another machine's owner file, as its Magerie writes it: in place over the
 *  file there (a take-over), else an exclusive create, hidden on Windows. Not
 *  a delete and a plain write: this window's own claim or heartbeat makes its
 *  file again between the two, and on Windows a plain write onto that hidden
 *  file is refused (#928). Never inside one of this window's heartbeats
 *  either, whose rewrite would undo it, and never while a claim of this
 *  window's is reading the file: wait for it to land first. */
function writeTheirs(docPath: string, record: Partial<OwnerFile> = {}): OwnerFile {
    const theirs: OwnerFile = { app: "Magerie", machine: OTHER, pid: 4242, window: "0123456789abcdef", opened: Date.now() - 60_000, ...record }
    if (theirs.machine === OTHER && me().machine === OTHER) throw new Error(`this machine is named ${OTHER}: the stand-in for another machine needs another name`)
    if (me().claiming.includes(docPath)) throw new Error("a claim of this window's is still on its worker: wait for it to land before another machine writes")
    expect(magerie.document!._writeOwnerFileForTests(docPath, JSON.stringify(theirs))).toBe(true)
    return theirs
}

function me(): { machine: string; pid: number; window: string; held: string[]; claiming: string[]; beatsPaused: number } {
    return magerie.document!._ownersForTests()
}

const dirs: string[] = []
function newDir(tag: string): string {
    const d = magerie.fs.join(magerie.fs.tempDir, `magerie-owner-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(d, true)
    dirs.push(d)
    return d
}

function newDocument(dir: string, name: string): string {
    const path = magerie.fs.join(dir, `${name}.mage`)
    const made = createDocument(path, name)
    if (!made.ok) throw new Error(made.error.message)
    expect(made.value.save().ok).toBe(true)
    made.value.close()
    return path
}

function cleanUp(): void {
    magerie.document!._setOwnerTimingForTests(null)
    magerie.document!._setOwnerBeatPauseForTests(0)
    magerie.fs._holdDeleteProbesForTests(0)
    magerie.document!.onOwnerLost(null)
    for (const path of me().held) magerie.document!.releaseOwner(path)
    for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
}

// On Windows the owner file carries the hidden attribute, and a plain write
// onto a hidden file is refused (CreateFile's CREATE_ALWAYS without that
// attribute: access denied, #928). The refusal is how this sees it.
describeIf(WINDOWS, "the owner file on Windows", () => {
    beforeEach(() => magerie.document!._setOwnerTimingForTests(null))
    afterEach(cleanUp)

    const plainWrite = (docPath: string): string => {
        const wrote = magerie.fs.writeFile(magerie.document!.ownerFilePath(docPath), "{}")
        return wrote.ok ? "written" : wrote.error.code
    }

    test("is hidden, a take-over's too when it finds none there", async () => {
        const dir = newDir("hidden")
        // Liveness: a claim's own file, from an exclusive create.
        const claimed = newDocument(dir, "Claimed")
        expect((await claim(claimed)).outcome).toBe("claimed")
        expect(plainWrite(claimed)).toBe("PERMISSION")
        // Open Anyway after the holder closed: the take-over makes the file.
        const taken = newDocument(dir, "Taken")
        expect(magerie.fs.exists(magerie.document!.ownerFilePath(taken))).toBe(false)
        expect((await claim(taken, true)).outcome).toBe("claimed")
        expect(ownerOf(taken)?.window).toBe(me().window)
        expect(plainWrite(taken)).toBe("PERMISSION")
    })

    // #939: a create refused because the file is there asks the server whether
    // it is gone, with an open asking DELETE access (GoneOnServer). Every claim
    // of a path this window already holds makes one, the open's own second
    // claim included (useDocumentOwner's path-moved effect). Held here past its
    // moment, so a read or a release of the file meets it.
    test("a read of the owner file while a claim asks the server whether it is gone gets the file", async () => {
        const path = newDocument(newDir("probe-read"), "Main")
        expect((await claim(path)).outcome).toBe("claimed")
        expect(magerie.fs._holdDeleteProbesForTests(1000)).toBe(true)
        const again = claim(path)
        await settle("a claim's open asking DELETE access", () => magerie.fs._deleteProbesHeldForTests() > 0, { budgetMs: 3000 })
        // Target: a read meanwhile.
        const read = magerie.fs.readFile(magerie.document!.ownerFilePath(path))
        expect(read.ok ? "read" : `refused: ${read.error.code}`).toBe("read")
        expect(ownerOf(path)?.window).toBe(me().window)
        magerie.fs._holdDeleteProbesForTests(0)
        expect((await again).outcome).toBe("claimed")
    })

    test("a release while another claim asks the server whether the file is gone still takes the owner file", async () => {
        const path = newDocument(newDir("probe-release"), "Main")
        expect((await claim(path)).outcome).toBe("claimed")
        expect(magerie.fs._holdDeleteProbesForTests(1000)).toBe(true)
        const again = claim(path)
        await settle("a claim's open asking DELETE access", () => magerie.fs._deleteProbesHeldForTests() > 0, { budgetMs: 3000 })
        // Target: the release reads the file (still ours?) while that open lasts.
        // Another opener's probe here would leave nothing to clean up after it.
        expect((await release(path)) ? "released" : "kept: its read was refused").toBe("released")
        magerie.fs._holdDeleteProbesForTests(0)
        await again
        await settle("the owner file to go", () => !magerie.fs.exists(magerie.document!.ownerFilePath(path)), { budgetMs: 5000 })
        expect(me().held).toEqual([])
    })

    // #1117: a deleted file whose name is still delete-pending (its deleter's
    // handle not closed yet) refuses a create with ERROR_ACCESS_DENIED, not
    // FILE_EXISTS. Another window's release meets a claim so on any volume;
    // on one without POSIX deletes (exFAT, a share) the name stays pending
    // while anyone has the file open. A release, so a claim waits it out.
    test("a claim meeting a delete still pending waits for the name instead of reading Unavailable", async () => {
        magerie.document!._setOwnerTimingForTests({ retryMs: 3000, retryStepMs: 50 })
        const path = newDocument(newDir("delete-pending"), "Main")
        const ownerPath = magerie.document!.ownerFilePath(path)
        expect(magerie.fs.writeFile(ownerPath, "").ok).toBe(true)
        expect(magerie.fs._deletePendingForTests(ownerPath, 400)).toBe(true)
        // Liveness: the name is pending, an open is refused (a free name: NOT_FOUND).
        const blocked = magerie.fs.readFile(ownerPath)
        expect(blocked.ok ? "read" : blocked.error.code).toBe("PERMISSION")
        const start = Date.now()
        const got = await claim(path)
        expect(got.outcome === "unavailable" ? `unavailable: ${got.reason}` : got.outcome).toBe("claimed")
        expect(Date.now() - start >= 300).toBe(true)
        expect(ownerOf(path)?.window).toBe(me().window)
    })
}, { platformGated: !WINDOWS })

describe("a document's owner file", () => {
    beforeEach(() => magerie.document!._setOwnerTimingForTests(null))
    afterEach(cleanUp)

    // The runner's claim check (js/tests/framework/owner-claims.ts) runs as
    // this test ends, with the cancelled claim still on its worker: it lands
    // holding nothing, so the check must let it land, not fail the test. How
    // Windows' Open Anyway test below ends, by its slower claim worker.
    test("a claim released while still on its worker leaves no claim behind", () => {
        const path = newDocument(newDir("cancel"), "Main")
        void claim(path)
        expect(me().claiming, "the claim in flight").toContain(path)
        magerie.document!.releaseOwner(path)
        expect(me().held).toEqual([])
    })

    test("a claim makes the owner file beside the document, naming this window; release takes it", async () => {
        const path = newDocument(newDir("claim"), "Main")
        const ownerPath = magerie.document!.ownerFilePath(path)
        expect(ownerPath).toBe(magerie.fs.join(magerie.fs.dirname(path), ".~Main.mage.owner"))
        const got = await claim(path)
        expect(got.outcome).toBe("claimed")
        expect(got.alreadyHeld).toBe(false)
        const mine = me()
        expect(mine.machine.length > 0).toBe(true)
        expect(ownerOf(path)).toEqual({ app: "Magerie", machine: mine.machine, pid: mine.pid, window: mine.window, opened: ownerOf(path)!.opened })
        expect(Math.abs(ownerOf(path)!.opened - Date.now()) < 60_000).toBe(true)
        expect(mine.held).toEqual([path])
        // Claimed again by the same window: still ours, no second file.
        const again = await claim(path)
        expect(again.outcome).toBe("claimed")
        expect(again.alreadyHeld).toBe(true)
        expect(await release(path)).toBe(true)
        expect(magerie.fs.exists(ownerPath)).toBe(false)
        expect(me().held).toEqual([])
    })

    test("another machine's owner file is not overwritten: the claim says who and since when", async () => {
        const path = newDocument(newDir("held"), "Main")
        const theirs = writeTheirs(path)
        const got = await claim(path)
        expect(got.outcome).toBe("held")
        expect(got.holder).toEqual({ machine: OTHER, pid: 4242, openedMs: theirs.opened, sameMachine: false })
        expect(ownerOf(path)).toEqual(theirs)
        expect(me().held).toEqual([])
        // Open Anyway: ours in its place.
        const taken = await claim(path, true)
        expect(taken.outcome).toBe("claimed")
        expect(ownerOf(path)!.window).toBe(me().window)
        expect(me().held).toEqual([path])
    })

    test("another window of this process holds it too", async () => {
        const path = newDocument(newDir("window"), "Main")
        const mine = me()
        writeTheirs(path, { machine: mine.machine, pid: mine.pid, window: "another-window" })
        const got = await claim(path)
        expect(got.outcome).toBe("held")
        expect(got.sameMachine).toBe(true)
        expect(got.holder?.sameMachine).toBe(true)
    })

    test("stale: a crashed process on this machine, or another machine quiet past the stale time, is taken over without asking", async () => {
        const dir = newDir("stale")
        const crashed = newDocument(dir, "Crashed")
        writeTheirs(crashed, { machine: me().machine, pid: 99_999_999 })
        const afterCrash = await claim(crashed)
        expect(afterCrash.outcome).toBe("claimed")
        expect(afterCrash.tookOverStale).toBe(true)
        expect(ownerOf(crashed)!.window).toBe(me().window)

        magerie.document!._setOwnerTimingForTests({ staleMs: 300 })
        const quiet = newDocument(dir, "Quiet")
        writeTheirs(quiet)
        // Liveness: fresh, it is theirs.
        expect((await claim(quiet)).outcome).toBe("held")
        await wallSleep(450)
        const afterQuiet = await claim(quiet)
        expect(afterQuiet.outcome).toBe("claimed")
        expect(afterQuiet.tookOverStale).toBe(true)
    })

    test("a release while the claim is on its worker cancels it: nothing is held, and the file it made goes", async () => {
        const path = newDocument(newDir("cancel"), "Main")
        const landed = claim(path)
        // Before the completion: the claim is only on its worker.
        expect(me().held).toEqual([])
        magerie.document!.releaseOwner(path)
        const got = await landed
        // Liveness: the worker did make the file.
        expect(got.outcome).toBe("claimed")
        expect(me().held).toEqual([])
        await settle("the cancelled claim's file to go", () => !magerie.fs.exists(magerie.document!.ownerFilePath(path)), { budgetMs: 5000 })
        expect(me().held).toEqual([])
    })

    test("a claim, a release and a claim again before either lands: the second one keeps it", async () => {
        const path = newDocument(newDir("reclaim"), "Main")
        const first = claim(path)
        magerie.document!.releaseOwner(path)
        const second = claim(path)
        const [a, b] = await Promise.all([first, second])
        expect(a.outcome).toBe("claimed")
        expect(b.outcome).toBe("claimed")
        expect(me().held).toEqual([path])
        // The first claim's clean-up would land on a worker by now.
        await wallSleep(300)
        expect(ownerOf(path)?.window).toBe(me().window)
        expect(me().held).toEqual([path])
    })

    test("release leaves an owner file that is no longer ours", async () => {
        const path = newDocument(newDir("release"), "Main")
        expect((await claim(path)).outcome).toBe("claimed")
        const theirs = writeTheirs(path)
        expect(await release(path)).toBe(false)
        expect(ownerOf(path)).toEqual(theirs)
    })

    test("the heartbeat rewrites the owner file, so its modified time moves", async () => {
        magerie.document!._setOwnerTimingForTests({ heartbeatMs: 100 })
        const path = newDocument(newDir("beat"), "Main")
        expect((await claim(path)).outcome).toBe("claimed")
        const ownerPath = magerie.document!.ownerFilePath(path)
        const statAt = () => {
            const st = magerie.fs.stat(ownerPath)
            return st.ok ? st.value.modifiedAt : 0
        }
        const first = statAt()
        expect(first > 0).toBe(true)
        await settle("statAt() > first", () => statAt() > first, { budgetMs: 3000 })
        expect(ownerOf(path)!.window).toBe(me().window)
        expect(me().held).toEqual([path])
    })

    test("a heartbeat that finds another machine took it tells this window once, and lets it go", async () => {
        magerie.document!._setOwnerTimingForTests({ heartbeatMs: 300 })
        const path = newDocument(newDir("lost"), "Main")
        const losses: Array<{ path: string; holder: DocumentOwnerHolder | null }> = []
        magerie.document!.onOwnerLost((p, holder) => losses.push({ path: p, holder }))
        expect((await claim(path)).outcome).toBe("claimed")
        const theirs = writeTheirs(path, { opened: Date.now() })
        await settle("losses.length > 0", () => losses.length > 0, { budgetMs: 3000 })
        expect(losses).toEqual([{ path, holder: { machine: OTHER, pid: 4242, openedMs: theirs.opened, sameMachine: false } }])
        expect(me().held).toEqual([])
        await wallSleep(700)
        expect(losses.length).toBe(1)
        expect(ownerOf(path)).toEqual(theirs)
    })

    // #928: the heartbeat raced the stand-in for another machine. Each race
    // forced here, with the heartbeat pinned where it struck.
    test("a heartbeat makes the file again after a delete, and another machine's write over it lands", async () => {
        magerie.document!._setOwnerTimingForTests({ heartbeatMs: 100 })
        const path = newDocument(newDir("remade"), "Main")
        const losses: string[] = []
        magerie.document!.onOwnerLost(p => losses.push(p))
        expect((await claim(path)).outcome).toBe("claimed")
        // Deleted (by a sync tool, or the old stand-in's first step), then
        // made again by the heartbeat before the write: hidden on Windows.
        expect(magerie.fs.delete(magerie.document!.ownerFilePath(path)).ok).toBe(true)
        await settle("the heartbeat to make it again", () => ownerOf(path)?.window === me().window, { budgetMs: 3000 })
        const theirs = writeTheirs(path, { opened: Date.now() })
        await settle("the loss", () => losses.length > 0, { budgetMs: 3000 })
        expect(losses).toEqual([path])
        expect(ownerOf(path)).toEqual(theirs)
    })

    test("another machine's write while a heartbeat is between its read and its rewrite is not undone", async () => {
        magerie.document!._setOwnerTimingForTests({ heartbeatMs: 100 })
        const path = newDocument(newDir("between"), "Main")
        const losses: string[] = []
        magerie.document!.onOwnerLost(p => losses.push(p))
        expect((await claim(path)).outcome).toBe("claimed")
        magerie.document!._setOwnerBeatPauseForTests(400)
        await settle("a heartbeat held after its read", () => me().beatsPaused > 0, { budgetMs: 3000 })
        const theirs = writeTheirs(path, { opened: Date.now() })
        magerie.document!._setOwnerBeatPauseForTests(0)
        await settle("the loss", () => losses.length > 0, { budgetMs: 3000 })
        expect(losses).toEqual([path])
        expect(ownerOf(path)).toEqual(theirs)
    })

    test("no owner file can be made: the claim says why, and nothing is held", async () => {
        const path = magerie.fs.join(newDir("unavailable"), "no-such-folder", "Main.mage")
        const got = await claim(path)
        expect(got.outcome).toBe("unavailable")
        expect(got.reason.length > 0).toBe(true)
        expect(me().held).toEqual([])
    })

    test("a refused create whose file cannot be read is retried: a release seen late is not a holder", async () => {
        magerie.document!._setOwnerTimingForTests({ retryMs: 3000, retryStepMs: 50 })
        const dir = newDir("retry")
        const path = newDocument(dir, "Main")
        const ownerPath = magerie.document!.ownerFilePath(path)
        // Unreadable as a record (a create whose bytes have not landed), gone soon.
        expect(magerie.fs.writeFile(ownerPath, "").ok).toBe(true)
        setTimeout(() => magerie.fs.delete(ownerPath), 300)
        const start = Date.now()
        const got = await claim(path)
        expect(got.outcome).toBe("claimed")
        expect(Date.now() - start >= 250).toBe(true)
        expect(ownerOf(path)!.window).toBe(me().window)

        // Never readable: after the retry window it is held by someone unknown.
        magerie.document!._setOwnerTimingForTests({ retryMs: 300, retryStepMs: 50 })
        const other = newDocument(dir, "Other")
        expect(magerie.fs.writeFile(magerie.document!.ownerFilePath(other), "").ok).toBe(true)
        const unknown = await claim(other)
        expect(unknown.outcome).toBe("held")
        expect(unknown.holder).toBe(null)
    })
})

describe("opening a document another machine has open", () => {
    afterEach(cleanUp)

    function applyActions(setFilePath: (p: string | null) => void, opened: string[]): ApplyOpenedDocumentActions {
        const noop = () => {}
        return {
            updateGraphRef: noop,
            setDocumentName: noop,
            setFilePath: (p: string | null) => { if (p) opened.push(p); setFilePath(p) },
            setIsDirty: noop,
            setInitialView: noop,
            openSubgraphPath: noop,
            bumpDocumentKey: noop,
            purgeRemovedInstanceStates: noop,
            setPipelineGraph: noop,
            restoreCanvasData: noop,
            addRecentDocument: noop,
            setInitialBrushSlotIds: noop,
            seedActionBar: noop,
        } as unknown as ApplyOpenedDocumentActions
    }

    function mountApp(): { openRecent: (path: string) => void; moveTo: (path: string | null) => void; opened: string[] } {
        const opened: string[] = []
        let openRecent: (path: string) => void = () => {}
        let moveTo: (path: string | null) => void = () => {}
        function App() {
            const [filePath, setFilePath] = useState<string | null>(null)
            const docHandleRef = useRef<DocumentHandle | null>(null)
            const isDirtyRef = useRef(false)
            const owner = useDocumentOwner(filePath)
            const closeDocHandle = useCallback(() => {
                docHandleRef.current?.close()
                docHandleRef.current = null
            }, [])
            const { handleOpenRecent } = useDocumentOpen({
                applyActions: applyActions(setFilePath, opened),
                setDocHandle: (h) => { docHandleRef.current = h },
                docHandleRef,
                closeDocHandle,
                isDirtyRef,
                setPendingAction: () => {},
                removeRecentDocument: () => {},
                claimDocument: owner.claimDocument,
                abandonClaim: owner.abandonClaim,
            })
            openRecent = handleOpenRecent
            // As a Restore or an agent's save sets it: nobody asked.
            moveTo = setFilePath
            return (
                <View testID="root" style={{ width: 1280, height: 800 }}>
                    {owner.prompt && (
                        <ConfirmDialog
                            title={owner.prompt.title}
                            message={owner.prompt.message}
                            confirmLabel={owner.prompt.confirmLabel}
                            cancelLabel={owner.prompt.cancelLabel}
                            destructive={owner.prompt.destructive}
                            enterConfirms={!owner.prompt.destructive}
                            onConfirm={owner.prompt.onConfirm}
                            onCancel={owner.prompt.onCancel}
                        />
                    )}
                </View>
            )
        }
        mountTestHarness(<App />)
        flushAll()
        return { openRecent: (p) => { openRecent(p); flushAll() }, moveTo: (p) => { moveTo(p); flushAll() }, opened }
    }

    const dialogUp = () => !!magerie.findElementByTestId("confirm-dialog")

    test("the open asks first, Cancel is the default, Open Anyway opens and takes the owner file", async () => {
        const dir = newDir("e2e")
        const path = newDocument(dir, "Main")
        const theirs = writeTheirs(path)
        const app = mountApp()
        app.openRecent(path)
        await settle("the held dialog", dialogUp, { budgetMs: 5000 })
        const words = heldPromptWords({ machine: OTHER, pid: 4242, openedMs: theirs.opened, sameMachine: false }, "open")
        expect(getText("confirm-dialog-title")).toBe(`Open on ${OTHER}`)
        expect(getText("confirm-dialog-title")).toBe(words.title)
        expect(getText("confirm-dialog-message")).toBe(words.message)
        expect(/^Since \d{1,2}:\d\d\. Saving from both can damage the file\.$/.test(words.message)).toBe(true)
        expectElement("confirm-dialog").toBeVisible()
        expectElement("confirm-dialog").toBeInsideOf("root")
        expectElement("confirm-dialog-title").toMeetWCAG("AA")
        expectElement("confirm-dialog-message").toMeetWCAG("AA")
        expectElement("confirm-dialog-confirm").toBeVisible()
        expectElement("confirm-dialog-cancel").toBeVisible()
        expect(getText("confirm-dialog-confirm-label")).toBe("Open Anyway")
        expect(getText("confirm-dialog-cancel-label")).toBe("Cancel")
        expectElement("confirm-dialog-confirm-label").toMeetWCAG("AA")
        expectElement("confirm-dialog-cancel-label").toMeetWCAG("AA")
        expect(auditLayout("root").filter(i => i.severity === "error")).toHaveLength(0)
        expect(app.opened).toEqual([])

        // Enter is Cancel here: nothing opens, their file stays.
        // The dialog takes focus a tick after it mounts (useOverlayFocus).
        await settle("the dialog to take focus", () => magerie.getFocusedTestId() === "confirm-dialog", { budgetMs: 5000 })
        expect(pressKey("Enter", "Enter")).toBe(true)
        await settle("Enter to cancel", () => !dialogUp(), { budgetMs: 5000 })
        expect(app.opened).toEqual([])
        expect(ownerOf(path)).toEqual(theirs)

        // Again, and Open Anyway.
        app.openRecent(path)
        await settle("the held dialog again", dialogUp, { budgetMs: 5000 })
        expect(click("confirm-dialog-confirm")).toBe(true)
        await settle("Open Anyway to open it", () => app.opened.length === 1, { budgetMs: 5000 })
        expect(app.opened).toEqual([path])
        expect(dialogUp()).toBe(false)
        expect(ownerOf(path)!.window).toBe(me().window)
    })

    test("a document nobody has open opens without a word, and the next open lets the first one's owner file go", async () => {
        const dir = newDir("switch")
        const first = newDocument(dir, "First")
        const second = newDocument(dir, "Second")
        const app = mountApp()
        app.openRecent(first)
        await settle("the first open", () => app.opened.length === 1, { budgetMs: 5000 })
        expect(dialogUp()).toBe(false)
        expect(ownerOf(first)?.window).toBe(me().window)
        app.openRecent(second)
        await settle("the second open", () => app.opened.length === 2, { budgetMs: 5000 })
        await settle("the first owner file to go", () => !magerie.fs.exists(magerie.document!.ownerFilePath(first)), { budgetMs: 5000 })
        expect(ownerOf(second)?.window).toBe(me().window)
        expect(me().held).toEqual([second])
    })

    // The open claims the path before the app adopts it; the app's own claim
    // of the path it moves to would only rewrite this window's owner file,
    // and a release while that runs is what the runner's claim check met on
    // Windows (#922).
    test("an open claims its document once", async () => {
        const path = newDocument(newDir("once"), "Main")
        const claimed: string[] = []
        const real = magerie.document!.claimOwner
        stubNative(magerie.document!, "claimOwner", (p: string, takeOver: boolean, cb: (claim: DocumentOwnerClaim) => void) => {
            claimed.push(p)
            real(p, takeOver, cb)
        })
        const app = mountApp()
        app.openRecent(path)
        await settle("the open", () => app.opened.length === 1 && me().held.includes(path), { budgetMs: 5000 })
        // The app's path-change effect has run by the next render.
        flushAll()
        expect(claimed).toEqual([path])
    })

    test("a path the app moves to with nobody asked (a Restore, an agent's save) is claimed; someone else holding it is told", async () => {
        const dir = newDir("move")
        const free = newDocument(dir, "Free")
        const theirsPath = newDocument(dir, "Theirs")
        const theirs = writeTheirs(theirsPath)
        const app = mountApp()
        app.moveTo(free)
        // Held once the claim's completion lands; its worker wrote the file first.
        await settle("the moved-to path to be held", () => me().held.length === 1, { budgetMs: 5000 })
        expect(me().held).toEqual([free])
        expect(ownerOf(free)?.window).toBe(me().window)
        expect(dialogUp()).toBe(false)

        app.moveTo(theirsPath)
        await settle("the notice", dialogUp, { budgetMs: 5000 })
        const words = heldPromptWords({ machine: OTHER, pid: 4242, openedMs: theirs.opened, sameMachine: false }, "open")
        expect(getText("confirm-dialog-title")).toBe(words.title)
        expect(getText("confirm-dialog-message")).toBe(words.message)
        expect(getText("confirm-dialog-confirm-label")).toBe("OK")
        expect(!magerie.findElementByTestId("confirm-dialog-cancel")).toBe(true)
        // Told, not taken: their file stays, and the free one was let go.
        expect(ownerOf(theirsPath)).toEqual(theirs)
        await settle("the first path's owner file to go", () => !magerie.fs.exists(magerie.document!.ownerFilePath(free)), { budgetMs: 5000 })
        expect(me().held).toEqual([])
        expect(click("confirm-dialog-confirm")).toBe(true)
        await settle("OK to dismiss it", () => !dialogUp(), { budgetMs: 5000 })

        // Untitled (File > New): nothing is held.
        app.moveTo(free)
        await settle("the free path again", () => me().held.length === 1, { budgetMs: 5000 })
        app.moveTo(null)
        await settle("New to let it go", () => !magerie.fs.exists(magerie.document!.ownerFilePath(free)), { budgetMs: 5000 })
        expect(me().held).toEqual([])
    })

    test("the open document taken by another machine shows one notice with one button", async () => {
        magerie.document!._setOwnerTimingForTests({ heartbeatMs: 300 })
        const path = newDocument(newDir("notice"), "Main")
        const app = mountApp()
        app.openRecent(path)
        await settle("the open", () => app.opened.length === 1, { budgetMs: 5000 })
        // The path-moved effect claims it once more; another machine takes it
        // after that lands (while it reads, it would see theirs and ask).
        await settle("the open's claims to land", () => me().claiming.length === 0, { budgetMs: 5000 })
        const theirs = writeTheirs(path, { opened: Date.now() })
        await settle("the lost notice", dialogUp, { budgetMs: 3000 })
        const words = lostPromptWords({ machine: OTHER, pid: 4242, openedMs: theirs.opened, sameMachine: false })
        expect(getText("confirm-dialog-title")).toBe(`Opened on ${OTHER}`)
        expect(getText("confirm-dialog-message")).toBe(words.message)
        expect(/^At \d{1,2}:\d\d\. Saving here can overwrite their work\.$/.test(words.message)).toBe(true)
        expect(!magerie.findElementByTestId("confirm-dialog-cancel")).toBe(true)
        expect(getText("confirm-dialog-confirm-label")).toBe("OK")
        expect(auditLayout("root").filter(i => i.severity === "error")).toHaveLength(0)
        expect(click("confirm-dialog-confirm")).toBe(true)
        await settle("OK to dismiss it", () => !dialogUp(), { budgetMs: 5000 })
        expect(ownerOf(path)).toEqual(theirs)
    })
})
