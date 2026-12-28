// The Mac's magerie command link: Magerie replaces or removes only a link it
// can prove it made, and never puts its own in front of a command already on
// the person's PATH (Codex review of Connect, mediums 6, 7).
//
// The proof: Magerie's record of the links it made, in
// ~/Library/Application Support/Magerie/command-links, and the link still
// the one it made (the re-review; round 3: the same link, not only the same
// target). One per-user lock holds each Install and Remove, so two Magerie
// builds at once never lose a record line (round 5), and a recovery never
// deletes what is not Magerie's. Scratch HOME and login PATH through
// commandLine._rootsForTests.

import { describeIf, test, expect, afterEach, settle, wallSleep } from "./framework"
import type { CommandLineOutcome } from "../src/magerie"

const MAC = typeof magerie !== "undefined" && magerie.platform === "macos"

interface Roots { root: string; home: string; loginPath: string; local: string; later: string; link: string }

let current: Roots | null = null

function roots(tag: string, laterOnPath = false): Roots {
    const fs = magerie.fs
    const root = fs.join(fs.tempDir, `magerie-cmd-own-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const home = fs.join(root, "home")
    const local = fs.join(home, ".local", "bin"), later = fs.join(root, "later-bin")
    for (const d of [local, later]) expect(fs.mkdir(d, true).ok).toBe(true)
    const loginPath = laterOnPath ? `/usr/bin:${local}:/bin:${later}` : `/usr/bin:${local}:/bin`
    expect(magerie.commandLine!._rootsForTests!({ home, loginPath })).toBe(true)
    current = { root, home, loginPath, local, later, link: fs.join(local, "magerie") }
    return current
}

/** The same roots with race seams armed (os/CommandInstall.h). */
function race(r: Roots, seams: { raceTarget?: string; raceRollback?: boolean; raceAside?: string; handshake?: string }): void {
    expect(magerie.commandLine!._rootsForTests!({ home: r.home, loginPath: r.loginPath, ...seams })).toBe(true)
}

/** The person's link to `target` landing between Magerie's check and its change. */
function raceTo(r: Roots, target: string): void {
    race(r, { raceTarget: target })
}

/** Magerie's record says it made the link now at `link`. */
function recordLink(link: string): void {
    expect(magerie.commandLine!._recordForTests!(link)).toBe(true)
}

function recordText(r: Roots): string {
    const read = magerie.fs.readFile(magerie.fs.join(r.home, "Library", "Application Support", "Magerie", "command-links"))
    return read.ok ? read.value : ""
}

/** Files in `dir` whose names start with `prefix`, other than `except`. */
function filesBeside(dir: string, prefix: string, except: string): string[] {
    const list = magerie.fs.readDir(dir, { includeHidden: true })
    return list.ok ? list.value.filter(e => e.name.startsWith(prefix) && e.path !== except).map(e => e.path) : []
}

async function act(what: string, start: (cb: (o: CommandLineOutcome) => void) => boolean): Promise<CommandLineOutcome> {
    let out: CommandLineOutcome | null = null
    expect(start(o => { out = o })).toBe(true)
    await settle(what, () => out !== null)
    return out!
}
const install = () => act("install", cb => magerie.commandLine!.install(cb))
const remove = () => act("remove", cb => magerie.commandLine!.remove(cb))

function bundleMagerie(): string {
    return magerie.fs.join(magerie.fs.bundleResourceDir, "bin", "magerie")
}

/** A file at <root>/<app>/Contents/Resources/bin/magerie holding `text`. */
function fakeBundleCommand(r: Roots, app: string, text: string): string {
    const bin = magerie.fs.join(r.root, app, "Contents", "Resources", "bin")
    expect(magerie.fs.mkdir(bin, true).ok).toBe(true)
    const file = magerie.fs.join(bin, "magerie")
    expect(magerie.fs.writeFile(file, text).ok).toBe(true)
    expect(magerie.fs.chmod(file, 0o755).ok).toBe(true)
    return file
}

describeIf(MAC, "the magerie command link: only Magerie's own (mediums 6, 7)", () => {
    afterEach(() => {
        magerie.commandLine?._rootsForTests?.(null)
        magerie.fs._raceNextReplaceForTests("", "")
        if (current && magerie.fs.exists(current.root)) magerie.fs.deleteRecursive(current.root)
        current = null
    })

    test("a link into another app's Contents/Resources/bin/magerie is not Magerie's: Remove leaves it, Install names it", async () => {
        const r = roots("other-app")
        for (const target of [
            "/elsewhere/OtherTool.app/Contents/Resources/bin/magerie",
            fakeBundleCommand(r, "MagerieLookalike.app", "#!/bin/sh\necho not magerie\n"),
        ]) {
            magerie.fs.delete(r.link)
            expect(magerie.fs._symlinkForTests(target, r.link)).toBe(true)
            const gone = await remove()
            expect(gone.removed).toEqual([])
            expect(magerie.fs.readLink(r.link)).toBe(target)
            const made = await install()
            expect(made.ok).toBe(false)
            expect(made.blocker).toBe(r.link)
            expect(magerie.fs.readLink(r.link)).toBe(target)
        }
    })

    test("a link into a gone Magerie.app is Magerie's: not counted as installed, and Install puts a working one there", async () => {
        const r = roots("gone-app")
        expect(magerie.fs._symlinkForTests("/gone/Magerie.app/Contents/Resources/bin/magerie", r.link)).toBe(true)
        recordLink(r.link)
        expect(magerie.commandLine!.installedAt()).toBe("")
        const made = await install()
        expect(made.ok).toBe(true)
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        expect(magerie.commandLine!.installedAt()).toBe(r.link)
    })

    test("a file the person keeps at magerie.magerie-new stays through an Install", async () => {
        const r = roots("temp-name")
        const theirs = magerie.fs.join(r.local, "magerie.magerie-new")
        expect(magerie.fs.writeFile(theirs, "mine\n").ok).toBe(true)
        const made = await install()
        expect(made.ok).toBe(true)
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        expect(magerie.fs.readFile(theirs)).toEqual({ ok: true, value: "mine\n" })
    })

    test("a link the person made by hand to Magerie's own launcher is theirs: Remove leaves it (medium 6)", async () => {
        const r = roots("by-hand")
        expect(magerie.fs._symlinkForTests(bundleMagerie(), r.link)).toBe(true)
        const gone = await remove()
        expect(gone.removed).toEqual([])
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        // Install finds it already there and changes nothing.
        const made = await install()
        expect(made.ok).toBe(true)
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        expect((await remove()).removed).toEqual([])
        // Liveness: a link Magerie made itself goes.
        magerie.fs.delete(r.link)
        expect((await install()).ok).toBe(true)
        expect((await remove()).removed).toEqual([r.link])
    })

    test("the person's link landing after Install checks: it stays, and Install says so (medium 6)", async () => {
        const r = roots("race-install")
        const old = "/gone/Magerie.app/Contents/Resources/bin/magerie"
        expect(magerie.fs._symlinkForTests(old, r.link)).toBe(true)
        recordLink(r.link)
        raceTo(r, "/elsewhere/theirs/magerie")
        const made = await install()
        expect(made.ok).toBe(false)
        expect(magerie.fs.readLink(r.link)).toBe("/elsewhere/theirs/magerie")
    })

    test("the person's link landing after Remove checks: it stays (medium 6)", async () => {
        const r = roots("race-remove")
        expect((await install()).ok).toBe(true)
        raceTo(r, "/elsewhere/theirs/magerie")
        const gone = await remove()
        expect(gone.removed).toEqual([])
        expect(magerie.fs.readLink(r.link)).toBe("/elsewhere/theirs/magerie")
    })

    test("Install's rollback finding its own link gone: the person's link goes back, never deleted (medium 6, round 3)", async () => {
        const r = roots("rollback")
        const old = "/gone/Magerie.app/Contents/Resources/bin/magerie"
        expect(magerie.fs._symlinkForTests(old, r.link)).toBe(true)
        recordLink(r.link)
        race(r, { raceTarget: "/elsewhere/theirs/magerie", raceRollback: true })
        const made = await install()
        expect(made.ok).toBe(false)
        expect(magerie.fs.readLink(r.link)).toBe("/elsewhere/theirs/magerie")
    })

    test("a file at the name Remove moves the link aside to stays (medium 6, round 3)", async () => {
        const r = roots("aside")
        expect((await install()).ok).toBe(true)
        race(r, { raceAside: "mine\n" })
        const gone = await remove()
        // Liveness: Magerie's link went.
        expect(gone.removed).toEqual([r.link])
        expect(magerie.fs.exists(r.link)).toBe(false)
        const beside = filesBeside(r.local, "magerie.", r.link)
        expect(beside.length).toBe(1)
        expect(magerie.fs.readFile(beside[0])).toEqual({ ok: true, value: "mine\n" })
    })

    test("a link made again by hand to the same launcher, after Magerie's was deleted, is the person's (round 3)", async () => {
        const r = roots("same-target")
        expect((await install()).ok).toBe(true)
        expect(magerie.fs.delete(r.link).ok).toBe(true)
        expect(magerie.fs._symlinkForTests(bundleMagerie(), r.link)).toBe(true)
        expect((await remove()).removed).toEqual([])
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        // Liveness: Magerie's own goes.
        expect(magerie.fs.delete(r.link).ok).toBe(true)
        expect((await install()).ok).toBe(true)
        expect((await remove()).removed).toEqual([r.link])
    })

    test("Install in one Magerie build and Remove in another, at once: the link that stands keeps its record line (round 5)", async () => {
        const r = roots("two-builds")
        const fs = magerie.fs
        expect((await install()).ok).toBe(true)
        const hs = fs.join(r.root, "handshake")
        expect(fs.mkdir(hs, true).ok).toBe(true)
        const mark = (name: string) => expect(fs.writeFile(fs.join(hs, name), "").ok).toBe(true)
        race(r, { handshake: hs })
        // Install never pauses; Remove pauses after it took the link, before
        // its record edit. The losing order: Install links and records in
        // that pause, then Remove drops the line by the link's name.
        mark("install-go")
        let removed: CommandLineOutcome | null = null, installed: CommandLineOutcome | null = null
        expect(magerie.commandLine!.remove(o => { removed = o })).toBe(true)
        await settle("Remove took the link", () => fs.exists(fs.join(hs, "remove-at")))
        expect(magerie.commandLine!.install(o => { installed = o })).toBe(true)
        // The other build's Install gets its chance to run while Remove waits.
        await wallSleep(500)
        mark("remove-go")
        await settle("Remove answered", () => removed !== null)
        await settle("Install answered", () => installed !== null)
        expect(removed!.removed).toEqual([r.link])
        expect(installed!.ok).toBe(true)
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        expect(recordText(r).includes(`${r.link}\t`)).toBe(true)
        // Its record line proves it: a later Remove takes it.
        race(r, {})
        expect((await remove()).removed).toEqual([r.link])
    })

    test("Magerie's record there but unreadable: Install and Remove refuse, and the record keeps every line (round 5 read)", async () => {
        const r = roots("record-unreadable")
        const fs = magerie.fs
        const dir = fs.join(r.home, "Library", "Application Support", "Magerie"), record = fs.join(dir, "command-links")
        const sentinel = "/elsewhere/bin/magerie\t/x/Magerie.app/Contents/Resources/bin/magerie\t7\n"
        expect(fs.mkdir(dir, true).ok).toBe(true)
        expect(fs.writeFile(record, sentinel).ok).toBe(true)
        expect(fs.chmod(record, 0o000).ok).toBe(true)
        // Liveness: the record really is unreadable here.
        expect(fs.readFile(record).ok).toBe(false)
        const made = await install()
        expect(fs.chmod(record, 0o644).ok).toBe(true)
        expect(made.ok).toBe(false)
        expect(made.error ?? "").toContain(record)
        expect(fs.exists(r.link)).toBe(false)
        expect(recordText(r)).toBe(sentinel)

        // Readable again: Install links and records beside the line.
        expect((await install()).ok).toBe(true)
        expect(recordText(r).startsWith(sentinel)).toBe(true)
        expect(recordText(r).includes(`${r.link}\t`)).toBe(true)
        expect(fs.chmod(record, 0o000).ok).toBe(true)
        const gone = await remove()
        expect(fs.chmod(record, 0o644).ok).toBe(true)
        expect(gone.ok).toBe(false)
        expect(gone.error ?? "").toContain(record)
        expect(fs.readLink(r.link)).toBe(bundleMagerie())
        // Liveness: readable, Remove takes it.
        expect((await remove()).removed).toEqual([r.link])
        expect(recordText(r)).toBe(sentinel)
    })

    test("~/.local/bin not on the login PATH: Install links there all the same and says so (round 5)", async () => {
        const r = roots("not-on-path")
        expect(magerie.commandLine!._rootsForTests!({ home: r.home, loginPath: "/usr/bin:/bin" })).toBe(true)
        const made = await install()
        expect(made.ok).toBe(true)
        expect(made.path).toBe(r.link)
        expect(made.notOnPath).toBe(true)
        expect(magerie.fs.readLink(r.link)).toBe(bundleMagerie())
        // Liveness: on PATH, no such word.
        expect((await remove()).removed).toEqual([r.link])
        race(r, {})
        expect((await install()).notOnPath ?? false).toBe(false)
    })

    test("a magerie later on the login PATH: Install links none in front of it, and says it is there", async () => {
        const r = roots("later", true)
        const theirs = magerie.fs.join(r.later, "magerie")
        expect(magerie.fs.writeFile(theirs, "#!/bin/sh\necho mine\n").ok).toBe(true)
        expect(magerie.fs.chmod(theirs, 0o755).ok).toBe(true)
        const made = await install()
        expect(made.found).toBe(theirs)
        expect(magerie.fs.exists(r.link)).toBe(false)
    })
}, { platformGated: !MAC })
