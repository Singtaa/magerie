// A reopened Brush must not claim the Pencil chip (#690).
//
// The Brush definition's fresh-node defaults ARE the Pencil chip: the full
// recipe plus `uiMode: "simple"`, `simpleCategory: "pencil"`, Pencil's macros
// and its brick / graphite asset paths. The document -> graph bridge built
// every restored node through `createGraphNode`, which merged those fresh
// defaults UNDER the saved params. A saved brush without Simple bookkeeping
// (every Magerie Library brush, every migrated one) reopened with Pencil's
// filled in: the chip row lit Pencil, and nudging a macro wrote Pencil's
// params over the tuned brush. The Magerie Library shipped that way after an
// in-app save. Restoring now fills from the definition's neutral
// `getMigrationDefaults`, as the .mage converter already did.

import { describe, test, expect } from "./framework"
import { createGraphNode, documentNodeToGraphNode, graphToDocumentGraph } from "../src/node-graph"
import { createDefaultBrushDefinition } from "../src/brush"

/** A saved brush as rebuild-mal writes one: a plain tuned definition, no
 *  Simple-mode bookkeeping, no asset paths (shape/grain arrive by wire). */
function savedPlainBrush() {
    const params: Record<string, unknown> = { ...createDefaultBrushDefinition(), size: 37 }
    delete params.shapeAssetPath
    delete params.grainAssetPath
    const node = createGraphNode({ type: "brush", x: 0, y: 0, id: "b1", params })
    // What a manifest holds: exactly the saved keys.
    node.params = params
    return graphToDocumentGraph({ nodes: [node], connections: [] }).nodes[0]
}

describe("brush restore defaults (#690)", () => {
    test("a restored brush without Simple bookkeeping does not claim Pencil", () => {
        const doc = savedPlainBrush()
        // Liveness: the document node really lacks the keys under test.
        const saved = doc.params as Record<string, unknown>
        expect(saved.simpleCategory).toBeUndefined()
        expect(saved.uiMode).toBeUndefined()

        const p = documentNodeToGraphNode(doc).params as Record<string, unknown>
        // The tuned value survives: the saved params still win.
        expect(p.size).toBe(37)
        expect(p.simpleCategory).toBeUndefined()
        expect(p.simpleMacros).toBeUndefined()
        expect(p.uiMode).toBe("advanced")
        expect(p.shapeAssetPath === undefined || !String(p.shapeAssetPath).includes("brick")).toBe(true)
        expect(p.grainAssetPath === undefined || !String(p.grainAssetPath).includes("graphite")).toBe(true)
    })

    test("a restored brush that carries a category keeps its own", () => {
        const doc = savedPlainBrush()
        const saved = doc.params as Record<string, unknown>
        saved.uiMode = "simple"
        saved.simpleCategory = "charcoal"
        const p = documentNodeToGraphNode(doc).params as Record<string, unknown>
        expect(p.uiMode).toBe("simple")
        expect(p.simpleCategory).toBe("charcoal")
    })

    test("a FRESH brush still opens as the Pencil chip", () => {
        // The fresh-node recipe is unchanged: only restores fill neutrally.
        const p = createGraphNode({ type: "brush", x: 0, y: 0 }).params as Record<string, unknown>
        expect(p.uiMode).toBe("simple")
        expect(p.simpleCategory).toBe("pencil")
    })
})
