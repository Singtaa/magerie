// The board's member lists and the early Frame hooks, run by the host
// (FrameBoardProvider) before its selection and board hooks.
// The lists (#926 A10 step 7 B): the host syncs the member store's mirrors
// from the graph and subscribes to them, so a member edit renders the host,
// not NodeGraph; it writes the refs NodeGraph's handlers read, drops selected
// members the lists do not hold, and publishes each Frame's member stamp
// when the membership version moves or a graph arrives (a Frame body renders
// on its own stamp). A drag's live preview moves no version and publishes
// nothing, so the bodies sit still through it.
// The hooks (step 7-4c): the text tool, the vector editing and the image
// members, as NodeGraph ran them before. They hold no effect but the text
// tool's resync and register no key, so where they run changes no order.

import { useEffect, useLayoutEffect } from "react"
import type { MutableRefObject } from "react"
import { useTextTool } from "./useTextTool"
import { useFrameVectorEditing, type UseFrameVectorEditingOptions } from "./useFrameVectorEditing"
import { useFrameImageMembers, type UseFrameImageMembersOptions } from "./useFrameImageMembers"
import { findFrameAtPoint } from "./vectorFrameCapture"
import { useValueChannel } from "./valueChannel"
import { useMirroredProp } from "../hooks/propMirror"
import type { Connection, FrameImageElement, TextObject, VectorGroup, VectorPath } from "../../graph-model"
import type { UseFrameBoardOptions } from "./useFrameBoard"

export interface UseFrameMembersOptions {
    /** The graph NodeGraph renders and its member lists, for the store's
     *  mirrors. */
    graph: object
    lists: { paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] }
    /** A gesture holds the graph's sync (NodeGraph's graphHeld). */
    hold: () => boolean
    playbackStore: UseFrameVectorEditingOptions["playbackStore"]
    latestConnectionsRef: MutableRefObject<Connection[]>
    getInDocTextureId: UseFrameImageMembersOptions["getInDocTextureId"]
    embedBuffer: UseFrameImageMembersOptions["embedBuffer"]
}

type BoardInputs = Pick<UseFrameBoardOptions, "memberStore" | "refs" | "latestNodesRef" | "setNodes" | "emitAction" | "bumpVectorFrameMembership">

export function useFrameMembers(board: BoardInputs, o: UseFrameMembersOptions) {
    const { memberStore: store, refs, latestNodesRef, setNodes, emitAction, bumpVectorFrameMembership } = board

    const paths = useMirroredProp(store.lists.paths, o.graph, o.lists.paths, o.hold)
    const groups = useMirroredProp(store.lists.groups, o.graph, o.lists.groups, o.hold)
    const images = useMirroredProp(store.lists.images, o.graph, o.lists.images, o.hold)
    refs.vectorPathsRef.current = paths
    refs.vectorGroupsRef.current = groups
    refs.frameImagesRef.current = images

    // Board-native text (#408): the texts are the store's mirror; the hook owns
    // placement, edit, move and delete (all undoable).
    const textTool = useTextTool({ store, graph: o.graph, texts: o.lists.texts, hold: o.hold }, emitAction, { frameAt: (x, y) => findFrameAtPoint(latestNodesRef.current, x, y), onJoin: bumpVectorFrameMembership })
    const { texts } = textTool
    // The selection holds only members the board shows: one an undo took away leaves it.
    useLayoutEffect(() => store.pruneSelection({ paths, images, groups, texts }), [store, paths, images, groups, texts])
    const membership = useValueChannel(store.membership, 0)
    useLayoutEffect(() => store.memberStamps.publish(), [store, o.graph, membership])
    // A graph handed down (undo/redo/open) ends an inline edit and drops the
    // text tool's pending placements; the texts and their selection follow at render.
    const { resyncTexts } = textTool
    useEffect(() => {
        resyncTexts()
        // Only on a document swap; resyncTexts is stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [o.graph])

    // Member edits, THE STATES RULE capture, sizing, nesting mutations.
    const vectorEditing = useFrameVectorEditing({
        playbackStore: o.playbackStore,
        setNodes,
        setVectorPaths: store.lists.paths.set,
        setFrameImages: store.lists.images.set,
        frameImagesRef: refs.frameImagesRef,
        vectorPathsRef: refs.vectorPathsRef,
        setVectorGroups: store.lists.groups.set,
        vectorGroupsRef: refs.vectorGroupsRef,
        setFrameDragOffsets: store.dragOffsets.set,
        setSelectedVectorPathIds: store.setSelectedPaths,
        selectedVectorPathIdsRef: refs.selectedVectorPathIdsRef,
        selectedFrameImageIdsRef: refs.selectedFrameImageIdsRef,
        bumpVectorFrameMembership,
        latestNodesRef,
        latestConnectionsRef: o.latestConnectionsRef,
        emitAction,
        selectedTextObjectIdsRef: textTool.selectedTextObjectIdsRef, selectedFrameGroupIdsRef: refs.selectedFrameGroupIdsRef,
        frameStateDataRef: store.stateData, frameImageTexturesRef: store.imageTextures,
        textsRef: textTool.textsRef,
        setTexts: textTool.setTexts,
        handleTextMove: textTool.handleTextMove,
        setTextMembership: textTool.setTextMembership,
        setLiveMemberTransform: store.liveTransform.set,
    })

    // Raster members (#541): add, COPY-snapshot (both to the store's imageDrop,
    // where the Frame port's drops read them), move under THE RULE.
    const imageMembers = useFrameImageMembers({
        emitAction,
        setFrameImages: store.lists.images.set,
        frameImagesRef: refs.frameImagesRef,
        imageDrop: store.imageDrop,
        latestNodesRef,
        getInDocTextureId: o.getInDocTextureId,
        embedBuffer: o.embedBuffer,
        setLiveMemberTransform: store.liveTransform.set,
        maybeGroupMove: vectorEditing.maybeGroupMove, dropAcrossFrames: vectorEditing.dropAcrossFrames,
        chainSources: () => ({ nodes: latestNodesRef.current, paths: refs.vectorPathsRef.current, groups: refs.vectorGroupsRef.current, images: refs.frameImagesRef.current, texts: textTool.textsRef.current }),
    })

    return { textTool, vectorEditing, imageMembers }
}
