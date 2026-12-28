// resolveLibraryBrush — look up a brush node in a resolved library registry.
//
// Pure resolution seam shared by the App's Action Bar brush-slot recall and the
// brush-chip thumbnail (#259): both take an Omni-Library assetRef, resolve it to
// a registry (via resolveLibraryRef), then need that registry's brush node plus
// the resolvable file path of its shape texture. Factored out so the
// composition is unit-testable against a stub registry, while the App side
// stays React/GPU-coupled (applying settings, rendering the thumbnail).

import type { LibraryRegistry } from "../library"
import { resolveLibraryRef } from "../library"
import type { AssetRef } from "../assets"
import type { BrushNodeParams } from "../document"
import type { ResolvedLibraryBrush, ResolvedSlotBrush, SlotBrushSnapshot } from "./types"

/**
 * Resolve a brush node (by id) in an already-resolved library registry, plus
 * its shape- and grain-texture paths. Returns null when the id isn't a brush
 * in the registry (missing node, or a non-brush node).
 */
export function resolveLibraryBrush(registry: LibraryRegistry, brushId: string): ResolvedLibraryBrush | null {
    const node = registry.getNode(brushId)
    if (!node || node.type !== "brush") return null
    return {
        node,
        shapePath: registry.getBrushShapePath(brushId),
        grainPath: registry.getBrushGrainPath(brushId),
    }
}

/**
 * The brush a library slot holds (#273). Its `snapshot` wins when every
 * texture it names resolves through `texturePath` (the slot then recalls the
 * same on every machine); otherwise the live library brush, which covers a
 * subgraph pasted into another document whose bar arrived without the
 * snapshot's bytes. Null when neither resolves.
 */
export function resolveSlotBrush(
    assetRef: AssetRef,
    snapshot: SlotBrushSnapshot | undefined,
    texturePath: (ref: string) => string | null,
): ResolvedSlotBrush | null {
    if (snapshot) {
        const shapePath = snapshot.shape ? texturePath(snapshot.shape) : null
        const grainPath = snapshot.grain ? texturePath(snapshot.grain) : null
        if ((!snapshot.shape || shapePath) && (!snapshot.grain || grainPath)) {
            return { params: snapshot.params as unknown as BrushNodeParams, label: snapshot.label, shapePath, grainPath }
        }
    }
    const registry = resolveLibraryRef(assetRef)
    const sourceId = assetRef.kind === "mal" || assetRef.kind === "userLib" ? assetRef.id : null
    if (!registry || !sourceId) return null
    const resolved = resolveLibraryBrush(registry, sourceId)
    if (!resolved) return null
    return {
        params: resolved.node.params as unknown as BrushNodeParams,
        label: resolved.node.label,
        shapePath: resolved.shapePath,
        grainPath: resolved.grainPath,
    }
}
