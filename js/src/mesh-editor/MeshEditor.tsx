// The 3D editor over the board (docs/design/3d-mesh.md section 9): the
// backdrop and the native viewport (MeshViewElement), filling the window
// under the title bar's pills. The camera, picking, box select and the gizmos
// are native; this file binds the keys (the modal edit:mesh scope, section
// 14), turns each edit the viewport reports into one step in the document's
// journal, and opens the right-click menu with the modes and the modeling
// ops (the viewport runs them: MeshViewElement.runOp). The laser (G) is the
// board's, in screen space over the viewport. The view cube is the
// viewport's; the view's name it sends shows under it (MeshViewName). The
// board stays mounted under it.

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { useSettingsOptional } from "../settings"
import { flushSync } from "../reconciler"
import { Button, Text, View, useContextMenu, useOverlayFocus } from "../components"
import type { MenuItemOrSeparator } from "../components"
import { useSizing, useSpacing, useTheme } from "../theme"
import type { LayoutEvent, TransitionValue } from "../styles"
import { useScope } from "../keybindings"
import type { MeshCamera, MeshPlaneView, MeshRetargetProfile, MeshRetargetReport, MeshViewAction, MeshViewElement } from "../magerie"
import { meshForNode, meshLightNamed, meshViewLook, setMeshViewLook, skeletonForNode, toggleMeshShading } from "../mesh"
import { BrushCursor, LaserPointerOverlay, useMeshViewLook } from "../node-graph"
import { useMeshKey, usePointerKey } from "./meshKeys"
import { useModelPaint } from "./useModelPaint"
import { useMeshCopies } from "./useMeshCopies"
import { useMeshVoiceSurface } from "./voiceSurface"
import { LiveReadout } from "./MeshReadout"
import { ClipTransport, meshClips } from "./ClipTransport"
import type { ReadoutValue } from "./MeshReadout"
import { menuItems, meshShadingItems, pickCheckBodyRow, selectUnpaired } from "./meshMenus"
import { MeshTriangleCount } from "./MeshTriangleCount"
import type { MeshSelectionCount } from "./MeshTriangleCount"
import { MeshViewChip, lowLeftFloor } from "./MeshViewChip"
import { MeshViewName } from "./MeshViewName"
import { UVEditorPane } from "./UVEditorPane"
import { MeshPlanesPanel, planeSide, useBoardPlanes } from "./MeshPlanesPanel"
import { MeshPartsPanel, selectionMaterialMenu } from "./MeshPartsPanel"
import { HierarchyDock, HIERARCHY_PANEL_WIDTH, viewMenuItems } from "../editor3d"
import type { MeshPartsActions } from "./MeshPartsPanel"
import { MeshQuadsPanel } from "./MeshQuadsPanel"
import { MeshSymmetryPanel, symmetryParams, useSymmetryPanelAt } from "./MeshSymmetryPanel"
import { MeshSoftPanel, SOFT_PANEL_WIDTH } from "./MeshSoftPanel"
import { MeshCheckBodyPanel, useCheckBodyPanelAt } from "./MeshCheckBodyPanel"
import type { MeshViewNameFlash } from "./MeshViewName"
import type { MeshEditorClosing, MeshEditorController, MeshEditorProps, MeshEditorSession } from "./types"
import { BACKDROP, DIVIDER, FADE, FILL, LASER_LAYER, LEFT_HALF, MESH_EDITOR_MOTION_MS, MOTION, RIGHT_HALF, WHOLE, previewBox, stageStyle, useOpening } from "./editorShell"
import type { Box } from "./editorShell"
import { OpenSkeletonEditor } from "./SkeletonEditor"
import { meshCommand } from "./meshCommands"
import { useEditorBar } from "./EditorActionBar"
import { ConformReport, JointCard, JointHoverName, PoseCard, useRigTools } from "./MeshRigTools"
import { WeightBrushCard } from "./MeshWeightBrushCard"
import { registerSourceCamera, RETARGET_PANEL_WIDTH, RetargetLabel, RetargetPane, RetargetPanel } from "./retarget"

const LEFT_THIRD = { ...LEFT_HALF, width: "33.3333%" as const }
const CENTER_THIRD = { ...LEFT_THIRD, left: "33.3333%" as const }
const RIGHT_THIRD = { ...RIGHT_HALF, width: "33.3333%" as const }

/** The selection's Material submenu after a separator; none without one. */
function withMaterial(item: MenuItemOrSeparator | null): MenuItemOrSeparator[] {
    return item ? [{ separator: true }, item] : []
}

export function MeshEditor({ editor, laserColor, board, onBrushBarHost, bars, onBarKeys }: MeshEditorProps) {
    // A Skeleton's Model view is this editor on its own mesh; Build and Animate are the Skeleton editor.
    if (editor.session?.kind === "skeleton" && editor.skeletonView !== "model") return <OpenSkeletonEditor key={editor.session.nodeId} editor={editor} session={editor.session} laserColor={laserColor} board={board} bars={bars} onBarKeys={onBarKeys} />
    if (editor.session) return <OpenEditor key={`${editor.session.nodeId}-${editor.session.kind ?? "mesh"}`} editor={editor} session={editor.session} laserColor={laserColor} board={board} onBrushBarHost={onBrushBarHost} bars={bars} onBarKeys={onBarKeys} />
    if (editor.closing) return <ClosingEditor key={editor.closing.seq} editor={editor} closing={editor.closing} board={board} />
    return null
}

/** The node's material picture as the board has it now (Set A 4): a Mesh
 *  node's output texture is its albedo, the one its preview draws. A stroke
 *  repaints it in place under the same id, so the node's settle count rides
 *  with it, and the views redraw when either moves. */
function useBoardAlbedo(board: MeshEditorProps["board"], nodeId: string): { albedo: string | undefined; slots: Array<string | undefined>; glows: Array<string | undefined>; revision: number } {
    const read = () => ({ albedo: board?.textureOf(nodeId), slots: board?.slotTexturesOf?.(nodeId) ?? [], glows: board?.slotGlowsOf?.(nodeId) ?? [], revision: board?.revisionOf(nodeId) ?? 0 })
    const [now, setNow] = useState(read)
    useEffect(() => {
        const update = () => setNow(prev => {
            const next = read()
            const same = (a: Array<string | undefined>, b: Array<string | undefined>) => a.length === b.length && a.every((t, i) => t === b[i])
            return next.albedo === prev.albedo && same(next.slots, prev.slots) && same(next.glows, prev.glows) && next.revision === prev.revision ? prev : next
        })
        update()
        if (!board) return
        return board.subscribe(update)
    // read stands for board and nodeId.
    }, [board, nodeId])
    return now
}

/** The canvas the albedo is painted on (MeshEditorBoard.liveCanvasOf), read
 *  again on each board change: the views draw its live output during a
 *  stroke (docs/design/3d-hand-paint-workflow.md, item 1). */
function useLiveCanvas(board: MeshEditorProps["board"], nodeId: string): string | null {
    const read = () => board?.liveCanvasOf?.(nodeId) ?? null
    const [now, setNow] = useState(read)
    useEffect(() => {
        const update = () => setNow(read())
        update()
        if (!board) return
        return board.subscribe(update)
    // read stands for board and nodeId.
    }, [board, nodeId])
    return now
}

/** The plane a camera looks along, if it is one of the three planes' views. */
function facedPlane(view: MeshViewElement | null): MeshPlaneView | null {
    const cam = view?.getCamera()
    if (!cam || !cam.ortho) return null
    const near = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180) < 1
    if (Math.abs(Math.abs(cam.pitch) - 90) < 1) return "top"
    if (Math.abs(cam.pitch) > 1) return null
    if (near(cam.yaw, 0) || near(cam.yaw, 180)) return "front"
    if (near(cam.yaw, 90) || near(cam.yaw, -90)) return "side"
    return null
}

// The stage at rest is the window: the bar sits where the board shows it.
const BRUSH_BAR_HOST = { ...FILL, pointerEvents: "box-none" as const }

function OpenEditor({ editor, session, laserColor, board, onBrushBarHost, bars, onBarKeys }: MeshEditorProps & { session: MeshEditorSession }) {
    const { nodeId } = session
    // The mesh loads when the editor opens on a node whose preview never drew;
    // a Skeleton's is its own mesh, in the engine mesh that holds its joints.
    const [meshId] = useState(() => (session.kind === "skeleton" ? skeletonForNode(nodeId) : meshForNode(nodeId)) ?? "")
    const [camera] = useState(() => session.camera ?? null)
    // The mesh's history learns the mode the editor opens in, with no step.
    const openingMode = React.useRef(editor.mode)
    useEffect(() => { if (meshId) magerie.mesh?.setMode(meshId, openingMode.current, true) }, [meshId])
    const { openContextMenu } = useContextMenu()
    const theme = useTheme()
    const { colors } = theme

    useScope("edit:mesh", true, { modal: true })
    const actionBar = useEditorBar({ kind: "mesh", store: bars?.mesh, editor, onBarKeys })
    // The viewport takes the keys at once (a held X, V or C reaches it before
    // the first click), and the board gets them back on leaving.
    useOverlayFocus("mesh-editor-viewport")
    const view = editor.viewRef
    // While the camera moves (a fly, an Alt drag), W A S D Q E are the
    // viewport's: the tool keys pass.
    const still = useCallback(() => !(view.current?.isNavigating() ?? false), [view])
    useMeshKey("mesh.tool.select", () => editor.setTool("select"), { when: still })
    usePointerKey(editor)
    useMeshKey("mesh.tool.move", () => editor.setTool("move"), { when: still })
    useMeshKey("mesh.tool.rotate", () => editor.setTool("rotate"), { when: still })
    useMeshKey("mesh.tool.scale", () => editor.setTool("scale"), { when: still })
    useMeshKey("mesh.tool.paint", () => editor.setTool("paint"), { when: still })
    useMeshKey("mesh.tool.laser", () => editor.setLaser(true), { when: still })
    useMeshKey("mesh.frame", () => view.current?.frame(false), { when: still })
    useMeshKey("mesh.frameAll", () => view.current?.frame(true), { when: still })
    useMeshKey("mesh.mode.next", () => editor.stepMode(1))
    useMeshKey("mesh.mode.previous", () => editor.stepMode(-1))
    useMeshKey("mesh.select.all", () => { view.current?.selectBy("all") }, { when: still })
    useMeshKey("mesh.select.invert", () => { view.current?.selectBy("invert") }, { when: still })
    useMeshKey("mesh.select.grow", () => { view.current?.selectBy("grow") }, { when: still })
    useMeshKey("mesh.select.shrink", () => { view.current?.selectBy("shrink") }, { when: still })
    useMeshKey("mesh.op.extrude", () => view.current?.runOp("extrude"), { when: still })
    useMeshKey("mesh.op.bevel", () => view.current?.runOp("bevel"), { when: still })
    // While a number drives a drag or a live op, Backspace and the digits
    // edit the number.
    const unnumbered = useCallback(() => still() && !(view.current?.takesNumber() ?? false), [view, still])
    // The View and Shading menus at the pointer (keys.ts): the digits are the
    // Action Bar's, the old keys pick inside. The look (mesh/viewLook.ts) is
    // shared with the node's preview.
    useMeshKey("mesh.menu.view", () => openContextMenu(viewMenuItems(editorRef.current.viewRef.current), actionBar.pointer(), { pickKeys: true }), { when: still })
    useMeshKey("mesh.menu.shading", () => openContextMenu(meshShadingItems(editorRef.current), actionBar.pointer(), { pickKeys: true }), { when: still })
    useMeshKey("mesh.op.dissolve", () => view.current?.runOp("dissolve"), { when: unnumbered })
    useMeshKey("mesh.op.delete", () => view.current?.runOp("delete"), { when: unnumbered })
    useMeshKey("mesh.undo", editor.undo)
    useMeshKey("mesh.redo", editor.redo)
    useMeshKey("mesh.escape", () => {
        // A bend (Show Joints) goes back to rest before a pose does.
        if ((view.current?.viewState()?.joints?.bent ?? 0) > 0) {
            view.current?.escape()
            return
        }
        if (rigRef.current?.escape()) return
        if (editor.planesOpen) editor.setPlanesOpen(false)
        else if (editor.softOpen) editor.setSoftOpen(false)
        else if (editor.laser) editor.setLaser(false)
        else if ((view.current?.escape() ?? "none") === "none") editor.leave()
    })

    const editorRef = React.useRef<MeshEditorController>(editor)
    editorRef.current = editor
    const voice = useMeshVoiceSurface({ editor, session, name: "the Mesh editor", meshId })
    const rigRef = React.useRef<ReturnType<typeof useRigTools> | null>(null)
    const readout = React.useRef<((value: ReadoutValue) => void) | null>(null)
    const [retargetOpen, setRetargetOpen] = useState(false)
    const [previewClip, setPreviewClip] = useState<string>()
    const selectionCount = React.useRef<((s: MeshSelectionCount) => void) | null>(null)
    const [viewName, setViewName] = useState<MeshViewNameFlash | null>(null)
    const [edits, setEdits] = useState(0)
    const opening = useOpening("mesh", nodeId)
    const planes = useBoardPlanes(board, nodeId)
    const { albedo, slots: slotAlbedos, glows: slotGlows, revision: albedoRevision } = useBoardAlbedo(board, nodeId)
    const liveCanvas = useLiveCanvas(board, nodeId)
    const look = useMeshViewLook(nodeId)
    const spacing = useSpacing()
    const planesAt = editor.planesOpen ? magerie.findElementByTestId("mesh-editor-panels")?.getScreenRect() : undefined
    const softAt = editor.softOpen ? magerie.findElementByTestId("mesh-editor-tool-transform")?.getScreenRect() : undefined
    // A notice low in the window (Add Layout to Picture's outcome, what to
    // wire first, or how many triangles Tris to Quads joined), gone after a
    // few seconds.
    const [notice, setNotice] = useState<string | null>(null)
    useMeshCopies({ editorRef, nodeId, meshId, still, notice: setNotice })
    // Use Template Skeleton and Pose Check (MeshRigTools): while a pose shows, the
    // viewport draws the posed copy, its faults marked, and takes no edit.
    const overlaySize = useSettingsOptional()?.settings.skeletonOverlaySize ?? "world"
    const overlayScale = useSettingsOptional()?.settings.skeletonOverlayScale ?? 1
    const rig = useRigTools({
        meshId,
        nodeId,
        label: session.label,
        recordEdit: label => editorRef.current.recordEdit(label),
        edited: () => setEdits(n => n + 1),
        notice: setNotice,
    })
    rigRef.current = rig
    // The Weights tool: the view shows the weights and the joints, a click
    // on a joint picks it and a drag paints it (MeshWeightBrushCard).
    const weighting = editor.tool === "weights" && !editor.laser && !rig.posing
    const setShowJoints = rig.setShowJoints
    useEffect(() => { if (weighting) setShowJoints(true) }, [weighting, setShowJoints])
    // Tris to Quads Options: the panel where the menu opened.
    const menuAt = React.useRef({ x: 0, y: 0 })
    const [quadsAt, setQuadsAt] = useState<{ x: number; y: number } | null>(null)
    const [symmetryAt, closeSymmetry] = useSymmetryPanelAt()
    // The Parts panel lights its rows from the view's selection.
    const [selectionTick, setSelectionTick] = useState(0)
    // A drag's shown op: an edit in the mesh's history that no board step
    // records yet, taken back before the next one runs or the drag lands.
    const live = React.useRef(false)
    const partsActions = useMemo<MeshPartsActions>(() => {
        const endLive = () => {
            if (live.current) magerie.mesh!.undo(meshId)
            live.current = false
        }
        return {
            apply: op => {
                endLive()
                const out = magerie.mesh!.apply(meshId, op)
                if (!out) {
                    setNotice(magerie.mesh!.lastError().replace(/^parts?: /, ""))
                    return false
                }
                editorRef.current.recordEdit(out.label)
                setEdits(n => n + 1)
                setSelectionTick(n => n + 1)
                return true
            },
            selectParts: (list, how) => {
                if (editorRef.current.mode !== "face") flushSync(() => editorRef.current.setMode("face"))
                view.current?.selectParts(list, how)
            },
            hoverPart: part => { view.current?.setHoverPart(part) },
            notice: text => setNotice(text),
            openMenu: (items, at) => openContextMenu(items, at),
            applyLive: op => {
                endLive()
                live.current = magerie.mesh!.apply(meshId, op) !== null
                return live.current
            },
            endLive,
        }
    }, [meshId, openContextMenu])
    const sizing = useSizing()
    const partsOpen = editor.partsOpen && !opening.moving
    const uvOpen = editor.uvOpen && !opening.moving
    const dock = partsOpen ? HIERARCHY_PANEL_WIDTH + theme.spacing.md * 2 : 0
    const [checkBodyAt, closeCheckBody] = useCheckBodyPanelAt()
    const transport = React.useRef<((action: Extract<MeshViewAction, { type: "playback" }>) => void) | null>(null)
    // An edit (a clip op, an undo) can change the mesh's clips: `edits` reads them again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const meshInfo = React.useMemo(() => meshId ? magerie.mesh?.info(meshId) : null, [meshId, edits])
    const bakedClips = meshInfo?.clips?.map(c => c.name) ?? []
    const clips = previewClip && !bakedClips.includes(previewClip) ? [...bakedClips, previewClip] : bakedClips
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const savedRetarget = useMemo(() => Object.values(magerie.mesh?.retargetProfiles(meshId) ?? {}).at(-1), [meshId, edits, albedoRevision])
    const retargetSources = board?.meshNodes?.().filter(n => n.id !== nodeId) ?? []
    const referenceNode = savedRetarget?.referenceNode
    const referenceClip = savedRetarget?.referenceClip ?? savedRetarget?.clip
    const referenceId = referenceNode && retargetSources.some(n => n.id === referenceNode) ? meshForNode(referenceNode) : null
    const sourceNode = savedRetarget?.sourceNode
    const sourceClip = savedRetarget?.clip
    const sourceInfo = retargetSources.find(n => n.id === sourceNode)
    const sourceCamera = sourceInfo?.camera
    const sourceId = sourceInfo ? meshForNode(sourceInfo.id) : null
    const comparison = !uvOpen && !opening.moving && !rig.posing && referenceId && referenceClip && meshClips(referenceId).includes(referenceClip)
        ? { id: referenceId, clip: referenceClip, name: savedRetarget?.name ?? savedRetarget?.clip } : null
    const original = comparison && sourceId && sourceClip && meshClips(sourceId).includes(sourceClip)
        ? { id: sourceId, clip: sourceClip } : null
    const review = React.useRef({ comparison, original })
    review.current = { comparison, original }
    const referenceView = React.useRef<MeshViewElement | null>(null)
    const sourceView = React.useRef<MeshViewElement | null>(null)
    const sourceLink = React.useRef<{ id: string; config: Partial<MeshCamera>; target: MeshCamera; source: MeshCamera } | null>(null)
    const syncReviewCamera = useCallback((now: MeshCamera) => {
        referenceView.current?.setCamera(now)
        const link = sourceLink.current
        sourceView.current?.setCamera(link ? registerSourceCamera(now, link.target, link.source) : now)
    }, [])
    const playbackState = React.useRef<Extract<MeshViewAction, { type: "playback" }> | null>(null)
    const retargetPlayback = React.useRef<typeof transport.current>(null)
    const showing = comparison?.name
    const originalClip = original?.clip
    const originalId = original?.id
    useEffect(() => {
        const reference = referenceView.current
        if (!showing || !reference || !referenceClip) return
        const source = sourceView.current
        // With a shared camera, start from the larger mesh so both fit.
        if (!camera) {
            const bounds = originalId && !sourceCamera ? magerie.mesh?.info(originalId)?.bounds : null
            const size = (b: typeof bounds) => b ? Math.hypot(...b.max.map((value, axis) => value - b.min[axis])) : 0
            const anchor = source && size(bounds) > size(meshInfo?.bounds) ? source : view.current
            if (!sourceLink.current) {
                anchor?.frame(true)
                const framed = anchor?.getCamera()
                if (anchor === source && framed) view.current?.setCamera(framed)
            }
        }
        const cameraNow = view.current?.getCamera()
        if (cameraNow) {
            const link = sourceLink.current
            if (!source || !originalId || !sourceCamera) sourceLink.current = null
            else if (link?.id !== originalId || link.config !== sourceCamera) {
                sourceLink.current = { id: originalId, config: sourceCamera, target: cameraNow,
                    source: { ...cameraNow, ...sourceCamera } }
            }
            syncReviewCamera(cameraNow)
        }
        const status = playbackState.current
        if (status?.clip === showing) {
            reference.setPlayback({ clip: referenceClip, time: status.time, playing: false, loop: false })
            if (originalClip) source?.setPlayback({ clip: originalClip, time: status.time, playing: false, loop: false })
        } else view.current?.setPlayback({ clip: showing, playing: true, loop: true })
    }, [camera, showing, referenceId, referenceClip, originalId, originalClip, sourceCamera, meshInfo?.bounds, syncReviewCamera, view])
    const onRetargetPreview = (report: MeshRetargetReport) => {
        setPreviewClip(report.clip)
        if (playbackState.current?.clip !== report.clip) view.current?.setPlayback({ clip: report.clip, playing: true, loop: true })
    }
    const onRetargetApply = (profile: MeshRetargetProfile & { sourceNode: string }) => {
        const result = editor.runOnNodes([nodeId], { op: "retargetClip", profile })
        if (result.error) return { error: result.error }
        const report = result.outcomes[0]?.outcome.retarget
        if (report) {
            setEdits(n => n + 1)
            onRetargetPreview(report)
        }
        return { report }
    }
    const onAction = useCallback((action: MeshViewAction) => {
        // Show Joints' pick is a selection step in the mesh's history.
        if (action.type === "joints") editorRef.current.noteSelection()
        if (rigRef.current?.onJointsAction(action)) return
        if (action.type === "edit") {
            // The posed copy is shown, never kept: nothing done to it is a step.
            if (rigRef.current?.posing) return
            editorRef.current.recordEdit(action.label, action.command ? meshCommand(action.command) : null)
            setEdits(n => n + 1)
            // Its label is its report: "Tris to Quads (120 quads, 8 triangles left)".
            if (REPORTING_LABELS.some(l => action.label.startsWith(l))) setNotice(action.label)
        } else if (action.type === "notice") setNotice(action.text)
        else if (action.type === "playback") {
            playbackState.current = action
            transport.current?.(action)
            retargetPlayback.current?.(action)
            const { comparison, original } = review.current
            const sync = (clip: string | undefined) => clip && action.clip === comparison?.name
                ? { clip, time: action.time, playing: false, loop: false } : null
            referenceView.current?.setPlayback(sync(comparison?.clip))
            sourceView.current?.setPlayback(sync(original?.clip))
        } else if (action.type === "camera") {
            const cameraNow = editorRef.current.viewRef.current?.getCamera()
            if (cameraNow) syncReviewCamera(cameraNow)
        }
        else if (action.type === "softRadius") editorRef.current.setSoftSelect({ radius: action.radius })
        else if (action.type === "selection") {
            editorRef.current.noteSelection()
            selectionCount.current?.({ mode: action.mode, count: action.count, mirrored: action.mirrored })
            setSelectionTick(n => n + 1)
        }
        else if (action.type === "typed") readout.current?.(action.text === null ? null : { text: action.text, hint: action.hint })
        else if (action.type === "pointerTool") editorRef.current.setTool("select")
        else if (action.type === "pickColor") board?.pickColor?.(action.color)
        else if (action.type === "view") setViewName(prev => ({ name: action.name, x: action.x, y: action.y, seq: (prev?.seq ?? 0) + 1 }))
        else if (action.type === "contextMenu") {
            menuAt.current = { x: action.x, y: action.y }
            const rigRows = rigRef.current?.rows(menuAt.current) ?? []
            const rows = rigRef.current?.posing
                ? rigRows
                : [
                    ...menuItems(editorRef.current, {
                        quadsOptions: () => setQuadsAt(menuAt.current),
                        at: menuAt.current,
                        shadingMenu: () => openContextMenu(meshShadingItems(editorRef.current), menuAt.current, { pickKeys: true }),
                        // A Skeleton's own mesh starts here (it is made with none); a Mesh node has its shape.
                        // Each shape is a submesh of its own, so Bind Submeshes gives each a joint.
                        addShape: session.kind !== "skeleton" ? undefined : shape => {
                            // Face Mode first (its own step), so Move and Scale take the new shape
                            // alone, which the op leaves selected; Object Mode would take the whole
                            // body. Cmd+Z then takes the shape off first.
                            if (editorRef.current.mode !== "face") flushSync(() => editorRef.current.setMode("face"))
                            const ran = editorRef.current.runOnNodes([nodeId], { op: "primitive", shape, add: true, beside: true, part: "new" })
                            if (ran.error !== undefined) {
                                setNotice(ran.error)
                                return
                            }
                            editorRef.current.viewRef.current?.noteSelection()
                            editorRef.current.viewRef.current?.frame(true)
                        },
                    }),
                    ...withMaterial(selectionMaterialMenu(meshId, partsActions.apply)),
                    ...(rigRows.length > 0 ? [{ separator: true as const }, ...rigRows] : []),
                ]
            openContextMenu(rows, { x: action.x, y: action.y })
        }
    }, [openContextMenu, board, meshId, nodeId, session.kind, partsActions, syncReviewCamera])
    useEffect(() => {
        if (!notice) return
        const t = setTimeout(() => setNotice(null), NOTICE_MS)
        return () => clearTimeout(t)
    }, [notice])
    // The UV Editor picks faces: the 3D view shows them in Face Mode.
    const onUVAction = useCallback((action: MeshViewAction) => {
        if (action.type === "edit") {
            editorRef.current.recordEdit(action.label, action.command ? meshCommand(action.command) : null)
            setEdits(n => n + 1)
        } else if (action.type === "uvSelect") {
            editorRef.current.noteSelection()
            if (editorRef.current.mode !== "face") editorRef.current.setMode("face")
        }
    }, [])
    const paint = useModelPaint(editor, view, board, nodeId, meshId, setNotice)
    const painting = editor.tool === "paint" && !editor.laser

    return (
        <View testID="mesh-editor" style={FILL} onLayout={opening.onLayout} onPointerMoveCapture={actionBar.onPointerMoveCapture} onPointerLeave={actionBar.onPointerLeave}>
            <View testID="mesh-editor-backdrop" style={{ ...FILL, backgroundGradient: BACKDROP, opacity: opening.shown ? 1 : 0, transition: FADE }} />
            <View testID="mesh-editor-stage" style={{ ...opening.stage, pointerEvents: opening.moving ? "none" : "auto" }}
                  onPointerDown={paint.onPointerDown} onPointerMove={paint.onPointerMove} onPointerUp={paint.onPointerUp}>
                {/* The views sit at the stage's corner: the ring's place
                    here is its place in the stage. The dock and the panels
                    are outside them, so over those the ring yields. */}
                <View testID="mesh-editor-views" style={{ ...FILL, right: dock,
                    left: comparison && retargetOpen ? RETARGET_PANEL_WIDTH + theme.spacing.xl * 2 : 0 }}
                      onPointerDownCapture={voice.onPointerDownCapture} onPointerUp={voice.onRelease}
                      onPointerMoveCapture={e => { voice.onPointerMoveCapture(e); paint.onPointerMoveCapture(e) }} onPointerLeave={paint.onPointerLeave}>
                    <magerie-mesh-view
                        ref={view}
                        testID="mesh-editor-viewport"
                        meshId={rig.viewMeshId}
                        marks={rig.marks}
                        keptMarks={rig.keptMarks}
                        mode={rig.posing ? "object" : editor.mode}
                        tool={rig.posing ? (rig.selectedJoint !== null && editor.tool === "rotate" ? "rotate" : "select") : editor.tool === "paint" || editor.tool === "weights" ? "select" : editor.tool}
                        paintMode={painting}
                        showJoints={rig.showJoints}
                        overlaySize={overlaySize}
                    overlayScale={overlayScale}
                        xray={editor.xray}
                        snap={editor.snap}
                        symmetry={editor.symmetry}
                        softSelect={editor.softSelect}
                        weightBrush={weighting ? { ...editor.weightBrush, on: true } : WEIGHTS_OFF}
                        orientation={editor.orientation}
                        bare={opening.moving || comparison !== null}
                        camera={camera}
                        planes={planes.drawn}
                        albedo={albedo}
                        slotAlbedos={slotAlbedos}
                        slotGlows={slotGlows}
                        liveCanvas={liveCanvas}
                        shading={weighting ? "weights" : look.shading}
                        pixels={look.pixels}
                        light={meshLightNamed(look.light) ?? undefined}
                        meshRevision={albedoRevision}
                        onAction={onAction}
                        style={original ? CENTER_THIRD : uvOpen || comparison ? LEFT_HALF : WHOLE}
                    />
                    {original && sourceNode && (
                        <RetargetPane view={sourceView} kind="source" meshId={original.id} nodeId={sourceNode} label="Original"
                                      style={LEFT_THIRD} camera={camera} shading={look.shading} board={board} />
                    )}
                    {comparison && referenceNode && (
                        <>
                            <RetargetPane view={referenceView} kind="reference" meshId={comparison.id} nodeId={referenceNode}
                                          label={board?.labelOf?.(referenceNode) || "Reference"} style={original ? RIGHT_THIRD : RIGHT_HALF}
                                          camera={camera} shading={look.shading} board={board} />
                            <View style={{ ...DIVIDER, left: original ? "66.6667%" : "50%", backgroundColor: colors.border }} />
                            {original && <View style={{ ...DIVIDER, left: "33.3333%", backgroundColor: colors.border }} />}
                            <View style={{ ...(original ? CENTER_THIRD : LEFT_HALF), pointerEvents: "none" }}>
                                <RetargetLabel kind="target" label="Magerie" />
                            </View>
                        </>
                    )}
                    {uvOpen && (
                        <UVEditorPane nodeId={nodeId} meshId={meshId} board={board} albedo={albedo} slotAlbedos={slotAlbedos} revision={albedoRevision}
                                      look={look} selectionTick={selectionTick} onAction={onUVAction} onNotice={setNotice} />
                    )}
                </View>
                {partsOpen && (
                    <HierarchyDock testID="mesh-editor-parts-dock" top={sizing.titlebarHeight + theme.spacing.sm}>
                        <MeshPartsPanel nodeId={nodeId} meshId={meshId} selectionTick={selectionTick} actions={partsActions} />
                    </HierarchyDock>
                )}
                {/* The board's brush ring, its size and shape, over the model
                    while Paint is on (the screen ring is the footprint the
                    eye sees: dabs are placed on the screen). */}
                {board?.paint && painting && !opening.moving && onBrushBarHost && (
                    // The board's brush bar draws in here (App portals it):
                    // over the views, under the ring.
                    <magerie-box ref={onBrushBarHost} style={BRUSH_BAR_HOST} />
                )}
                {board?.paint && (
                    <BrushCursor
                        visible={painting && !opening.moving}
                        settings={board.paint.settings}
                        cursorTranslateX={paint.ring.x}
                        cursorTranslateY={paint.ring.y}
                        ringPointer={paint.ring.pointer}
                        pickOnAlt
                    />
                )}
            </View>
            <LiveReadout sink={readout} notice={notice} />
            {clips.length > 0 && !opening.moving && !rig.posing && (
                <ClipTransport meshId={meshId} view={view} sink={transport} clips={clips} right={dock + theme.spacing.xl} preferred={previewClip ?? showing} />
            )}
            {session.kind !== "skeleton" && meshInfo?.skeleton?.length && !opening.moving && !rig.posing && retargetSources.length > 0 ? (
                <View style={{ position: "absolute", top: sizing.titlebarHeight + theme.spacing.lg, left: theme.spacing.xl }}>
                    <Button testID="mesh-retarget-open" label="Retarget" size="sm" onPress={() => setRetargetOpen(open => !open)} />
                </View>
            ) : null}
            {retargetOpen && <RetargetPanel targetId={meshId} sources={retargetSources} saved={savedRetarget}
                                            position={{ x: theme.spacing.xl, y: sizing.titlebarHeight + sizing.controlHeight + theme.spacing.lg * 2 }}
                                            playback={playbackState} sink={retargetPlayback}
                                            onPreview={onRetargetPreview} onApply={onRetargetApply}
                                            onClose={() => { setRetargetOpen(false); setPreviewClip(undefined) }} />}
            <MeshTriangleCount nodeId={nodeId} meshId={meshId} edits={edits} hidden={opening.moving || rig.posing || weighting || actionBar.reach !== null} selectionSink={selectionCount} />
            <MeshViewChip nodeId={nodeId} look={look} hidden={opening.moving} barReach={actionBar.reach} />
            {/* Viewport chrome before the floating panels: a later sibling paints over them (#1266). */}
            <MeshViewName flash={viewName} />
            {board && planesAt && (
                <MeshPlanesPanel
                    nodeId={nodeId}
                    board={board}
                    state={planes}
                    initialView={facedPlane(view.current) ?? "front"}
                    position={{ x: planesAt.x + planesAt.width - 260, y: planesAt.y + planesAt.height + 4 }}
                    onPinned={v => { view.current?.turnTo(planeSide(v)); view.current?.framePlane(v) }}
                    onClose={() => editor.setPlanesOpen(false)}
                />
            )}
            {softAt && (
                <MeshSoftPanel
                    soft={editor.softSelect}
                    position={{ x: softAt.x + softAt.width - SOFT_PANEL_WIDTH, y: softAt.y + softAt.height + 4 }}
                    onChange={editor.setSoftSelect}
                    onClose={() => editor.setSoftOpen(false)}
                />
            )}
            {quadsAt && (
                <MeshQuadsPanel
                    position={quadsAt}
                    onJoin={a => {
                        view.current?.runOp("trisToQuads", undefined, { ...a })
                        setQuadsAt(null)
                    }}
                    onClose={() => setQuadsAt(null)}
                />
            )}
            {symmetryAt && (
                <MeshSymmetryPanel
                    position={symmetryAt}
                    auto={magerie.mesh?.info(meshId)?.pairTolerance ?? 0.001}
                    onRun={op => {
                        if (op === "selectUnpaired") selectUnpaired(editorRef.current)
                        else view.current?.runOp("snapSymmetry", undefined, symmetryParams())
                    }}
                    onClose={closeSymmetry}
                />
            )}
            {checkBodyAt && (
                <MeshCheckBodyPanel
                    nodeId={nodeId}
                    meshId={meshId}
                    onPick={(row, file, body) => {
                        if (pickCheckBodyRow(editorRef.current, row, file, body)) setNotice(`${row.id}: ${row.count} to fix, selected`)
                    }}
                    onNotice={setNotice}
                    onClose={closeCheckBody}
                />
            )}
            {rig.pose && !opening.moving && <PoseCard pose={rig.pose} />}
            {weighting && !opening.moving && <WeightBrushCard meshId={rig.viewMeshId} jointId={rig.selectedJoint} brush={editor.weightBrush} onChange={editor.setWeightBrush}
                floor={lowLeftFloor(spacing, look.shading !== "lit" || look.pixels, actionBar.reach)} />}
            {!weighting && rig.selectedJoint !== null && !opening.moving && <JointCard meshId={rig.viewMeshId} jointId={rig.selectedJoint} raised={rig.pose !== null}
                floor={lowLeftFloor(spacing, look.shading !== "lit" || look.pixels, actionBar.reach)} />}
            {rig.hoverJoint && !opening.moving && <JointHoverName hover={rig.hoverJoint} />}
            {rig.report && <ConformReport shown={rig.report} onClose={rig.closeReport} />}
            {!opening.moving && actionBar.element}
            <View style={LASER_LAYER} onPointerDownCapture={voice.onPointerDownCapture} onPointerMoveCapture={voice.onPointerMoveCapture}>
                <LaserPointerOverlay active={editor.laser && !opening.moving} color={laserColor} testIDPrefix="mesh-editor-" onRelease={voice.onRelease} />
            </View>
        </View>
    )
}

/** The left session's picture shrinking into its node (9.2 step 4). The
 *  board is already live under it, so it takes no pointer; a viewport of its
 *  own draws the mesh at the camera it left with, in its material and look:
 *  the picture the node shows once it lands. */
function ClosingEditor({ editor, closing, board }: { editor: MeshEditorController; closing: MeshEditorClosing; board: MeshEditorProps["board"] }) {
    const { albedo, slots: slotAlbedos, glows: slotGlows, revision: albedoRevision } = useBoardAlbedo(board, closing.nodeId)
    const look = useMeshViewLook(closing.nodeId)
    // A Skeleton node's picture is its joints, which the board draws: the
    // closing view draws no mesh (and never makes one for the node).
    const [meshId] = useState(() => closing.kind === "skeleton" ? "" : meshForNode(closing.nodeId) ?? "")
    const [to] = useState(() => previewBox(closing.kind ?? "mesh", closing.nodeId))
    const [area, setArea] = useState<Box | null>(null)
    const [shrinking, setShrinking] = useState(false)
    const onLayout = useCallback(({ width, height }: LayoutEvent) => {
        setArea(prev => prev ?? { x: 0, y: 0, width, height })
    }, [])
    useEffect(() => {
        if (!area || shrinking) return
        setShrinking(true)
    }, [area, shrinking])
    const endClosing = editor.endClosing
    // It ends where it lands on the node's preview (the same picture, so the
    // swap does not show); the timer is for no preview to land on, or a
    // shrink that never reports its end. Out of the layout pass: a View its
    // own onLayout unmounts crashes the engine (#1176).
    const onStageLayout = useCallback(({ width, height }: LayoutEvent) => {
        if (shrinking && to && Math.abs(width - to.width) < 0.5 && Math.abs(height - to.height) < 0.5) setTimeout(endClosing, 0)
    }, [shrinking, to, endClosing])
    useEffect(() => {
        if (!shrinking) return
        // Generous: it takes no pointer, so a late end costs nothing.
        const done = setTimeout(endClosing, to ? 1000 : MESH_EDITOR_MOTION_MS + 20)
        return () => clearTimeout(done)
    }, [shrinking, to, endClosing])
    // Mounted filling the window from the first frame: a size transition
    // starts from the laid-out size, and a stage not laid out yet has none.
    const stage = !shrinking || !to ? stageStyle(area, false) : stageStyle(to, true)
    return (
        <View testID="mesh-editor-closing" style={{ ...FILL, pointerEvents: "none" }} onLayout={onLayout}>
            <View style={{ ...FILL, backgroundGradient: BACKDROP, opacity: shrinking ? 0 : 1, transition: FADE }} />
            <View testID="mesh-editor-closing-stage" onLayout={onStageLayout} style={{ ...stage, opacity: shrinking && !to ? 0 : 1, transition: to ? MOTION : FADE }}>
                <magerie-mesh-view
                    testID="mesh-editor-closing-viewport"
                    meshId={meshId}
                    mode={editor.mode}
                    tool="select"
                    xray={editor.xray}
                    bare
                    camera={closing.camera}
                    albedo={albedo}
                    slotAlbedos={slotAlbedos}
                    slotGlows={slotGlows}
                    shading={look.shading}
                    pixels={look.pixels}
                    light={meshLightNamed(look.light) ?? undefined}
                    meshRevision={albedoRevision}
                    style={{ ...FILL, pointerEvents: "none" }}
                />
            </View>
        </View>
    )
}

// The viewport's weight brush while another tool is up.
const WEIGHTS_OFF = { on: false, mode: "add", radius: 40, strength: 0.5, value: 1 } as const

// Ops whose undo label is their report, shown as the notice.
const REPORTING_LABELS = ["Tris to Quads", "Symmetrize", "Triangulate", "Snap to Symmetry"]

// Add Layout to Picture's notice stays this long.
const NOTICE_MS = 4000
