// deleteRecursive removes a link, never what it points at: a dead link is
// still a name to remove, and a link to a folder is not descended into (that
// would empty the folder it points at).

import { describe, test, expect, skip, missing } from "./framework"

const fs = () => magerie.fs

function fresh(name: string): string {
    const dir = fs().join(fs().tempDir, `${name}-${Date.now()}`)
    expect(fs().mkdir(dir, true).ok).toBe(true)
    return dir
}

describe("fs.deleteRecursive and links", () => {
    test("a folder holding a dead link, a link to a file and a link to a folder is removed; the targets are untouched", () => {
        const outside = fresh("links-targets")
        const dir = fresh("links-doomed")
        try {
            const file = fs().join(outside, "kept.txt")
            const folder = fs().join(outside, "kept-folder")
            const inner = fs().join(folder, "inner.txt")
            const gone = fs().join(outside, "gone.txt")
            fs().writeFile(file, "file")
            fs().mkdir(folder, true)
            fs().writeFile(inner, "inner")
            fs().writeFile(gone, "soon gone")
            fs().mkdir(fs().join(dir, "nested"), true)
            fs().writeFile(fs().join(dir, "nested", "plain.txt"), "plain")
            // Names sorted so the dead link comes first, where it stopped the old delete.
            if (!fs()._symlinkForTests(gone, fs().join(dir, "a-dead-link.txt"))) return skip(missing("symlinks"))
            expect(fs()._symlinkForTests(file, fs().join(dir, "b-file-link.txt"))).toBe(true)
            expect(fs()._symlinkForTests(folder, fs().join(dir, "c-folder-link"))).toBe(true)
            expect(fs().deleteRecursive(gone).ok).toBe(true)
            expect(fs().exists(gone)).toBe(false)

            const r = fs().deleteRecursive(dir)
            expect(r.ok ? "removed" : r.error.message).toBe("removed")
            expect(fs().exists(dir)).toBe(false)
            // Never followed: the folder link's target keeps its file, the file link's its bytes.
            const kept = fs().readFile(file), keptInner = fs().readFile(inner)
            expect(kept.ok ? kept.value : kept.error.message).toBe("file")
            expect(keptInner.ok ? keptInner.value : keptInner.error.message).toBe("inner")
        } finally {
            fs().deleteRecursive(dir)
            fs().deleteRecursive(outside)
        }
    })

    test("a dead link on its own, and a link to a folder on its own, are removed as links", () => {
        const outside = fresh("links-solo")
        try {
            const folder = fs().join(outside, "target")
            fs().mkdir(folder, true)
            fs().writeFile(fs().join(folder, "inner.txt"), "inner")
            const dead = fs().join(outside, "dead")
            if (!fs()._symlinkForTests(fs().join(outside, "never-made"), dead)) return skip(missing("symlinks"))
            const r1 = fs().deleteRecursive(dead)
            expect(r1.ok ? "removed" : r1.error.message).toBe("removed")
            const link = fs().join(outside, "to-folder")
            expect(fs()._symlinkForTests(folder, link)).toBe(true)
            const r2 = fs().deleteRecursive(link)
            expect(r2.ok ? "removed" : r2.error.message).toBe("removed")
            expect(fs().exists(link)).toBe(false)
            expect(fs().exists(fs().join(folder, "inner.txt"))).toBe(true)
            const left = fs().readDir(outside, { includeHidden: true })
            expect(left.ok ? left.value.map(e => e.name).sort().join() : "unreadable").toBe("target")
        } finally {
            fs().deleteRecursive(outside)
        }
    })
})
