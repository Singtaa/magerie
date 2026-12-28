// A slot naming a User Library brush (`userLib:` ref) resolves only on the
// machine with that library. A brush slot names one; so does a tool slot, by
// the brush it carries. Before storing either, this builds its `snapshot`:
// the brush's params plus shape / grain texture refs, bytes queued for copy
// into the document, via the Board-drop cloner (`cloneBrushWithDeps`,
// full-clone mode) keeping only what a slot needs.
//
// Pure: the host copies `assetWrites` with `copyAssetTransfers`, then stores
// `slot`.

import { cloneBrushWithDeps } from "../cloning"
import type { AssetTransfer } from "../cloning"
import { parseRef, refToString, assetRefFor } from "../assets"
import type { AssetRef } from "../assets"
import type { ActionBarSlot, BrushSlot, BrushSlotSnapshot } from "../action-bar"
import type { LibraryRegistry } from "../library"

export interface PortableBrushSlotResult<S extends ActionBarSlot = ActionBarSlot> {
    slot: S
    /** Copy before the slot is stored. */
    assetWrites: AssetTransfer[]
}

/** A slot's brush: a brush slot's own fields, a tool slot's `brush`. */
type SlotBrush = Omit<BrushSlot, "kind">

function brushOf(slot: ActionBarSlot | null): SlotBrush | null {
    if (slot?.kind === "brush") return slot
    if (slot?.kind === "tool") return slot.brush ?? null
    return null
}

/** The slot with its brush replaced, kind kept. */
function withBrush(slot: ActionBarSlot, brush: SlotBrush): ActionBarSlot {
    return slot.kind === "tool" ? { ...slot, brush } : { kind: "brush", ...brush }
}

/**
 * From `assetRef` or a Brush-picker `presetId` (a library brush's preset id
 * is its ref string), on a brush slot or a tool slot's brush. Null for every
 * other slot.
 */
export function userLibBrushRef(slot: ActionBarSlot): AssetRef | null {
    const brush = brushOf(slot)
    if (!brush) return null
    if (brush.assetRef) return brush.assetRef.kind === "userLib" ? brush.assetRef : null
    if (brush.presetId?.startsWith("userLib:")) return parseRef(brush.presetId)
    return null
}

/**
 * Null when none is needed (not a User Library brush, or already
 * snapshotted).
 *
 * `registry` is null when the library doesn't resolve here. Then a snapshot
 * of the same brush in `existingSlots` is reused; failing that, null, and the
 * caller stores the bare ref.
 */
export function buildPortableBrushSlot(slot: BrushSlot, registry: LibraryRegistry | null, existingSlots: ReadonlyArray<ActionBarSlot | null>): PortableBrushSlotResult<BrushSlot> | null
export function buildPortableBrushSlot(slot: ActionBarSlot, registry: LibraryRegistry | null, existingSlots: ReadonlyArray<ActionBarSlot | null>): PortableBrushSlotResult | null
export function buildPortableBrushSlot(
    slot: ActionBarSlot,
    registry: LibraryRegistry | null,
    existingSlots: ReadonlyArray<ActionBarSlot | null>,
): PortableBrushSlotResult | null {
    const own = brushOf(slot)
    if (!own || own.snapshot) return null
    const ref = userLibBrushRef(slot)
    if (!ref || ref.kind !== "userLib") return null

    const source = registry?.getNode(ref.id)
    if (!registry || !source || source.type !== "brush") {
        // Either kind's snapshot of the same brush serves.
        const key = refToString(ref)
        const same = existingSlots.map(brushOf).find(b => b?.snapshot && b.assetRef && refToString(b.assetRef) === key)
        return same?.snapshot
            ? { slot: withBrush(slot, { assetRef: ref, snapshot: same.snapshot }), assetWrites: [] }
            : null
    }

    const clone = cloneBrushWithDeps(source, registry.getAllNodes(), registry.getAllConnections(), {
        position: { x: 0, y: 0 },
    })
    const brush = clone.nodes[0]
    const inputRef = (port: "in-shape" | "in-grain"): string | undefined => {
        const conn = clone.connections.find(c => c.toNodeId === brush.id && c.toPortId.endsWith(`-${port}`))
        const upstream = conn && clone.nodes.find(n => n.id === conn.fromNodeId)
        const assetRef = (upstream?.params as { assetRef?: string } | undefined)?.assetRef
        return assetRef || undefined
    }
    const shape = inputRef("in-shape")
    const grain = inputRef("in-grain")

    // A slot never shows the preview thumbnail, so it isn't carried.
    const params = { ...(brush.params as Record<string, unknown> | undefined) }
    delete params.previewThumbnail
    const snapshot: BrushSlotSnapshot = { label: brush.label, params }
    if (shape) snapshot.shape = shape
    if (grain) snapshot.grain = grain

    const kept = new Set([shape, grain].filter((r): r is string => !!r))
    return {
        slot: withBrush(slot, { assetRef: ref, snapshot }),
        assetWrites: clone.assetTransfers.filter(t => kept.has(assetRefFor(t.destAssetId))),
    }
}
