// A --test process keeps its own User Library and working copies under tempDir
// (#984), as H9 did for the session root: no test reads or writes a dev
// launch's ~/.magerie-dev/user-library or ~/.magerie-dev/working.

import { describeIf, test, expect, afterEach } from "./framework"
import { hasArchive, createDocument } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { loadUserLibraries, resolveUserLibraryDir, isUserLibraryPath } from "../src/user-library"

describeIf(hasArchive() && hasNativeFS(), "a test process's own user data folders (#984)", () => {
    const made: string[] = []
    afterEach(() => {
        for (const p of made.splice(0)) if (magerie.fs.exists(p)) magerie.fs.delete(p)
    })

    test("a missing own folder is made by the first load, so a copy to its path lands inside it (#1346)", () => {
        // A fresh profile had no User Library folder until Open User Library
        // File made one, so `cp x.mage ~/.magerie/user-library` made a FILE
        // of that name. The launch's load makes the folder now.
        const own = resolveUserLibraryDir()!
        const aside = `${own}-aside-1346-${Date.now()}`
        const hadOne = magerie.fs.exists(own)
        if (hadOne) {
            const moved = magerie.fs.rename(own, aside)
            if (!moved.ok) throw new Error(moved.error.message)
        }
        try {
            expect(magerie.fs.exists(own)).toBe(false)
            const first = loadUserLibraries()
            if (!first.ok) throw new Error(first.error)
            expect(first.registries.length).toBe(0)
            const made = magerie.fs.stat(own)
            expect(made.ok && made.value.isDirectory ? "a folder" : made.ok ? "a file" : "nothing").toBe("a folder")
            // A test's own override folder is left as the caller has it.
            const other = magerie.fs.join(magerie.fs.tempDir, `ul-override-1346-${Date.now()}`)
            const second = loadUserLibraries({ dir: other })
            expect(second.ok).toBe(true)
            expect(magerie.fs.exists(other)).toBe(false)
        } finally {
            if (magerie.fs.exists(own) && hadOne) magerie.fs.delete(own)
            if (hadOne) magerie.fs.rename(aside, own)
        }
    })

    test("a file in the dev launch's User Library does not load; one in the process's own does", () => {
        const devLib = magerie.fs.join(magerie.fs.appDataDir, "user-library")
        const first = loadUserLibraries()
        if (!first.ok) throw new Error(first.error)
        const fromDev = first.registries.map(r => r.sourcePath).filter(p => p.startsWith(devLib))
        for (const r of first.registries) r.close()
        expect(fromDev).toEqual([])

        const own = resolveUserLibraryDir()!
        expect(own).toBe(magerie.fs.join(magerie.fs.tempDir, "user-library"))
        magerie.fs.mkdir(own, true)
        const mine = magerie.fs.join(own, "own-984.mage")
        made.push(mine)
        const doc = createDocument(mine, "own-984")
        if (!doc.ok) throw new Error(doc.error.message)
        doc.value.save()
        doc.value.close()
        expect(isUserLibraryPath(mine)).toBe(true)
        const second = loadUserLibraries()
        if (!second.ok) throw new Error(second.error)
        const loaded = second.registries.map(r => r.sourcePath)
        for (const r of second.registries) r.close()
        expect(loaded).toContain(mine)
    })

    test("working copies go under tempDir", () => {
        expect(magerie.document!.workingCopy.root().startsWith(magerie.fs.tempDir)).toBe(true)
    })
})
