// The crash-recovery session builds the document when a backup runs, not per
// edit (#922). Windows, a 4096 board: every session event rendered 140 App
// components, 9-39 ms (trackedDocuments, state nobody read). A backup wrote
// the document parked at the last 10 s pause, and a recovery without the
// archive opened it (#948).
//
// The real useSession + useSessionTracking against a native session: no ticks
// (autoSaveInterval 0), retryAutoSave stands in for a tick, the builder counts
// its calls.

import React, { useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, wallSleep, captureConsole } from "./framework"
import { View } from "magerie-react"
import { useSession, BACKUP_QUIET_MS, archiveFailures, openRecoveredSource, openRecoveredArchive } from "../src/document"
import type { BackupData, SessionDocument, UseSessionResult } from "../src/document"
import { useSessionTracking } from "../src/app"

interface TrackedProps {
    isDirty: boolean
    filePath: string | null
    name: string
}

type Bake = (docId: string, archivePath: string) => boolean | "deferred"

interface Rig {
    api: () => UseSessionResult
    tracked: () => SessionDocument
    builds: () => number
    renders: () => number
    /** The graph changes; no prop does. */
    edit: () => void
    set: (p: Partial<TrackedProps>) => void
    /** One tick; what it wrote. */
    backUp: () => Promise<BackupData>
}

async function until(ready: () => boolean, what: string, ms = 3000): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) {
        flushAll()
        if (ready()) return
        await wallSleep(5)
    }
    throw new Error(`timed out waiting for ${what}`)
}

async function withRig(fn: (rig: Rig) => Promise<void>, bake: Bake = () => false): Promise<void> {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const rootDir = magerie.fs.join(magerie.fs.tempDir, `magerie-session-tracking-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
    let edits = 0
    let builds = 0
    let renders = 0
    const lastInteractionAt = Date.now() - 2 * BACKUP_QUIET_MS
    const hook: { api: UseSessionResult | null; set: ((p: Partial<TrackedProps>) => void) | null } = { api: null, set: null }
    function Harness() {
        renders++
        const [props, setProps] = useState<TrackedProps>({ isDirty: true, filePath: null, name: "Tracked" })
        const session = useSession({ autoSaveInterval: 0, rootDir, bakeBackupArchive: bake, getLastInteractionAt: () => lastInteractionAt })
        hook.api = session
        hook.set = (p) => setProps(prev => ({ ...prev, ...p }))
        const nameRef = useRef(props.name)
        nameRef.current = props.name
        useSessionTracking({
            session,
            buildDocument: () => {
                builds++
                const now = new Date().toISOString()
                return {
                    schemaVersion: "1.0.0",
                    meta: { name: nameRef.current, author: `edit-${edits}`, createdAt: now, modifiedAt: now },
                    graph: { nodes: [], connections: [] },
                    assets: [],
                }
            },
            documentName: props.name,
            filePath: props.filePath,
            isDirty: props.isDirty,
        })
        return <View testID="session-tracking-harness" />
    }
    const api = () => hook.api!
    const tracked = () => api().getTrackedDocuments()[0]
    try {
        mountTestHarness(<Harness />)
        await until(() => !!hook.api?.isReady && api().getTrackedDocuments().length === 1, "the session hook and its document")
        await fn({
            api,
            tracked,
            builds: () => builds,
            renders: () => renders,
            edit: () => { edits++ },
            set: (p) => { hook.set!(p); flushAll() },
            backUp: async () => {
                expect(api().retryAutoSave(tracked().id)).toBe(true)
                await until(() => tracked().backupPath !== null, "the backup to be written")
                const data = await api().recoverDocument(tracked())
                if (!data) throw new Error("the backup did not read back")
                return data
            },
        })
    } finally {
        mountTestHarness(<View />)
        magerie.fs.deleteRecursive(rootDir)
    }
}

describe("session tracking builds the document when a backup runs (#922)", () => {
    test("tracking, edits and state changes build nothing", async () => {
        await withRig(async (rig) => {
            rig.edit()
            rig.set({ isDirty: false, filePath: "/tmp/tracked.mage" })
            rig.edit()
            rig.set({ isDirty: true })
            rig.set({ name: "Renamed" })
            // With liveness: each change reached native.
            const t = rig.tracked()
            expect({ builds: rig.builds(), native: `${t.name} dirty=${t.isDirty} path=${t.filePath}` })
                .toEqual({ builds: 0, native: "Renamed dirty=true path=/tmp/tracked.mage" })
        })
    })

    test("a backup builds once, with the document as it is when it runs", async () => {
        await withRig(async (rig) => {
            rig.set({ isDirty: false })
            rig.set({ isDirty: true })
            rig.edit()
            rig.edit()
            const before = rig.builds()
            const data = await rig.backUp()
            expect(data.document.meta.author).toBe("edit-2")
            expect(rig.builds() - before).toBe(1)
        })
    })

    test("a backup's session events render nothing", async () => {
        await withRig(async (rig) => {
            const renders = rig.renders()
            await rig.backUp()
            await wallSleep(100)
            flushAll()
            // Liveness: backupComplete reached JS (it marks the backup current,
            // so the next tick writes nothing).
            expect(rig.api().retryAutoSave(rig.tracked().id)).toBe(false)
            expect(rig.renders()).toBe(renders)
        })
    })
})

describe("a crash-backup archive failure is logged, counted, and recovered from the JSON (#948)", () => {
    test("a bake that fails: its reason logged and counted, recovery opens the latest edit", async () => {
        await withRig(async (rig) => {
            rig.edit()
            const before = archiveFailures().count
            const log = captureConsole()
            let data: BackupData
            let recovered: ReturnType<typeof openRecoveredSource>
            try {
                data = await rig.backUp()
                recovered = openRecoveredSource(rig.tracked().id, data, path => openRecoveredArchive(path))
            } finally {
                log.restore()
            }
            expect({ archivePath: data.archivePath, archiveError: data.archiveError }).toEqual({ archivePath: undefined, archiveError: "disk full (forced)" })
            const id = rig.tracked().id
            const fallbacks = log.warnings.filter(w => w.startsWith("[archive-fallback]"))
            expect(fallbacks.map(w => w.split(" ").slice(0, 3).join(" "))).toEqual([`[archive-fallback] bake ${id}`, `[archive-fallback] recover ${id}`])
            expect(fallbacks.every(w => w.includes("disk full (forced)"))).toBe(true)
            expect(archiveFailures().count - before).toBe(2)
            expect({ author: recovered.document.meta.author, handle: recovered.handle }).toEqual({ author: "edit-1", handle: null })
        }, () => { throw new Error("disk full (forced)") })
    })

    test("an archive that won't open: its reason logged and counted, recovery opens the latest edit", async () => {
        await withRig(async (rig) => {
            rig.edit()
            const data = await rig.backUp()
            // Liveness: the backup names an archive, and it is there.
            expect(!!data.archivePath && magerie.fs.exists(data.archivePath)).toBe(true)
            const before = archiveFailures().count
            const log = captureConsole()
            let recovered: ReturnType<typeof openRecoveredSource>
            try {
                recovered = openRecoveredSource(rig.tracked().id, data, path => openRecoveredArchive(path, undefined, rig.api().getDraftsDir()))
            } finally {
                log.restore()
            }
            expect(log.warnings.filter(w => w.startsWith(`[archive-fallback] recover ${rig.tracked().id}`) && w.includes("archive failed to open")).length).toBe(1)
            expect(archiveFailures().count - before).toBe(1)
            expect({ author: recovered.document.meta.author, handle: recovered.handle }).toEqual({ author: "edit-1", handle: null })
        }, (_docId, archivePath) => {
            magerie.fs.writeFile(archivePath, "not an archive")
            return true
        })
    })
})
