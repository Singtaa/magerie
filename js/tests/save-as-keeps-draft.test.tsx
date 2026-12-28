// Save As keeps the draft until the new file holds the board (#821 item 2).
//
// An untitled board lives in a draft .mage, and its dropped images live only
// there. saveToPath used to close the draft and delete it BEFORE it opened or
// created the file at the new path, holding every asset's bytes in JS in the
// meantime. A Save As that then failed (a folder that cannot hold the file, a
// full disk, a save that rolled back) left no draft, no live handle, and the
// images gone with the closure.
//
// Driven through the real hook against an untitled board whose draft holds
// three dropped images:
//  - a target that cannot be created: the save fails, the draft and the
//    live handle are untouched, every image reads back;
//  - a save that throws inside its transaction: the same, and the file the
//    save created at the target is gone again;
//  - liveness: a good target gets every image, byte for byte, the draft is
//    deleted only then, and no image's bytes were read into JS. It logs the
//    peak footprint inside the save (the old path held every image there).

import React, { useRef } from "react"
import { describeIf, test, expect, afterEach, mountTestHarness, flushAll } from "./framework"
import { hasArchive, createDraftDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { useDocumentSave } from "../src/app"
import type { UseDocumentSaveResult } from "../src/app"
import type { Graph } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { hasNativeFS } from "../src/fs"

const IMAGES = ["drop-a.png", "drop-b.png", "drop-c.png"]
// No larger: a staged MB is written several times, and a full run's writes hold a budget (#1158).
const IMAGE_BYTES = 2 * 1024 * 1024

function imageBytes(seed: number): Uint8Array {
    const bytes = new Uint8Array(IMAGE_BYTES)
    for (let i = 0; i < bytes.length; i += 4096) bytes[i] = (i / 4096 + seed) & 0xff
    bytes[bytes.length - 1] = seed
    return bytes
}

function sameBytes(a: ArrayBuffer | null, b: Uint8Array): boolean {
    if (!a || a.byteLength !== b.length) return false
    const v = new Uint8Array(a)
    for (let i = 0; i < v.length; i += 4096) if (v[i] !== b[i]) return false
    return v[v.length - 1] === b[b.length - 1]
}

function boardGraph(): Graph {
    return {
        nodes: IMAGES.map((id, i) => ({
            id: `img-${i}`, type: "image", x: i * 250, y: 0, width: 200, height: 200, label: id,
            params: { assetRef: `assets/${id}` }, inputs: [], outputs: [],
        })),
        connections: [],
    } as unknown as Graph
}

interface World {
    draft: DocumentHandle
    draftPath: string
    handleRef: { current: DocumentHandle | null }
    save: { current: UseDocumentSaveResult | null }
    throwInSave: { current: boolean }
    /** The largest process footprint seen inside the save (0: unsupported). */
    peak: () => number
    /** Calls to the draft's readAsset: image bytes read into JS. */
    reads: () => number
    target: { good: string; bad: string }
}

describeIf(hasArchive() && hasNativeFS(), "Save As keeps the draft until the new file holds the board (#821)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function world(tag: string): World {
        const fs = magerie.fs
        const dir = fs.join(fs.tempDir, `magerie-save-as-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        fs.mkdir(dir, true)
        const created = createDraftDocument("Untitled", dir)
        if (!created.ok) throw new Error(created.error.message)
        const draft = created.value
        handles.push(draft)
        IMAGES.forEach((id, i) => {
            expect(draft.writeAsset(id, "importedImage", imageBytes(i).buffer as ArrayBuffer)).toBe(true)
        })
        expect(draft.save().ok).toBe(true)
        let reads = 0
        const readAsset = draft.readAsset.bind(draft)
        draft.readAsset = (id: string) => { reads++; return readAsset(id) }

        const blocker = fs.join(dir, "blocker")
        fs.writeFile(blocker, "not a folder")
        const handleRef: { current: DocumentHandle | null } = { current: draft }
        const save: { current: UseDocumentSaveResult | null } = { current: null }
        const throwInSave = { current: false }
        let peak = 0
        function Harness() {
            const graphRef = useRef<Graph>(boardGraph())
            save.current = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef: handleRef, setDocHandle: (h) => { handleRef.current = h; if (h) handles.push(h) },
                documentNameRef: useRef("Untitled"), filePathRef: useRef<string | null>(null),
                setFilePath: () => {}, setIsDirty: () => {}, addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null),
                // The bake asks this for every image node, inside the save
                // and after Save As has carried the images over.
                getNodeInstanceState: () => {
                    if (throwInSave.current) throw new Error("bake failed")
                    peak = Math.max(peak, magerie.getMemoryFootprint?.() ?? 0)
                    return undefined
                },
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
            })
            return null
        }
        mountTestHarness(<Harness />)
        flushAll()
        return {
            draft, draftPath: draft.filePath, handleRef, save, throwInSave, peak: () => peak, reads: () => reads,
            target: { good: fs.join(dir, "board.mage"), bad: fs.join(blocker, "board.mage") },
        }
    }

    function expectDraftIntact(w: World): void {
        expect(magerie.fs.exists(w.draftPath)).toBe(true)
        expect(w.handleRef.current).toBe(w.draft)
        IMAGES.forEach((id, i) => expect(sameBytes(w.draft.readAsset(id), imageBytes(i))).toBe(true))
        // On disk too, not only in the open handle.
        const reopened = openDocumentForEdit(w.draftPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        IMAGES.forEach((id, i) => expect(sameBytes(reopened.value.readAsset(id), imageBytes(i))).toBe(true))
        reopened.value.close()
    }

    test("a target that cannot be created: the save fails, the draft and its images stay", () => {
        const w = world("bad")
        const outcome = w.save.current!.saveToPath(w.target.bad, boardGraph(), { quiet: true })
        expect(outcome.ok).toBe(false)
        expect(magerie.fs.exists(w.target.bad)).toBe(false)
        expectDraftIntact(w)
    })

    test("a save that throws inside its transaction: the draft stays and the new file goes", () => {
        const w = world("throw")
        w.throwInSave.current = true
        const outcome = w.save.current!.saveToPath(w.target.good, boardGraph(), { quiet: true })
        expect(outcome.ok).toBe(false)
        expect(magerie.fs.exists(w.target.good)).toBe(false)
        expectDraftIntact(w)
    })

    test("a good target: every image lands, then the draft goes, and no image passed through JS", () => {
        const w = world("good")
        const before = magerie.getMemoryFootprint?.() ?? 0
        const outcome = w.save.current!.saveToPath(w.target.good, boardGraph(), { quiet: true })
        expect(outcome.ok).toBe(true)
        expect(w.handleRef.current?.filePath).toBe(w.target.good)
        expect(magerie.fs.exists(w.draftPath)).toBe(false)
        expect(w.reads()).toBe(0)
        const saved = openDocumentForEdit(w.target.good, getNodeRegistry())
        expect(saved.ok).toBe(true)
        if (!saved.ok) return
        IMAGES.forEach((id, i) => expect(sameBytes(saved.value.readAsset(id), imageBytes(i))).toBe(true))
        saved.value.close()
        // The peak-memory line (#821).
        if (before > 0 && w.peak() > 0) {
            console.log(`[save-as-memory] ${IMAGES.length} x ${IMAGE_BYTES / 1048576} MB images: peak footprint inside the save ${((w.peak() - before) / 1048576).toFixed(1)} MB over the start`)
        }
    })
})
