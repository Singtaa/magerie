// Copy, cut and paste Frame members and groups (#1008, Figma's Cmd+C / X /
// V). A copy takes a slice of the document as it is then: the copied
// elements, the ancestor groups they are drawn through (the chain) and their
// source Frames, so a paste still works after a cut, an edit or a deleted
// Frame. A paste composes on the duplicator (vectorDuplicate): it duplicates
// inside the slice, then moves the copies into the target Frame keeping their
// drawn place, the re-expression a move between Frames makes (#997): the
// chain folds into each copy, keys carry when both Frames are in Keyframes
// and drop otherwise. On the board (no Frame) the copies are loose board
// shapes: a group lands flattened, each of its paths and texts a board shape
// with the chain folded in, in paint order, and an image stays out (images
// and groups live only in Frames). Pure: the `pasteFrameMembers` reducer case.

import type { Graph } from "../types"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import { applyDuplicateMembers, duplicateIdMap } from "./vectorDuplicate"
import { reexpressAcrossFrames, applyReexpression } from "./vectorFrameOps"
import type { MemberClip, Reexpression } from "./types"

type Element = VectorPath | VectorGroup | FrameImageElement | TextObject

/** Every id a copy of `ids` takes: the roots and their groups' subtrees. */
export function copiedIds(annotations: Graph["annotations"], ids: readonly string[]): string[] {
    return Object.keys(duplicateIdMap(annotations, ids, id => id))
}

/** The clip for `ids` (members and groups), or null when none is a Frame's. */
export function clipMembers(graph: Graph, ids: readonly string[]): MemberClip | null {
    const a = graph.annotations
    const copied = new Set(copiedIds(a, ids))
    if (copied.size === 0) return null
    const all = [...(a?.paths ?? []), ...(a?.groups ?? []), ...(a?.images ?? []), ...(a?.texts ?? [])] as Element[]
    const byId = new Map(all.map(el => [el.id, el]))
    const chain = new Set<string>()
    for (const id of copied) {
        for (let p = byId.get(id)?.parentId, n = 0; p && !copied.has(p) && !chain.has(p) && n < 64; p = byId.get(p)?.parentId, n++) chain.add(p)
    }
    const keep = <T extends Element>(list: readonly T[] | undefined): T[] => (list ?? []).filter(el => copied.has(el.id) || chain.has(el.id))
    const frameIds = new Set([...copied].map(id => byId.get(id)?.frameId))
    // The roots only: one inside a copied group comes with it and stays in it.
    const asked = new Set(ids.filter(id => copied.has(id)))
    const underAsked = (id: string) => {
        for (let p = byId.get(id)?.parentId, n = 0; p && n < 64; p = byId.get(p)?.parentId, n++) if (asked.has(p)) return true
        return false
    }
    return {
        ids: [...asked].filter(id => !underAsked(id)),
        frames: graph.nodes.filter(n => n.type === "vectorFrame" && frameIds.has(n.id)),
        paths: keep(a?.paths), groups: keep(a?.groups), images: keep(a?.images), texts: keep(a?.texts),
    }
}

/** The clip's source Frame for its first root: a paste lands at the same
 *  place in the target Frame as it had in this one. */
export function clipSourceFrame(clip: MemberClip): GraphNode | undefined {
    const first = clip.ids[0]
    const el = [...clip.paths, ...clip.groups, ...clip.images, ...clip.texts].find(e => e.id === first)
    return clip.frames.find(f => f.id === el?.frameId)
}

// Inside a paste the clip's Frames and chain groups live beside the document
// under ids nothing else can hold, and leave with the paste's result.
const SLICE = "\u0000clip\u0000"
const slice = (id: string) => SLICE + id

/** The keys and state overrides of renamed ids, under their new ids. */
function renameKeyed(params: VectorFrameParams, rename: (id: string) => string | undefined): VectorFrameParams {
    let next = params
    const kf = params.keyframes
    if (kf && Object.keys(kf.tracks).some(id => rename(id))) {
        const tracks: typeof kf.tracks = {}
        for (const [id, t] of Object.entries(kf.tracks)) tracks[rename(id) ?? id] = t
        next = { ...next, keyframes: { ...kf, tracks } }
    }
    if (params.states?.some(s => Object.keys(s.overrides).some(id => rename(id)))) {
        next = {
            ...next,
            states: params.states.map(s => {
                const overrides: typeof s.overrides = {}
                for (const [id, o] of Object.entries(s.overrides)) overrides[rename(id) ?? id] = o
                return { ...s, overrides }
            }),
        }
    }
    return next
}

/** The copies in paint order: each root in turn, a group's subtree by order
 *  within it. Groups themselves are left out (they hold, never draw). */
function paintOrder(roots: readonly string[], lists: { paths: readonly Element[]; groups: readonly Element[]; images: readonly Element[]; texts: readonly Element[] }): string[] {
    const groups = new Set(lists.groups.map(g => g.id))
    const all = [...lists.paths, ...lists.groups, ...lists.images, ...lists.texts]
    const out: string[] = []
    const walk = (id: string, depth: number) => {
        if (!groups.has(id)) { out.push(id); return }
        if (depth > 64) return
        for (const c of all.filter(el => el.parentId === id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) walk(c.id, depth + 1)
    }
    for (const id of roots) walk(id, 0)
    return out
}

/**
 * The clip pasted into `frameId`, or onto the board when it is null: copies
 * under `newIds` (one per copied id), at their drawn place in the clip's
 * source Frame moved by `offset` (world units), on top of the target's top
 * level. `imagesLeftOut` counts the images a board paste could not take.
 * Null when the target is not a Frame, the copy fails (a new id taken), or
 * nothing could land.
 */
export function applyPasteMembers(
    graph: Graph, clip: MemberClip, newIds: Record<string, string>, frameId: string | null, offset?: { dx: number; dy: number },
): { graph: Graph; reexpression: Reexpression; imagesLeftOut?: number } | null {
    const onBoard = frameId === null
    if (!onBoard && !graph.nodes.some(n => n.id === frameId && n.type === "vectorFrame")) return null
    const chain = new Set(clip.groups.map(g => g.id).filter(id => !Object.prototype.hasOwnProperty.call(newIds, id)))
    const inChain = (id: string | undefined) => (id !== undefined && chain.has(id) ? slice(id) : id)
    const lift = <T extends Element>(el: T): T => {
        const out = { ...el, frameId: slice(el.frameId!), id: inChain(el.id)! }
        if (el.parentId) out.parentId = inChain(el.parentId)
        return out
    }
    const sliceGraph: Graph = {
        nodes: clip.frames.map(f => ({
            ...f, id: slice(f.id),
            params: renameKeyed((f.params ?? {}) as unknown as VectorFrameParams, id => (chain.has(id) ? slice(id) : undefined)) as unknown as Record<string, unknown>,
        })),
        connections: [],
        annotations: { strokes: [], paths: clip.paths.map(lift), groups: clip.groups.map(lift), images: clip.images.map(lift), texts: clip.texts.map(lift) },
    }
    const dup = applyDuplicateMembers(sliceGraph, clip.ids, newIds, "above", offset)
    if (dup === sliceGraph) return null

    const copies = new Set(Object.values(newIds))
    const a = graph.annotations
    const live = { paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }
    if ([...live.paths, ...live.groups, ...live.images, ...live.texts].some(el => copies.has(el.id))) return null
    const d = dup.annotations!
    const pick = <T extends Element>(list: readonly T[] | undefined) => (list ?? []).filter(el => copies.has(el.id))
    const sliced = <T extends Element>(list: readonly T[] | undefined) => (list ?? []).filter(el => el.id.startsWith(SLICE))
    const was = { paths: pick(d.paths), groups: pick(d.groups), images: pick(d.images), texts: pick(d.texts) }

    // Joins the target's top level above what is there, in the copy order;
    // on the board every copy that can draw there is a root, in paint order.
    const roots = new Map((onBoard ? paintOrder(clip.ids.map(id => newIds[id]), was).filter(id => !was.images.some(el => el.id === id)) : clip.ids.map(id => newIds[id])).map((id, i) => [id, i]))
    if (roots.size === 0) return null
    let top = 0
    for (const el of [...live.paths, ...live.groups, ...live.images, ...live.texts] as Element[]) {
        if ((el.frameId ?? null) === frameId && !el.parentId) top = Math.max(top, (el.order ?? 0) + 1)
    }
    const join = <T extends Element>(el: T): T => {
        const i = roots.get(el.id)
        if (i === undefined) return { ...el, frameId: frameId ?? undefined }
        const { parentId: _parent, frameId: _frame, ...rest } = el
        return (onBoard ? { ...rest, order: top + i } : { ...rest, frameId, order: top + i }) as T
    }
    const before = {
        paths: [...live.paths, ...was.paths], groups: [...live.groups, ...sliced(d.groups), ...was.groups],
        images: [...live.images, ...was.images], texts: [...live.texts, ...was.texts],
    }
    const after = onBoard
        ? {
            paths: [...live.paths, ...was.paths.map(join)], groups: [...live.groups, ...sliced(d.groups)],
            images: [...live.images], texts: [...live.texts, ...was.texts.map(join)],
        }
        : {
            paths: [...live.paths, ...was.paths.map(join)], groups: [...live.groups, ...sliced(d.groups), ...was.groups.map(join)],
            images: [...live.images, ...was.images.map(join)], texts: [...live.texts, ...was.texts.map(join)],
        }
    const reexpression = reexpressAcrossFrames([...graph.nodes, ...dup.nodes], before, after)
    const out = applyReexpression(after, reexpression)
    const params = frameId === null ? undefined : reexpression.frameParamsById?.[frameId]
    const nodes = params ? graph.nodes.map(n => (n.id === frameId ? { ...n, params: params as unknown as Record<string, unknown> } : n)) : graph.nodes
    return {
        graph: {
            ...graph,
            nodes,
            annotations: {
                ...(a ?? {}), strokes: a?.strokes ?? [],
                paths: out.paths, groups: out.groups.filter(g => !g.id.startsWith(SLICE)),
                ...(a?.images || out.images.length > 0 ? { images: out.images } : {}),
                ...(a?.texts || out.texts.length > 0 ? { texts: out.texts } : {}),
            },
        },
        reexpression,
        ...(onBoard && was.images.length > 0 ? { imagesLeftOut: was.images.length } : {}),
    }
}

/** `ids` (every id, subtrees included) out of their lists. The reducer then
 *  prunes their Frames' keys and state overrides. */
export function withoutMembers(graph: Graph, ids: readonly string[]): { graph: Graph; frameIds: string[] } {
    const gone = new Set(ids)
    const a = graph.annotations
    const frameIds = new Set<string>()
    const drop = <T extends Element>(list: readonly T[] | undefined): T[] | undefined => {
        if (!list) return list
        const kept = list.filter(el => {
            if (!gone.has(el.id)) return true
            if (el.frameId) frameIds.add(el.frameId)
            return false
        })
        return kept.length === list.length ? (list as T[]) : kept
    }
    if (!a || gone.size === 0) return { graph, frameIds: [] }
    const next = { ...a, paths: drop(a.paths), groups: drop(a.groups), images: drop(a.images), texts: drop(a.texts) }
    return { graph: frameIds.size > 0 ? { ...graph, annotations: next } : graph, frameIds: [...frameIds] }
}
