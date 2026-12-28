// A kill partway through a session write (from #778's design review).
// session.json holds the instance's documents and each one's backupPath:
// crash recovery reads it, and an instance whose session.json does not parse
// recovers nothing at all. It was written with a plain write, which
// truncates the file first, so a kill mid-write left it torn.
//
// The tear is the real one: magerie.fs._interruptNextWriteForTests makes the
// platform write itself stop where a kill would leave it (a plain write: the
// destination truncated; an atomic write: its temp file, never renamed), so
// the session code under test is the shipping code.

import { describe, test, expect } from "./framework"
import type { NativeSessionDocument, SessionHandle } from "../src/magerie"

function privateRoot(): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-session-atomic-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
}

function launch(root: string): SessionHandle {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const s = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
    s.initialize()
    return s
}

const doc = (id: string, name: string): NativeSessionDocument => ({
    id, filePath: "", backupPath: "", lastBackupAt: "", name, isDirty: true, viewportJson: `{"x":0,"y":0,"zoom":1}`,
})

const payload = (tag: string, archivePath?: string) =>
    `{"document":{"meta":{"name":"${tag}"}},"viewport":{},"backedUpAt":"2026-10-11T00:00:00.000Z","tag":"${tag}"` +
    (archivePath ? `,"archivePath":${JSON.stringify(archivePath)}` : "") + "}"

/** One instance that backs a document up once, then is left to the caller. */
function instanceWithBackup(root: string, d: NativeSessionDocument): SessionHandle {
    const s = launch(root)
    s.start()
    s.registerDocument(d)
    s.setBackupCallback(() => payload("first"))
    expect(s.requestBackup(d.id)).toBe(true)
    return s
}

describe("a kill partway through a session write", () => {
    test("session.json: the instance stays recoverable", () => {
        const root = privateRoot()
        try {
            const d = doc("doc-atomic-1", "KeepMe")
            const s = instanceWithBackup(root, d)
            const sessionJson = magerie.fs.join(s.getSessionDir(), "session.json")
            // The next state write (a dirty-flag change persists the state)
            // dies 12 bytes in.
            magerie.fs._interruptNextWriteForTests("session.json", 12)
            s.updateDocumentState(d.id, { isDirty: false })
            expect(magerie.fs._writeInterruptArmed()).toBe(false)   // liveness: the write was the one torn
            s.release()   // no stop(): the process is gone

            // What is on disk is a whole session.json, not 12 bytes of one.
            const text = magerie.fs.readFile(sessionJson)
            expect(text.ok).toBe(true)
            let parses = true
            try { JSON.parse(text.ok ? text.value : "") } catch { parses = false }
            expect(parses).toBe(true)

            const next = launch(root)
            try {
                const crash = next.checkForCrash()
                expect(crash.crashed).toBe(true)
                expect(crash.recoverableDocuments.map(r => r.name)).toEqual(["KeepMe"])
            } finally {
                next.release()
            }
        } finally {
            magerie.fs._interruptNextWriteForTests("", 0)
            magerie.fs.deleteRecursive(root)
        }
    })

    // A plain write truncated its file first, so a kill partway through a
    // backup left a torn .json; when that name was the one doc.backupPath
    // already held (two backups in one millisecond shared a name until
    // #779), recovery read the torn file. The atomic write leaves the
    // previous backup whole until the new one is.
    test("a backup .json: recovery reads the previous, whole backup", () => {
        const root = privateRoot()
        try {
            const d = doc("doc-atomic-2", "Second")
            const s = instanceWithBackup(root, d)
            s.setBackupCallback(() => payload("second"))
            // The backup is written before the state, so ".json" catches it.
            magerie.fs._interruptNextWriteForTests(".json", 20)
            expect(s.requestBackup(d.id)).toBe(false)
            expect(magerie.fs._writeInterruptArmed()).toBe(false)
            s.release()

            const next = launch(root)
            try {
                const crash = next.checkForCrash()
                expect(crash.recoverableDocuments.length).toBe(1)
                const raw = next.readBackup(crash.recoverableDocuments[0].backupPath)
                expect((JSON.parse(raw) as { tag: string }).tag).toBe("first")
            } finally {
                next.release()
            }
        } finally {
            magerie.fs._interruptNextWriteForTests("", 0)
            magerie.fs.deleteRecursive(root)
        }
    })
})

// #779: a backup is named <doc>-<ms>, and its .json and sidecar .mage share
// that stem, so two backups of one document in one millisecond (in the app,
// an explicit backup right after an autosave tick) shared both names: the
// second replaced the first, and rotation kept fewer than five.
describe("two backups in one millisecond", () => {
    // Every backup name is stamped with this instead of the clock, so the
    // collision happens on every run and platform: back to back, two
    // backups land in one millisecond on a Mac but ~14 ms apart on Windows.
    const PINNED_MS = 1_760_000_000_000

    /** A backup callback that writes its sidecar archive the way the app's
     *  does (to `<stem>.mage`, named in the payload's archivePath, which is
     *  what keeps it through the next launch's prune), tagged so a test can
     *  tell whose it is. */
    function tagging(stems: string[], tag: () => string) {
        return (_id: string, stem: string) => {
            stems.push(stem)
            magerie.fs.writeFile(`${stem}.mage`, `archive:${tag()}`)
            return payload(tag(), `${stem}.mage`)
        }
    }

    /** One instance on `root` whose backup clock is pinned. */
    function pinnedLaunch(root: string): SessionHandle {
        const s = launch(root)
        s._pinBackupClockForTests(PINNED_MS)
        return s
    }

    /** Liveness: the backups really were stamped in one millisecond. */
    function expectOneMillisecond(stems: string[]) {
        expect(stems.length > 1).toBe(true)
        for (const st of stems) expect(st.includes(`-${PINNED_MS}`)).toBe(true)
    }

    test("a kill during the second: recovery reads the first backup and the first archive", () => {
        const root = privateRoot()
        try {
            const d = doc("doc-779-kill", "Collide")
            const stems: string[] = []
            let tag = "first"
            const s = pinnedLaunch(root)
            s.start()
            s.registerDocument(d)
            s.setBackupCallback(tagging(stems, () => tag))
            expect(s.requestBackup(d.id)).toBe(true)
            tag = "second"
            magerie.fs._interruptNextWriteForTests(".json", 20)
            expect(s.requestBackup(d.id)).toBe(false)
            expect(magerie.fs._writeInterruptArmed()).toBe(false)   // liveness: the second backup's write was the one torn
            expectOneMillisecond(stems)
            s.release()   // no stop(): the process is gone

            const next = launch(root)
            try {
                const crash = next.checkForCrash()
                expect(crash.recoverableDocuments.length).toBe(1)
                const backupPath = crash.recoverableDocuments[0].backupPath
                expect((JSON.parse(next.readBackup(backupPath)) as { tag: string }).tag).toBe("first")
                const archive = magerie.fs.readFile(backupPath.replace(/\.json$/, ".mage"))
                expect(archive.ok ? archive.value : "").toBe("archive:first")
            } finally {
                next.release()
            }
        } finally {
            magerie.fs._interruptNextWriteForTests("", 0)
            magerie.fs.deleteRecursive(root)
        }
    })

    test("each backup keeps its own .json and archive, and rotation drops the oldest", () => {
        const root = privateRoot()
        const s = pinnedLaunch(root)
        try {
            const d = doc("doc-779-rotate", "Rotate")
            const stems: string[] = []
            let n = 0
            s.start()
            s.registerDocument(d)
            s.setBackupCallback(tagging(stems, () => `b${n}`))
            // Six in one millisecond with the default cap of five: where the
            // files' modifiedAt ties too, rotation's mint-order tie-break is
            // what decides which goes.
            for (n = 0; n < 6; n++) expect(s.requestBackup(d.id)).toBe(true)
            expectOneMillisecond(stems)
            expect(new Set(stems).size).toBe(6)

            const listed = magerie.fs.readDir(s.getBackupsDir())
            const names = listed.ok ? listed.value.map(f => f.name) : []
            expect(names.filter(nm => nm.endsWith(".json")).length).toBe(5)
            // The one rotation dropped is the oldest, both files of it.
            const base = (st: string) => st.replace(/^.*[\\/]/, "")
            expect(names).not.toContain(`${base(stems[0])}.json`)
            expect(names).not.toContain(`${base(stems[0])}.mage`)
            for (let i = 1; i < 6; i++) {
                const raw = s.readBackup(`${stems[i]}.json`)
                expect((JSON.parse(raw) as { tag: string }).tag).toBe(`b${i}`)
                const archive = magerie.fs.readFile(`${stems[i]}.mage`)
                expect(archive.ok ? archive.value : "").toBe(`archive:b${i}`)
            }
        } finally {
            s.release()
            magerie.fs.deleteRecursive(root)
        }
    })
})
