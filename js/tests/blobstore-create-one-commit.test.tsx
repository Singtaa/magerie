// A new store's schema is one commit. It ran as seven (auto_vacuum,
// user_version, three tables, two indexes), each in a journal of its own on
// the new file: 8-10 ms of every create on Windows, about 9 of the crash
// backup's 13 ms archive create (#922 lane8e). Every create pays it: drafts,
// Save As, backups.
//
// A document file build (the crash backup's archive) saves once: the
// create's own first save was a second commit, 2 ms on Windows (lane8g), of
// a file renamed into place only after the build's save. The build writes
// before it saves, as the backup does: a save with nothing new writes nothing.

import { describeIf, test, expect } from "./framework"
import { buildDocumentFile, createDocument } from "../src/document"

const hasStore = typeof magerie !== "undefined" && !!magerie.blobstore?.create && !!magerie.blobstore.countedIoForTests

describeIf(hasStore, "a new store", () => {
    test("writes its schema in one commit", () => {
        const name = `create-one-commit-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`
        const path = `${magerie.fs!.tempDir}/${name}`
        const blobstore = magerie.blobstore!
        blobstore.countThreadIoForTests(true, name)
        let commits = -1
        let statements = -1
        try {
            const store = blobstore.create(path)
            const io = blobstore.countedIoForTests()
            commits = io.commits
            statements = io.statements
            expect({ created: !!store }).toEqual({ created: true })
            store?.close()
        } finally {
            blobstore.countThreadIoForTests(false)
            magerie.fs!.delete(path)
        }
        // Liveness: the schema ran on the counted connection.
        expect({ ranStatements: statements > 0, commits }).toEqual({ ranStatements: true, commits: 1 })
    })

    test("a document file build saves once, as a plain create does", () => {
        const blobstore = magerie.blobstore!
        const tag = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
        const commitsOf = (name: string, run: () => void): number => {
            blobstore.countThreadIoForTests(true, name)
            try {
                run()
                return blobstore.countedIoForTests().commits
            } finally {
                blobstore.countThreadIoForTests(false)
            }
        }
        const createdName = `build-one-save-created-${tag}.mage`
        const builtName = `build-one-save-built-${tag}.mage`
        const createdPath = `${magerie.fs!.tempDir}/${createdName}`
        const builtPath = `${magerie.fs!.tempDir}/${builtName}`
        try {
            // A create: its schema and its save.
            const createCommits = commitsOf(createdName, () => {
                const created = createDocument(createdPath)
                if (!created.ok) throw new Error(created.error.message)
                created.value.close()
            })
            // A build that writes, then saves: the same two, not three.
            const buildCommits = commitsOf(`${builtName}.part`, () => {
                const built = buildDocumentFile(builtPath, undefined, handle => {
                    handle.updateMeta({ name: "built" })
                    return handle.save()
                })
                if (!built.ok) throw new Error(built.error.message)
            })
            // Liveness: the build landed with its write.
            const store = blobstore.openReadOnly(builtPath)
            const saved = store !== null && (store.readManifest() ?? "").includes("\"built\"")
            store?.close()
            expect({ saved, createCommits: createCommits >= 2, buildCommits }).toEqual({ saved: true, createCommits: true, buildCommits: createCommits })
        } finally {
            magerie.fs!.delete(createdPath)
            magerie.fs!.delete(builtPath)
        }
    })
})
