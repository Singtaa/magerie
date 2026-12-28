// A frame's nested hierarchy rebuilt from the flat annotation arrays
// (frameId + parentId + order) and flattened back to paint order. Pure; shared
// by raster / display order and the hierarchy panel.

import type { VectorPath, VectorGroup, VectorMask, FrameImageElement, TextObject } from "../../graph-model"

/** Paths, images and texts are full tree citizens (nest, reorder, cascade
 *  alike); groups have children. */
export type FrameTreeNode =
    | { kind: "path"; id: string; order: number; path: VectorPath }
    | { kind: "image"; id: string; order: number; image: FrameImageElement }
    | { kind: "text"; id: string; order: number; text: TextObject }
    | { kind: "group"; id: string; order: number; group: VectorGroup; children: FrameTreeNode[] }

/** One paintable member in tree order: a path, an image, or a text object. */
export type FrameTreeMember =
    | { kind: "path"; path: VectorPath }
    | { kind: "image"; image: FrameImageElement }
    | { kind: "text"; text: TextObject }

/** Stable sort by `order` (absent = 0), preserving input order on ties. */
function byOrder<T extends { order: number; seq: number }>(a: T, b: T): number {
    return a.order - b.order || a.seq - b.seq
}

/**
 * A group with a missing or cyclic parent is treated as top-level: items are
 * never dropped.
 */
export function buildFrameTree(
    frameId: string,
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): FrameTreeNode[] {
    // Bucket children by their parent key ("" = top-level under the frame).
    const childPaths = new Map<string, Array<{ order: number; seq: number; path: VectorPath }>>()
    const childGroups = new Map<string, Array<{ order: number; seq: number; group: VectorGroup }>>()
    const groupIds = new Set<string>()
    for (const g of groups) if (g.frameId === frameId) groupIds.add(g.id)

    const childImages = new Map<string, Array<{ order: number; seq: number; image: FrameImageElement }>>()
    let seq = 0
    for (const p of paths) {
        if (p.frameId !== frameId) continue
        // A parentId pointing at a non-existent group falls back to top-level.
        const key = p.parentId && groupIds.has(p.parentId) ? p.parentId : ""
        const arr = childPaths.get(key) ?? []
        arr.push({ order: p.order ?? 0, seq: seq++, path: p })
        childPaths.set(key, arr)
    }
    for (const el of images) {
        if (el.frameId !== frameId) continue
        const key = el.parentId && groupIds.has(el.parentId) ? el.parentId : ""
        const arr = childImages.get(key) ?? []
        arr.push({ order: el.order ?? 0, seq: seq++, image: el })
        childImages.set(key, arr)
    }
    const childTexts = new Map<string, Array<{ order: number; seq: number; text: TextObject }>>()
    for (const t of texts) {
        if (t.frameId !== frameId) continue
        const key = t.parentId && groupIds.has(t.parentId) ? t.parentId : ""
        const arr = childTexts.get(key) ?? []
        arr.push({ order: t.order ?? 0, seq: seq++, text: t })
        childTexts.set(key, arr)
    }
    for (const g of groups) {
        if (g.frameId !== frameId) continue
        const key = g.parentId && groupIds.has(g.parentId) && g.parentId !== g.id ? g.parentId : ""
        const arr = childGroups.get(key) ?? []
        arr.push({ order: g.order ?? 0, seq: seq++, group: g })
        childGroups.set(key, arr)
    }

    // Guard against group cycles: a group already on the ancestor path is not
    // recursed into again (its subtree there is dropped to break the cycle).
    const build = (parentKey: string, ancestors: Set<string>): FrameTreeNode[] => {
        const pathItems = (childPaths.get(parentKey) ?? []).map(e => ({
            kind: "path" as const, id: e.path.id, order: e.order, seq: e.seq, path: e.path,
        }))
        const imageItems = (childImages.get(parentKey) ?? []).map(e => ({
            kind: "image" as const, id: e.image.id, order: e.order, seq: e.seq, image: e.image,
        }))
        const textItems = (childTexts.get(parentKey) ?? []).map(e => ({
            kind: "text" as const, id: e.text.id, order: e.order, seq: e.seq, text: e.text,
        }))
        const groupItems = (childGroups.get(parentKey) ?? [])
            .filter(e => !ancestors.has(e.group.id))
            .map(e => {
                const nextAncestors = new Set(ancestors)
                nextAncestors.add(e.group.id)
                return {
                    kind: "group" as const,
                    id: e.group.id,
                    order: e.order,
                    seq: e.seq,
                    group: e.group,
                    children: build(e.group.id, nextAncestors),
                }
            })
        const merged = [...pathItems, ...imageItems, ...textItems, ...groupItems].sort(byOrder)
        // Strip the internal `seq` from the public node shape.
        return merged.map(({ seq: _seq, ...node }) => node as FrameTreeNode)
    }

    return build("", new Set())
}

/**
 * Depth-first, sibling order. `visibleOnly`: a hidden group hides its subtree
 * (groups cascade; per-path visibility isn't implemented).
 */
export function flattenFrameTreePaths(
    tree: readonly FrameTreeNode[],
    visibleOnly = false,
): VectorPath[] {
    const out: VectorPath[] = []
    for (const m of flattenFrameTreeMembers(tree, visibleOnly)) {
        if (m.kind === "path") out.push(m.path)
    }
    return out
}

/** Every paintable member in paint order: THE ordering seam. Raster, board
 *  overlay and states evaluator all use it, so interleaved z-order can't
 *  drift. Hidden members and hidden-group subtrees dropped when visibleOnly
 *  (#1009). */
export function flattenFrameTreeMembers(
    tree: readonly FrameTreeNode[],
    visibleOnly = false,
): FrameTreeMember[] {
    const out: FrameTreeMember[] = []
    const walk = (nodes: readonly FrameTreeNode[]) => {
        for (const n of nodes) {
            if (n.kind === "path") {
                if (!(visibleOnly && n.path.visible === false)) out.push({ kind: "path", path: n.path })
            } else if (n.kind === "image") {
                if (!(visibleOnly && n.image.visible === false)) out.push({ kind: "image", image: n.image })
            } else if (n.kind === "text") {
                if (!(visibleOnly && n.text.visible === false)) out.push({ kind: "text", text: n.text })
            } else {
                if (visibleOnly && n.group.visible === false) continue
                walk(n.children)
            }
        }
    }
    walk(tree)
    return out
}

/** Convenience: a frame's members (paths + images + texts) in paint order. */
export function frameMembersInOrder(
    frameId: string,
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    images: readonly FrameImageElement[],
    visibleOnly = false,
    texts: readonly TextObject[] = [],
): FrameTreeMember[] {
    return flattenFrameTreeMembers(buildFrameTree(frameId, paths, groups, images, texts), visibleOnly)
}

/** Convenience: a frame's member paths in paint order (optionally visible-only). */
export function frameMemberPathsInOrder(
    frameId: string,
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    visibleOnly = false,
): VectorPath[] {
    return flattenFrameTreePaths(buildFrameTree(frameId, paths, groups), visibleOnly)
}

/**
 * A MASK row is a different union member, not a fifth FrameTreeNode kind: a
 * mask can't be selected, moved, reparented or member-deleted, so every
 * consumer treating a row as a member must say so or fail to compile.
 */
export type FrameTreeRow =
    | {
        id: string
        kind: "path" | "image" | "text" | "group"
        depth: number
        parentId: string | undefined
        node: FrameTreeNode
    }
    | {
        id: string
        kind: "mask"
        depth: number
        /** The group the mask belongs to (a mask is never top-level). */
        parentId: string
        mask: VectorMask
        /** Position in the group's mask list: masks COMPOSE in order. */
        index: number
    }

/** Rows the panel renders, collapsed groups' children skipped. Top-down
 *  (Figma); paint order is the reverse. */
export function flattenVisibleRows(
    tree: readonly FrameTreeNode[],
    collapsed: ReadonlySet<string>,
    depth = 0,
    parentId?: string,
): FrameTreeRow[] {
    const out: FrameTreeRow[] = []
    for (let i = tree.length - 1; i >= 0; i--) {
        const n = tree[i]
        out.push({ id: n.id, kind: n.kind, depth, parentId, node: n })
        if (n.kind === "group" && !collapsed.has(n.id)) {
            // Masks first, ABOVE the members they clip: that is the order they
            // compose in, and the panel reads top-down.
            for (let i = 0; i < (n.group?.masks?.length ?? 0); i++) {
                const mask = n.group!.masks![i]
                out.push({ id: mask.id, kind: "mask", depth: depth + 1, parentId: n.id, mask, index: i })
            }
            out.push(...flattenVisibleRows(n.children, collapsed, depth + 1, n.id))
        }
    }
    return out
}

/** Direct children of `parentId` (undefined = top-level under the frame). */
function childrenOf(tree: readonly FrameTreeNode[], parentId: string | undefined): FrameTreeNode[] {
    if (parentId === undefined) return [...tree]
    const find = (nodes: readonly FrameTreeNode[]): FrameTreeNode[] | null => {
        for (const n of nodes) {
            if (n.kind === "group") {
                if (n.id === parentId) return n.children
                const r = find(n.children)
                if (r) return r
            }
        }
        return null
    }
    return find(tree) ?? []
}

/** True when `groupId` is `nodeId` or contains it (so a group can't be dropped
 *  into its own subtree). */
export function isSelfOrDescendant(tree: readonly FrameTreeNode[], groupId: string, nodeId: string): boolean {
    if (groupId === nodeId) return true
    const find = (nodes: readonly FrameTreeNode[]): FrameTreeNode | null => {
        for (const n of nodes) {
            if (n.id === groupId) return n
            if (n.kind === "group") { const r = find(n.children); if (r) return r }
        }
        return null
    }
    const g = find(tree)
    if (!g || g.kind !== "group") return false
    const walk = (nodes: readonly FrameTreeNode[]): boolean =>
        nodes.some(n => n.id === nodeId || (n.kind === "group" && walk(n.children)))
    return walk(g.children)
}

function midOrder(prev: number | undefined, next: number | undefined): number {
    if (prev !== undefined && next !== undefined) return (prev + next) / 2
    if (prev !== undefined) return prev + 1
    if (next !== undefined) return next - 1
    return 0
}

/** Resolve a drag-drop (hovered row + zone) into the reparent target for the
 *  dragged item: the new parentId (undefined = top-level) and a fractional
 *  order. Returns null for an invalid drop (onto itself / into its own
 *  subtree). `into` is only honored for group rows. */
export function computeDropTarget(
    tree: readonly FrameTreeNode[],
    rows: readonly FrameTreeRow[],
    index: number,
    zone: "before" | "into" | "after",
    draggedId: string,
): { parentId: string | undefined; order: number } | null {
    const target = rows[index]
    if (!target) return null
    if (target.id === draggedId) return null

    if (zone === "into" && target.kind === "group") {
        if (isSelfOrDescendant(tree, draggedId, target.id)) return null
        const kids = childrenOf(tree, target.id).filter(k => k.id !== draggedId)
        const lastOrder = kids.length > 0 ? kids[kids.length - 1].order : undefined
        return { parentId: target.id, order: midOrder(lastOrder, undefined) }
    }

    // before / after: sibling of the target row.
    const parentId = target.parentId
    if (parentId !== undefined && isSelfOrDescendant(tree, draggedId, parentId)) return null
    const siblings = childrenOf(tree, parentId).filter(s => s.id !== draggedId)
    const tIdx = siblings.findIndex(s => s.id === target.id)
    if (tIdx === -1) {
        // Target was the dragged item's only sibling; drop at end.
        const lastOrder = siblings.length > 0 ? siblings[siblings.length - 1].order : undefined
        return { parentId, order: midOrder(lastOrder, undefined) }
    }
    // The rows list front-most first: above a row is in front of it, a later
    // sibling in paint order.
    const insertAt = zone === "before" ? tIdx + 1 : tIdx
    return { parentId, order: midOrder(siblings[insertAt - 1]?.order, siblings[insertAt]?.order) }
}
