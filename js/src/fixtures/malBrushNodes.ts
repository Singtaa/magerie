// One MAL brush as library nodes: a Brush node fed by an embedded Shape (and
// Grain) Image node on in-shape / in-grain. `rebuild-mal` lays out every
// default brush with it, and so does a script that adds one brush (README).

import { assetRefFor } from "../assets"
import type { AnyDocumentNode, DocumentHandle } from "../document"
import type { Connection } from "../graph-model"
import type { BrushNodeParams } from "../node-types"
import { createDefaultBrushDefinition } from "../brush"
import { categoryParams, type BrushCategoryDef } from "../brush-simple"

// Asset paths are repo paths, embedded into the .mage; no `shapeAsset` = a
// procedural round brush. `params` excludes the asset paths (they become port
// connections).
export interface BrushBuild {
    slug: string
    label: string
    shapeAsset?: string
    grainAsset?: string
    params: Partial<BrushNodeParams>
}

// The asset paths arrive through the wired Image nodes, and a picked brush is
// a plain tuned definition without the Simple-mode UI bookkeeping.
function cleanParams(p: Record<string, unknown>): Partial<BrushNodeParams> {
    const out = { ...p }
    delete out.shapeAssetPath
    delete out.grainAssetPath
    delete out.simpleCategory
    delete out.simpleMacros
    delete out.uiMode
    return out as Partial<BrushNodeParams>
}

/** A Simple-mode category at its recipe, macros at defaults: what a fresh
 *  chip gives. */
export function categoryBrushBuild(cat: BrushCategoryDef): BrushBuild {
    const full = categoryParams(cat) as Record<string, unknown>
    return {
        slug: cat.id,
        label: cat.label,
        shapeAsset: full.shapeAssetPath as string | undefined,
        grainAsset: full.grainAssetPath as string | undefined,
        params: cleanParams(full),
    }
}

declare const magerie: {
    fs: { readFileBuffer(path: string): { ok: true; value: ArrayBuffer } | { ok: false; error: { message: string } } }
}

/** `mal-<slug>-brush` with its `mal-<slug>-shape` / `-grain` Image nodes at
 *  (x, y), the tips embedded as `malshape-<slug>` / `malgrain-<slug>`
 *  assets. Throws when a tip file cannot be read. */
export function buildMalBrush(
    handle: DocumentHandle,
    spec: BrushBuild,
    x: number,
    y: number,
    paramsVersion: number,
): { nodes: AnyDocumentNode[]; connections: Connection[] } {
    const nodes: AnyDocumentNode[] = []
    const connections: Connection[] = []
    const brushId = `mal-${spec.slug}-brush`
    const inputs = [
        { id: `${brushId}-in-shape`, name: "Shape", type: "image" as const },
        { id: `${brushId}-in-grain`, name: "Grain", type: "image" as const },
    ]
    const tip = (path: string, kind: "shape" | "grain", dx: number) => {
        const read = magerie.fs.readFileBuffer(path)
        if (!read.ok) throw new Error(`${kind} ${path}: ${read.error.message}`)
        const assetId = `mal${kind}-${spec.slug}${path.slice(path.lastIndexOf("."))}`
        const imageId = `mal-${spec.slug}-${kind}`
        handle.writeAsset(assetId, "importedImage", read.value)
        nodes.push({
            id: imageId, type: "image", x: x + dx, y, label: kind === "shape" ? "Shape" : "Grain",
            inputs: [{ id: `${imageId}-in-image`, name: "Image", type: "image" }],
            outputs: [{ id: `${imageId}-out-image`, name: "Image", type: "image" }],
            params: { assetRef: assetRefFor(assetId), canvasWidth: 1024, canvasHeight: 1024 },
            width: 240, height: 240, paramsVersion: 3,
        } as unknown as AnyDocumentNode)
        connections.push({
            id: `mal-${spec.slug}-${kind}-conn`,
            fromNodeId: imageId, fromPortId: `${imageId}-out-image`,
            toNodeId: brushId, toPortId: `${brushId}-in-${kind}`,
        })
    }
    if (spec.shapeAsset) tip(spec.shapeAsset, "shape", 0)
    if (spec.grainAsset) tip(spec.grainAsset, "grain", 260)
    nodes.push({
        id: brushId, type: "brush", x: x + 40, y: y + 320, label: spec.label,
        inputs, outputs: [],
        params: { ...createDefaultBrushDefinition(), ...spec.params },
        width: 320, height: 1185, paramsVersion, exported: true,
    } as unknown as AnyDocumentNode)
    return { nodes, connections }
}
