// Cmd+C / X / V for Frame members and groups (#1008, Figma's). With members
// or groups selected, copy and cut take them ahead of the node clipboard, as
// Delete does; Cmd+V pastes a member copy whenever the last copy was one (one
// clipboard: memberClipboard.ts). A paste lands in the selected Frame (a
// selected Frame node, else the selected members' Frame), else the hovered
// one, else the one it came from: at the place it had in its source Frame,
// stepped by PASTE_STEP while a copy already sits exactly there (Figma's
// repeat paste), and centred when that place is off the Frame. With its
// source Frame gone it lands on the board as loose board shapes, where it was
// drawn when that place is in view and centred in the view when not (a group
// flattened, an image left out with a toast: vectorClipboard). Each paste and
// each cut is one action, one undo entry. The board applies the same reducer
// the history does (applyGraphAction), so the two can't drift.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import { generateGuid, NODE_WIDTH, NODE_HEIGHT } from "../../graph-model"
import type { GraphNode } from "../../graph-model"
import { frameElementsWorldBounds } from "../../frame-hierarchy"
import type { Graph, NodeGraphAction } from "../types"
import { applyGraphAction } from "../applyGraphAction"
import { duplicateIdMap } from "./vectorDuplicate"
import { clipMembers, clipSourceFrame, copiedIds, applyPasteMembers } from "./vectorClipboard"
import { vectorPathBounds } from "../../vector"
import { getMemberClip, setMemberClip } from "./memberClipboard"
import { clearClipboardPackage } from "../hooks/useClipboard"
import type { UseMemberDuplicateOptions } from "./useMemberDuplicate"
import type { MemberClip, Reexpression } from "./types"

/** World units a repeat paste steps down and right. */
export const PASTE_STEP = 10

export type UseMemberClipboardOptions = Pick<UseMemberDuplicateOptions,
    | "selectedVectorPathIdsRef" | "selectedFrameImageIdsRef" | "selectedTextObjectIdsRef" | "selectedFrameGroupIds"
    | "vectorPathsRef" | "frameImagesRef" | "textsRef" | "vectorGroupsRef" | "latestNodesRef" | "textRectsRef"
    | "setVectorPaths" | "setFrameImages" | "setTexts" | "setVectorGroups" | "setNodes"
    | "memberStore" | "emitAction" | "bumpVectorFrameMembership"> & {
    /** A selected Frame node is a paste's target. */
    selectedNodeIdsRef: { readonly current: ReadonlySet<string> }
    /** The pointer in world units while over the board, else null. */
    pointerWorld: () => { x: number; y: number } | null
    /** The board's size on screen, and screen to world: the view a board paste
     *  lands in. */
    containerSize: { readonly current: { width: number; height: number } }
    screenToWorld: (x: number, y: number) => { x: number; y: number }
}

export interface UseMemberClipboardResult {
    hasSelection: () => boolean
    /** Each true when it took the key. */
    copy: () => boolean
    cut: () => boolean
    paste: () => boolean
}

type Box = { minX: number; minY: number; maxX: number; maxY: number }
const sameBox = (a: Box, b: Box) => Math.abs(a.minX - b.minX) < 0.5 && Math.abs(a.minY - b.minY) < 0.5 && Math.abs(a.maxX - b.maxX) < 0.5 && Math.abs(a.maxY - b.maxY) < 0.5
const frameRect = (f: GraphNode): Box => ({ minX: f.x, minY: f.y, maxX: f.x + (f.width ?? NODE_WIDTH), maxY: f.y + (f.height ?? NODE_HEIGHT) })

/** A paste into a Frame that dropped keys, or carried some past its end, says
 *  so (#997's rule); a board paste says when images stayed out. */
function pasteToast(re: Reexpression | null, imagesLeftOut = 0): void {
    if (!magerie.progress) return
    const n = re?.keysPastEnd ?? 0
    const parts = [
        imagesLeftOut > 0 ? `${imagesLeftOut} ${imagesLeftOut === 1 ? "image stays" : "images stay"} out: images live in Frames.` : null,
        re?.droppedKeys ? "Its animation was dropped." : n > 0 ? `${n} ${n === 1 ? "key sits" : "keys sit"} past this Frame's end.` : null,
    ].filter(Boolean)
    if (parts.length === 0) return
    const label = re ? `Pasted. ${parts.join(" ")}` : `Nothing pasted: images live in Frames.`
    magerie.progress.done(magerie.progress.start(label, 1))
}

const union = (boxes: readonly Box[]): Box | null => boxes.length === 0 ? null
    : { minX: Math.min(...boxes.map(x => x.minX)), minY: Math.min(...boxes.map(x => x.minY)), maxX: Math.max(...boxes.map(x => x.maxX)), maxY: Math.max(...boxes.map(x => x.maxY)) }

export function useMemberClipboard(options: UseMemberClipboardOptions): UseMemberClipboardResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    const boardGraph = useCallback((): Graph => {
        const o = optionsRef.current
        return {
            nodes: o.latestNodesRef.current,
            connections: [],
            annotations: { strokes: [], paths: o.vectorPathsRef.current, groups: o.vectorGroupsRef.current, images: o.frameImagesRef.current, texts: o.textsRef.current },
        }
    }, [])

    /** `next` on the board, what changed only. */
    const show = useCallback((graph: Graph, next: Graph) => {
        const o = optionsRef.current
        const a = graph.annotations!, b = next.annotations!
        if (b.paths !== a.paths) o.setVectorPaths(() => b.paths ?? [])
        if (b.groups !== a.groups) o.setVectorGroups(b.groups ?? [])
        if (b.images !== a.images) o.setFrameImages(b.images ?? [])
        if (b.texts !== a.texts) o.setTexts(b.texts ?? [])
        if (next.nodes !== graph.nodes) o.setNodes(next.nodes)
        o.bumpVectorFrameMembership()
    }, [])

    const selectedIds = useCallback((): string[] => {
        const o = optionsRef.current
        return [...o.selectedVectorPathIdsRef.current, ...o.selectedFrameImageIdsRef.current, ...o.selectedTextObjectIdsRef.current, ...o.selectedFrameGroupIds]
    }, [])

    const hasSelection = useCallback(() => selectedIds().length > 0, [selectedIds])

    const copy = useCallback((): boolean => {
        const ids = selectedIds()
        if (ids.length === 0) return false
        const clip = clipMembers(boardGraph(), ids)
        if (!clip) return false
        clearClipboardPackage()
        setMemberClip(clip)
        return true
    }, [selectedIds, boardGraph])

    const cut = useCallback((): boolean => {
        const ids = selectedIds()
        if (!copy()) return false
        const o = optionsRef.current
        const graph = boardGraph()
        const action: NodeGraphAction = { type: "removeFrameMembers", ids: copiedIds(graph.annotations, ids) }
        show(graph, applyGraphAction(graph, action))
        o.memberStore.replace({})
        o.emitAction(action)
        return true
    }, [selectedIds, copy, boardGraph, show])

    const targetFrame = useCallback((graph: Graph, clip: MemberClip): GraphNode | undefined => {
        const o = optionsRef.current
        const frames = graph.nodes.filter(n => n.type === "vectorFrame")
        const picked = frames.filter(f => o.selectedNodeIdsRef.current.has(f.id))
        if (picked.length === 1) return picked[0]
        const a = graph.annotations!
        const all = [...(a.paths ?? []), ...(a.groups ?? []), ...(a.images ?? []), ...(a.texts ?? [])]
        for (const id of selectedIds()) {
            const frame = frames.find(f => f.id === all.find(el => el.id === id)?.frameId)
            if (frame) return frame
        }
        const p = o.pointerWorld()
        // Document order is paint order: the last one under the pointer is on top.
        const hovered = p ? [...frames].reverse().find(f => { const r = frameRect(f); return p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY }) : undefined
        if (hovered) return hovered
        const source = clipSourceFrame(clip)
        return source ? frames.find(f => f.id === source.id) : undefined
    }, [selectedIds])

    /** The copies as the selection, as after Cmd+D. */
    const selectCopies = useCallback((graph: Graph, copies: ReadonlySet<string>) => {
        const o = optionsRef.current
        const a = graph.annotations!
        const kindOf = (list: readonly { id: string }[]) => list.filter(el => copies.has(el.id)).map(el => el.id)
        o.memberStore.replace({ paths: kindOf(a.paths ?? []), images: kindOf(a.images ?? []), texts: kindOf(a.texts ?? []), groups: kindOf(a.groups ?? []) })
    }, [])

    /** No Frame to take it: the board, where it was drawn when that place is
     *  in view, else centred in the view; a repeat steps off a copy there. */
    const pasteOnBoard = useCallback((graph: Graph, clip: MemberClip): boolean => {
        const o = optionsRef.current
        const newIds = duplicateIdMap({ strokes: [], paths: clip.paths, groups: clip.groups, images: clip.images, texts: clip.texts }, clip.ids, () => generateGuid())
        const copies = new Set(Object.values(newIds))
        const source = clipSourceFrame(clip)
        const drawnAt = source
            ? frameElementsWorldBounds({ frame: source, paths: clip.paths, groups: clip.groups, images: clip.images, texts: clip.texts, textRect: id => o.textRectsRef.current.get(id) })
            : null
        const placed = union(clip.ids.map(id => drawnAt?.get(id)).filter((x): x is Box => !!x))
        const { width, height } = o.containerSize.current
        const tl = o.screenToWorld(0, 0), br = o.screenToWorld(width, height)
        const view = { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y }
        let offset = { dx: 0, dy: 0 }
        if (placed && !(placed.minX >= view.minX && placed.maxX <= view.maxX && placed.minY >= view.minY && placed.maxY <= view.maxY)) {
            offset = { dx: (view.minX + view.maxX - placed.minX - placed.maxX) / 2, dy: (view.minY + view.maxY - placed.minY - placed.maxY) / 2 }
        }
        let r = applyPasteMembers(graph, clip, newIds, null, offset)
        if (!r) {
            if (clip.images.length > 0) pasteToast(null, clip.images.length)
            return clip.images.length > 0
        }
        // A copy already sitting exactly there: step on, as Figma's repeat paste.
        const boardBoxes = (graph.annotations?.paths ?? []).filter(p => !p.frameId).map(p => vectorPathBounds(p)).filter((x): x is Box => !!x)
        for (let k = 1; k <= 50; k++) {
            const taken = (r.graph.annotations?.paths ?? []).some(p => {
                if (!copies.has(p.id)) return false
                const b = vectorPathBounds(p)
                return !!b && boardBoxes.some(ob => sameBox(b, ob))
            })
            if (!taken) break
            offset = { dx: offset.dx + PASTE_STEP, dy: offset.dy + PASTE_STEP }
            r = applyPasteMembers(graph, clip, newIds, null, offset)!
        }
        const action: NodeGraphAction = { type: "pasteFrameMembers", clip, newIds, frameId: null, ...(offset.dx !== 0 || offset.dy !== 0 ? { offset } : {}) }
        show(graph, r.graph)
        selectCopies(r.graph, copies)
        o.emitAction(action)
        pasteToast(r.reexpression, r.imagesLeftOut)
        return true
    }, [show, selectCopies])

    const paste = useCallback((): boolean => {
        const clip = getMemberClip()
        if (!clip) return false
        const o = optionsRef.current
        const graph = boardGraph()
        const target = targetFrame(graph, clip)
        if (!target) return pasteOnBoard(graph, clip)
        const source = clipSourceFrame(clip)
        const rel = source ? { dx: target.x - source.x, dy: target.y - source.y } : { dx: 0, dy: 0 }
        const newIds = duplicateIdMap({ strokes: [], paths: clip.paths, groups: clip.groups, images: clip.images, texts: clip.texts }, clip.ids, () => generateGuid())
        const roots = clip.ids.map(id => newIds[id])
        const copies = new Set(Object.values(newIds))
        const boundsIn = (g: Graph) => {
            const a = g.annotations!
            const frame = g.nodes.find(n => n.id === target.id)!
            return frameElementsWorldBounds({ frame, paths: a.paths ?? [], groups: a.groups ?? [], images: a.images ?? [], texts: a.texts ?? [], textRect: id => o.textRectsRef.current.get(id) })
        }
        let offset = rel
        let r = applyPasteMembers(graph, clip, newIds, target.id, offset)
        if (!r) return false
        // A copy already sitting exactly there: step on, as Figma's repeat paste.
        for (let k = 1; k <= 50; k++) {
            const b = boundsIn(r.graph)
            const taken = roots.some(id => {
                const box = b.get(id)
                return !!box && [...b].some(([other, ob]) => !copies.has(other) && sameBox(box, ob))
            })
            if (!taken) break
            offset = { dx: rel.dx + k * PASTE_STEP, dy: rel.dy + k * PASTE_STEP }
            r = applyPasteMembers(graph, clip, newIds, target.id, offset)!
        }
        // Off the Frame: centred in it.
        const b = boundsIn(r.graph)
        const boxes = roots.map(id => b.get(id)).filter((x): x is NonNullable<typeof x> => !!x)
        if (boxes.length > 0) {
            const u = { minX: Math.min(...boxes.map(x => x.minX)), minY: Math.min(...boxes.map(x => x.minY)), maxX: Math.max(...boxes.map(x => x.maxX)), maxY: Math.max(...boxes.map(x => x.maxY)) }
            const f = frameRect(target)
            if (u.maxX < f.minX || u.minX > f.maxX || u.maxY < f.minY || u.minY > f.maxY) {
                offset = { dx: offset.dx + (f.minX + f.maxX - u.minX - u.maxX) / 2, dy: offset.dy + (f.minY + f.maxY - u.minY - u.maxY) / 2 }
                r = applyPasteMembers(graph, clip, newIds, target.id, offset)!
            }
        }
        const action: NodeGraphAction = { type: "pasteFrameMembers", clip, newIds, frameId: target.id, ...(offset.dx !== 0 || offset.dy !== 0 ? { offset } : {}) }
        show(graph, r.graph)
        selectCopies(r.graph, new Set(roots))
        o.emitAction(action)
        pasteToast(r.reexpression)
        return true
    }, [boardGraph, targetFrame, show, pasteOnBoard, selectCopies])

    return { hasSelection, copy, cut, paste }
}
