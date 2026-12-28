// Groups as board selections (#993), Figma's rules:
//   - a click on a grouped member selects its OUTERMOST group in the Frame;
//   - a double-click goes one level in (the group is "entered": the next
//     click picks inside it), and a click outside it leaves, a loose shape
//     or the empty Frame or board as much as another group's member: with
//     nothing selected nothing is entered;
//   - Cmd/Ctrl-click selects the member itself, however deep;
//   - Enter selects a selected group's children and enters it, Shift+Enter
//     and Escape select the parent group (or clear at the top). Priority 1, under
//     Enter's other uses (an animated Frame's preview, a path's bake, a
//     lasso commit, a Flipbook's play), which keep it while they are live;
//   - Select All (Cmd+A, the Edit menu) selects the selection's level
//     (frameSelectLevel), through the board's own Select All;
//   - pointing at a member outlines what a click there would pick (frameHover).
// A selected group shows its own transform box (frameGroupTransform), whose
// gestures write the rest transform at base and the group's override past it
// (THE RULE, through the same writers a member uses). Two or more selected
// items show one joint box (useJointTransform). Contents rows select
// whatever they name, so they use the member picks or selectFrameGroup. Every
// pick and level write goes through the member store (select, replace), which
// keeps the rule that a plain pick replaces the whole member selection.

import { useCallback, useEffect, useMemo, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, VectorPath, VectorGroup, VectorAnchor, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams, FrameStateTransform, FrameStateOverride } from "../../node-types"
import type { DesignTool } from "../../components"
import type { NodeGraphAction, VectorMemberAction } from "../types"
import { applySetVectorGroupProps } from "./vectorFrameOps"
import { frameLevelPick } from "./frameSelectLevel"
import { createFrameHover, type FrameHover, type FrameHoverTarget } from "./frameHover"
import { subscribeModifiers } from "../../keybindings"
import type { ChangePhase, PressTime } from "../../utils"
import { pressTime, isDoublePress } from "../../utils"
import type { MemberTransformHandle } from "./useMemberTransform"
import type { DropAcrossFrames } from "./useFrameVectorEditing"
import { memberEditTarget, setMemberOverrideTransform, animationParamWrite } from "./frameAnimation"
import { groupBox, groupBoxWrite } from "./frameGroupTransform"
import { withGroupMembers } from "./vectorGroupMove"
import type { FrameScene } from "../../frame-hierarchy"
import { useMemberOrderKeys } from "./useMemberOrderKeys"
import { useMemberHideLockKeys } from "./useMemberHideLockKeys"
import { useJointTransform } from "./useJointTransform"
import { useMemberFlip } from "./useMemberFlip"
import { useMemberKey } from "../nodeKeys"
import type { FrameMemberKind, FrameMemberStore, FrameStateRenderData, LiveMemberTransform, PathPointsMode, JointLiveChannel } from "./types"

/** Two taps on the same group closer than this enter it. */
const DOUBLE_CLICK_MS = 450

export interface UseFrameGroupSelectionOptions {
    activeDesignTool: DesignTool | null
    selectedFrameGroupIds: Set<string>
    /** Where every pick writes. */
    memberStore: FrameMemberStore
    vectorPaths: VectorPath[]
    vectorGroups: VectorGroup[]
    frameImages: FrameImageElement[]
    texts: TextObject[]
    nodes: GraphNode[]
    latestNodesRef: MutableRefObject<GraphNode[]>
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    textRectsVersion: number
    /** What the board draws, live gestures merged in. */
    frameStateData: Map<string, FrameStateRenderData> | undefined
    statePreviewFrameId: string | null
    liveMemberTransform: LiveMemberTransform | null
    setLiveMemberTransform: Dispatch<SetStateAction<LiveMemberTransform | null>>
    /** A live base gesture previews the rest transform locally (no action). */
    setVectorGroups: Dispatch<SetStateAction<VectorGroup[]>>
    /** The undoable write: setVectorGroupProps through the editing hook. */
    handleVectorMemberAction: (action: VectorMemberAction) => void
    /** A group dragged by a member and released over another Frame joins
     *  it (#997), one entry. */
    dropAcrossFrames?: DropAcrossFrames
    emitAction: (action: NodeGraphAction) => void
    /** The member box, which wins over a group's. */
    memberTransform: MemberTransformHandle | undefined
    /** A second tap on a selected path opens its points. */
    pathPoints?: PathPointsMode
    selectedVectorPathIds: Set<string>
    selectedFrameImageIds: Set<string>
    selectedTextObjectIds: Set<string>
    /** Where a body drag goes when it doesn't move a group. */
    handleVectorPathEdit: (pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body") => void
    handleFrameImageEdit: (elementId: string, x: number, y: number, phase: ChangePhase) => void
    handleTextMoveWithCapture: (id: string, x: number, y: number, phase: ChangePhase) => void
    /** The joint box's gesture in flight (NodeGraph owns it: its text
     *  measure reads it). */
    jointLive: JointLiveChannel
}

export interface UseFrameGroupSelectionResult {
    /** A Contents row, or the board's pick resolving to a group. */
    selectFrameGroup: (groupId: string, additive?: boolean) => void
    /** The member handlers, clearing a group selection first (Contents). */
    selectPath: (pathId: string, additive?: boolean) => void
    selectImage: (elementId: string, additive?: boolean) => void
    selectText: (id: string, additive?: boolean) => void
    /** Board clicks: the Figma rules above. `deep` = Cmd/Ctrl held. */
    /** `moved`: the press dragged it, so it is no tap toward a double-click.
     *  `at`: when it was pressed (pressTime of the event). */
    boardSelectPath: (pathId: string, additive?: boolean, deep?: boolean, moved?: boolean, at?: PressTime) => void
    boardSelectImage: (elementId: string, additive?: boolean, deep?: boolean, at?: PressTime) => void
    boardSelectText: (id: string, additive?: boolean, deep?: boolean, at?: PressTime) => void
    /** The group a press on this member drags (its pick), or null. */
    boardDragGroup: (elementId: string, deep?: boolean) => string | null
    /** The members a body drag on this member moves with its group, or
     *  null when it moves alone: the drag snaps them as one box. */
    groupDragMembers: (elementId: string, deep?: boolean) => string[] | null
    /** A body drag on a member that moves its group: world delta from the
     *  gesture's start. The first call snapshots; "commit" ends it. */
    moveGroupBy: (groupId: string, dx: number, dy: number, phase: ChangePhase) => void
    /** The box on the board: the member's, else the selected group's, else
     *  the joint box around 2+ items. */
    boxTransform: MemberTransformHandle | undefined
    /** Board body drags: a grouped member the user didn't pick on its own
     *  (no selection, no Cmd) moves its group (Figma); otherwise as before. */
    handleBoardPathEdit: (pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body", deep?: boolean) => void
    handleBoardImageEdit: (elementId: string, x: number, y: number, phase: ChangePhase, deep?: boolean) => void
    handleBoardTextMove: (id: string, x: number, y: number, phase: ChangePhase, deep?: boolean) => void
    /** Arrow nudge of a lone selected group; false otherwise. */
    nudgeGroupBy: (dx: number, dy: number, phase: ChangePhase) => boolean
    /** Every selected member id, the selected groups' members included. */
    selectionMembers: () => string[]
    /** Select All at a Frame selection's level; false when nothing selected
     *  is in a Frame, so the board selects its nodes. */
    selectFrameLevel: () => boolean
    /** The hover outline's target, for the members' enter / leave. */
    frameHover: FrameHover
}

export function useFrameGroupSelection(options: UseFrameGroupSelectionOptions): UseFrameGroupSelectionResult {
    const o = options
    const opts = useRef(o); opts.current = o
    const enteredRef = useRef<string | null>(null)
    /** The last tap's group, or the member itself when no group took it. */
    const lastTapRef = useRef<{ id: string; at: PressTime } | null>(null)

    /** The element's parent id and Frame, from whichever kind holds it. */
    const locate = useCallback((elementId: string): { frameId?: string; parentId?: string } | undefined => {
        const s = opts.current
        return s.vectorPaths.find(p => p.id === elementId) ?? s.frameImages.find(e => e.id === elementId) ?? s.texts.find(t => t.id === elementId)
    }, [])

    /** Ancestor groups in the element's Frame, outermost first. */
    const ancestors = useCallback((elementId: string): string[] => {
        const el = locate(elementId)
        if (!el?.frameId) return []
        const groups = opts.current.vectorGroups.filter(g => g.frameId === el.frameId)
        const byId = new Map(groups.map(g => [g.id, g]))
        const out: string[] = []
        for (let id = el.parentId; id !== undefined && byId.has(id) && !out.includes(id); id = byId.get(id)!.parentId) out.push(id)
        return out.reverse()
    }, [locate])

    /** What a click on this member selects: a group id, or null = itself. */
    const pick = useCallback((elementId: string, deep: boolean): string | null => {
        if (deep) return null
        const chain = ancestors(elementId)
        // A loose shape leaves the entered group, as one in another group does.
        if (chain.length === 0) { enteredRef.current = null; return null }
        const entered = enteredRef.current
        const k = entered ? chain.indexOf(entered) : -1
        if (k < 0) { enteredRef.current = null; return chain[0] }
        return chain[k + 1] ?? null
    }, [ancestors])

    /** What a click on the member would pick, without entering or leaving:
     *  the hover's target. Nothing under a locked group, or already selected. */
    const hoverPick = useCallback((elementId: string, deep: boolean): FrameHoverTarget | null => {
        const s = opts.current
        const chain = ancestors(elementId)
        const byId = new Map(s.vectorGroups.map(g => [g.id, g]))
        if (chain.some(id => byId.get(id)?.locked)) return null
        const entered = enteredRef.current
        const k = entered ? chain.indexOf(entered) : -1
        const groupId = deep || chain.length === 0 ? undefined : k < 0 ? chain[0] : chain[k + 1]
        if (groupId) return s.selectedFrameGroupIds.has(groupId) ? null : { id: groupId, kind: "group" }
        if (s.selectedVectorPathIds.has(elementId) || s.selectedFrameImageIds.has(elementId) || s.selectedTextObjectIds.has(elementId)) return null
        const kind = s.vectorPaths.some(p => p.id === elementId) ? "path" : s.frameImages.some(e => e.id === elementId) ? "image" : "text"
        return { id: elementId, kind }
    }, [ancestors])
    const hoverBox = useCallback((groupId: string) => {
        const s = opts.current
        const frame = s.nodes.find(n => n.id === s.vectorGroups.find(g => g.id === groupId)?.frameId)
        if (!frame) return null
        return groupBox(sceneFor(frame, s.vectorPaths, s.vectorGroups, s.frameImages, s.texts, s.textRectsRef.current, s.frameStateData?.get(frame.id)?.overrides), groupId)
    }, [])
    const frameHover = useMemo(() => createFrameHover(hoverPick, hoverBox), [hoverPick, hoverBox])
    // Cmd pressed or let go with the pointer still: the observer, since a
    // modifier alone may never become a key event.
    useEffect(() => subscribeModifiers(m => frameHover.modifiers(m.metaKey || m.ctrlKey)), [frameHover])

    const selectFrameGroup = useCallback((groupId: string, additive = false) => {
        opts.current.memberStore.select("groups", groupId, additive)
    }, [])

    /** Enter: every child of the selected groups, members and groups; the
     *  group is entered, so the next click picks inside it. */
    const selectChildren = useCallback(() => {
        const s = opts.current
        const parents = new Set(s.selectedFrameGroupIds)
        if (parents.size === 0) return
        const under = (e: { parentId?: string }) => e.parentId !== undefined && parents.has(e.parentId)
        const paths = s.vectorPaths.filter(under), images = s.frameImages.filter(under), texts = s.texts.filter(under)
        const groups = s.vectorGroups.filter(under)
        if (paths.length + images.length + texts.length + groups.length === 0) return
        enteredRef.current = [...parents][0]
        lastTapRef.current = null
        const ids = (list: readonly { id: string }[]) => list.map(x => x.id)
        s.memberStore.replace({ paths: ids(paths), images: ids(images), texts: ids(texts), groups: ids(groups) })
    }, [])

    /** Shift+Enter: the selection's parent groups; at the top, nothing. */
    const selectParent = useCallback(() => {
        const s = opts.current
        const groupById = new Map(s.vectorGroups.map(g => [g.id, g]))
        const parents = new Set<string>()
        const add = (parentId: string | undefined) => { if (parentId !== undefined && groupById.has(parentId)) parents.add(parentId) }
        for (const id of [...s.selectedVectorPathIds, ...s.selectedFrameImageIds, ...s.selectedTextObjectIds]) add(locate(id)?.parentId)
        for (const id of s.selectedFrameGroupIds) add(groupById.get(id)?.parentId)
        lastTapRef.current = null
        if (parents.size === 0) { enteredRef.current = null; s.memberStore.replace({}); return }
        // Entered one level above, so a click picks at the parent's level.
        enteredRef.current = groupById.get([...parents][0])?.parentId ?? null
        s.memberStore.replace({ groups: parents })
    }, [locate])

    /** Select All: the level beside the selection. Nothing there to pick (all
     *  hidden or locked) keeps the selection. */
    const selectFrameLevel = useCallback((): boolean => {
        const s = opts.current
        if (s.activeDesignTool !== "pointer") return false
        const level = frameLevelPick(
            { nodes: s.nodes, paths: s.vectorPaths, groups: s.vectorGroups, images: s.frameImages, texts: s.texts, textRect: id => s.textRectsRef.current.get(id) },
            { paths: s.selectedVectorPathIds, images: s.selectedFrameImageIds, texts: s.selectedTextObjectIds, groups: s.selectedFrameGroupIds },
        )
        if (!level) return false
        if (level.paths.length + level.images.length + level.texts.length + level.groups.length === 0) return true
        enteredRef.current = level.entered
        lastTapRef.current = null
        s.memberStore.replace({ paths: level.paths, images: level.images, texts: level.texts, groups: level.groups })
        return true
    }, [])

    const selectPath = useCallback((id: string, additive = false) => opts.current.memberStore.select("paths", id, additive), [])
    const selectImage = useCallback((id: string, additive = false) => opts.current.memberStore.select("images", id, additive), [])
    const selectText = useCallback((id: string, additive = false) => opts.current.memberStore.select("texts", id, additive), [])

    const boardSelect = useCallback((elementId: string, additive: boolean, deep: boolean, kind: Exclude<FrameMemberKind, "groups">, onSecondTap?: (id: string) => void, moved = false, at?: PressTime) => {
        const store = opts.current.memberStore
        if (!elementId) { store.select(kind, ""); return }
        let target = pick(elementId, deep)
        // A second tap on the selected group enters it; on a selected member,
        // `onSecondTap` takes it (a path's points open).
        const now = at ?? pressTime()
        const last = lastTapRef.current
        const again = !moved && !additive && !!last && last.id === (target ?? elementId) && isDoublePress(last.at, now, DOUBLE_CLICK_MS)
        if (target && again && opts.current.selectedFrameGroupIds.has(target)) {
            enteredRef.current = target
            lastTapRef.current = null
            target = pick(elementId, false)
        } else if (!target && again && onSecondTap && opts.current.selectedVectorPathIds.has(elementId)) {
            lastTapRef.current = null
            // The member alone, but a group a Shift tap added stays.
            store.replace({ [kind]: [elementId], groups: store.getSelection().groups })
            onSecondTap(elementId)
            return
        } else {
            lastTapRef.current = moved ? null : { id: target ?? elementId, at: now }
        }
        if (target) { selectFrameGroup(target, additive); return }
        store.select(kind, elementId, additive)
    }, [pick, selectFrameGroup])

    const boardSelectPath = useCallback((id: string, additive = false, deep = false, moved = false, at?: PressTime) => boardSelect(id, additive, deep, "paths", opts.current.pathPoints?.open, moved, at), [boardSelect])
    const boardSelectImage = useCallback((id: string, additive = false, deep = false, at?: PressTime) => boardSelect(id, additive, deep, "images", undefined, false, at), [boardSelect])
    const boardSelectText = useCallback((id: string, additive = false, deep = false, at?: PressTime) => boardSelect(id, additive, deep, "texts", undefined, false, at), [boardSelect])

    const boardDragGroup = useCallback((elementId: string, deep = false): string | null => {
        if (deep) return null
        const chain = ancestors(elementId)
        if (chain.length === 0) return null
        // A selected group anywhere above drags; otherwise the pick does.
        const sel = opts.current.selectedFrameGroupIds
        const selected = chain.find(g => sel.has(g))
        if (selected) return selected
        const entered = enteredRef.current
        const k = entered ? chain.indexOf(entered) : -1
        return k < 0 ? chain[0] : chain[k + 1] ?? null
    }, [ancestors])

    /** Every member under a group, at any depth. */
    const membersOf = useCallback((groupId: string): string[] => {
        const s = opts.current
        return [...s.vectorPaths, ...s.frameImages, ...s.texts].map(e => e.id).filter(id => ancestors(id).includes(groupId))
    }, [ancestors])

    /** A selected group with more selected beside it moves with the
     *  selection (useMemberGroupMove), not on its own. */
    const movesWithOthers = useCallback((groupId: string): boolean => {
        const s = opts.current
        return s.selectedFrameGroupIds.has(groupId)
            && s.selectedFrameGroupIds.size + s.selectedVectorPathIds.size + s.selectedFrameImageIds.size + s.selectedTextObjectIds.size > 1
    }, [])

    const selectionMembers = useCallback((): string[] => {
        const s = opts.current
        const sel = withGroupMembers(
            { paths: s.selectedVectorPathIds, images: s.selectedFrameImageIds, texts: s.selectedTextObjectIds },
            s.selectedFrameGroupIds, s.vectorGroups, { paths: s.vectorPaths, images: s.frameImages, texts: s.texts },
        )
        return [...sel.paths, ...sel.images, ...sel.texts]
    }, [])

    const groupDragMembers = useCallback((elementId: string, deep = false): string[] | null => {
        const s = opts.current
        // A selected member moves itself (boardBodyDrag's rule).
        if (s.selectedVectorPathIds.has(elementId) || s.selectedFrameImageIds.has(elementId) || s.selectedTextObjectIds.has(elementId)) return null
        const groupId = boardDragGroup(elementId, deep)
        return groupId && !movesWithOthers(groupId) ? membersOf(groupId) : null
    }, [boardDragGroup, membersOf, movesWithOthers])

    // One gesture at a time; its scene is frozen at the start so every move
    // writes from the same base.
    const moveRef = useRef<{ groupId: string; write: (next: FrameStateTransform, phase: ChangePhase) => void; t0: FrameStateTransform } | null>(null)
    const moveGroupBy = useCallback((groupId: string, dx: number, dy: number, phase: ChangePhase, drop = false) => {
        if (!moveRef.current || moveRef.current.groupId !== groupId) {
            const h = groupHandle(opts.current, groupId, membersOf(groupId), drop)
            if (!h) return
            moveRef.current = { groupId, write: h.write, t0: h.transformation }
        }
        const m = moveRef.current
        m.write({ ...m.t0, translate: { x: m.t0.translate.x + dx, y: m.t0.translate.y + dy } }, phase)
        if (phase === "commit") moveRef.current = null
    }, [membersOf])

    // The arrows on a selected group (the nudge's total delta, live then
    // commit): the box's own move, so the step runs along the screen.
    const nudgeGroupBy = useCallback((dx: number, dy: number, phase: ChangePhase): boolean => {
        const ids = opts.current.selectedFrameGroupIds
        if (ids.size !== 1 || movesWithOthers([...ids][0])) return false
        moveGroupBy([...ids][0], dx, dy, phase)
        return true
    }, [moveGroupBy, movesWithOthers])

    const { activeDesignTool, selectedFrameGroupIds, vectorPaths, vectorGroups, frameImages, texts, nodes, textRectsVersion, frameStateData, statePreviewFrameId } = o
    const groupTransform = useMemo((): MemberTransformHandle | undefined => {
        if (activeDesignTool !== "pointer" || selectedFrameGroupIds.size !== 1) return undefined
        // A member beside it: the joint box.
        if (opts.current.selectedVectorPathIds.size + opts.current.selectedFrameImageIds.size + opts.current.selectedTextObjectIds.size > 0) return undefined
        const groupId = [...selectedFrameGroupIds][0]
        return groupHandle(opts.current, groupId, membersOf(groupId))
    // groupHandle reads these through opts; textRectsVersion stands in for
    // the rect ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDesignTool, selectedFrameGroupIds, o.selectedVectorPathIds, o.selectedFrameImageIds, o.selectedTextObjectIds, vectorPaths, vectorGroups, frameImages, texts, nodes, textRectsVersion, frameStateData, statePreviewFrameId])

    // A body drag on a grouped member the user didn't pick on its own moves
    // the group (Figma); a selected member, or a Cmd-drag (`deep`), still
    // moves itself.
    const groupBodyDragRef = useRef<{ id: string; groupId: string; x0: number; y0: number } | null>(null)
    const boardBodyDrag = useCallback((id: string, x: number, y: number, phase: ChangePhase, selected: boolean, deep = false): boolean => {
        let g = groupBodyDragRef.current
        if (!g || g.id !== id) {
            const groupId = selected ? null : boardDragGroup(id, deep)
            if (!groupId || movesWithOthers(groupId)) return false
            const p = opts.current.vectorPaths.find(v => v.id === id)
            const el = p ? undefined : opts.current.frameImages.find(e => e.id === id)
            const t = p || el ? undefined : opts.current.texts.find(e => e.id === id)
            const at = p?.anchors[0] ?? el ?? t
            if (!at) return false
            g = { id, groupId, x0: at.x, y0: at.y }
            groupBodyDragRef.current = g
        }
        moveGroupBy(g.groupId, x - g.x0, y - g.y0, phase, true)
        if (phase === "commit") groupBodyDragRef.current = null
        return true
    }, [boardDragGroup, moveGroupBy, movesWithOthers])
    const handleBoardPathEdit = useCallback((pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body", deep = false) => {
        if (kind === "body" && anchors.length > 0 && boardBodyDrag(pathId, anchors[0].x, anchors[0].y, phase, opts.current.selectedVectorPathIds.has(pathId), deep)) return
        opts.current.handleVectorPathEdit(pathId, anchors, phase, kind)
    }, [boardBodyDrag])
    const handleBoardImageEdit = useCallback((elementId: string, x: number, y: number, phase: ChangePhase, deep = false) => {
        if (boardBodyDrag(elementId, x, y, phase, opts.current.selectedFrameImageIds.has(elementId), deep)) return
        opts.current.handleFrameImageEdit(elementId, x, y, phase)
    }, [boardBodyDrag])
    const handleBoardTextMove = useCallback((id: string, x: number, y: number, phase: ChangePhase, deep = false) => {
        if (boardBodyDrag(id, x, y, phase, opts.current.selectedTextObjectIds.has(id), deep)) return
        opts.current.handleTextMoveWithCapture(id, x, y, phase)
    }, [boardBodyDrag])

    const { memberTransform, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds } = o
    const jointTransform = useJointTransform({ ...o, selectionMembers })
    useMemberFlip(o)
    const boxTransform = memberTransform ?? groupTransform ?? jointTransform

    // Cmd+] / [ and to front / back: the selection's stacking order.
    const anySelected = selectedVectorPathIds.size + selectedFrameImageIds.size + selectedTextObjectIds.size + selectedFrameGroupIds.size > 0
    const pointer = activeDesignTool === "pointer"
    useMemberKey("members.selectInside", selectChildren, { enabled: pointer && selectedFrameGroupIds.size > 0 })
    useMemberKey("members.selectParent", selectParent, { enabled: pointer && anySelected })
    useMemberKey("members.stepOut", selectParent, { enabled: pointer && anySelected })
    // Nothing selected, nothing entered: a click on the empty Frame or board,
    // the last Escape, a Contents clear. The next click picks the outermost
    // group again.
    useEffect(() => { if (!anySelected) { enteredRef.current = null; lastTapRef.current = null } }, [anySelected])
    useMemberOrderKeys({
        enabled: activeDesignTool === "pointer" && anySelected, vectorPaths, vectorGroups, frameImages, texts,
        selectedIds: () => new Set([...opts.current.selectedVectorPathIds, ...opts.current.selectedFrameImageIds, ...opts.current.selectedTextObjectIds, ...opts.current.selectedFrameGroupIds]),
        handleVectorMemberAction: o.handleVectorMemberAction,
    })
    // Cmd+Shift+H / Cmd+Shift+L: hide and lock, where the model has the field.
    useMemberHideLockKeys({
        enabled: pointer && anySelected, vectorPaths, vectorGroups, frameImages, texts,
        selectedGroupIds: () => opts.current.selectedFrameGroupIds,
        selectedMemberIds: () => [...opts.current.selectedVectorPathIds, ...opts.current.selectedFrameImageIds, ...opts.current.selectedTextObjectIds],
        latestNodesRef: o.latestNodesRef, handleVectorMemberAction: o.handleVectorMemberAction,
    })

    return {
        selectFrameGroup, selectPath, selectImage, selectText, boardSelectPath, boardSelectImage, boardSelectText, boardDragGroup, groupDragMembers, moveGroupBy,
        boxTransform, handleBoardPathEdit, handleBoardImageEdit, handleBoardTextMove, nudgeGroupBy, selectionMembers,
        selectFrameLevel, frameHover,
    }
}

/** The box contract for one group, or undefined (locked, empty, playing).
 *  `drop`: a body drag, whose release over another Frame moves it there. */
function groupHandle(s: UseFrameGroupSelectionOptions, groupId: string, members: readonly string[], drop = false): MemberTransformHandle | undefined {
    const group = s.vectorGroups.find(g => g.id === groupId)
    if (!group || group.locked) return undefined
    const frame = s.nodes.find(n => n.id === group.frameId)
    if (!frame) return undefined
    if (s.statePreviewFrameId === frame.id) return undefined
    const sd = s.frameStateData?.get(frame.id)
    const scene = sceneFor(frame, s.vectorPaths, s.vectorGroups, s.frameImages, s.texts, s.textRectsRef.current, sd?.overrides)
    const box = groupBox(scene, groupId)
    if (!box) return undefined
    const params = (frame.params ?? {}) as unknown as VectorFrameParams
    const editsBase = memberEditTarget(params, groupId) === "base"
    const write = (next: FrameStateTransform, phase: ChangePhase) => {
        const w = groupBoxWrite(scene, groupId, next, editsBase)
        if (!w) return
        if (w.rest) {
            const transform = w.rest
            if (phase === "live") s.setVectorGroups(prev => applySetVectorGroupProps(prev, { groupId, transform }))
            else if (!(drop && s.dropAcrossFrames?.([{ kind: "group", id: groupId }], { rests: new Map([[groupId, transform]]) }))) s.handleVectorMemberAction({ type: "setVectorGroupProps", groupId, transform })
        }
        if (w.override) {
            const cur = (s.latestNodesRef.current.find(n => n.id === frame.id)?.params ?? {}) as unknown as VectorFrameParams
            s.setLiveMemberTransform(phase === "commit" ? null : { frameId: frame.id, elementId: groupId, transform: w.override })
            const pw = animationParamWrite(cur, setMemberOverrideTransform(cur, groupId, w.override))
            if (pw) s.emitAction({ type: "paramChange", nodeId: frame.id, paramKey: pw.paramKey, value: pw.value, previousValue: pw.previousValue, interim: phase === "live" })
        }
    }
    return { kind: "group", mode: "full", elementId: groupId, frameId: frame.id, editsBase, localRect: box.localRect, transformation: box.transformation, write, members }
}

function sceneFor(
    frame: GraphNode, paths: VectorPath[], groups: VectorGroup[], images: FrameImageElement[], texts: TextObject[],
    textRects: Map<string, { x: number; y: number; width: number; height: number }>,
    overrides: Record<string, FrameStateOverride> | undefined,
): FrameScene {
    return {
        frame, paths, groups, images, texts,
        textRect: id => textRects.get(id),
        // No render data: nothing animates, and an empty map says so (the
        // bounds API would otherwise resolve the params itself).
        overrides: new Map(Object.entries(overrides ?? {})),
    }
}
