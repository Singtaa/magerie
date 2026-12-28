// The Frame's share of the graph reducer: its members (paths, images, texts,
// groups and their masks), their membership and the Frame's own size.
// applyGraphAction hands it every action it does not reduce itself, so the two
// stay one pure reducer, the board's and the MCP stored-graph editor's alike.

import type { Graph, NodeGraphAction } from "../types"
import type { VectorFrameParams } from "../../node-types"
import { completeAnnotations } from "../../graph-model"
import { restDrawnAnchors } from "../../pipeline-core"
import { applyGraphAction } from "../applyGraphAction"
import { applyJointTransform } from "./frameJointTransform"
import { pruneKeyTracks } from "./frameKeyframes"
import { applyHideLock } from "./frameMemberFlags"
import { applyItemOrders } from "./frameMemberOrder"
import { applyMemberSizes } from "./frameMemberSize"
import { pruneStateOverrides } from "./frameStates"
import { pathWithArc } from "./pathArc"
import { applyPasteMembers, withoutMembers } from "./vectorClipboard"
import { applyDuplicateMembers } from "./vectorDuplicate"
import {
    applyCreateVectorGroup, applyReexpression, applyRemoveVectorGroup, applyReparentVectorItem, applySetVectorGroupProps,
    applyUngroupVectorGroup, moveItemsToFrames, reexpressEdit, withFlipX, withRestOpacity,
} from "./vectorFrameOps"
import { applyFrameScalePlan, planFrameScale } from "./vectorFrameScale"
import type { Reexpression, VectorAnnoState } from "./types"

/**
 * Every membership mutation funnels through here so animation data never keeps
 * orphan member keys. `frameIds`: frames whose member set may have changed.
 */
function pruneFrameOverrides(graph: Graph, frameIds: Iterable<string>): Graph {
    const ids = new Set(frameIds)
    if (ids.size === 0) return graph
    let changed = false
    const nodes = graph.nodes.map(n => {
        if (n.type !== "vectorFrame" || !ids.has(n.id)) return n
        const live = new Set<string>()
        for (const p of graph.annotations?.paths ?? []) if (p.frameId === n.id) live.add(p.id)
        for (const el of graph.annotations?.images ?? []) if (el.frameId === n.id) live.add(el.id)
        for (const t of graph.annotations?.texts ?? []) if (t.frameId === n.id) live.add(t.id)
        // A group's own track and state overrides (#993).
        for (const g of graph.annotations?.groups ?? []) if (g.frameId === n.id) live.add(g.id)
        const before = (n.params ?? {}) as unknown as VectorFrameParams
        const after = pruneKeyTracks(pruneStateOverrides(before, live), live)
        if (after === before) return n
        changed = true
        return { ...n, params: after as unknown as Record<string, unknown> }
    })
    return changed ? { ...graph, nodes } : graph
}

/** The Frame an element sits in before a reparent moves it. */
function findMemberFrameId(graph: Graph, kind: "path" | "image" | "text" | "group", id: string): string | undefined {
    const a = graph.annotations
    const list: readonly { id: string; frameId?: string }[] =
        kind === "path" ? a?.paths ?? [] : kind === "image" ? a?.images ?? [] : kind === "text" ? a?.texts ?? [] : a?.groups ?? []
    return list.find(x => x.id === id)?.frameId
}

/**
 * A group op's lists with the edit's re-expression on them (#993): the one
 * the action carries, or computed the same way for an action that has none,
 * so nothing moves on screen. The Frame's re-expressed params land in the
 * same graph: one action, one history entry. A move between Frames (#997)
 * re-expresses across them, and every Frame it touched takes its params.
 */
function reexpressed(
    graph: Graph, frameId: string | undefined, r: VectorAnnoState, carried: Reexpression | undefined,
    build: (out: Required<VectorAnnoState>) => Graph,
): Graph {
    const a = graph.annotations
    const before = { paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }
    const lists = { paths: r.paths, groups: r.groups, images: r.images ?? before.images, texts: r.texts ?? before.texts }
    const node = frameId ? graph.nodes.find(n => n.id === frameId && n.type === "vectorFrame") : undefined
    const re = carried ?? reexpressEdit(graph.nodes, node, before, lists)
    const next = build(applyReexpression(lists, re))
    const params = new Map<string, VectorFrameParams>()
    if (re.frameParams && node) params.set(node.id, re.frameParams)
    for (const [id, fp] of Object.entries(re.frameParamsById ?? {})) params.set(id, fp)
    if (params.size === 0) return next
    return { ...next, nodes: next.nodes.map(n => params.has(n.id) ? { ...n, params: params.get(n.id) as unknown as Record<string, unknown> } : n) }
}

/** A group op's result back into the annotations; images and texts only
 *  where the graph has them, so a doc without them saves without them. */
function withMemberLists(a: Graph["annotations"], r: Required<VectorAnnoState>): NonNullable<Graph["annotations"]> {
    return {
        ...completeAnnotations(a),
        paths: r.paths,
        groups: r.groups,
        ...(a?.images ? { images: r.images } : {}),
        ...(a?.texts ? { texts: r.texts } : {}),
    }
}

/**
 * Window-resize: the world size changes, members stay put, and an explicit
 * output resolution scales proportionally, keeping pixels per unit. Legacy
 * frames (no explicit output) derive it from width * pixelRatio.
 */
export function resizeFrameParams(params: unknown, w: number, h: number): Record<string, unknown> {
    const p = (params ?? {}) as Record<string, unknown>
    const next: Record<string, unknown> = { ...p, width: w, height: h }
    const oldW = typeof p.width === "number" && p.width > 0 ? p.width : w
    const oldH = typeof p.height === "number" && p.height > 0 ? p.height : h
    if (typeof p.outputWidth === "number" && typeof p.outputHeight === "number" && p.outputWidth > 0 && p.outputHeight > 0) {
        next.outputWidth = Math.max(1, Math.round(p.outputWidth * (w / oldW)))
        next.outputHeight = Math.max(1, Math.round(p.outputHeight * (h / oldH)))
    }
    return next
}

/** The Path tool's default ink: a mask has no paint of its own. */
const DEFAULT_RELEASED_MASK_STROKE = "#f5f5f5"

/** A Frame action reduced; undefined for any other action. */
export function applyFrameAction(graph: Graph, action: NodeGraphAction): Graph | undefined {
    switch (action.type) {
        case "addFrameImage": {
            const existing = graph.annotations?.images ?? []
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    images: [...existing, action.element],
                },
            }
        }

        case "updateFrameImage": {
            const existing = graph.annotations?.images ?? []
            let changed = false
            const next = existing.map(el => {
                if (el.id !== action.elementId) return el
                changed = true
                return withFlipX({
                    ...el,
                    x: action.x, y: action.y, width: action.width, height: action.height,
                    ...(action.rotation !== undefined ? { rotation: action.rotation } : {}),
                }, action.flipX)
            })
            if (!changed) return graph
            return {
                ...graph,
                annotations: { ...completeAnnotations(graph.annotations), images: next },
            }
        }

        case "removeFrameImage": {
            const existing = graph.annotations?.images ?? []
            const removed = existing.find(el => el.id === action.elementId)
            const next = existing.filter(el => el.id !== action.elementId)
            if (next.length === existing.length) return graph
            return pruneFrameOverrides({
                ...graph,
                annotations: { ...completeAnnotations(graph.annotations), images: next },
            }, removed ? [removed.frameId] : [])
        }

        case "addVectorPath": {
            // Annotations requires strokes.
            const existingStrokes = graph.annotations?.strokes ?? []
            const existingPaths = graph.annotations?.paths ?? []
            return {
                ...graph,
                annotations: {
                    ...graph.annotations,
                    strokes: existingStrokes,
                    paths: [...existingPaths, action.path],
                },
            }
        }

        case "updateVectorPath": {
            const existingPaths = graph.annotations?.paths ?? []
            const was = existingPaths.find(p => p.id === action.pathId)
            if (!was) return graph
            const moved = existingPaths.map(p => {
                if (p.id !== action.pathId) return p
                if (action.rotation === undefined) return { ...p, anchors: action.anchors }
                const next = { ...p, anchors: action.anchors, rotation: action.rotation ?? undefined }
                if (action.rotation === null) delete next.rotation
                return next
            })
            const withMoved: Graph = { ...graph, annotations: { ...completeAnnotations(graph.annotations), paths: moved } }
            if (action.setFrameId === undefined) return withMoved
            // A whole-path drag in, out or across folds in the membership:
            // top level where it lands, drawn where it was dropped (#997).
            const next = moved.map(p => {
                if (p.id !== action.pathId) return p
                const rest = { ...p }
                delete rest.parentId
                if (action.setFrameId) rest.frameId = action.setFrameId
                else delete rest.frameId
                return rest
            })
            const a = withMoved.annotations
            const lists = { paths: next, groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }
            return reexpressed(withMoved, was.frameId, lists, action.reexpressed, out => ({ ...withMoved, annotations: withMemberLists(a, out) }))
        }

        case "removeVectorPath": {
            const existingPaths = graph.annotations?.paths ?? []
            const removed = existingPaths.find(p => p.id === action.pathId)
            const next = existingPaths.filter(p => p.id !== action.pathId)
            if (next.length === existingPaths.length) return graph
            return pruneFrameOverrides({
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: next,
                },
            }, removed?.frameId ? [removed.frameId] : [])
        }

        case "removeVectorPaths": {
            const existingPaths = graph.annotations?.paths ?? []
            if (existingPaths.length === 0 || action.pathIds.length === 0) return graph
            const idSet = new Set(action.pathIds)
            const next = existingPaths.filter(p => !idSet.has(p.id))
            if (next.length === existingPaths.length) return graph
            const frames = existingPaths.filter(p => idSet.has(p.id) && p.frameId).map(p => p.frameId as string)
            return pruneFrameOverrides({
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: next,
                },
            }, frames)
        }

        case "setVectorPathStyles": {
            const existingPaths = graph.annotations?.paths ?? []
            if (existingPaths.length === 0 || action.pathIds.length === 0) return graph
            const idSet = new Set(action.pathIds)
            let changed = false
            const next = existingPaths.map(p => {
                if (!idSet.has(p.id)) return p
                changed = true
                return { ...p, style: { ...p.style, ...action.patch } }
            })
            if (!changed) return graph
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: next,
                },
            }
        }

        case "setVectorPathStyle": {
            const existingPaths = graph.annotations?.paths ?? []
            let changed = false
            const next = existingPaths.map(p => {
                if (p.id !== action.pathId) return p
                changed = true
                return { ...p, style: action.style }
            })
            if (!changed) return graph
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: next,
                },
            }
        }

        case "setVectorFrameSize": {
            // Rect and Size params in one undo entry.
            const w = Math.max(1, Math.round(action.width))
            const h = Math.max(1, Math.round(action.height))
            let changed = false
            const nodes = graph.nodes.map(n => {
                if (n.id !== action.nodeId) return n
                const params = (n.params ?? {}) as Record<string, unknown>
                if (n.width === w && n.height === h && params.width === w && params.height === h) return n
                changed = true
                return { ...n, width: w, height: h, params: resizeFrameParams(n.params, w, h) }
            })
            if (!changed) return graph
            return { ...graph, nodes }
        }

        case "scaleVectorFrame": {
            // Frame and members scale; output resolution is kept.
            const plan = planFrameScale(graph, action.nodeId, action.scale, action.anchor ?? "topLeft")
            if (!plan) return graph
            return applyFrameScalePlan(graph, plan)
        }

        case "setVectorFrameOutputSize": {
            const ow = Math.max(1, Math.round(action.outputWidth))
            const oh = Math.max(1, Math.round(action.outputHeight))
            let changed = false
            const nodes = graph.nodes.map(n => {
                if (n.id !== action.nodeId) return n
                const params = (n.params ?? {}) as Record<string, unknown>
                if (params.outputWidth === ow && params.outputHeight === oh) return n
                changed = true
                return { ...n, params: { ...params, outputWidth: ow, outputHeight: oh } }
            })
            if (!changed) return graph
            return { ...graph, nodes }
        }

        case "reparentVectorItem": {
            const r = applyReparentVectorItem(graph.annotations?.paths ?? [], graph.annotations?.groups ?? [], action, graph.annotations?.images ?? [], graph.annotations?.texts ?? [])
            const frameId = findMemberFrameId(graph, action.kind, action.id)
            return reexpressed(graph, frameId, r, action.reexpressed, out => ({ ...graph, annotations: { ...completeAnnotations(graph.annotations), paths: out.paths, groups: out.groups, ...(r.images ? { images: out.images } : {}), ...(r.texts ? { texts: out.texts } : {}) } }))
        }

        case "moveVectorItemsToFrames": {
            const a = graph.annotations
            const r = moveItemsToFrames({ paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }, action.items)
            return reexpressed(graph, undefined, r, action.reexpressed, out => ({ ...graph, annotations: withMemberLists(a, out) }))
        }

        case "createVectorGroup": {
            const a = graph.annotations
            const r = applyCreateVectorGroup(a?.paths ?? [], a?.groups ?? [], action, a?.images ?? [], a?.texts ?? [])
            return reexpressed(graph, action.group.frameId, r, action.reexpressed, out => ({ ...graph, annotations: withMemberLists(a, out) }))
        }

        case "ungroupVectorGroup": {
            const a = graph.annotations
            const r = applyUngroupVectorGroup(a?.paths ?? [], a?.groups ?? [], action.groupId, a?.images ?? [], a?.texts ?? [])
            const frameId = a?.groups?.find(g => g.id === action.groupId)?.frameId
            return reexpressed(graph, frameId, r, action.reexpressed, out => ({ ...graph, annotations: withMemberLists(a, out) }))
        }

        case "removeVectorGroup": {
            const a = graph.annotations
            const ids = action.groupIds ?? [action.groupId]
            const frameIds = [...new Set((a?.groups ?? []).filter(g => ids.includes(g.id)).map(g => g.frameId))]
            if (frameIds.length === 0) return graph
            const r = applyRemoveVectorGroup(a?.paths ?? [], a?.groups ?? [], ids, a?.images ?? [], a?.texts ?? [])
            return pruneFrameOverrides({ ...graph, annotations: withMemberLists(a, r) }, frameIds)
        }

        case "duplicateFrameMembers":
            return applyDuplicateMembers(graph, action.ids, action.newIds, action.place, action.offset)

        case "removeFrameMembers": {
            const r = withoutMembers(graph, action.ids)
            return pruneFrameOverrides(r.graph, r.frameIds)
        }

        case "pasteFrameMembers":
            return applyPasteMembers(graph, action.clip, action.newIds, action.frameId, action.offset)?.graph ?? graph

        case "setVectorGroupProps": {
            const nextGroups = applySetVectorGroupProps(graph.annotations?.groups ?? [], action)
            return { ...graph, annotations: { ...completeAnnotations(graph.annotations), paths: graph.annotations?.paths ?? [], groups: nextGroups } }
        }

        case "setVectorMemberBlend": {
            const ids = new Set(action.memberIds)
            if (ids.size === 0) return graph
            const a = graph.annotations
            // "normal" is stored as ABSENT, so it serialises like no blend.
            const set = <T extends { id: string }>(list: readonly T[] | undefined) =>
                (list ?? []).map(m => {
                    if (!ids.has(m.id)) return m
                    if (action.blendMode === "normal") { const { blendMode: _d, ...rest } = m as T & { blendMode?: string }; return rest as T }
                    return { ...m, blendMode: action.blendMode }
                })
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(a),
                    paths: set(a?.paths),
                    images: set(a?.images),
                    texts: set(a?.texts),
                },
            }
        }

        case "reorderVectorItems": {
            if (action.items.length === 0) return graph
            const a = graph.annotations
            const out = applyItemOrders({ paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }, action.items)
            return { ...graph, annotations: withMemberLists(a, out) }
        }

        case "transformFrameMembers":
            return applyJointTransform(graph, action.items, action.m)

        // The flags, then each animated Frame's eye write folded through
        // paramChange, so it reduces like one.
        case "hideLockVectorItems": {
            const a = graph.annotations
            const r = applyHideLock({ paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }, graph.nodes, action)
            let g: Graph = { ...graph, annotations: withMemberLists(a, r.lists) }
            for (const w of r.frameWrites) g = applyGraphAction(g, { type: "paramChange", nodeId: w.nodeId, paramKey: w.paramKey, value: w.value, interim: false })
            return g
        }

        case "setVectorPathArc": {
            const paths = graph.annotations?.paths ?? []
            const next = paths.map(p => (p.id === action.pathId ? pathWithArc(p, action.arc) ?? p : p))
            return { ...graph, annotations: { ...completeAnnotations(graph.annotations), paths: next } }
        }

        case "setVectorMemberSizes": {
            if (action.writes.length === 0) return graph
            const a = graph.annotations
            const out = applyMemberSizes({ paths: a?.paths ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }, action.writes)
            return { ...graph, annotations: { ...completeAnnotations(a), ...out } }
        }

        case "setVectorMemberOpacity": {
            const to = action.opacities
            if (Object.keys(to).length === 0) return graph
            const a = graph.annotations
            const set = <T extends { id: string; opacity?: number }>(list: readonly T[] | undefined) =>
                (list ?? []).map(m => to[m.id] !== undefined ? withRestOpacity(m, to[m.id]) : m)
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(a),
                    paths: set(a?.paths),
                    images: set(a?.images),
                    texts: set(a?.texts),
                },
            }
        }

        case "setVectorMemberName": {
            const a = graph.annotations
            const set = <T extends { id: string; name?: string }>(list: readonly T[] | undefined) =>
                (list ?? []).map(m => m.id === action.memberId ? { ...m, name: action.name } : m)
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(a),
                    paths: set(a?.paths),
                    images: set(a?.images),
                    texts: set(a?.texts),
                },
            }
        }

        // A mask is not a member: no member row, no frameId, no selection.
        // It lives on its group, and every edit replaces that group's list.
        case "setVectorMasks": {
            const groups = graph.annotations?.groups ?? []
            if (!groups.some(g => g.id === action.groupId)) return graph
            const nextGroups = groups.map(g => {
                if (g.id !== action.groupId) return g
                if (action.masks.length === 0) {
                    // Drop the key, not [], so round trips stay exact.
                    const { masks: _drop, ...rest } = g
                    return rest
                }
                return { ...g, masks: action.masks }
            })
            return { ...graph, annotations: { ...completeAnnotations(graph.annotations), paths: graph.annotations?.paths ?? [], groups: nextGroups } }
        }

        case "convertPathToMask": {
            const paths = graph.annotations?.paths ?? []
            const groups = graph.annotations?.groups ?? []
            const path = paths.find(p => p.id === action.pathId)
            if (!path || !groups.some(g => g.id === action.groupId)) return graph
            // Mask geometry is world space, like a member's, and has no
            // turn: a turned path's mask is where it drew.
            const mask = {
                id: action.maskId,
                anchors: restDrawnAnchors(path),
                closed: path.closed,
                mode: action.mode,
            }
            const nextGroups = groups.map(g => g.id === action.groupId
                ? { ...g, masks: [...(g.masks ?? []), mask] }
                : g)
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: paths.filter(p => p.id !== action.pathId),
                    groups: nextGroups,
                },
            }
        }

        case "releaseMaskToPath": {
            const groups = graph.annotations?.groups ?? []
            const group = groups.find(g => g.id === action.groupId)
            const mask = group?.masks?.find(m => m.id === action.maskId)
            if (!group || !mask) return graph
            const paths = graph.annotations?.paths ?? []
            // Same group; a mask has no paint, so it gets the default.
            const restored = {
                id: action.pathId,
                anchors: mask.anchors,
                closed: mask.closed,
                style: { fill: "none", stroke: DEFAULT_RELEASED_MASK_STROKE, strokeWidth: 2 },
                frameId: group.frameId,
                parentId: group.id,
            }
            const remaining = (group.masks ?? []).filter(m => m.id !== action.maskId)
            const nextGroups = groups.map(g => {
                if (g.id !== action.groupId) return g
                if (remaining.length === 0) { const { masks: _drop, ...rest } = g; return rest }
                return { ...g, masks: remaining }
            })
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: [...paths, restored],
                    groups: nextGroups,
                },
            }
        }

        case "setVectorPathFrame": {
            // Clearing drops the key, so round trips stay exact. No-op (and
            // no history entry) when already in that state.
            const existingPaths = graph.annotations?.paths ?? []
            const nextFrameId = action.frameId ?? undefined
            let changed = false
            const next = existingPaths.map(p => {
                if (p.id !== action.pathId) return p
                if (p.frameId === nextFrameId) return p
                changed = true
                if (nextFrameId === undefined) {
                    const rest = { ...p }
                    delete rest.frameId
                    return rest
                }
                return { ...p, frameId: nextFrameId }
            })
            if (!changed) return graph
            const previousFrame = existingPaths.find(p => p.id === action.pathId)?.frameId
            return pruneFrameOverrides({
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    paths: next,
                },
            }, previousFrame ? [previousFrame] : [])
        }

        case "addTextObject": {
            // As addVectorPath: a complete annotations object.
            const existingTexts = graph.annotations?.texts ?? []
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    texts: [...existingTexts, action.text],
                },
            }
        }

        case "updateTextObject": {
            const existingTexts = graph.annotations?.texts ?? []
            let changed = false
            const next = existingTexts.map(t => {
                if (t.id !== action.textId) return t
                changed = true
                const patched = { ...t }
                if (action.x !== undefined) patched.x = action.x
                if (action.y !== undefined) patched.y = action.y
                if (action.text !== undefined) patched.text = action.text
                if (action.maxWidth !== undefined) patched.maxWidth = action.maxWidth
                if (action.boxHeight !== undefined) patched.boxHeight = action.boxHeight
                if (action.rotation !== undefined) patched.rotation = action.rotation
                if (action.fontSize !== undefined) patched.fontSize = action.fontSize
                return withFlipX(patched, action.flipX)
            })
            if (!changed) return graph
            const withMoved: Graph = { ...graph, annotations: { ...completeAnnotations(graph.annotations), texts: next } }
            if (action.setFrameId === undefined) return withMoved
            // A drag in, out or across Frames is one undo entry: top level
            // where it lands, drawn where it was dropped (#997).
            const was = existingTexts.find(t => t.id === action.textId)!
            const joined = next.map(t => {
                if (t.id !== action.textId) return t
                const rest = { ...t }
                delete rest.parentId
                delete rest.order
                if (action.setFrameId) rest.frameId = action.setFrameId
                else delete rest.frameId
                return rest
            })
            const a = withMoved.annotations
            const lists = { paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: joined }
            return reexpressed(withMoved, was.frameId, lists, action.reexpressed, out => ({ ...withMoved, annotations: withMemberLists(a, out) }))
        }

        case "setTextObjectStyle": {
            const existingTexts = graph.annotations?.texts ?? []
            let changed = false
            const next = existingTexts.map(t => {
                if (t.id !== action.textId) return t
                changed = true
                return { ...t, ...action.style }
            })
            if (!changed) return graph
            return {
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    texts: next,
                },
            }
        }

        case "removeTextObject": {
            const existingTexts = graph.annotations?.texts ?? []
            const removed = existingTexts.find(t => t.id === action.textId)
            const next = existingTexts.filter(t => t.id !== action.textId)
            if (next.length === existingTexts.length) return graph
            return pruneFrameOverrides({
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    texts: next,
                },
            }, removed?.frameId ? [removed.frameId] : [])
        }

        case "removeTextObjects": {
            const existingTexts = graph.annotations?.texts ?? []
            if (existingTexts.length === 0 || action.textIds.length === 0) return graph
            const idSet = new Set(action.textIds)
            const next = existingTexts.filter(t => !idSet.has(t.id))
            if (next.length === existingTexts.length) return graph
            const frames = existingTexts.filter(t => idSet.has(t.id) && t.frameId).map(t => t.frameId as string)
            return pruneFrameOverrides({
                ...graph,
                annotations: {
                    ...completeAnnotations(graph.annotations),
                    texts: next,
                },
            }, frames)
        }

        default:
            return undefined
    }
}
