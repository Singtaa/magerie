// Native magerie.session binding tests (#145 S1).
//
// Lifecycle-only contract — the binding owns Initialize/Start/Stop, the
// session.json + lock file write/clear, document tracking, and
// synchronous backup writes via RequestBackup. The autosave timer (S2),
// retention sweep (S3), and useSession swap (S5) are not exercised here.

import { describe, describeIf, test, expect } from "./framework"
import type { NativeSessionDocument, SessionHandle } from "../src/magerie"

let nextId = 1
function makeDoc(opts: Partial<NativeSessionDocument> = {}): NativeSessionDocument {
    return {
        id: opts.id ?? `doc-${nextId++}`,
        filePath: opts.filePath ?? "",
        backupPath: opts.backupPath ?? "",
        lastBackupAt: opts.lastBackupAt ?? "",
        name: opts.name ?? "Untitled",
        isDirty: opts.isDirty ?? false,
        viewportJson: opts.viewportJson ?? `{"x":0,"y":0,"zoom":1}`,
    }
}

// A private session root per test (#734), so a test never scans or wipes
// the real one (a running Magerie's, or a real crash's) and nothing an
// earlier run left behind is offered.
function privateRoot(): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-session-test-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
}

// Each test gets a fresh manager on its own root, removed on teardown.
function withSession(fn: (s: SessionHandle, root: string) => void): void {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const root = privateRoot()
    const s = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
    try {
        s.initialize()
        fn(s, root)
    } finally {
        if (s.isRunning()) s.stop()
        s.release()
        magerie.fs.deleteRecursive(root)
    }
}

/** A second instance on `root`: what the next launch sees. Released by the caller. */
function nextLaunch(root: string): SessionHandle {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const n = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
    n.initialize()
    return n
}

describe("magerie.session — initialization", () => {
    test("create + initialize resolves session/backup dirs", () => withSession(s => {
        expect(s.getSessionDir().length).toBeGreaterThan(0)
        expect(s.getBackupsDir().length).toBeGreaterThan(0)
        expect(s.getBackupsDir().includes("backups")).toBe(true)
    }))
})

describeIf(magerie.platform === "macos", "magerie.session: the root is left out of backups (#957)", () => {
    test("the root carries Time Machine's exclusion, which covers its instance dir and stops at the root", () => withSession((s, root) => {
        const beside = magerie.fs.join(magerie.fs.dirname(root), `${magerie.fs.basename(root)}-beside`)
        magerie.fs.mkdir(beside, true)
        try {
            // A folder beside the root reads false: the read is not always true.
            expect(magerie.fs._isExcludedFromBackupForTests(beside)).toBe(false)
            expect(magerie.fs._isExcludedFromBackupForTests(root)).toBe(true)
            // Set on the root only; the OS reports it for everything under it.
            expect(magerie.fs.exists(s.getSessionDir())).toBe(true)
            expect(magerie.fs._isExcludedFromBackupForTests(s.getSessionDir())).toBe(true)
        } finally {
            magerie.fs.deleteRecursive(beside)
        }
    }))
}, { platformGated: magerie.platform !== "macos" })

describe("magerie.session — lifecycle", () => {
    test("start writes lock + session.json", () => withSession(s => {
        expect(s.isRunning()).toBe(false)
        expect(s.start()).toBe(true)
        expect(s.isRunning()).toBe(true)

        const state = s.getSessionState()
        expect(state.version).toBe("1.0.0")
        expect(state.startedAt.length).toBeGreaterThan(0)
        expect(state.documents.length).toBe(0)

        // Lock file should exist on disk.
        expect(magerie.fs.exists(s.getSessionDir() + "/session.lock")).toBe(true)
        expect(magerie.fs.exists(s.getSessionDir() + "/session.json")).toBe(true)
    }))

    test("stop removes this instance's dir, lock included (#734)", () => withSession(s => {
        s.start()
        expect(magerie.fs.exists(s.getSessionDir() + "/session.lock")).toBe(true)
        expect(s.stop()).toBe(true)
        expect(s.isRunning()).toBe(false)
        expect(magerie.fs.exists(s.getSessionDir())).toBe(false)
    }))

    test("a stopped manager restarts in a dir of its own again", () => withSession(s => {
        s.start()
        s.stop()
        expect(s.start()).toBe(true)
        expect(magerie.fs.exists(s.getSessionDir() + "/session.json")).toBe(true)
        expect(magerie.fs.exists(s.getBackupsDir())).toBe(true)
    }))

    test("start is idempotent when already running", () => withSession(s => {
        s.start()
        expect(s.start()).toBe(true)
        expect(s.isRunning()).toBe(true)
    }))
})

describe("magerie.session — document tracking", () => {
    test("registerDocument adds to state", () => withSession(s => {
        s.start()
        const doc = makeDoc({ name: "MyDoc", isDirty: true })
        s.registerDocument(doc)

        const docs = s.getTrackedDocuments()
        expect(docs.length).toBe(1)
        expect(docs[0].id).toBe(doc.id)
        expect(docs[0].name).toBe("MyDoc")
        expect(docs[0].isDirty).toBe(true)
    }))

    test("registerDocument with same id replaces in place + preserves backup info", () => withSession(s => {
        s.start()
        const doc = makeDoc({ name: "v1" })
        s.registerDocument(doc)
        // Mutate the in-memory entry to have backup info, then re-register.
        s.updateDocumentState(doc.id, { isDirty: true })
        // Force a backup so backupPath/lastBackupAt populate.
        s.setBackupCallback(() => `{"document":{"meta":{"name":"v1"}},"viewport":{},"backedUpAt":"2026-05-15T00:00:00.000Z"}`)
        expect(s.requestBackup(doc.id)).toBe(true)
        const after = s.getDocument(doc.id)
        expect(after).not.toBeNull()
        expect((after?.backupPath ?? "").length).toBeGreaterThan(0)

        // Re-register with same id — backupPath should survive.
        s.registerDocument(makeDoc({ id: doc.id, name: "v2" }))
        const reg = s.getDocument(doc.id)
        expect(reg?.name).toBe("v2")
        expect(reg?.backupPath).toBe(after?.backupPath)
    }))

    test("updateDocumentState mutates fields", () => withSession(s => {
        s.start()
        const doc = makeDoc()
        s.registerDocument(doc)
        s.updateDocumentState(doc.id, { name: "Renamed", isDirty: true })

        const after = s.getDocument(doc.id)
        expect(after?.name).toBe("Renamed")
        expect(after?.isDirty).toBe(true)
    }))

    test("unregisterDocument removes entry + deletes its backup file", () => withSession(s => {
        s.start()
        const doc = makeDoc({ isDirty: true })
        s.registerDocument(doc)
        s.setBackupCallback(() => `{"x":1}`)
        s.requestBackup(doc.id)
        const backupPath = s.getDocument(doc.id)?.backupPath ?? ""
        expect(magerie.fs.exists(backupPath)).toBe(true)

        s.unregisterDocument(doc.id)
        expect(s.getDocument(doc.id)).toBeNull()
        expect(magerie.fs.exists(backupPath)).toBe(false)
    }))
})

describe("magerie.session — backups", () => {
    test("requestBackup invokes callback + writes file", () => withSession(s => {
        s.start()
        const doc = makeDoc()
        s.registerDocument(doc)
        let calledWith: string | null = null
        s.setBackupCallback((id) => {
            calledWith = id
            return `{"document":{"meta":{"name":"X"}},"viewport":{},"backedUpAt":"2026-05-15T00:00:00.000Z"}`
        })
        expect(s.requestBackup(doc.id)).toBe(true)
        expect(calledWith).toBe(doc.id)

        const after = s.getDocument(doc.id)
        expect(after).not.toBeNull()
        expect((after?.backupPath ?? "").length).toBeGreaterThan(0)
        expect(magerie.fs.exists(after?.backupPath ?? "")).toBe(true)
    }))

    test("requestBackup returns false when callback returns empty", () => withSession(s => {
        s.start()
        const doc = makeDoc()
        s.registerDocument(doc)
        s.setBackupCallback(() => "")
        expect(s.requestBackup(doc.id)).toBe(false)
        expect(s.getDocument(doc.id)?.backupPath).toBe("")
    }))

    test("requestBackup returns false for unknown doc", () => withSession(s => {
        s.start()
        s.setBackupCallback(() => `{"x":1}`)
        expect(s.requestBackup("nope")).toBe(false)
    }))

    test("readBackup returns the same JSON written", () => withSession(s => {
        s.start()
        const doc = makeDoc()
        s.registerDocument(doc)
        const payload = `{"document":{"meta":{"name":"Roundtrip"}},"viewport":{"x":42},"backedUpAt":"2026-05-15T00:00:00.000Z"}`
        s.setBackupCallback(() => payload)
        s.requestBackup(doc.id)
        const path = s.getDocument(doc.id)?.backupPath ?? ""
        expect(s.readBackup(path)).toBe(payload)
    }))
})

describe("magerie.session — crash detection", () => {
    // A crash is simulated the way it looks on disk (#734): the running
    // manager is destroyed without stop(), which releases its OS lock and
    // leaves its dir behind. The NEXT instance's check then finds it.
    function crashWith(root: string, doc: NativeSessionDocument, payload = `{"x":1}`): string {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const s = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        s.initialize()
        s.start()
        s.registerDocument(doc)
        s.setBackupCallback(() => payload)
        expect(s.requestBackup(doc.id)).toBe(true)
        const dir = s.getSessionDir()
        s.release()   // no stop(): a crash
        return dir
    }

    test("clean shutdown → next checkForCrash returns crashed=false", () => withSession((s, root) => {
        s.start()
        s.registerDocument(makeDoc({ isDirty: true }))
        s.stop()
        const next = nextLaunch(root)
        try {
            const crash = next.checkForCrash()
            expect(crash.crashed).toBe(false)
            expect(crash.previousSession).toBeNull()
            expect(crash.recoverableDocuments.length).toBe(0)
        } finally {
            next.release()
        }
    }))

    test("a dead instance dir with no session.json → removed + crashed=false", () => withSession((s, root) => {
        // A dir left by an instance that never started (its lock long released).
        const orphan = magerie.fs.join(root, "instances", "orphan-1")
        magerie.fs.mkdir(orphan, true)
        magerie.fs.writeFile(orphan + "/session.lock", "")
        const crash = s.checkForCrash()
        expect(crash.crashed).toBe(false)
        expect(magerie.fs.exists(orphan)).toBe(false)
    }))

    test("simulated crash recovers documents with on-disk backups", () => withSession((s, root) => {
        const doc = makeDoc({ name: "RecoverMe", isDirty: true })
        crashWith(root, doc, `{"document":{"meta":{"name":"RecoverMe"}},"viewport":{},"backedUpAt":"2026-05-15T00:00:00.000Z"}`)
        const crash = s.checkForCrash()
        expect(crash.crashed).toBe(true)
        expect(crash.previousSession?.documents.length).toBe(1)
        expect(crash.recoverableDocuments.length).toBe(1)
        expect(crash.recoverableDocuments[0].name).toBe("RecoverMe")
        expect(crash.recoverableDocuments[0].id).toBe(doc.id)
    }))

    test("crash recovery preserves opaque viewport JSON", () => withSession((s, root) => {
        const viewportJson = `{"x":123,"y":-45,"zoom":2.5,"nested":{"flag":true}}`
        crashWith(root, makeDoc({ name: "VP", isDirty: true, viewportJson }))
        const crash = s.checkForCrash()
        expect(crash.recoverableDocuments[0]?.viewportJson).toBe(viewportJson)
    }))

    test("clearCrashState removes the crashed instance's dir: lock + session + backups", () => withSession((s, root) => {
        const doc = makeDoc({ isDirty: true })
        const deadDir = crashWith(root, doc)
        const crash = s.checkForCrash()
        const backupPath = crash.recoverableDocuments[0]?.backupPath ?? ""
        expect(magerie.fs.exists(backupPath)).toBe(true)

        s.clearCrashState()
        expect(magerie.fs.exists(deadDir + "/session.lock")).toBe(false)
        expect(magerie.fs.exists(deadDir + "/session.json")).toBe(false)
        expect(magerie.fs.exists(backupPath)).toBe(false)
        // This instance's own dir is untouched.
        expect(magerie.fs.exists(s.getSessionDir() + "/session.lock")).toBe(true)
    }))

    test("the pre-#734 flat layout is offered as one old instance, and cleared", () => withSession((s, root) => {
        // What an older Magerie left at the root: lock + session.json + a backup.
        const backup = magerie.fs.join(root, "backups", "old-doc-1.json")
        magerie.fs.mkdir(magerie.fs.join(root, "backups"), true)
        magerie.fs.writeFile(backup, `{"x":1}`)
        magerie.fs.writeFile(root + "/session.lock", `{"pid":"magerie"}`)
        magerie.fs.writeFile(root + "/session.json", JSON.stringify({
            version: "1.0.0", startedAt: "2026-09-01T00:00:00.000Z", lastUpdatedAt: "2026-09-01T00:00:00.000Z",
            documents: [{ id: "old-doc", filePath: null, backupPath: backup, lastBackupAt: null, name: "Old", isDirty: true, viewport: null }],
        }))
        const crash = s.checkForCrash()
        expect(`crashed=${crash.crashed} offered=[${crash.recoverableDocuments.map(d => d.id).join(",")}]`)
            .toBe("crashed=true offered=[old-doc]")
        s.clearCrashState()
        expect([root + "/session.lock", root + "/session.json", backup].map(p => magerie.fs.exists(p)))
            .toEqual([false, false, false])
    }))
})

// A headless Magerie (an agent's, `magerie start`) shares the person's
// session root, so before #1254 its crash check claimed a person's crashed
// window: its agent could then restore that work onto a board the person
// never sees, or dismiss (delete) it. Its session now says it is headless,
// and its check offers only headless sessions; a window's offers all.
describe("magerie.session: a headless Magerie leaves a person's crash alone (#1254)", () => {
    function crashed(root: string, name: string, headless: boolean): string {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const s = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root, headless })!
        s.initialize()
        s.start()
        const doc = makeDoc({ name, isDirty: true })
        s.registerDocument(doc)
        s.setBackupCallback(() => `{"x":1}`)
        expect(s.requestBackup(doc.id)).toBe(true)
        const dir = s.getSessionDir()
        s.release()   // no stop(): a crash
        return dir
    }

    function launch(root: string, headless: boolean): SessionHandle {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const n = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root, headless })!
        n.initialize()
        return n
    }

    const offered = (n: SessionHandle) => {
        const crash = n.checkForCrash()
        return `crashed=${crash.crashed} offered=[${crash.recoverableDocuments.map(d => d.name).join(",")}]`
    }

    function withRoot(fn: (root: string) => void): void {
        const root = privateRoot()
        try { fn(root) } finally { magerie.fs.deleteRecursive(root) }
    }

    test("a headless session says so in session.json, a window's does not", () => withRoot(root => {
        const kinds = [true, false].map(headless => {
            const s = launch(root, headless)
            s.start()
            const read = magerie.fs.readFile(magerie.fs.join(s.getSessionDir(), "session.json"))
            s.stop()
            s.release()
            return read.ok ? (JSON.parse(read.value) as { kind?: string }).kind ?? "none" : "unread"
        })
        expect(kinds).toEqual(["headless", "none"])
    }))

    test("a headless launch is not offered a person's crashed window, which stays for the person's next window", () => withRoot(root => {
        const personDir = crashed(root, "Person's board", false)
        const agent = launch(root, true)
        try {
            expect(offered(agent)).toBe("crashed=false offered=[]")
            agent.clearCrashState()
        } finally { agent.release() }
        expect(magerie.fs.exists(personDir)).toBe(true)
        const person = launch(root, false)
        try { expect(offered(person)).toBe("crashed=true offered=[Person's board]") } finally { person.release() }
    }))

    test("a headless launch is offered a crashed headless session (the twin)", () => withRoot(root => {
        crashed(root, "Agent's board", true)
        const agent = launch(root, true)
        try { expect(offered(agent)).toBe("crashed=true offered=[Agent's board]") } finally { agent.release() }
    }))

    test("with both crashed, the headless launch takes its own and the window still gets the person's", () => withRoot(root => {
        crashed(root, "Person's board", false)
        crashed(root, "Agent's board", true)
        const agent = launch(root, true)
        const person = launch(root, false)
        try {
            expect(offered(agent)).toBe("crashed=true offered=[Agent's board]")
            expect(offered(person)).toBe("crashed=true offered=[Person's board]")
        } finally {
            agent.release()
            person.release()
        }
    }))
})

describe("magerie.session — events", () => {
    test("onChange receives sessionStarted/sessionEnded", () => withSession(s => {
        const events: string[] = []
        s.onChange(ev => events.push(ev.kind))
        s.start()
        s.stop()
        expect(events.includes("sessionStarted")).toBe(true)
        expect(events.includes("sessionEnded")).toBe(true)
    }))

    test("onChange receives documentTracked / documentStateChanged / documentUntracked", () => withSession(s => {
        s.start()
        const ids: { kind: string; docId: string }[] = []
        s.onChange(ev => ids.push({ kind: ev.kind, docId: ev.docId }))
        const doc = makeDoc({ id: "track-me" })
        s.registerDocument(doc)
        s.updateDocumentState(doc.id, { isDirty: true })
        s.unregisterDocument(doc.id)
        const kinds = ids.map(e => e.kind)
        expect(kinds.includes("documentTracked")).toBe(true)
        expect(kinds.includes("documentStateChanged")).toBe(true)
        expect(kinds.includes("documentUntracked")).toBe(true)
        for (const e of ids) {
            if (e.kind === "documentTracked" || e.kind === "documentStateChanged" || e.kind === "documentUntracked") {
                expect(e.docId).toBe("track-me")
            }
        }
    }))

    test("onChange backupComplete carries backupPath + trigger", () => withSession(s => {
        s.start()
        const doc = makeDoc({ isDirty: true })
        s.registerDocument(doc)
        const events: { kind: string; backupPath?: string; trigger?: string }[] = []
        s.onChange(ev => events.push({
            kind: ev.kind,
            backupPath: ev.backupPath,
            trigger: ev.backupTrigger,
        }))
        s.setBackupCallback(() => `{"x":1}`)
        s.requestBackup(doc.id)
        const complete = events.find(e => e.kind === "backupComplete")
        expect(complete).not.toBeUndefined()
        expect((complete?.backupPath ?? "").length).toBeGreaterThan(0)
        expect(complete?.trigger).toBe("forcedBackup")
    }))

    test("onChange backupFailed when no callback registered", () => withSession(s => {
        s.start()
        const doc = makeDoc({ isDirty: true })
        s.registerDocument(doc)
        const failures: string[] = []
        s.onChange(ev => { if (ev.kind === "backupFailed" && ev.failureReason) failures.push(ev.failureReason) })
        s.requestBackup(doc.id)
        expect(failures).toContain("callbackReturnedNull")
    }))
})

describe("magerie.session — autosave tick (S2)", () => {
    test("tick backs up every dirty doc + skips clean ones", () => withSession(s => {
        s.start()
        const dirty1 = makeDoc({ id: "d1", isDirty: true })
        const dirty2 = makeDoc({ id: "d2", isDirty: true })
        const clean  = makeDoc({ id: "d3", isDirty: false })
        s.registerDocument(dirty1)
        s.registerDocument(dirty2)
        s.registerDocument(clean)

        const calls: string[] = []
        s.setBackupCallback((id) => {
            calls.push(id)
            return `{"docId":"${id}"}`
        })
        s._triggerAutoSaveTickForTests()
        expect(calls.sort()).toEqual(["d1", "d2"])
        expect((s.getDocument("d1")?.backupPath ?? "").length).toBeGreaterThan(0)
        expect((s.getDocument("d2")?.backupPath ?? "").length).toBeGreaterThan(0)
        expect(s.getDocument("d3")?.backupPath).toBe("")
    }))

    test("tick events carry trigger=autoSave", () => withSession(s => {
        s.start()
        s.registerDocument(makeDoc({ id: "tick-doc", isDirty: true }))
        const triggers: string[] = []
        s.onChange(ev => {
            if (ev.kind === "backupComplete" && ev.backupTrigger) triggers.push(ev.backupTrigger)
        })
        s.setBackupCallback(() => `{"x":1}`)
        s._triggerAutoSaveTickForTests()
        expect(triggers).toEqual(["autoSave"])
    }))

    test("tick is a no-op when no callback registered", () => withSession(s => {
        s.start()
        s.registerDocument(makeDoc({ id: "noop", isDirty: true }))
        const events: string[] = []
        s.onChange(ev => events.push(ev.kind))
        s._triggerAutoSaveTickForTests()
        // No backupStarted/backupComplete/backupFailed fired — the tick
        // returns early when no callback is registered.
        expect(events.includes("backupStarted")).toBe(false)
        expect(events.includes("backupComplete")).toBe(false)
        expect(events.includes("backupFailed")).toBe(false)
    }))
})

describe("magerie.session — backup retention (S3)", () => {
    test("repeated backups stay within maxBackupsPerDocument", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        const s = magerie.session.create({ autoSaveIntervalMs: 0, maxBackupsPerDocument: 3, rootDir: root })!
        try {
            s.initialize()
            s.start()
            const doc = makeDoc({ id: "retention-doc", isDirty: true })
            s.registerDocument(doc)
            s.setBackupCallback(() => `{"x":1}`)

            // 5 backups; only 3 should remain after each tick beyond the cap.
            // requestBackup names files with `<docId>-<timestampMs>.json`. Two calls
            // within the same millisecond would overwrite the same path; force a
            // millisecond tick between calls via a sync sleep loop.
            const nowMs = () => Date.now()
            for (let i = 0; i < 5; i++) {
                expect(s.requestBackup(doc.id)).toBe(true)
                const t0 = nowMs()
                while (nowMs() === t0) { /* spin until next ms */ }
            }

            const listed = magerie.fs.readDir(s.getBackupsDir())
            if (!listed.ok) throw new Error("readDir failed")
            const mine = listed.value
                .filter(f => f.name.startsWith("retention-doc-") && f.name.endsWith(".json"))
            expect(mine.length).toBe(3)
        } finally {
            if (s.isRunning()) s.stop()
            s.release()
            magerie.fs.deleteRecursive(root)
        }
    })

    test("a clean stop leaves no backups, dirty ones included; a crash keeps them (#734)", () => withSession(s => {
        s.start()
        s.setBackupCallback(() => `{"x":1}`)
        const dirtyUnsaved = makeDoc({ id: "dirty-unsaved", filePath: "", isDirty: true })
        const cleanSaved   = makeDoc({ id: "clean-saved", filePath: "/tmp/saved.mage", isDirty: false })
        const dirtySaved   = makeDoc({ id: "dirty-saved", filePath: "/tmp/saved2.mage", isDirty: true })
        s.registerDocument(dirtyUnsaved)
        s.registerDocument(cleanSaved)
        s.registerDocument(dirtySaved)
        s.requestBackup(dirtyUnsaved.id)
        s.requestBackup(cleanSaved.id)
        s.requestBackup(dirtySaved.id)

        const cleanBackupBefore = s.getDocument("clean-saved")?.backupPath ?? ""
        const dirtyBackupBefore = s.getDocument("dirty-unsaved")?.backupPath ?? ""
        expect(cleanBackupBefore.length).toBeGreaterThan(0)
        expect(dirtyBackupBefore.length).toBeGreaterThan(0)

        s.stop()

        // A clean exit leaves nothing to recover: no crash check would ever
        // offer these (no dead instance), so they go with the dir. A crash
        // keeps them (the crash-detection tests above).
        expect(magerie.fs.exists(cleanBackupBefore)).toBe(false)
        expect(magerie.fs.exists(dirtyBackupBefore)).toBe(false)
    }))
})

describe("magerie.session: the default root under --test", () => {
    test("is this test process's own temp folder, never the shared dev root", () => {
        // A production App mounted in the harness (#922 H9) starts its session
        // with no rootDir. Under the shared dev root it offered a dev launch's
        // dead instance as its own crash, and a suite killed mid-test left
        // one there for a dev launch to offer.
        const s = magerie.session.create({ autoSaveIntervalMs: 0 })!
        try {
            expect(s.initialize()).toBe(true)
            const dir = s.getSessionDir()
            expect(dir.length).toBeGreaterThan(0)
            expect(dir.startsWith(magerie.fs.tempDir)).toBe(true)
        } finally {
            s.release()
        }
    })
})

describe("magerie.session — registry", () => {
    test("create assigns unique ids", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const a = magerie.session.create()!
        const b = magerie.session.create()!
        try {
            expect(a.id).not.toBe(b.id)
            const list = magerie.session.list()
            expect(list).toContain(a.id)
            expect(list).toContain(b.id)
        } finally {
            a.release()
            b.release()
        }
    })

    test("get resolves a live id, returns null for unknown", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const a = magerie.session.create()!
        try {
            const same = magerie.session.get(a.id)
            expect(same).not.toBeNull()
            expect(same?.id).toBe(a.id)
            expect(magerie.session.get("nope")).toBeNull()
        } finally {
            a.release()
        }
    })
})

// Two instances (#734)
// Every Magerie of a user used ONE session dir, so a second instance (a dev
// build next to the real one, a second Windows launch) read the first's live
// session as a crash, overwrote its session.json and lock, and wiped its
// backups. Each instance now owns a dir under the session root and holds an
// OS lock on it for its life; a crash check offers only the dirs whose lock
// it can take. Two managers in one process stand in for two instances: the
// lock is per open file, not per process. Each test uses a private root.
const PAYLOAD = `{"document":{"meta":{"name":"X"}},"viewport":{},"backedUpAt":"2026-09-28T00:00:00.000Z"}`

/** A started instance on `root` with one dirty, backed-up document. */
function liveInstance(root: string, docId: string, name = docId): { s: SessionHandle; backupPath: string } {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const s = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
    s.initialize()
    s.start()
    s.registerDocument(makeDoc({ id: docId, name, isDirty: true }))
    s.setBackupCallback(() => PAYLOAD)
    expect(s.requestBackup(docId)).toBe(true)
    const backupPath = s.getDocument(docId)?.backupPath ?? ""
    expect(magerie.fs.exists(backupPath)).toBe(true)
    return { s, backupPath }
}

const offered = (c: { crashed: boolean; recoverableDocuments: { id: string }[] }) =>
    `crashed=${c.crashed} offered=[${c.recoverableDocuments.map(d => d.id).sort().join(",")}]`

describe("magerie.session — two instances (#734)", () => {
    test("two live instances: neither's crash check offers the other, neither's cleanup touches the other", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        const a = liveInstance(root, "a-doc")
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        try {
            b.initialize()
            expect(b.getSessionDir() === a.s.getSessionDir() ? "same dir" : "own dir").toBe("own dir")
            // B's launch-time crash check must not read A's LIVE session as a crash.
            expect(offered(b.checkForCrash())).toBe("crashed=false offered=[]")
            // B's full life: discard, start, back up, stop. None of it touches A.
            b.clearCrashState()
            b.start()
            b.registerDocument(makeDoc({ id: "b-doc", isDirty: true }))
            b.setBackupCallback(() => PAYLOAD)
            expect(b.requestBackup("b-doc")).toBe(true)
            b.stop()
            const aDir = a.s.getSessionDir()
            expect([
                `a running: ${a.s.isRunning()}`,
                `a backup: ${magerie.fs.exists(a.backupPath)}`,
                `a session.json: ${magerie.fs.exists(aDir + "/session.json")}`,
                `a lock: ${magerie.fs.exists(aDir + "/session.lock")}`,
            ]).toEqual(["a running: true", "a backup: true", "a session.json: true", "a lock: true"])
        } finally {
            b.release()
            a.s.stop()
            a.s.release()
            magerie.fs.deleteRecursive(root)
        }
    })

    test("a crashed instance's session is offered; a live one's is not", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        const live = liveInstance(root, "live-doc")
        const dead = liveInstance(root, "dead-doc", "RecoverMe")
        const deadDir = dead.s.getSessionDir()
        // Destroyed while running, without stop(): what a crash leaves behind.
        dead.s.release()
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        try {
            b.initialize()
            const crash = b.checkForCrash()
            expect(offered(crash)).toBe("crashed=true offered=[dead-doc]")
            expect(crash.recoverableDocuments[0]?.name).toBe("RecoverMe")
            expect(b.readBackup(crash.recoverableDocuments[0]?.backupPath ?? "")).toBe(PAYLOAD)
            // Declining removes the crashed instance's dir, and only that.
            b.clearCrashState()
            expect(`dead dir: ${magerie.fs.exists(deadDir)}, live backup: ${magerie.fs.exists(live.backupPath)}`)
                .toBe("dead dir: false, live backup: true")
        } finally {
            b.release()
            live.s.stop()
            live.s.release()
            magerie.fs.deleteRecursive(root)
        }
    })

    test("a crashed session is offered to one instance at a time", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        const dead = liveInstance(root, "dead-doc")
        dead.s.release()
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        const c = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        const d = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        try {
            b.initialize()
            c.initialize()
            d.initialize()
            // B is showing the recovery prompt: C, launched meanwhile, is not offered the same session.
            expect(offered(b.checkForCrash())).toBe("crashed=true offered=[dead-doc]")
            expect(offered(c.checkForCrash())).toBe("crashed=false offered=[]")
            // B goes away without deciding: the session is offered again.
            b.release()
            expect(offered(d.checkForCrash())).toBe("crashed=true offered=[dead-doc]")
        } finally {
            c.release()
            d.release()
            magerie.fs.deleteRecursive(root)
        }
    })

    // #955: a crash with two windows open leaves two instances. A window
    // restores one, so it must claim (and clear) only that one, and leave the
    // other for the window it opens.
    test("two crashed instances: each window is offered one, and clearing one keeps the other (#955)", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        liveInstance(root, "x-doc").s.release()
        liveInstance(root, "y-doc").s.release()
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })
        const c = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })
        try {
            b.initialize()
            c.initialize()
            const first = b.checkForCrash()
            // The window B opens for the rest, while B's prompt is up.
            const second = c.checkForCrash()
            b.clearCrashState()
            const kept = second.recoverableDocuments[0]?.backupPath ?? ""
            expect([
                `first: ${first.recoverableDocuments.length} offered, ${first.othersToRecover} left`,
                `second: ${second.recoverableDocuments.length} offered, ${second.othersToRecover} left`,
                `between them: ${[...first.recoverableDocuments, ...second.recoverableDocuments].map(d => d.id).sort().join(",")}`,
                `the second's backup after the first is cleared: ${kept !== "" && magerie.fs.exists(kept)}`,
            ]).toEqual([
                "first: 1 offered, 1 left",
                "second: 1 offered, 0 left",
                "between them: x-doc,y-doc",
                "the second's backup after the first is cleared: true",
            ])
        } finally {
            b.release()
            c.release()
            magerie.fs.deleteRecursive(root)
        }
    })
})

// #865: removing a session let go of its lock BEFORE it deleted session.json.
// Another instance's crash scan treats a dir whose lock it can take as dead,
// so a scan landing in between read a clean exit (or a session just
// recovered or declined) as a crash, and offered its backups for Restore:
// documents the person had chosen not to keep. The hook runs that scan at
// the exact moment the lock goes.
describe("magerie.session — a session is gone before its lock is (#865)", () => {
    test("a crash scan when Stop lets go of the lock finds nothing to offer", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        // Dirty and backed up: Stop's pre-shutdown flush backs it up again.
        const a = liveInstance(root, "quit-doc")
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        let seen = ""
        try {
            b.initialize()
            a.s._onLockReleasedForTests(() => { seen = offered(b.checkForCrash()) })
            expect(a.s.stop()).toBe(true)
            // Liveness: the scan ran inside Stop, when the lock went.
            expect(seen.length > 0).toBe(true)
            expect(seen).toBe("crashed=false offered=[]")
            expect(offered(b.checkForCrash())).toBe("crashed=false offered=[]")
        } finally {
            a.s._onLockReleasedForTests(null)
            b.release()
            a.s.release()
            magerie.fs.deleteRecursive(root)
        }
    })

    test("a crash scan when ClearCrashState lets go of a claimed lock finds nothing to offer", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = privateRoot()
        const dead = liveInstance(root, "declined-doc")
        dead.s.release()   // no stop(): a crash
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        const c = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
        let seen = ""
        try {
            b.initialize()
            c.initialize()
            expect(offered(b.checkForCrash())).toBe("crashed=true offered=[declined-doc]")
            // B declines (or has recovered): C, launching just then, must not be offered it.
            b._onLockReleasedForTests(() => { seen = offered(c.checkForCrash()) })
            b.clearCrashState()
            expect(seen.length > 0).toBe(true)
            expect(seen).toBe("crashed=false offered=[]")
            expect(offered(c.checkForCrash())).toBe("crashed=false offered=[]")
        } finally {
            b._onLockReleasedForTests(null)
            b.release()
            c.release()
            magerie.fs.deleteRecursive(root)
        }
    })
})

// #956: the session root sat under the OS temp dir, which the OS ages out
// (macOS: files unaccessed for about 3 days; Windows: the temp-files cleanup,
// 7 days, which Storage Sense and Disk Cleanup run), and a timelapse segment
// is written once and never touched again. The root is in the app's data
// folder now, and a session left at the old place is still offered.
describe("magerie.session: the session root is out of temp (#956)", () => {
    const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase()

    // A --test process's own default is its temp folder (the describe above),
    // so the production rule is pinned through the pure function: the app
    // data folder, and not the OS temp dir.
    test("the default root is in the app's data folder", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = magerie.session._defaultRootForTests(false)
        expect(norm(root)).toBe(norm(magerie.fs.join(magerie.fs._appDataDirForTests(false), "session")))
        // Liveness: the switch is read, so the two roots differ.
        expect(norm(magerie.session._defaultRootForTests(true))).toBe(norm(magerie.fs.join(magerie.fs.tempDir, "session")))
    })

    test("a session that crashed at the old place is offered, and cleared there", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const oldRoot = privateRoot()
        const newRoot = privateRoot()
        liveInstance(oldRoot, "old-doc").s.release()
        const b = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: newRoot, oldRootDir: oldRoot })
        try {
            b.initialize()
            expect(offered(b.checkForCrash())).toBe("crashed=true offered=[old-doc]")
            b.clearCrashState()
            const left = magerie.fs.readDir(magerie.fs.join(oldRoot, "instances"))
            expect(`old instances left: ${left.ok ? left.value.length : 0}`).toBe("old instances left: 0")
        } finally {
            b.release()
            magerie.fs.deleteRecursive(oldRoot)
            magerie.fs.deleteRecursive(newRoot)
        }
    })
})
