// One selection across the frame-member kinds (vector paths, images, text
// objects, groups). The picks and their rules are the member store's select
// (a plain pick replaces, Shift toggles and mixes kinds). Here:
//   - Delete/Backspace removes a mixed selection as a SET: the kind-gated
//     shortcuts (groups too) share one handler, so whichever gate fires
//     removes everything: the groups with their contents first, then one
//     action per other kind (the paths' is one removeVectorPaths, one undo
//     entry for any count).
//
// Chrome elsewhere gates on exactly one member across ALL kinds: the transform
// box (useMemberTransform) and the single-path edit chrome (FrameMemberLayers)
// stand down for a mixed multi-selection.
//
// The host (FrameBoardProvider) calls it, below NodeGraph, so the selection it
// reads at render, for the scope and the keys' gates, renders the host alone.

import { useCallback, useRef, useSyncExternalStore } from "react"
import { useScope } from "../../keybindings"
import { useMemberKey } from "../nodeKeys"
import type { DesignTool } from "../../components"
import type { NodeGraphAction } from "../types"
import type { FrameMemberStore } from "./types"

export interface UseMemberSelectionOptions {
    /** The selection is the store's: read at render for the scope and the
     *  keys' gates, at event time for the delete. */
    memberStore: FrameMemberStore
    emitAction: (action: NodeGraphAction) => void
    activeDesignTool: DesignTool | null
    handleTextDelete: (id: string) => void
    handleRemoveFrameImage: (elementId: string) => void
    /** One action for all; returns the members that went with them. */
    removeVectorGroups: (groupIds: readonly string[]) => ReadonlySet<string>
    /** A lasso selection is up: it shares the members scope and its Delete. */
    hasLassoSelection: boolean
    /** Erases the pixels under the lasso selection. */
    deleteLassoSelection: () => void
}

export interface UseMemberSelectionResult {
    /** Delete every selected member, any mix of kinds (the lasso's Delete
     *  hands off to this while a member is selected). Identity-stable. */
    deleteAllSelectedMembers: () => void
}

export function useMemberSelection(options: UseMemberSelectionOptions): UseMemberSelectionResult {
    const { memberStore, emitAction, activeDesignTool, handleTextDelete, handleRemoveFrameImage, removeVectorGroups } = options
    const {
        paths: selectedVectorPathIds, images: selectedFrameImageIds, groups: selectedFrameGroupIds,
        texts: selectedTextObjectIds, editingText: editingTextId,
    } = useSyncExternalStore(memberStore.subscribe, memberStore.getSelection)
    const {
        paths: selectedVectorPathIdsRef, images: selectedFrameImageIdsRef, groups: selectedFrameGroupIdsRef,
        texts: selectedTextObjectIdsRef, editingText: editingTextIdRef,
    } = memberStore.selectionRefs
    const { setSelectedImages: setSelectedFrameImageIds, setSelectedGroups: setSelectedFrameGroupIds } = memberStore

    const deleteSelectedVectorPaths = useCallback((skip: ReadonlySet<string>) => {
        const pathIds = Array.from(selectedVectorPathIdsRef.current).filter(id => !skip.has(id))
        if (pathIds.length === 0) return
        const gone = new Set(pathIds)
        memberStore.lists.paths.set(prev => prev.filter(p => !gone.has(p.id)))
        emitAction({ type: "removeVectorPaths", pathIds })
        memberStore.setSelectedPaths(new Set())
    }, [emitAction, memberStore, selectedVectorPathIdsRef])

    const deleteSelectedFrameImages = useCallback((skip: ReadonlySet<string>) => {
        for (const id of Array.from(selectedFrameImageIdsRef.current)) if (!skip.has(id)) handleRemoveFrameImage(id)
        setSelectedFrameImageIds(new Set())
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [handleRemoveFrameImage])

    const deleteSelectedTexts = useCallback((skip: ReadonlySet<string>) => {
        for (const id of Array.from(selectedTextObjectIdsRef.current)) if (!skip.has(id)) handleTextDelete(id)
    }, [handleTextDelete, selectedTextObjectIdsRef])

    // Behind a ref so the shortcut callbacks stay stable. Skips texts while one
    // is INLINE-EDITED (Delete must keep deleting characters there).
    const deleteAllSelectedMembersRef = useRef<() => void>(() => {})
    deleteAllSelectedMembersRef.current = () => {
        const groups = Array.from(selectedFrameGroupIdsRef.current)
        const gone = groups.length > 0 ? removeVectorGroups(groups) : new Set<string>()
        if (groups.length > 0) setSelectedFrameGroupIds(new Set())
        deleteSelectedFrameImages(gone)
        if (editingTextIdRef.current === null) deleteSelectedTexts(gone)
        deleteSelectedVectorPaths(gone)
    }
    const deleteAllSelectedMembers = useCallback(() => deleteAllSelectedMembersRef.current(), [])

    // A member or lasso selection is the members scope: its keys rank above
    // every node key, so Delete never reaches node delete while it is up.
    // Every selected path counts, one too: a lone framed path in its box has
    // no path editor until its points open, and the board's Delete would
    // take a selected Frame with it. With the points open, VectorEditOverlay's
    // Delete (edit:path, above) takes the key first and removes the points.
    const memberSelected = selectedVectorPathIds.size + selectedFrameImageIds.size + selectedTextObjectIds.size + selectedFrameGroupIds.size > 0
    useScope("members", memberSelected || options.hasLassoSelection)
    const frameImageSelected = activeDesignTool === "pointer" && selectedFrameImageIds.size >= 1
    const vectorSelected = activeDesignTool === "pointer" && selectedVectorPathIds.size >= 1
    const textObjectSelected = activeDesignTool === "pointer" && selectedTextObjectIds.size >= 1 && editingTextId === null
    const groupSelected = activeDesignTool === "pointer" && selectedFrameGroupIds.size >= 1
    useMemberKey("members.delete", deleteAllSelectedMembers, { enabled: frameImageSelected || vectorSelected || textObjectSelected || groupSelected })
    // A lasso selection's Delete erases the pixels under it, and its
    // registration blocks node delete even where the shape overlaps no Image.
    // A selected member outranks the lasso: the selection stays up after a
    // paste commits, so a user who then clicked a shape and pressed Delete
    // would erase pixels under the old marquee and keep the shape. So it
    // deletes the members instead, through the same mixed-selection delete.
    const memberOwnsDelete = activeDesignTool === "pointer" && (
        selectedVectorPathIds.size > 0 || selectedFrameImageIds.size > 0
        || (selectedTextObjectIds.size > 0 && editingTextId === null) || selectedFrameGroupIds.size > 0)
    const memberOwnsDeleteRef = useRef(memberOwnsDelete)
    memberOwnsDeleteRef.current = memberOwnsDelete
    const deleteLassoSelectionRef = useRef(options.deleteLassoSelection)
    deleteLassoSelectionRef.current = options.deleteLassoSelection
    const deleteLassoOrMembers = useCallback(() => {
        if (memberOwnsDeleteRef.current) deleteAllSelectedMembersRef.current()
        else deleteLassoSelectionRef.current()
    }, [])
    // Registered after the members' own, so it runs first while both are live.
    useMemberKey("members.delete", deleteLassoOrMembers, { enabled: options.hasLassoSelection })

    return { deleteAllSelectedMembers }
}
