// Wipes every brush and shape/grain Image node from assets/mal/library.mage
// and rebuilds exactly the default brushes: every Simple-mode category at
// its recipe with macros at defaults, plus a fixed-width round "Pen" and
// "Chalk". Each is a Brush node fed by an embedded Shape (and Grain) Image
// node on in-shape / in-grain. The recipes are read via `categoryParams`, so
// the MAL brush and the Simple-mode default stay identical.
//
// Run after `git checkout assets/mal/library.mage` to drop in-app paint
// drift, then `./make-fixture.sh bake-mal-thumbnails` and VACUUM the file
// (`sqlite3 assets/mal/library.mage "VACUUM;"`). Check with
// `./make-fixture.sh verify-mal-brushes`.
//
// SEED VALUES: after this runs, library.mage is the source of truth; tune
// on-device, save, commit. A re-run RESETS every brush to the recipe values.

import { openDocumentForEdit, type DocumentHandle, type DocumentGraph } from "../document"
import type { AnyDocumentNode } from "../document"
import type { Connection } from "../graph-model"
import { getNodeRegistry } from "../nodes"
import { createDefaultBrushDefinition } from "../brush"
import { BRUSH_CATEGORIES } from "../brush-simple"
import { buildMalBrush, categoryBrushBuild, type BrushBuild } from "./malBrushNodes"

const MAL_PATH = "assets/mal/library.mage"

function buildSpecs(): BrushBuild[] {
    const specs: BrushBuild[] = []

    // Macros at defaults = what a fresh Simple-mode chip gives.
    for (const cat of BRUSH_CATEGORIES) {
        specs.push(categoryBrushBuild(cat))
    }

    // A monoline technical pen: sizeMin == sizeMax, so pressure doesn't vary it.
    specs.push({
        slug: "pen",
        label: "Pen",
        params: {
            ...createDefaultBrushDefinition(),
            spacing: 0.04,
            smoothing: 0.2,
            sizeMin: 1, sizeMax: 1,
            opacityMin: 1, opacityMax: 1,
            flow: 1,
            grainDepth: 0,
        },
    })

    // The old TechDots tip, re-titled. The speckled stamp carries the texture,
    // so no separate grain.
    specs.push({
        slug: "chalk",
        label: "Chalk",
        shapeAsset: "assets/brush-shapes/chalk-dots.png",
        params: {
            ...createDefaultBrushDefinition(),
            rotationMode: "random",
            rotationScatter: 1,
            spacing: 0.08,
            sizeMin: 0.2, sizeMax: 1,
            opacityMin: 0.2, opacityMax: 1,
            grainDepth: 0,
        },
    })

    return specs
}

declare const magerie: { exitApp(code: number): void }

export function rebuildMal(): void {
    const opened = openDocumentForEdit(MAL_PATH, getNodeRegistry())
    if (!opened.ok) {
        console.error(`[rebuild-mal] open failed: ${opened.error.message}`)
        magerie.exitApp(1)
        return
    }
    const handle: DocumentHandle = opened.value

    try {
        const brushParamsVersion = getNodeRegistry().get("brush")?.paramsVersion ?? 18
        const graph: DocumentGraph = handle.document.graph

        // Keeps any non-brush, non-image node (none today).
        const keptNodes = graph.nodes.filter(n => {
            const t = (n as { type?: string }).type
            return t !== "brush" && t !== "image"
        })

        const specs = buildSpecs()
        const newNodes: AnyDocumentNode[] = [...keptNodes]
        const newConnections: Connection[] = []
        const perRow = 5
        const colW = 420
        const rowH = 1600

        specs.forEach((spec, i) => {
            const col = i % perRow
            const row = Math.floor(i / perRow)
            const x = 200 + col * colW
            const y = 200 + row * rowH
            const built = buildMalBrush(handle, spec, x, y, brushParamsVersion)
            newNodes.push(...built.nodes)
            newConnections.push(...built.connections)
        })

        handle.updateGraph({ ...graph, nodes: newNodes, connections: newConnections })
        const freed = handle.gcOrphanAssets()
        const saved = handle.save()
        handle.close()
        if (!saved.ok) {
            console.error(`[rebuild-mal] save failed: ${saved.error.message}`)
            magerie.exitApp(1)
            return
        }
        console.log(`[rebuild-mal] built ${specs.length} brushes; gc freed ${freed.length} asset(s)`)
        magerie.exitApp(0)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[rebuild-mal] ${msg}`)
        try { handle.close() } catch { /* ignore */ }
        magerie.exitApp(1)
    }
}
