// Duplicate on the board (Figma). Alt held as a body drag starts: a copy of
// what the drag moves stays where it was (an interim duplicate, so the drag's
// commit makes one undo entry). Cmd+D: the selection copied in place, the
// copies selected. Either records a step, its copy and source, so a Cmd+D on
// those copies goes on by the distance between them, while the copy is its
// source moved and nothing else (isMovedCopy).

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import { generateGuid } from "../../graph-model"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { elementWorldBounds } from "../../frame-hierarchy"
import type { Graph, NodeGraphAction } from "../types"
import type { FrameMemberStore } from "./types"
import { applyDuplicateMembers, duplicateIdMap, isMovedCopy } from "./vectorDuplicate"
import { useMemberKey } from "../nodeKeys"

/** One Alt-drag's copy; ended after the drag's last edit. */
export interface CopySession {
    end(): void
}

export interface UseMemberDuplicateOptions {
    selectedVectorPathIdsRef: MutableRefObject<Set<string>>
    selectedFrameImageIdsRef: MutableRefObject<Set<string>>
    selectedTextObjectIdsRef: MutableRefObject<Set<string>>
    selectedFrameGroupIds: ReadonlySet<string>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    textsRef: MutableRefObject<TextObject[]>
    vectorGroupsRef: MutableRefObject<VectorGroup[]>
    latestNodesRef: MutableRefObject<GraphNode[]>
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    setVectorPaths: (updater: (prev: VectorPath[]) => VectorPath[]) => void
    setFrameImages: Dispatch<SetStateAction<FrameImageElement[]>>
    setTexts: Dispatch<SetStateAction<TextObject[]>>
    setVectorGroups: Dispatch<SetStateAction<VectorGroup[]>>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    /** Where the copies become the selection. */
    memberStore: FrameMemberStore
    emitAction: (action: NodeGraphAction) => void
    bumpVectorFrameMembership: () => void
    /** The group an unselected member's body drag moves; null: itself. */
    boardDragGroup: (id: string, deep: boolean) => string | null
}

export interface UseMemberDuplicateResult {
    /** FrameSnapApi.beginCopyFor: Alt at a body drag's start. */
    beginCopyFor: (leadId: string, deep: boolean) => CopySession | null
}

type Duplicate = Extract<NodeGraphAction, { type: "duplicateFrameMembers" }>

export function useMemberDuplicate(options: UseMemberDuplicateOptions): UseMemberDuplicateResult {
    const optionsRef = useRef(options)
    optionsRef.current = options
    const stepRef = useRef<{ selection: string[]; from: string; to: string } | null>(null)

    /** The board's members now, as a graph. */
    const graphNow = useCallback((): Graph => {
        const o = optionsRef.current
        return {
            nodes: o.latestNodesRef.current,
            connections: [],
            annotations: { strokes: [], paths: o.vectorPathsRef.current, groups: o.vectorGroupsRef.current, images: o.frameImagesRef.current, texts: o.textsRef.current },
        }
    }, [])

    /** The copies on the board now, the action to the history. */
    const duplicate = useCallback((ids: string[], place: Duplicate["place"], interim: boolean, offset?: Duplicate["offset"]) => {
        const o = optionsRef.current
        const graph = graphNow()
        const newIds = duplicateIdMap(graph.annotations, ids, () => generateGuid())
        const next = applyDuplicateMembers(graph, ids, newIds, place, offset)
        if (next === graph) return null
        const a = next.annotations!
        if (a.paths !== graph.annotations!.paths) o.setVectorPaths(() => a.paths!)
        if (a.groups !== graph.annotations!.groups) o.setVectorGroups(a.groups!)
        if (a.images !== graph.annotations!.images) o.setFrameImages(a.images!)
        if (a.texts !== graph.annotations!.texts) o.setTexts(a.texts!)
        if (next.nodes !== graph.nodes) o.setNodes(next.nodes)
        o.bumpVectorFrameMembership()
        const action: Duplicate = { type: "duplicateFrameMembers", ids, newIds, place, ...(offset ? { offset } : {}), ...(interim ? { interim } : {}) }
        o.emitAction(action)
        return action
    }, [graphNow])

    const worldAt = useCallback((id: string): { x: number; y: number } | null => {
        const o = optionsRef.current
        const paths = o.vectorPathsRef.current, groups = o.vectorGroupsRef.current, images = o.frameImagesRef.current, texts = o.textsRef.current
        const frameId = (paths.find(p => p.id === id) ?? groups.find(g => g.id === id) ?? images.find(e => e.id === id) ?? texts.find(t => t.id === id))?.frameId
        const frame = frameId ? o.latestNodesRef.current.find(n => n.id === frameId) : undefined
        if (!frame) return null
        const b = elementWorldBounds({ frame, paths, groups, images, texts, textRect: t => o.textRectsRef.current.get(t) }, id)
        return b ? { x: b.minX, y: b.minY } : null
    }, [])

    const beginCopyFor = useCallback((leadId: string, deep: boolean): CopySession | null => {
        const o = optionsRef.current
        const members = [...o.selectedVectorPathIdsRef.current, ...o.selectedFrameImageIdsRef.current, ...o.selectedTextObjectIdsRef.current]
        const lead = members.includes(leadId) ? leadId : o.boardDragGroup(leadId, deep) ?? leadId
        // A selected group drags with the selection (boardDragGroup picks it).
        const selected = [...members, ...o.selectedFrameGroupIds]
        const ids = selected.includes(lead) ? selected : [lead]
        const action = duplicate(ids, "below", true)
        if (!action) return null
        return {
            end() {
                // Closes the entry when the drag committed nothing, and the
                // board's gesture hold either way.
                optionsRef.current.emitAction({ ...action, interim: false })
                stepRef.current = { selection: ids, from: action.newIds[lead], to: lead }
            },
        }
    }, [duplicate])

    const selectedIds = useCallback((): string[] => {
        const o = optionsRef.current
        return [...o.selectedVectorPathIdsRef.current, ...o.selectedFrameImageIdsRef.current, ...o.selectedTextObjectIdsRef.current, ...o.selectedFrameGroupIds]
    }, [])
    // Cmd+D on the board with members selected: a members binding, so it
    // ranks above the board's lasso deselect on the same chord.
    const duplicateSelected = useCallback(() => {
        const o = optionsRef.current
        const ids = selectedIds()
        const step = stepRef.current
        const repeat = step && step.selection.length === ids.length && step.selection.every(id => ids.includes(id))
        const from = repeat ? worldAt(step.from) : null
        const to = repeat ? worldAt(step.to) : null
        // A step only when the copy was moved and nothing else (isMovedCopy).
        const moved = from && to && (to.x !== from.x || to.y !== from.y) ? { dx: to.x - from.x, dy: to.y - from.y } : null
        const offset = moved && step && isMovedCopy(graphNow(), step.from, step.to, moved) ? moved : undefined
        const action = duplicate(ids, "above", false, offset)
        if (!action) return
        const copies = ids.map(id => action.newIds[id]).filter(Boolean)
        const copiesIn = (sel: ReadonlySet<string>) => new Set(ids.filter(id => sel.has(id)).map(id => action.newIds[id]))
        o.memberStore.replace({
            paths: copiesIn(o.selectedVectorPathIdsRef.current), images: copiesIn(o.selectedFrameImageIdsRef.current),
            texts: copiesIn(o.selectedTextObjectIdsRef.current), groups: copiesIn(o.selectedFrameGroupIds),
        })
        stepRef.current = { selection: copies, from: ids[0], to: action.newIds[ids[0]] }
    }, [duplicate, worldAt, selectedIds, graphNow])
    const duplicateLive = useCallback(() => selectedIds().length > 0, [selectedIds])
    // Ctrl+D too on a Mac (keys.ts), as the lasso deselect it outranks.
    useMemberKey("members.duplicate", duplicateSelected, { when: duplicateLive })

    return { beginCopyFor }
}
