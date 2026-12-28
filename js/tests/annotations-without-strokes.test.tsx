// A board whose annotations have no `strokes` list opens and saves (#810).
//
// `Annotations.strokes` is required in the type, but nothing on the open
// path enforced it: buildGraphFromMageDoc passed the file's annotations
// through as read, and graphToDocumentGraph (every save) read
// `annotations.strokes.length` unguarded. So an external or hand-made .mage
// whose annotations hold, say, a vector path and no strokes opened fine and
// threw on its first save. Annotations are now normalized once where a file
// enters (buildGraphFromMageDoc); the save, and every editor of annotations,
// can rely on `strokes`.

import { describe, test, expect } from "./framework"
import { buildGraphFromMageDoc } from "../src/app"
import { createDocument, openDocument } from "../src/document"
import type { DocumentGraph } from "../src/document"
import { graphToDocumentGraph } from "../src/node-graph"
import type { VectorPath } from "../src/graph-model"

const PATH: VectorPath = {
    id: "path-810",
    anchors: [
        { x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: 40, y: 30, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    ],
    closed: false,
    style: { fill: "none", stroke: "#ff0000", strokeWidth: 2 },
}

/** A .mage on disk whose annotations hold one path and no `strokes`. */
function writeBoardWithoutStrokes(path: string): void {
    const created = createDocument(path, "No strokes")
    if (!created.ok) throw new Error(created.error.message)
    const handle = created.value
    handle.updateGraph({ nodes: [], connections: [], annotations: { paths: [PATH] } } as unknown as DocumentGraph)
    const saved = handle.save()
    handle.close()
    if (!saved.ok) throw new Error(saved.error.message)
}

describe("a board whose annotations have no strokes (#810)", () => {
    test("opens, saves and reopens with its path", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-810-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        try {
            const path = magerie.fs.join(dir, "board.mage")
            writeBoardWithoutStrokes(path)
            const opened = openDocument(path)
            if (!opened.ok) throw new Error(opened.error.message)
            // Liveness: the file really has annotations without strokes.
            const onDisk = opened.value.document.graph.annotations as unknown as Record<string, unknown>
            expect({ paths: Array.isArray(onDisk?.paths), strokes: "strokes" in (onDisk ?? {}) })
                .toEqual({ paths: true, strokes: false })

            const graph = buildGraphFromMageDoc(opened.value.document)
            expect(graph.annotations?.strokes).toEqual([])

            // The save's bridge: threw "cannot read property 'length' of undefined".
            const docGraph = graphToDocumentGraph(graph)
            expect(docGraph.annotations?.paths?.map(p => p.id)).toEqual([PATH.id])

            const reopenPath = magerie.fs.join(dir, "resaved.mage")
            const created = createDocument(reopenPath, "Resaved")
            if (!created.ok) throw new Error(created.error.message)
            created.value.updateGraph(docGraph)
            const saved = created.value.save()
            created.value.close()
            expect(saved.ok).toBe(true)
            const reopened = openDocument(reopenPath)
            if (!reopened.ok) throw new Error(reopened.error.message)
            expect(reopened.value.document.graph.annotations?.paths?.map(p => p.id)).toEqual([PATH.id])
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })
})
