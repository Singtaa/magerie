// Stacking order among siblings from the keyboard (Figma's): Cmd+] brings the
// selection forward one step, Cmd+[ sends it back one, and to front / to back
// go all the way (Mac Cmd+Option+] / [, Windows Ctrl+Shift+] / [). Each
// parent's children move on their own, selected neighbours move as a block,
// and members only reorder: no parent changes, so nothing is reexpressed.
// The sibling list renumbers 0..n-1 in its new order, so ties (absent orders)
// can't hold a step back; the write is one reorderVectorItems action.

import type { VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { buildFrameTree, type FrameTreeNode } from "./vectorFrameTree"

export type ReorderOp = "forward" | "backward" | "front" | "back"

export interface VectorItemOrder {
    kind: "path" | "image" | "text" | "group"
    id: string
    order: number
}

interface OrderLists {
    paths: readonly VectorPath[]
    groups: readonly VectorGroup[]
    images: readonly FrameImageElement[]
    texts: readonly TextObject[]
}

/** One sibling list in its new order (index 0 paints first, below). */
function reorderList(list: readonly FrameTreeNode[], selected: ReadonlySet<string>, op: ReorderOp): FrameTreeNode[] {
    const out = [...list]
    const sel = (n: FrameTreeNode) => selected.has(n.id)
    if (op === "front") return [...out.filter(n => !sel(n)), ...out.filter(sel)]
    if (op === "back") return [...out.filter(sel), ...out.filter(n => !sel(n))]
    if (op === "forward") {
        for (let i = out.length - 2; i >= 0; i--) {
            if (sel(out[i]) && !sel(out[i + 1])) [out[i], out[i + 1]] = [out[i + 1], out[i]]
        }
    } else {
        for (let i = 1; i < out.length; i++) {
            if (sel(out[i]) && !sel(out[i - 1])) [out[i], out[i - 1]] = [out[i - 1], out[i]]
        }
    }
    return out
}

/** The orders a key writes for the selected members and groups, or [] when
 *  nothing moves (already in front, or nothing selected). */
export function reorderSelection(lists: OrderLists, selected: ReadonlySet<string>, op: ReorderOp): VectorItemOrder[] {
    if (selected.size === 0) return []
    const frameIds = new Set<string>()
    for (const e of [...lists.paths, ...lists.images, ...lists.texts, ...lists.groups]) {
        if (selected.has(e.id) && e.frameId) frameIds.add(e.frameId)
    }
    const out: VectorItemOrder[] = []
    const visit = (siblings: readonly FrameTreeNode[]) => {
        if (siblings.some(n => selected.has(n.id))) {
            const next = reorderList(siblings, selected, op)
            const moved = next.some((n, i) => n !== siblings[i])
            if (moved) {
                // The rest already sit at their index.
                next.forEach((n, i) => { if (n.order !== i) out.push({ kind: n.kind, id: n.id, order: i }) })
            }
        }
        for (const n of siblings) if (n.kind === "group") visit(n.children)
    }
    for (const frameId of frameIds) visit(buildFrameTree(frameId, lists.paths, lists.groups, lists.images, lists.texts))
    return out
}

/** The reducer and the board mirror: set each listed item's order. */
export function applyItemOrders(lists: OrderLists, items: readonly VectorItemOrder[]): { paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] } {
    const byKind = (kind: VectorItemOrder["kind"]) => new Map(items.filter(i => i.kind === kind).map(i => [i.id, i.order]))
    const set = <T extends { id: string; order?: number }>(list: readonly T[], orders: Map<string, number>): T[] =>
        orders.size === 0 ? [...list] : list.map(e => (orders.has(e.id) ? { ...e, order: orders.get(e.id)! } : e))
    return {
        paths: set(lists.paths, byKind("path")),
        groups: set(lists.groups, byKind("group")),
        images: set(lists.images, byKind("image")),
        texts: set(lists.texts, byKind("text")),
    }
}
