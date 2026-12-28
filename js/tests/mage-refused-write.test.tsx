// A write the store refuses leaves the document saveable (measured
// 2026-10-19).
//
// Another connection holding the file's write lock (a second Magerie, any
// process with the .mage open for writing) makes the store refuse a write
// with SQLITE_BUSY: an embed outside a save, or the save's BEGIN. That is a
// clean refusal: the file is unchanged and the document stays dirty. But
// the refused statement was left pending, so once the other let go, every
// later save failed at COMMIT ("cannot commit transaction - SQL statements
// in progress") until an embed happened to reuse that statement: the person
// could not save at all. Every write statement is reset as soon as it ran.

import { describe, test, expect, afterEach } from "./framework"
import { createDocument, openDocumentForEdit, embedBufferToHandle } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import type { BlobStoreHandle } from "../src/magerie"

function picture(seed: number): ArrayBuffer {
    const b = new Uint8Array(16 << 10)
    for (let i = 0; i < b.length; i++) b[i] = ((i + seed) * 2654435761) >>> 24
    return b.buffer
}

function graphOf(label: string, ref: string, x: number): never {
    const params = getNodeRegistry().get("image")!.getDefaultParams() as unknown as Record<string, unknown>
    return {
        nodes: [{ id: "n1", type: "image", x, y: 0, width: 240, height: 180, label, params: { ...params, assetRef: ref } }],
        connections: [], annotations: [],
    } as never
}

describe("a write the store refuses leaves the document saveable", () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    const path = `${magerie.fs?.tempDir}/refused-write-${stamp}.mage`
    const handles: DocumentHandle[] = []
    const others: BlobStoreHandle[] = []

    afterEach(() => {
        for (const o of others.splice(0)) {
            if (o.inTransaction()) o.rollback()
            o.close()
        }
        for (const h of handles.splice(0)) h.close()
        magerie.fs!.delete(path)
    })

    function saved(): { handle: DocumentHandle; ref: string } {
        const made = createDocument(path, "Refused")
        expect(made.ok).toBe(true)
        if (!made.ok) throw new Error("create failed")
        const handle = made.value
        handles.push(handle)
        const ref = embedBufferToHandle(handle, picture(1), "png")!
        handle.updateGraph(graphOf("before", ref, 0))
        expect(handle.save().ok).toBe(true)
        return { handle, ref }
    }

    /** Another connection to the file, holding its write lock. */
    function anotherWriter(): BlobStoreHandle {
        const other = magerie.blobstore!.open(path)!
        others.push(other)
        expect(other.begin()).toBe(true)
        return other
    }

    test("an embed refused under another writer's lock, then a save once it lets go", () => {
        const { handle, ref } = saved()
        const other = anotherWriter()
        // Liveness: the store refuses it.
        expect(embedBufferToHandle(handle, picture(2), "png")).toBe(null)
        handle.updateGraph(graphOf("after", ref, 50))
        // Still held: refused cleanly, still dirty.
        const locked = handle.save()
        expect(locked.ok ? "ok" : locked.error.message).toContain("The document is locked.")
        expect(handle.isDirty).toBe(true)
        other.rollback()
        other.close()
        others.splice(0)

        const r = handle.save()
        expect(r.ok ? "ok" : r.error.message).toBe("ok")
        expect(handle.isDirty).toBe(false)
        handle.close()
        handles.splice(0)
        const reopened = openDocumentForEdit(path, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        handles.push(reopened.value)
        expect(reopened.value.document.graph.nodes[0].label).toBe("after")
    })

    test("a delete refused under another writer's lock, then a save once it lets go", () => {
        const { handle, ref } = saved()
        const extra = embedBufferToHandle(handle, picture(3), "png")!
        expect(handle.save().ok).toBe(true)
        const other = anotherWriter()
        // Liveness: the store refuses it (the orphan stays).
        expect(handle.gcOrphanAssets()).toEqual([])
        expect(handle.hasAsset(extra)).toBe(true)
        handle.updateGraph(graphOf("after", ref, 50))
        other.rollback()
        other.close()
        others.splice(0)

        const r = handle.save()
        expect(r.ok ? "ok" : r.error.message).toBe("ok")
    })
})
