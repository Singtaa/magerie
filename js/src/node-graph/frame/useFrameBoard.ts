// The board's late Frame hooks in one mount (#926 A10 step 5,
// docs/frame-member-store-design.md): the state preview, the member
// commands, the transform box, snapping and measuring, the groups as board
// selections, the typed member fields, the image textures and the style bar,
// reading the member store, plus the Frame bodies' FrameBoardContext value,
// the Frame layers' FrameOverlaysContext value (step 6) and
// BoardVectorContent's FrameContentContext value (step 6b-3). The host,
// FrameBoardProvider, calls it once below NodeGraph and provides those
// (step 6b-4), so a member selection change renders the host and not
// NodeGraph; the board View's handlers reach it through the Frame port
// (createFrameBoardPort). The member commands take the board's keys first and
// hand it the rest. The early Frame hooks (text tool, vector editing, image
// members) still run in NodeGraph and come in whole until step 7 moves them
// here.

import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { SharedValue } from "../../animation"
import type { VectorFrameParams } from "../../node-types"
import type { FrameImageElement, VectorGroup, VectorPath } from "../../graph-model"
import { findCapturingFrameForPath } from "./vectorFrameCapture"
import type { Connection, GraphNode, NodeGraphAction, TextToolDefaults } from "../types"
import { appendedBy, type Action, type ActionLog } from "../../actions"
import type { AlignMode, DistributeAxis } from "../../frame-snap"
import { alignCommand, distributeCommand, noteBoardCommand, tidyCommand } from "../boardCommands"
import type { UseTextToolResult } from "../hooks/types"
import { suppressesAnchorEdit } from "./frameAnimation"
import { useFrameStatePreview, type PreviewParamWriter } from "./useFrameStatePreview"
import { useFrameMemberCommands, type UseFrameMemberCommandsOptions } from "./useFrameMemberCommands"
import { useMemberTransform } from "./useMemberTransform"
import { useLastUsedFrameSnapSync } from "./frameSnapPrefs"
import { useFrameSnap } from "./useFrameSnap"
import { useFrameMeasure, type UseFrameMeasureOptions } from "./useFrameMeasure"
import { useFrameGroupSelection } from "./useFrameGroupSelection"
import { useMemberFields } from "./useMemberFields"
import { useFrameImageTextures } from "./useFrameImageTextures"
import { useVectorStyleBar, type UseVectorStyleBarOptions } from "./useVectorStyleBar"
import type { useFrameVectorEditing } from "./useFrameVectorEditing"
import type { UseFrameImageMembersResult } from "./useFrameImageMembers"
import type { FrameContent, FrameMemberStore, FrameOverlays } from "./types"

export interface UseFrameBoardOptions {
    memberStore: FrameMemberStore
    /** The early Frame hooks' results, whole (step 7 moves those hooks in). */
    textTool: UseTextToolResult
    vectorEditing: ReturnType<typeof useFrameVectorEditing>
    imageMembers: UseFrameImageMembersResult
    /** NodeGraph's member refs, synced at its render and shared with the early
     *  hooks, which write one in a handler (a Frame scale's groups): such a
     *  write reaches the commands within the same dispatch. */
    refs: {
        vectorPathsRef: MutableRefObject<VectorPath[]>
        vectorGroupsRef: MutableRefObject<VectorGroup[]>
        frameImagesRef: MutableRefObject<FrameImageElement[]>
        selectedVectorPathIdsRef: MutableRefObject<Set<string>>
        selectedFrameImageIdsRef: MutableRefObject<Set<string>>
        selectedFrameGroupIdsRef: MutableRefObject<ReadonlySet<string>>
    }
    nodes: GraphNode[]
    connections: Connection[]
    latestNodesRef: MutableRefObject<GraphNode[]>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    emitAction: (action: NodeGraphAction) => void
    handleParamChange: PreviewParamWriter
    frameClips: Parameters<typeof useFrameStatePreview>[6]
    viewportScale: SharedValue<number>
    previewClock: Parameters<typeof useFrameStatePreview>[8]
    activeDesignTool: UseFrameMemberCommandsOptions["activeDesignTool"]
    onActivatePointerTool: UseFrameMemberCommandsOptions["onActivatePointerTool"]
    interactionStore: UseFrameMemberCommandsOptions["interactionStore"]
    selectedNodeIdsRef: UseFrameMemberCommandsOptions["selectedNodeIdsRef"]
    pointerWorld: UseFrameMemberCommandsOptions["pointerWorld"]
    containerSize: UseFrameMemberCommandsOptions["containerSize"]
    screenToWorld: UseFrameMemberCommandsOptions["screenToWorld"]
    bumpVectorFrameMembership: () => void
    onBoardKeyDown: UseFrameMemberCommandsOptions["onBoardKeyDown"]
    onBoardKeyUp: UseFrameMemberCommandsOptions["onBoardKeyUp"]
    /** The measure tool's pointer plumbing (the board's handlers it wraps). */
    measure: Pick<UseFrameMeasureOptions, "onPointerMoveCapture" | "onScroll" | "onMagnify" | "enabled">
    readAsset: Parameters<typeof useFrameImageTextures>[1]
    styleBar: Pick<UseVectorStyleBarOptions, "brushSettings" | "getColorDropTarget" | "commitColorDropFill">
    /** What only the Frame's layers in DesignToolOverlays take: the board aids
     *  (with the rulers up the snap shows the guides too), the shape tools'
     *  style, the text defaults, the titlebar's inset, NodeGraph's bake, and
     *  for the toolbar's text style the action log and where a committed
     *  style rolls into the text tool's defaults. */
    overlays: Pick<FrameOverlays, "aids" | "pathStyle" | "textDefaults" | "topInset"> & {
        bakePath: FrameOverlays["path"]["bake"]
        actionLog: ActionLog
        onTextDefaultsChange?: (patch: Partial<TextToolDefaults>, entry: Action | null) => void
    }
}

const NO_ITEMS: never[] = []

export function useFrameBoard(options: UseFrameBoardOptions) {
    const {
        memberStore, textTool, vectorEditing, imageMembers,
        nodes, connections, latestNodesRef, setNodes, emitAction, handleParamChange,
        frameClips, viewportScale, previewClock, activeDesignTool, onActivatePointerTool,
        interactionStore, selectedNodeIdsRef, containerSize, screenToWorld, bumpVectorFrameMembership,
    } = options
    const { vectorPathsRef, vectorGroupsRef, frameImagesRef, selectedVectorPathIdsRef, selectedFrameImageIdsRef, selectedFrameGroupIdsRef } = options.refs
    const {
        texts, textsRef, setTexts, selectedTextObjectIdsRef,
        handleTextCreate, handleTextBeginEdit, handleTextCommit, handleTextResize, handleTextDelete,
    } = textTool
    const {
        handleVectorPathEdit, handleVectorPathStyle, handleVectorPathDelete, handleSetVectorFrameSize, handleScaleVectorFrame, handleFrameScalePreview,
        handleSetVectorFrameOutputSize, getVectorFrameMembers, getVectorFrameGroups, getVectorFrameImages, getVectorFrameTexts,
        handleTextMoveWithCapture, getFrameImageTextureId, handleVectorMemberAction, dropAcrossFrames,
    } = vectorEditing
    const { handleFrameImageEdit, handleRemoveFrameImage } = imageMembers

    // What the host's mirrors show this render (useFrameMembers syncs them).
    const vectorPaths = memberStore.lists.paths.shown() ?? NO_ITEMS, setVectorPaths = memberStore.lists.paths.set
    const vectorGroups = memberStore.lists.groups.shown() ?? NO_ITEMS, setVectorGroups = memberStore.lists.groups.set
    const frameImages = memberStore.lists.images.shown() ?? NO_ITEMS, setFrameImages = memberStore.lists.images.set
    const {
        paths: selectedVectorPathIds, images: selectedFrameImageIds, groups: selectedFrameGroupIds,
        texts: selectedTextObjectIds, editingText: editingTextId,
    } = useSyncExternalStore(memberStore.subscribe, memberStore.getSelection)
    const liveMemberTransform = useSyncExternalStore(memberStore.liveTransform.subscribe, memberStore.liveTransform.get)
    const setLiveMemberTransform = memberStore.liveTransform.set
    const frameStateDataRef = memberStore.stateData

    // A Frame's params mid-gesture (the store's liveParams); a release's value
    // goes when the nodes come.
    const liveFrameParams = useSyncExternalStore(memberStore.liveParams.subscribe, memberStore.liveParams.get)
    useEffect(() => { memberStore.liveParams.set(prev => prev?.done ? null : prev) }, [memberStore, nodes])
    const frameNodes = useMemo(() => {
        const live = liveFrameParams
        if (!live) return nodes
        return nodes.map(n => n.id === live.nodeId ? { ...n, params: { ...n.params, ...live.params } } : n)
    }, [nodes, liveFrameParams])
    const { frameStateData: baseFrameStateData, toggleStatePreview, statePreviewFrameId, scrubPlayhead, subscribePreviewTime } =
        useFrameStatePreview(frameNodes, vectorPaths, vectorGroups, frameImages, texts, handleParamChange, frameClips, viewportScale, previewClock)

    // Measured text boxes (#551): TextObjectView's onLayout reports the world
    // origin + LAYOUT size (transforms never affect layout), which is exactly
    // the base box the transform handles need - the one thing the authoring
    // side cannot compute (only the platform text engine knows the rendered
    // box). A ref + version counter: rects land on every relayout, and only
    // a meaningful change should recompute the handle memo. The GUARD is
    // load-bearing: text gestures patch their raw state live, so mid-gesture
    // relayouts report moving values - the gesturing element's rect stays
    // frozen at its gesture-start snapshot.
    const textRectsRef = memberStore.textRects.ref

    // The pen's committed path, as an undoable action through history; a
    // path drawn over a Frame is captured into it (frameId tagged before the
    // action, so capture rides the single addVectorPath entry).
    const commitPath = useCallback((rawPath: VectorPath) => {
        let path = rawPath
        if (!path.frameId) {
            const frameId = findCapturingFrameForPath(latestNodesRef.current, path)
            if (frameId) path = { ...path, frameId }
        }
        setVectorPaths(prev => [...prev, path])
        if (path.frameId) bumpVectorFrameMembership()  // captured-on-draw
        emitAction({ type: "addVectorPath", path })
    }, [latestNodesRef, setVectorPaths, emitAction, bumpVectorFrameMembership])
    // A dropped file's members (#619): the LOCAL half of the dual-source
    // contract; the history/pipeline half rides the drop's composite addNodes.
    const appendVectorMembers = useCallback((paths: VectorPath[], groups: VectorGroup[]) => {
        if (paths.length > 0) setVectorPaths(prev => [...prev, ...paths])
        if (groups.length > 0) setVectorGroups(prev => [...prev, ...groups])
        bumpVectorFrameMembership()
    }, [setVectorPaths, setVectorGroups, bumpVectorFrameMembership])

    const builtCommands = useFrameMemberCommands({
        selectedVectorPathIdsRef, selectedFrameImageIdsRef, selectedTextObjectIdsRef, selectedFrameGroupIds, selectedFrameGroupIdsRef,
        vectorPathsRef, frameImagesRef, textsRef, vectorGroupsRef, latestNodesRef, frameStateDataRef, textRectsRef,
        setVectorPaths, setFrameImages, setTexts, setVectorGroups, setNodes, emitAction, bumpVectorFrameMembership, memberStore,
        nudgeGroupBy: (dx, dy, phase) => nudgeGroupBy(dx, dy, phase), boardDragGroup: (id, deep) => boardDragGroup(id, deep),
        onBoardKeyDown: options.onBoardKeyDown, onBoardKeyUp: options.onBoardKeyUp, interactionStore, handleVectorMemberAction, selectedNodeIdsRef, pointerWorld: options.pointerWorld, containerSize, screenToWorld, commitPath, createText: handleTextCreate, activeDesignTool, onActivatePointerTool,
    })
    // Align, distribute and tidy are Action Bar commands: noted here, where
    // the panel and the bridge both reach them.
    const commandLog = options.overlays.actionLog
    const builtAlign = builtCommands.memberAlign
    // Both objects are new each render, as the hook's result is.
    const notedAlign = {
        ...builtAlign,
        alignMembers: (mode: AlignMode) => noteBoardCommand(commandLog, alignCommand(mode, "members"), () => builtAlign.alignMembers(mode)),
        distributeMembers: (axis: DistributeAxis) => noteBoardCommand(commandLog, distributeCommand(axis, "members"), () => builtAlign.distributeMembers(axis)),
        tidyMembers: () => noteBoardCommand(commandLog, tidyCommand(), () => builtAlign.tidyMembers()),
    }
    const commands = { ...builtCommands, memberAlign: notedAlign }
    memberStore.commands.current = commands
    const { memberAlign, beginCopyFor, pointNudge, groupKeys } = commands
    const textRectsVersion = useSyncExternalStore(memberStore.textRects.version.subscribe, memberStore.textRects.version.get)
    const bumpTextRects = memberStore.textRects.bump
    const { jointLive } = memberStore
    const liveMemberTransformRef = useRef(liveMemberTransform)
    liveMemberTransformRef.current = liveMemberTransform
    const handleTextObjectLayout = useCallback((id: string, rect: { x: number; y: number; width: number; height: number }) => {
        if (liveMemberTransformRef.current?.elementId === id) return
        const prev = textRectsRef.current.get(id)
        if (prev && Math.abs(prev.x - rect.x) < 0.5 && Math.abs(prev.y - rect.y) < 0.5
            && Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5) return
        textRectsRef.current.set(id, rect)
        // A joint box gesture previews without a board render; its commit re-reads the rect.
        if (!jointLive.get()) bumpTextRects()
    }, [jointLive, bumpTextRects, textRectsRef])
    useEffect(() => {
        const ids = new Set(texts.map(t => t.id))
        for (const k of Array.from(textRectsRef.current.keys())) {
            if (!ids.has(k)) textRectsRef.current.delete(k)
        }
    }, [texts, textRectsRef])

    // Member transform handles (#550 A2 + #558 + #551): the selected member's
    // transform box contract, the live-merged preview map, and the base-state
    // display patch. See useMemberTransform.
    const { memberTransform, frameStateData, displayFrameImages, boardEditPathId, editPathChain, pathPoints } = useMemberTransform({
        activeDesignTool, selectedVectorPathIds, selectedFrameImageIds,
        selectedTextObjectIds, selectedFrameGroupIds, editingTextId,
        vectorPaths, setVectorPaths, vectorGroups, frameImages, texts, textRectsRef, textRectsVersion,
        writeTextPatch: handleTextResize,
        bumpTextRectsVersion: bumpTextRects,
        nodes, emitAction, statePreviewFrameId,
        baseFrameStateData, liveMemberTransform, setLiveMemberTransform,
        setFrameImages, latestNodesRef,
    })
    frameStateDataRef.current = frameStateData

    useLastUsedFrameSnapSync()
    const frameSnap = useFrameSnap({
        nodes, paths: vectorPaths, groups: vectorGroups, images: frameImages, texts, frameStateData,
        textRect: id => textRectsRef.current.get(id), viewportScale, guidesShown: !!options.overlays.aids?.rulers,
        selection: () => selectionMembers(),
        copyFor: beginCopyFor,
    })
    const measured = useFrameMeasure({ api: frameSnap, screenToWorld, ...options.measure })
    // Groups as board selections (#993): see useFrameGroupSelection.
    const {
        selectFrameGroup, selectPath, selectImage, selectText,
        boardSelectPath, boardSelectImage, boardSelectText, boxTransform, groupDragMembers, boardDragGroup,
        handleBoardPathEdit, handleBoardImageEdit, handleBoardTextMove, nudgeGroupBy, selectFrameLevel, selectionMembers, frameHover,
    } = useFrameGroupSelection({
        activeDesignTool, selectedFrameGroupIds, memberStore,
        vectorPaths, vectorGroups, frameImages, texts, nodes, latestNodesRef, textRectsRef, textRectsVersion,
        frameStateData, statePreviewFrameId, liveMemberTransform, setLiveMemberTransform,
        setVectorGroups, handleVectorMemberAction, dropAcrossFrames,
        emitAction, memberTransform, pathPoints,
        selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, handleVectorPathEdit, handleFrameImageEdit, handleTextMoveWithCapture, jointLive,
    })
    memberStore.transformUp.current = boxTransform !== undefined

    // The typed member fields: one stable channel (useMemberFields' header).
    const memberFields = useMemberFields({
        memberTransform, activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds,
        vectorPaths, vectorGroups, frameImages, texts, textRectsRef, textRectsVersion, nodes, statePreviewFrameId, latestNodesRef, emitAction, handleVectorPathEdit,
        onMemberAction: handleVectorMemberAction, onParamChange: handleParamChange,
    })

    // THE STATES RULE for the text reflow box (#551): with a NON-base state
    // active on the selected member's frame, geometry edits are off - the
    // 8-handle maxWidth/boxHeight resize must not mount (it writes base
    // geometry), exactly as anchor editing is suppressed for paths. Computed
    // here (not from memberTransform) so the gate holds even before the
    // measured box lands.
    const textGeometryLocked = React.useMemo(() => {
        if (selectedTextObjectIds.size !== 1) return false
        const t = texts.find(tt => tt.id === [...selectedTextObjectIds][0])
        if (!t?.frameId) return false
        const f = nodes.find(n => n.id === t.frameId)
        if (!f) return false
        return suppressesAnchorEdit((f.params ?? {}) as unknown as VectorFrameParams)
    }, [selectedTextObjectIds, texts, nodes])

    // Raster members (#541): asset textures for the on-board overlay.
    const frameImageTextures = useFrameImageTextures(frameImages, options.readAsset)
    memberStore.imageTextures.current = frameImageTextures

    // The Frame's members (kept fresh per Frame by its facts' kindStamp)
    // and actions, for its body: out of slotCtx (FrameBoardContext).
    const frameBoard = useMemo(() => ({
        getVectorFrameMembers, getVectorFrameGroups, getVectorFrameImages, getVectorFrameTexts, getFrameImageTextureId,
        onDeleteVectorPath: handleVectorPathDelete, onSelectVectorPath: selectPath, onSelectFrameGroup: selectFrameGroup,
        onSetVectorFrameSize: handleSetVectorFrameSize, onScaleVectorFrame: handleScaleVectorFrame,
        onFrameScalePreview: handleFrameScalePreview, onSetVectorFrameOutputSize: handleSetVectorFrameOutputSize,
        onVectorMemberAction: handleVectorMemberAction, memberFields, pointBox: pathPoints.box,
        onSelectFrameText: selectText, onDeleteFrameText: handleTextDelete,
        onSelectFrameImage: selectImage, onRemoveFrameImage: handleRemoveFrameImage,
        onToggleStatePreview: toggleStatePreview, onScrubPlayhead: scrubPlayhead,
        statePreviewFrameId: statePreviewFrameId ?? null, store: memberStore,
    }), [
        getVectorFrameMembers, getVectorFrameGroups, getVectorFrameImages, getVectorFrameTexts, getFrameImageTextureId,
        handleVectorPathDelete, selectPath, selectFrameGroup, handleSetVectorFrameSize, handleVectorMemberAction,
        selectText, handleTextDelete, selectImage, handleRemoveFrameImage, toggleStatePreview, scrubPlayhead,
        memberFields, pathPoints.box, statePreviewFrameId, memberStore,
    ])

    // Vector style bar (#351): the facts the selected path's floating bar
    // needs, for a SINGLE selection only (a multi-select styles nothing in
    // particular, so the bar stays hidden). The selected id can briefly name
    // a path the lists do not hold (undo / delete races). Its raster half:
    // stamp target, pressure curve, stamp.
    const vectorBar = useVectorStyleBar({
        selectedVectorPathIds,
        vectorPaths,
        nodes,
        connections,
        emitAction,
        ...options.styleBar,
    })

    // The Frame's layers in DesignToolOverlays (FrameOverlaysContext): the
    // values its props were, so a change here renders those layers alone.
    const { aids, pathStyle, textDefaults, topInset, bakePath, actionLog, onTextDefaultsChange } = options.overlays
    // The toolbar's style edit: patch the object and, on commit, roll the
    // changed fields into the tool defaults so the next placement inherits them.
    const onTextDefaultsChangeRef = useRef(onTextDefaultsChange)
    onTextDefaultsChangeRef.current = onTextDefaultsChange
    const { handleTextStyle } = textTool
    const styleText = useCallback<FrameOverlays["text"]["style"]>((id, patch, phase) => {
        const entry = appendedBy(actionLog, () => handleTextStyle(id, patch, phase))
        if (phase === "commit" && onTextDefaultsChangeRef.current) {
            const d: Partial<TextToolDefaults> = {}
            if (patch.fontFamily !== undefined) d.fontFamily = patch.fontFamily
            if (patch.fontSize !== undefined) d.fontSize = patch.fontSize
            if (patch.color !== undefined) d.color = patch.color
            if (patch.fontWeight !== undefined) d.fontWeight = patch.fontWeight
            if (patch.italic !== undefined) d.italic = patch.italic
            if (Object.keys(d).length > 0) onTextDefaultsChangeRef.current(d, entry)
        }
    }, [handleTextStyle, actionLog])
    const { canBake, canUseAsMask, onUseAsMask, stampTargetLabel, renderStampCurve, onStamp } = vectorBar
    const { finishShape, placeText } = commands
    const overlays = useMemo((): FrameOverlays => ({
        store: memberStore, paths: vectorPaths, groups: vectorGroups, images: displayFrameImages, texts, frameStateData,
        box: boxTransform, pathPoints, editPathId: boardEditPathId, editPathChain, textGeometryLocked,
        snap: frameSnap, align: memberAlign, pointNudge, fields: memberFields,
        bar: { canBake, canUseAsMask, onUseAsMask, stampTargetLabel, renderStampCurve, onStamp },
        pathStyle, textDefaults, aids, nodes, onParamChange: handleParamChange, topInset,
        path: { commit: finishShape, select: selectPath, edit: handleVectorPathEdit, delete: handleVectorPathDelete, bake: bakePath, style: handleVectorPathStyle },
        text: {
            create: placeText, select: selectText, beginEdit: handleTextBeginEdit, commit: handleTextCommit,
            move: handleTextMoveWithCapture, resize: handleTextResize, style: styleText, layout: handleTextObjectLayout,
        },
    }), [
        memberStore, vectorPaths, vectorGroups, displayFrameImages, texts, frameStateData,
        boxTransform, pathPoints, boardEditPathId, editPathChain, textGeometryLocked, frameSnap, memberAlign, pointNudge, memberFields,
        canBake, canUseAsMask, onUseAsMask, stampTargetLabel, renderStampCurve, onStamp, pathStyle, textDefaults, aids, nodes, handleParamChange, topInset,
        finishShape, selectPath, handleVectorPathEdit, handleVectorPathDelete, bakePath, handleVectorPathStyle,
        placeText, selectText, handleTextBeginEdit, handleTextCommit, handleTextMoveWithCapture, handleTextResize, styleText, handleTextObjectLayout,
    ])

    // BoardVectorContent's members and handlers (FrameContentContext): a
    // change here renders that layer alone.
    const skipTextId = editingTextId ?? null
    const boxTargetId = memberTransform?.elementId ?? null
    const skipId = activeDesignTool === "pointer" ? boardEditPathId : null
    const liftId = memberAlign.lifted
    const content = useMemo((): FrameContent => ({
        jointLive, paths: vectorPaths, groups: vectorGroups, dragOffsets: memberStore.dragOffsets,
        frameStateData, frameImages: displayFrameImages, frameImageTextures,
        onImageEdit: handleBoardImageEdit, onImageSelect: boardSelectImage, selectedImageIds: selectedFrameImageIds,
        frameTexts: texts, skipTextId, selectedTextIds: selectedTextObjectIds,
        onTextSelect: boardSelectText, onTextBeginEdit: handleTextBeginEdit, onTextMove: handleBoardTextMove, onTextLayout: handleTextObjectLayout,
        boxTargetId, onPathSelect: boardSelectPath, onPathEdit: handleBoardPathEdit, groupDragMembers,
        selectedPathIds: selectedVectorPathIds, selectionMembers, hover: frameHover, skipId, liftId,
    }), [
        jointLive, vectorPaths, vectorGroups, memberStore, frameStateData, displayFrameImages, frameImageTextures,
        handleBoardImageEdit, boardSelectImage, selectedFrameImageIds, texts, skipTextId, selectedTextObjectIds,
        boardSelectText, handleTextBeginEdit, handleBoardTextMove, handleTextObjectLayout,
        boxTargetId, boardSelectPath, handleBoardPathEdit, groupDragMembers, selectedVectorPathIds, selectionMembers, frameHover, skipId, liftId,
    ])

    // The board View's measure handlers, the bridge's level pick, the fit's
    // Frame scale and a dropped file's members, for the Frame port's delegates
    // (its keys go to the commands).
    memberStore.host.current = { measured, selectFrameLevel, scaleFrameLocal: vectorEditing.applyFrameScaleLocal, appendVectorMembers }

    return {
        // FrameBoardProvider's values (FrameSnapContext, FrameBoardContext,
        // FrameOverlaysContext, FrameContentContext, the preview clock) and
        // the keys it renders.
        frameSnap, frameBoard, overlays, content, subscribePreviewTime, groupKeys,
    }
}
