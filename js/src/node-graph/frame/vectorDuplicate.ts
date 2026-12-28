// Duplicate Frame members and groups (Figma's Alt-drag and Cmd+D): each copy
// sits beside its original in the same parent, so it keeps the group chain,
// then moves by an optional world offset; a group's subtree, state overrides
// and key tracks come along under the new ids. Pure: the
// `duplicateFrameMembers` reducer case. A paste composes on it: duplicate,
// reparent, move.

import type { Graph } from "../types"
import type { VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import { buildFrameTree, type FrameTreeNode } from "./vectorFrameTree"
import { memberDeltaToStored, type MemberChainSources } from "./frameMemberChain"

type Anno = NonNullable<Graph["annotations"]>
type Element = VectorPath | VectorGroup | FrameImageElement | TextObject
type Kind = "paths" | "groups" | "images" | "texts"

const KINDS: readonly Kind[] = ["paths", "groups", "images", "texts"]

function elements(a: Anno | undefined): Map<string, { kind: Kind; el: Element }> {
    const out = new Map<string, { kind: Kind; el: Element }>()
    for (const kind of KINDS) for (const el of (a?.[kind] ?? []) as Element[]) out.set(el.id, { kind, el })
    return out
}

/** The roots `ids` copies (one inside another root's group comes with it) and
 *  every element copied: the roots and their groups' subtrees. */
function copySet(a: Anno | undefined, ids: readonly string[]) {
    const byId = elements(a)
    const asked = new Set(ids.filter(id => byId.get(id)?.el.frameId))
    const under = (id: string) => {
        const seen = new Set<string>()
        for (let p = byId.get(id)?.el.parentId; p && !seen.has(p); p = byId.get(p)?.el.parentId) {
            if (asked.has(p)) return true
            seen.add(p)
        }
        return false
    }
    const roots = [...asked].filter(id => !under(id))
    const kids = new Map<string, string[]>()
    for (const { el } of byId.values()) if (el.parentId) kids.set(el.parentId, [...(kids.get(el.parentId) ?? []), el.id])
    const copied = new Set<string>()
    const visit = (id: string) => {
        if (copied.has(id)) return
        copied.add(id)
        for (const k of kids.get(id) ?? []) visit(k)
    }
    roots.forEach(visit)
    return { byId, roots, copied: [...copied] }
}

/** A new id for every element duplicating `ids` copies. */
export function duplicateIdMap(a: Anno | undefined, ids: readonly string[], mint: (id: string) => string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const id of copySet(a, ids).copied) out[id] = mint(id)
    return out
}

function childrenIn(tree: readonly FrameTreeNode[], parentId: string | undefined): readonly FrameTreeNode[] | null {
    if (!parentId) return tree
    for (const n of tree) {
        if (n.kind !== "group") continue
        if (n.id === parentId) return n.children
        const found = childrenIn(n.children, parentId)
        if (found) return found
    }
    return null
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

function copyKeys(params: VectorFrameParams, newIds: Record<string, string>, copied: readonly string[]): VectorFrameParams {
    let next = params
    if (params.states?.some(s => copied.some(id => s.overrides[id]))) {
        next = {
            ...next,
            states: params.states.map(s => {
                const add = copied.filter(id => s.overrides[id])
                if (add.length === 0) return s
                const overrides = { ...s.overrides }
                for (const id of add) overrides[newIds[id]] = clone(s.overrides[id])
                return { ...s, overrides }
            }),
        }
    }
    const kf = params.keyframes
    if (kf && copied.some(id => kf.tracks[id])) {
        const tracks = { ...kf.tracks }
        for (const id of copied) if (kf.tracks[id]) tracks[newIds[id]] = clone(kf.tracks[id])
        next = { ...next, keyframes: { ...kf, tracks } }
    }
    return next
}

/** `el` moved by a world delta, through its group chain; a folder group
 *  moves its children instead (it has no transform to take it). */
function shift(src: MemberChainSources, el: Element, dx: number, dy: number, out: Map<string, Element>) {
    const d = memberDeltaToStored(src, el, dx, dy)
    if ("anchors" in el) out.set(el.id, { ...el, anchors: el.anchors.map(a => ({ ...a, x: a.x + d.dx, y: a.y + d.dy })) })
    else if ("x" in el) out.set(el.id, { ...el, x: el.x + d.dx, y: el.y + d.dy })
    else if (el.transform) {
        const t = el.transform
        out.set(el.id, { ...el, transform: { ...t, translate: { x: t.translate.x + d.dx, y: t.translate.y + d.dy } } })
    } else {
        for (const kind of KINDS) for (const c of src[kind] as readonly Element[]) if (c.parentId === el.id) shift(src, c, dx, dy, out)
    }
}

/** The fields a copy may differ in and still draw as its source does. */
const OWN_FIELDS = new Set(["id", "parentId", "name", "order"])

/** True when `copyId` draws as `sourceId` moved by the world `offset` and
 *  nothing else: each element of its subtree the same, only further along.
 *  The one edit a Cmd+D repeats, as Figma does; a resize, a turn or an
 *  arc's Start is no step. */
export function isMovedCopy(graph: Graph, sourceId: string, copyId: string, offset: { dx: number; dy: number }): boolean {
    const a = graph.annotations
    const source = copySet(a, [sourceId]), copy = copySet(a, [copyId])
    const root = source.byId.get(sourceId)?.el
    if (!root || !copy.byId.get(copyId) || source.copied.length !== copy.copied.length) return false
    const src: MemberChainSources = { nodes: graph.nodes, paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }
    const moved = new Map<string, Element>()
    shift(src, root, offset.dx, offset.dy, moved)
    // Rounded: a drag and this shift reach the same point by other sums.
    const drawn = (el: Element) => JSON.stringify(el, (k, v) => (OWN_FIELDS.has(k) ? undefined : typeof v === "number" ? Math.round(v * 1e4) / 1e4 : v))
    const want = source.copied.map(id => drawn(moved.get(id) ?? source.byId.get(id)!.el)).sort()
    const have = copy.copied.map(id => drawn(copy.byId.get(id)!.el)).sort()
    return want.every((s, i) => s === have[i])
}

/**
 * Copies of `ids` beside their originals: `"above"` (Cmd+D) or `"below"`
 * (Alt-drag: the original moves on, over its copy), then moved by `offset`
 * (world units). Each root's parent gets fresh whole-number orders for its
 * children. Unknown ids are skipped; a missing or taken new id leaves the
 * graph as it is.
 */
export function applyDuplicateMembers(graph: Graph, ids: readonly string[], newIds: Record<string, string>, place: "above" | "below", offset?: { dx: number; dy: number }): Graph {
    const a = graph.annotations
    const { byId, roots, copied } = copySet(a, ids)
    if (copied.length === 0 || copied.some(id => !newIds[id] || byId.has(newIds[id]))) return graph

    const lists: Record<Kind, Element[]> = { paths: [...(a?.paths ?? [])], groups: [...(a?.groups ?? [])], images: [...(a?.images ?? [])], texts: [...(a?.texts ?? [])] }
    const order = new Map<string, number>()
    const parents = new Set<string>()
    for (const id of roots) {
        const el = byId.get(id)!.el
        const key = `${el.frameId}\u0000${el.parentId ?? ""}`
        if (parents.has(key)) continue
        parents.add(key)
        const tree = buildFrameTree(el.frameId!, a?.paths ?? [], a?.groups ?? [], a?.images ?? [], a?.texts ?? [])
        const seq: string[] = []
        for (const s of childrenIn(tree, el.parentId) ?? []) {
            const copy = roots.includes(s.id) ? newIds[s.id] : undefined
            if (copy && place === "below") seq.push(copy)
            seq.push(s.id)
            if (copy && place === "above") seq.push(copy)
        }
        seq.forEach((sid, i) => order.set(sid, i))
    }
    const reorder = <T extends Element>(el: T): T => (order.has(el.id) && order.get(el.id) !== el.order ? { ...el, order: order.get(el.id) } : el)
    for (const kind of KINDS) lists[kind] = lists[kind].map(reorder)
    for (const id of copied) {
        const { kind, el } = byId.get(id)!
        const parentId = el.parentId && newIds[el.parentId] ? newIds[el.parentId] : el.parentId
        lists[kind].push(reorder({ ...clone(el), id: newIds[id], ...(parentId ? { parentId } : {}) }))
    }
    if (offset && (offset.dx !== 0 || offset.dy !== 0)) {
        const src: MemberChainSources = { nodes: graph.nodes, paths: lists.paths as VectorPath[], groups: lists.groups as VectorGroup[], images: lists.images as FrameImageElement[], texts: lists.texts as TextObject[] }
        const all = new Map<string, Element>()
        for (const kind of KINDS) for (const el of lists[kind]) all.set(el.id, el)
        const moved = new Map<string, Element>()
        for (const id of roots) shift(src, all.get(newIds[id])!, offset.dx, offset.dy, moved)
        for (const kind of KINDS) lists[kind] = lists[kind].map(el => moved.get(el.id) ?? el)
    }

    const frames = new Set(copied.map(id => byId.get(id)!.el.frameId))
    const nodes = graph.nodes.map(n => {
        if (n.type !== "vectorFrame" || !frames.has(n.id)) return n
        const before = (n.params ?? {}) as unknown as VectorFrameParams
        const after = copyKeys(before, newIds, copied)
        return after === before ? n : { ...n, params: after as unknown as Record<string, unknown> }
    })
    // A kind the document never had stays absent, so it saves without it;
    // one the copy left alone keeps its array.
    const annotations = { ...(a ?? { strokes: [] }) } as Record<string, unknown>
    for (const kind of KINDS) {
        const before = a?.[kind] as Element[] | undefined
        const same = before && before.length === lists[kind].length && before.every((el, i) => el === lists[kind][i])
        if (!same && (before || lists[kind].length > 0)) annotations[kind] = lists[kind]
    }
    return { ...graph, nodes, annotations: annotations as unknown as Anno }
}
