// Subgraph slot reconciliation
//
// A Subgraph wrapper persists its public surface as two arrays — `portSlots`
// (I/O) and `assetSlots` (Brush / Subgraph / non-IO Image) — keyed by the
// inner node's UUID. The arrays' ORDER is the display order on the wrapper and
// is wrapper-local; the LABEL is not, and follows the inner node.
// A port and the node it exports have one name, editable from either side.
//
// Reconciliation runs whenever the inner graph changes (e.g., on subgraph
// commit). It rebuilds each array by:
//
//   1. Walking the interior, classifying every `exported: true` node into
//      either a port (Value/Image with input or output connection) or an
//      asset row (Brush, Subgraph, or Image without IO).
//   2. Preserving the existing slot's `reExported` flag when an inner node
//      still maps to a slot. Direction, type, asset-type AND LABEL are always
//      taken from the fresh classification: they follow the inner node's
//      current state (`mergePort` says why the label does too).
//   3. Keeping existing-slot order first, then appending newly-discovered
//      slots at the end so users don't have their reorderings shuffled by
//      unrelated edits inside.
//   4. Dropping slots whose inner node disappeared. Customizations vanish
//      with the node — same model as the rest of the app's undo behavior.

import { BOARD_ASSET_TYPES } from "./types"
import type { Board } from "../graph-model"
import type { PortSlot, AssetSlot } from "../document"
import { classifyExportedPrimitive, getPrimitivePortInfo } from "../nodes"
import type { SubgraphSlotState } from "./types"

const ASSET_TYPES = new Set<string>(BOARD_ASSET_TYPES)

/**
 * Build the wrapper's slot state from the interior + the previous slot state.
 *
 * Pass empty arrays for `existing` to seed a fresh wrapper (no preservation).
 * The returned object is suitable to splat into `SubgraphParams` directly.
 */
export function reconcileSubgraphSlots(
    interior: Board,
    existing: SubgraphSlotState,
): SubgraphSlotState {
    const freshPorts: PortSlot[] = []
    const freshAssets: AssetSlot[] = []

    // Sort exported nodes by Y position so newly-discovered slots get a
    // stable, intuitive default order on the wrapper.
    const exportedNodes = interior.nodes
        .filter(n => n.exported)
        .slice()
        .sort((a, b) => a.y - b.y)

    for (const node of exportedNodes) {
        // Try classification as I/O port first (rule a).
        const portInfo = getPrimitivePortInfo(node)
        const classification = classifyExportedPrimitive(node, interior.connections)
        if (portInfo && (classification === "input" || classification === "output")) {
            freshPorts.push({
                nodeId: node.id,
                label: node.label,
                type: portInfo.portType,
                direction: classification,
            })
            continue
        }
        // Otherwise: asset row if the type is asset-shaped (rule b).
        if (ASSET_TYPES.has(node.type)) {
            freshAssets.push({
                nodeId: node.id,
                label: node.label,
                type: node.type as AssetSlot["type"],
                reExported: false,
            })
        }
        // Anything else — e.g., an exported Number with no IO connection —
        // is silently dropped. It has no surface meaning at the wrapper.
    }

    return {
        portSlots: mergePreserving(existing.portSlots, freshPorts, mergePort),
        assetSlots: mergePreserving(existing.assetSlots, freshAssets, mergeAsset),
    }
}

/**
 * Walk `existing` slots first, keeping each one whose inner node is still
 * present in `fresh` (with `merge` deciding which fields to carry over from
 * existing vs fresh). Then append any `fresh` slots whose nodeId wasn't in
 * `existing`. Result: existing user order is preserved, new slots appear at
 * the end.
 */
function mergePreserving<T extends { nodeId: string }>(
    existing: readonly T[],
    fresh: readonly T[],
    merge: (existingSlot: T, freshSlot: T) => T,
): T[] {
    const freshById = new Map<string, T>()
    for (const f of fresh) freshById.set(f.nodeId, f)

    const out: T[] = []
    const seen = new Set<string>()
    for (const e of existing) {
        const f = freshById.get(e.nodeId)
        if (!f) continue
        out.push(merge(e, f))
        seen.add(e.nodeId)
    }
    for (const f of fresh) {
        if (!seen.has(f.nodeId)) out.push(f)
    }
    return out
}

function mergePort(existing: PortSlot, fresh: PortSlot): PortSlot {
    const merged: PortSlot = {
        nodeId: fresh.nodeId,
        type: fresh.type,
        direction: fresh.direction,
        // Direction, type AND LABEL follow the inner node's current state.
        // One name: renaming inside updates the port on exit, and renaming
        // the port writes through to the inner node (`renameSubgraphPort`),
        // so the two cannot disagree. A wrapper-local label kept from
        // `existing` shows the old name after a rename inside, with no way
        // to tell which of the two is real.
        label: fresh.label,
    }
    // Re-export only meaningful for image-output ports; preserve the user's
    // toggle when the slot still qualifies, drop it otherwise.
    if (fresh.type === "image" && fresh.direction === "output" && existing.reExported) {
        merged.reExported = true
    }
    return merged
}

function mergeAsset(existing: AssetSlot, fresh: AssetSlot): AssetSlot {
    return {
        nodeId: fresh.nodeId,
        type: fresh.type,
        // Both label and the re-export toggle are wrapper-local.
        label: existing.label,
        reExported: existing.reExported,
    }
}

// Slot reordering
//
// The wrapper's public surface is ONE array holding both directions, and
// `portSlotsToPorts` (node-graph/nodeFactory) walks it in order, pushing each
// slot onto `inputs` or `outputs`. So a slot's row on the wrapper is its index
// among its OWN direction, and the two directions interleave freely in the
// array.
//
// A reorder therefore has to move a slot within its direction's subsequence
// while leaving every other-direction slot exactly where it is. Rewriting the
// array as [...inputs, ...outputs] would "work" for the rendered ports and
// silently churn the persisted array on every drag, so the positions are
// permuted in place instead.

/**
 * Move the slot at `fromIndex` of `direction`'s subsequence to `toIndex` of the
 * same subsequence, counting positions among that direction's slots only.
 *
 * Returns the input array UNCHANGED (same reference) when the move is a no-op
 * or out of range, so callers can skip a paramChange with `next === slots`.
 */
export function movePortSlot(
    slots: readonly PortSlot[],
    direction: PortSlot["direction"],
    fromIndex: number,
    toIndex: number,
): PortSlot[] | readonly PortSlot[] {
    // Positions in the full array that this direction occupies, in order.
    const positions: number[] = []
    for (let i = 0; i < slots.length; i++) {
        if (slots[i].direction === direction) positions.push(i)
    }
    const n = positions.length
    if (fromIndex < 0 || fromIndex >= n) return slots
    if (toIndex < 0 || toIndex >= n) return slots
    if (fromIndex === toIndex) return slots

    // Reorder this direction's slots, then lay them back into the same
    // positions. Other-direction slots never move.
    const ordered = positions.map(p => slots[p])
    const [moved] = ordered.splice(fromIndex, 1)
    ordered.splice(toIndex, 0, moved)

    const next = slots.slice()
    for (let i = 0; i < n; i++) next[positions[i]] = ordered[i]
    return next
}

/** Index of `nodeId` among `direction`'s slots, or -1. Pairs with `movePortSlot`,
 *  whose indices are direction-relative rather than array-absolute. */
export function portSlotDirectionIndex(
    slots: readonly PortSlot[],
    direction: PortSlot["direction"],
    nodeId: string,
): number {
    let seen = 0
    for (const s of slots) {
        if (s.direction !== direction) continue
        if (s.nodeId === nodeId) return seen
        seen++
    }
    return -1
}
