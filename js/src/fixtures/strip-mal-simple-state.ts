// Strips Simple-mode bookkeeping (`uiMode`, `simpleCategory`,
// `simpleMacros`) and asset paths that leaked into the MAL brushes from the
// Brush definition's FRESH-node defaults (the whole Pencil chip) on an in-app
// save. Leaked, every brush claimed `simpleCategory: "pencil"`, and a brush
// without a shape or grain wire painted with Pencil's brick shape / graphite
// grain through the unwired port's `*AssetPath` fallback while its Library
// thumbnail (wires only) showed the authored look. Every tuned param is left
// alone.
//
// Pinned by the data ratchet in js/tests/omni-library-preview-cache.test.tsx.

import { openDocumentForEdit, type DocumentHandle, type DocumentGraph } from "../document"
import type { AnyDocumentNode } from "../document"
import { getNodeRegistry } from "../nodes"

const MAL_PATH = "assets/mal/library.mage"

/** Keep in sync with rebuild-mal's cleanParams. */
export const MAL_BRUSH_FORBIDDEN_KEYS = [
    "uiMode", "simpleCategory", "simpleMacros", "shapeAssetPath", "grainAssetPath",
] as const

export function stripMalSimpleState(): void {
    const opened = openDocumentForEdit(MAL_PATH, getNodeRegistry())
    if (!opened.ok) {
        console.error(`[strip-mal-simple-state] open failed: ${opened.error.message}`)
        magerie.exitApp(1)
        return
    }
    const handle: DocumentHandle = opened.value

    try {
        const graph: DocumentGraph = handle.document.graph
        const touched: string[] = []
        const newNodes: AnyDocumentNode[] = graph.nodes.map(n => {
            if ((n as { type?: string }).type !== "brush") return n
            const p = { ...(n as { params?: Record<string, unknown> }).params } as Record<string, unknown>
            const present = MAL_BRUSH_FORBIDDEN_KEYS.filter(k => k in p)
            if (present.length === 0) return n
            for (const k of present) delete p[k]
            touched.push(`${n.label ?? n.id}(${present.join(",")})`)
            return { ...n, params: p } as AnyDocumentNode
        })
        if (touched.length === 0) {
            handle.close()
            console.log("[strip-mal-simple-state] nothing to strip")
            magerie.exitApp(0)
            return
        }
        handle.updateGraph({ ...graph, nodes: newNodes })
        const saved = handle.save()
        handle.close()
        if (!saved.ok) {
            console.error(`[strip-mal-simple-state] save failed: ${saved.error.message}`)
            magerie.exitApp(1)
            return
        }
        console.log(`[strip-mal-simple-state] stripped ${touched.length} brush(es): ${touched.join(" ")}`)
        magerie.exitApp(0)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[strip-mal-simple-state] ${msg}`)
        try { handle.close() } catch { /* ignore */ }
        magerie.exitApp(1)
    }
}
