// The Skeleton editor (docs/design/3d-rigging-plan.md section 2): a Skeleton
// node opened over the board as a Mesh node is (editorShell). Its wired
// meshes are joined into one see-through glass body; the joints draw over it
// (MeshViewElementJoints.cpp). Click selects, drag moves (children follow),
// Cmd-drag (Ctrl on Windows) moves one alone, J clicks new ones in; Mirror
// (on for a sided skeleton) does each twin too. Right-click: a template
// skeleton, Bind, Bind Submeshes (each submesh on one joint whole), Parent
// To, Delete, Select All, Frame; over a submesh with one joint selected,
// Bind it there. The card renames one joint; each edit is one board step.
//
// Animate (Tab, or the title bar's Build | Animate; docs/design/3d-rig-controls.md):
// the rig controls in place of the joints, on the skeleton's pose (native,
// MeshViewElementPose.cpp). A click on a control or the body picks a joint,
// Rotate (E) bends it, Move (W) moves the root or the body; each drag is one
// step, every wearer bending while it runs. Shift+R resets the picked
// joints (none picked: the whole pose); the menu has Back to Rest Pose and
// the control groups shown.
//
// Animate's timeline (SkeletonTimelineDock): New Clip keys the pose at frame
// 0, and from then on a drag, a slider or the IK / FK switch keys at the
// playhead (src/core/mesh/anim/Keys.h), one step each; a scrub or playback
// shows the clip on every wearer. In a clip, Reset and Back to Rest Pose
// key the rest pose at the playhead, and Delete takes the selected keys.

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { BodyText, GlassPill, Pressable, Slider, Text, TextInput, View, useContextMenu, useOverlayFocus } from "../components"
import { viewMenuItems } from "../editor3d"
import type { MenuItemOrSeparator } from "../components"
import { useButtonColors, useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import type { MeshControlGroup, MeshControlInfo, MeshControlValue, MeshJointInfo, MeshOp, MeshViewAction } from "../magerie"
import { bindCard, bindPartsCard, conformHeadline, conformSummary, controlDefaultsFor, meshForNode, plainJointName, settingsWithTemplate, skeletonForNode, takeWearings, wearLine } from "../mesh"
import type { SkeletonTemplate } from "../mesh"
import { LaserPointerOverlay } from "../node-graph"
import { useScope } from "../keybindings"
import { useEditorBar } from "./EditorActionBar"
import { useMeshKey, usePointerKey } from "./meshKeys"
import { LiveReadout } from "./MeshReadout"
import type { ReadoutValue } from "./MeshReadout"
import { MeshViewName } from "./MeshViewName"
import { useMeshVoiceSurface } from "./voiceSurface"
import type { MeshViewNameFlash } from "./MeshViewName"
import { BACKDROP, FADE, FILL, LASER_LAYER, WHOLE, useOpening } from "./editorShell"
import { ConformReport, conformSkeletonNode, useTemplateFiles } from "./MeshRigTools"
import { useSettingsOptional } from "../settings"
import { TITLEBAR_PILLS_BOTTOM } from "../panels"
import type { ConformShown } from "./MeshRigTools"
import type { MeshEditorController, MeshEditorProps, MeshEditorSession } from "./types"
import { plainControlName } from "./controlNames"
import { isWindowsPlatform } from "../utils"
import { SKELETON_TIMELINE_HEIGHT, SkeletonTimelineDock } from "./SkeletonTimelineDock"
import { JointMotionRows } from "./JointMotionRows"
import type { JointMotionRowsProps } from "./JointMotionRows"
import type { SkeletonTimelineKeys } from "./SkeletonTimelineDock"

/** The nodes whose meshes the glass shows, Mesh 1 first: the Skeleton's
 *  own mesh (made in its Model view) while no Mesh 1 is wired and it has
 *  faces, then the wired Mesh nodes. */
function glassNodes(board: MeshEditorProps["board"], nodeId: string): string[] {
    const wearers = board?.wearers?.(nodeId) ?? []
    const own = skeletonForNode(nodeId)
    const ownShown = own !== null && (magerie.mesh?.info(own)?.faces ?? 0) > 0 && !(board?.meshOneWired?.(nodeId) ?? false)
    return ownShown ? [nodeId, ...wearers] : wearers
}

/** The glass body: a mesh of its own, the meshes of `nodes` (glassNodes)
 *  joined as they are now, and each one's run of faces in it, in order (a
 *  join appends a piece's faces, its submesh numbers kept), so a face picked
 *  on the glass names its node and submesh. Released when the editor
 *  closes. Null without the engine. */
type Glass = { id: string; pieces: Array<{ nodeId: string; faces: number }> }

function makeGlass(skeletonNodeId: string, nodes: string[]): Glass | null {
    const engine = magerie.mesh
    if (!engine) return null
    const glass = engine.create()
    if (!glass) return null
    const pieces: Glass["pieces"] = []
    for (const nodeId of nodes) {
        const piece = nodeId === skeletonNodeId ? skeletonForNode(nodeId) : meshForNode(nodeId)
        const bytes = piece !== null ? engine.toBytes(piece) : null
        if (!bytes) continue
        const before = engine.info(glass)!.faces
        if (engine.info(glass)!.vertices === 0) engine.load(glass, bytes)
        else engine.apply(glass, { op: "join", data: magerie.crypto.base64Encode(bytes) })
        pieces.push({ nodeId, faces: engine.info(glass)!.faces - before })
    }
    return { id: glass, pieces }
}

/** The node and submesh a glass face came from (makeGlass's runs). */
function pieceOf(glass: Glass, face: number): string | null {
    let start = 0
    for (const piece of glass.pieces) {
        if (face < start + piece.faces) return piece.nodeId
        start += piece.faces
    }
    return null
}

/** A joint and every joint under it, by id. */
function withDescendants(joints: MeshJointInfo[], id: number): Set<number> {
    const out = new Set([id])
    for (let grew = true; grew;) {
        grew = false
        for (const j of joints) {
            if (j.parentId !== null && out.has(j.parentId) && !out.has(j.id)) {
                out.add(j.id)
                grew = true
            }
        }
    }
    return out
}

/** Mirror's start: on for a skeleton with a left and right side (a template's), off for one made from scratch. */
function sided(skeletonId: string): boolean {
    return jointsOf(skeletonId).some(j => j.side !== "centre")
}

function jointsOf(skeletonId: string): MeshJointInfo[] {
    return magerie.mesh?.info(skeletonId)?.skeleton ?? []
}

export function OpenSkeletonEditor({ editor, session, laserColor, board, bars, onBarKeys }: MeshEditorProps & { session: MeshEditorSession }) {
    const { nodeId } = session
    const [skeletonId] = useState(() => skeletonForNode(nodeId) ?? "")
    const [glass, setGlass] = useState(() => makeGlass(nodeId, glassNodes(board, nodeId)))
    const glassId = glass?.id ?? null
    useEffect(() => () => { if (glassId) magerie.mesh?.release(glassId) }, [glassId])
    const [camera] = useState(() => session.camera ?? null)
    const { openContextMenu } = useContextMenu()

    useScope("edit:mesh", true, { modal: true })
    const actionBar = useEditorBar({ kind: "skeleton", store: bars?.skeleton, editor, onBarKeys })
    useOverlayFocus("mesh-editor-viewport")
    const view = editor.viewRef
    // Bumped on each change the viewport did not make (an op from the menu,
    // an undo), so it redraws, and the card reads the joints again.
    const [revision, setRevision] = useState(0)
    const [selected, setSelected] = useState<number[]>([])
    const [readoutNotice, setNotice] = useState<string | null>(null)
    useEffect(() => {
        if (!readoutNotice) return
        const t = setTimeout(() => setNotice(null), NOTICE_MS)
        return () => clearTimeout(t)
    }, [readoutNotice])
    const editorRef = React.useRef<MeshEditorController>(editor)
    editorRef.current = editor
    const voice = useMeshVoiceSurface({ editor, session, name: "the Skeleton editor", meshId: skeletonId, joints: true })

    /** A step on the skeleton: its wearers wear it again in that step
     *  (node-graph meshHistory); a joint that went with weights on it says
     *  where they went. */
    const recordEdit = useCallback((label: string, renamedClip?: { from: string; to: string }) => {
        takeWearings()
        editorRef.current.recordEdit(label, null, renamedClip)
        const lines = takeWearings().map(w => wearLine(w.outcome)).filter((l): l is string => l !== null)
        if (lines.length > 0) setNotice(lines.join(" "))
    }, [])
    /** One op on the skeleton from JS: one step in the board's history. */
    const run = useCallback((op: MeshOp): boolean => {
        const out = magerie.mesh?.apply(skeletonId, op)
        if (!out) {
            setNotice(magerie.mesh?.lastError() || "That did not work.")
            return false
        }
        // A clip renamed: the Scenes playing it follow, in the same step.
        const renamed = op.op === "clipSettings" && op.name !== undefined && op.name !== op.clip ? { from: op.clip, to: op.name } : undefined
        if (out.edit) recordEdit(out.label, renamed)
        setRevision(n => n + 1)
        return true
    }, [skeletonId, recordEdit])
    const selectJoints = useCallback((ids: number[]) => {
        view.current?.selectJoints(ids)
        setSelected(view.current?.selectedJoints() ?? [])
    }, [view])
    const deleteSelected = useCallback(() => {
        const ids = view.current?.selectedJoints() ?? []
        if (ids.length === 0) return
        if (run({ op: "removeJoints", joints: ids, mirror: editorRef.current.mirrorJoints })) selectJoints([])
    }, [view, run, selectJoints])
    const addTemplate = useCallback((template: SkeletonTemplate) => {
        const bounds = glassId ? magerie.mesh?.info(glassId)?.bounds : null
        const box = bounds ? [...bounds.min, ...bounds.max] as [number, number, number, number, number, number] : undefined
        const replace = jointsOf(skeletonId).length > 0
        const settings = settingsWithTemplate(magerie.mesh?.info(skeletonId)?.settings, template)
        if (run({ op: "skeletonTemplate", joints: template.joints, name: template.name, box, replace, settings, ...(template.controls ? { controls: template.controls } : {}) })) {
            editorRef.current.setMirrorJoints(sided(skeletonId))
            selectJoints([])
            view.current?.frame(true)
        }
    }, [glassId, skeletonId, run, selectJoints, view])
    // Use Template Skeleton: the template fitted to a wearer's own skeleton, as
    // this node's joints. The wearer's weights stay as they are.
    const [report, setReport] = useState<ConformShown | null>(null)
    const menuAt = React.useRef({ x: 0, y: 0 })
    const conform = useCallback(() => {
        const bodies = (board?.wearers?.(nodeId) ?? []).map(id => meshForNode(id)).filter((id): id is string => !!id)
        const made = conformSkeletonNode(bodies)
        if (!made) {
            setNotice("No body here has a skeleton of its own to conform from. Wire an imported Mesh node into this node.")
            return
        }
        if ("error" in made) {
            setNotice(made.error)
            return
        }
        if (!run(made.op)) return
        selectJoints([])
        view.current?.frame(true)
        setReport({
            title: `Fitted the ${made.template} skeleton to the body`,
            lines: [conformHeadline(made.report, made.shipped)[0], "The body's own weights are left as they are: open it and Use Template Skeleton there to move them."],
            details: conformSummary(made.report),
            at: menuAt.current,
        })
    }, [board, nodeId, run, selectJoints, view])
    // Bind: weights for every mesh on the glass (the own mesh included)
    // against these joints, one step, the report where the menu opened.
    const bind = useCallback(() => {
        const ran = editorRef.current.runOnNodes(glassNodes(board, nodeId), { op: "bind" })
        const bodies = ran.outcomes.filter(o => o.outcome.bind).map(o => ({ label: board?.labelOf?.(o.nodeId) || "the body", report: o.outcome.bind! }))
        if (bodies.length > 0) setReport({ ...bindCard(bodies), at: menuAt.current })
        if (ran.error !== undefined) setNotice(ran.error)
    }, [board, nodeId])
    // Bind Submeshes: each submesh of every mesh on the glass follows one
    // joint whole (the op guesses which); `one` binds one submesh to one
    // joint. The weights go where Bind's do, so a later Bind replaces them.
    const bindSubmeshes = useCallback((one?: { nodeId: string; part: number; joint: number | null }) => {
        const nodes = one ? [one.nodeId] : glassNodes(board, nodeId)
        const op: MeshOp = one ? { op: "bindParts", parts: [{ part: one.part, joint: one.joint }] } : { op: "bindParts" }
        const ran = editorRef.current.runOnNodes(nodes, op)
        const bodies = ran.outcomes.filter(o => o.outcome.bindParts).map(o => ({ label: board?.labelOf?.(o.nodeId) || "the body", parts: o.outcome.bindParts!.parts }))
        if (one && bodies.length > 0) {
            const p = bodies[0].parts[0]
            setNotice(p.joint === null ? `${p.name} stays still.` : `${p.name} follows ${plainJointName(p.joint)}.`)
        } else if (bodies.length > 0) setReport({ ...bindPartsCard(bodies), at: menuAt.current })
        if (ran.error !== undefined) setNotice(ran.error)
    }, [board, nodeId])
    /** The submesh under a window point on the glass: its node, number and name. */
    const submeshAt = useCallback((x: number, y: number): { nodeId: string; part: number; name: string } | null => {
        const v = view.current
        const local = v?.localPoint(x, y)
        const hit = v && local ? v.surfaceAt(local.x, local.y) : null
        const from = hit && glass ? pieceOf(glass, hit.face) : null
        if (!hit || !from) return null
        const meshId = from === nodeId ? skeletonForNode(nodeId) : meshForNode(from)
        const name = (meshId ? magerie.mesh?.info(meshId)?.parts ?? [] : []).find(p => p.part === hit.part)?.name
        return { nodeId: from, part: hit.part, name: name || `Submesh ${hit.part}` }
    }, [glass, nodeId, view])
    const templateFiles = useTemplateFiles(setNotice)
    const historyStep = useCallback((step: () => void) => {
        step()
        setRevision(n => n + 1)
        // An undo may take a selected joint away.
        const live = new Set(jointsOf(skeletonId).map(j => j.id))
        selectJoints((view.current?.selectedJoints() ?? []).filter(id => live.has(id)))
    }, [skeletonId, selectJoints, view])

    useEffect(() => { editorRef.current.setMirrorJoints(sided(skeletonId)) }, [skeletonId])
    const still = useCallback(() => !(view.current?.isNavigating() ?? false), [view])
    const animate = editor.skeletonView === "animate"
    // Animate skins the glass with the pose: the wearers as they are now,
    // weights and all (a Bind since the editor opened included). The old
    // glass goes in the effect above once the view has the new one.
    useEffect(() => {
        if (animate) setGlass(makeGlass(nodeId, glassNodes(board, nodeId)))
    }, [animate])
    const posing = useCallback(() => still() && editorRef.current.skeletonView === "animate", [still])
    const building = useCallback(() => still() && editorRef.current.skeletonView === "build", [still])
    // The controls a skeleton with none stored shows: its template's.
    const controlDefaults = useMemo(() => controlDefaultsFor(skeletonId), [skeletonId, revision])
    // The fingers' own circles are hidden: each hand's gear curls and spreads them.
    const [hiddenGroups, setHiddenGroups] = useState<MeshControlGroup[]>(["face", "props", "extras", "hands"])
    // Settings > 3D > Skeleton: the overlays sized with the body or in fixed px.
    const overlaySize = useSettingsOptional()?.settings.skeletonOverlaySize ?? "world"
    const overlayScale = useSettingsOptional()?.settings.skeletonOverlayScale ?? 1
    // The picked IK square, pole or hand gear ("" none): the view's, sent on change.
    const [pickedControl, setPickedControl] = useState("")
    // The keyed clip the timeline has open and its frame (null: none, the pose).
    const [editing, setEditing] = useState<{ clip: string; frame: number } | null>(null)
    const editingRef = React.useRef(editing)
    editingRef.current = editing
    const onClip = useCallback((clip: string | null, frame: number) => {
        setEditing(prev => clip === null ? null : prev && prev.clip === clip && prev.frame === frame ? prev : { clip, frame })
    }, [])
    useEffect(() => { if (!animate) setEditing(null) }, [animate])
    const controlOp = useCallback(<T extends MeshOp>(op: T): T => ({ ...op, controls: controlDefaults }), [controlDefaults])
    // In a clip there is always a pose to reset: rest keys at the playhead.
    const posed = useCallback(() => !!editingRef.current || (magerie.mesh?.info(skeletonId)?.pose ?? []).length > 0 || (magerie.mesh?.controlPose(skeletonId) ?? []).length > 0, [skeletonId])
    /** Reset (Shift+R): the picked control or joints back to rest, the whole
     *  pose when none is picked; in a clip, rest keyed at the playhead. */
    const resetPose = useCallback((all: boolean) => {
        const control = view.current?.pickedControl() ?? ""
        const picked: Array<number | string> = control ? [control] : view.current?.selectedJoints() ?? []
        if (!all && picked.length === 0) all = true
        if (!posed()) return
        const open = editingRef.current
        if (open) run({ op: "key", clip: open.clip, at: open.frame, reset: all ? true : picked, controls: controlDefaults })
        else run(all ? { op: "pose", reset: true } : { op: "pose", reset: picked, controls: controlDefaults })
    }, [view, posed, run, controlDefaults])
    // The timeline's selected keys, for Delete in Animate.
    const timelineKeys = React.useRef<SkeletonTimelineKeys | null>(null)
    useMeshKey("mesh.mode.next", () => editorRef.current.setSkeletonView(editorRef.current.skeletonView === "build" ? "animate" : "build"), { when: still })
    useMeshKey("mesh.mode.previous", () => editorRef.current.setSkeletonView(editorRef.current.skeletonView === "build" ? "animate" : "build"), { when: still })
    useMeshKey("mesh.tool.select", () => animate ? editor.setTool("select") : editor.setJointTool(false), { when: still })
    usePointerKey(editor)
    useMeshKey("mesh.tool.move", () => editor.setTool("move"), { when: posing })
    useMeshKey("mesh.tool.rotate", () => editor.setTool("rotate"), { when: posing })
    useMeshKey("mesh.pose.reset", () => resetPose(false), { when: posing })
    useMeshKey("mesh.tool.joint", () => editor.setJointTool(!editor.jointTool), { when: building })
    useMeshKey("mesh.tool.laser", () => editor.setLaser(true), { when: still })
    useMeshKey("mesh.frame", () => view.current?.frame(false), { when: still })
    useMeshKey("mesh.frameAll", () => view.current?.frame(true), { when: still })
    // The View menu at the pointer (keys.ts): the digits are the Action Bar's.
    useMeshKey("mesh.menu.view", () => openContextMenu(viewMenuItems(editorRef.current.viewRef.current), actionBar.pointer(), { pickKeys: true }), { when: still })
    useMeshKey("mesh.select.all", () => selectJoints(jointsOf(skeletonId).map(j => j.id)), { when: still })
    useMeshKey("mesh.op.delete", () => {
        if (editorRef.current.skeletonView === "build") deleteSelected()
        else timelineKeys.current?.deleteSelected()
    }, { when: () => building() || (posing() && timelineKeys.current !== null) })
    useMeshKey("mesh.undo", () => historyStep(editor.undo))
    useMeshKey("mesh.redo", () => historyStep(editor.redo))
    useMeshKey("mesh.escape", () => {
        if (editor.laser) editor.setLaser(false)
        else if (editor.jointTool) editor.setJointTool(false)
        else if ((view.current?.escape() ?? "none") === "none") editor.leave()
    })

    const readout = React.useRef<((value: ReadoutValue) => void) | null>(null)
    const [viewName, setViewName] = useState<MeshViewNameFlash | null>(null)
    const opening = useOpening("skeleton", nodeId)
    const menuRef = React.useRef<() => MenuItemOrSeparator[]>(() => [])
    menuRef.current = () => {
        if (editorRef.current.skeletonView === "animate") return poseMenu()
        const count = jointsOf(skeletonId).length
        const chosen = view.current?.selectedJoints() ?? []
        const templates = templateFiles.choices(skeletonId || undefined)
        const rows: MenuItemOrSeparator[] = []
        // Over a submesh: with one joint selected, it can follow that joint; or it stays still.
        const target = chosen.length === 1 ? jointsOf(skeletonId).find(j => j.id === chosen[0]) : undefined
        const under = count > 0 ? submeshAt(menuAt.current.x, menuAt.current.y) : null
        if (under) {
            if (target) rows.push({ label: `Bind ${under.name} to ${plainJointName(target.name)}`, onSelect: () => bindSubmeshes({ nodeId: under.nodeId, part: under.part, joint: target.id }) })
            // No joint: the part stays where it is whatever the rig does (a lamp's floor plate).
            rows.push({ label: `Unbind ${under.name} (stays still)`, onSelect: () => bindSubmeshes({ nodeId: under.nodeId, part: under.part, joint: null }) })
            rows.push({ separator: true })
        }
        rows.push({
            label: count > 0 ? "Replace with Skeleton" : "Add Skeleton",
            submenu: [
                ...templates.map(t => ({ label: t.name, onSelect: () => addTemplate(t) })),
                { label: "Choose Template File...", onSelect: () => templateFiles.pick(addTemplate) },
            ],
        })
        rows.push({ label: "Use Template Skeleton", onSelect: conform })
        if (count > 0 && glassNodes(board, nodeId).length > 0) {
            rows.push({ label: "Bind", onSelect: bind })
            rows.push({ label: "Bind Submeshes", onSelect: () => bindSubmeshes() })
        }
        rows.push({ separator: true })
        rows.push({ label: "Joint Tool", shortcut: "J", checked: editorRef.current.jointTool, onSelect: () => editorRef.current.setJointTool(!editorRef.current.jointTool) })
        rows.push({ label: "Mirror", checked: editorRef.current.mirrorJoints, onSelect: () => editorRef.current.setMirrorJoints(!editorRef.current.mirrorJoints) })
        if (target) {
            rows.push({ separator: true })
            const all = jointsOf(skeletonId)
            const below = withDescendants(all, target.id)
            rows.push({
                label: "Parent To",
                submenu: [
                    { label: "No Parent", checked: target.parentId === null, onSelect: () => { if (target.parentId !== null) run({ op: "parentJoint", joint: target.id, parent: null }) } },
                    ...all.filter(j => !below.has(j.id)).map(j => ({
                        label: plainJointName(j.name), checked: j.id === target.parentId,
                        onSelect: () => { if (j.id !== target.parentId) run({ op: "parentJoint", joint: target.id, parent: j.id }) },
                    })),
                ],
            })
        }
        if (chosen.length > 0) {
            if (!target) rows.push({ separator: true })
            rows.push({ label: chosen.length === 1 ? "Delete Joint" : "Delete Joints", shortcut: "Delete", onSelect: deleteSelected })
        }
        rows.push({ separator: true })
        if (count > 0) rows.push({ label: "Select All", shortcut: "Cmd+A", onSelect: () => selectJoints(jointsOf(skeletonId).map(j => j.id)) })
        rows.push({ label: "Frame All", shortcut: "A", onSelect: () => view.current?.frame(true) })
        return rows
    }
    /** Animate's menu: Reset Selected, Back to Rest Pose, the groups shown, Select All, Frame All. */
    const poseMenu = (): MenuItemOrSeparator[] => {
        const picked = (view.current?.pickedControl() ?? "") !== "" ? [0] : view.current?.selectedJoints() ?? []
        const isPosed = posed()
        const groups: Array<{ group: MeshControlGroup; label: string }> = [
            { group: "body", label: "Body" }, { group: "arms", label: "Arms" }, { group: "legs", label: "Legs" },
            { group: "hands", label: "Hands" }, { group: "face", label: "Face" }, { group: "props", label: "Props" },
            { group: "extras", label: "Other Joints" },
        ]
        return [
            { label: "Reset Selected", shortcut: "Shift+R", disabled: picked.length === 0 || !isPosed, onSelect: () => resetPose(false) },
            { label: "Back to Rest Pose", disabled: !isPosed, onSelect: () => resetPose(true) },
            { separator: true },
            {
                label: "Show Controls",
                submenu: groups.map(({ group, label }) => ({
                    label, checked: !hiddenGroups.includes(group),
                    onSelect: () => setHiddenGroups(prev => prev.includes(group) ? prev.filter(g => g !== group) : [...prev, group]),
                })),
            },
            { separator: true },
            { label: "Select All", shortcut: "Cmd+A", onSelect: () => selectJoints(jointsOf(skeletonId).map(j => j.id)) },
            { label: "Frame All", shortcut: "A", onSelect: () => view.current?.frame(true) },
        ]
    }
    const onAction = useCallback((action: MeshViewAction) => {
        if (action.type === "edit") {
            recordEdit(action.label)
            setRevision(n => n + 1)
        } else if (action.type === "joints") {
            // A joint pick is a selection step in the skeleton's history: a
            // redo it ended ends on the board too.
            setSelected(action.ids)
            editorRef.current.noteSelection()
        }
        else if (action.type === "pointerTool") editorRef.current.setTool("select")
        else if (action.type === "control") setPickedControl(action.name)
        else if (action.type === "typed") readout.current?.(action.text === null ? null : { text: action.text, hint: action.hint })
        else if (action.type === "view") setViewName(prev => ({ name: action.name, x: action.x, y: action.y, seq: (prev?.seq ?? 0) + 1 }))
        else if (action.type === "contextMenu") {
            menuAt.current = { x: action.x, y: action.y }
            openContextMenu(menuRef.current(), { x: action.x, y: action.y })
        }
    }, [openContextMenu, recordEdit])

    const joints = useMemo(() => jointsOf(skeletonId), [skeletonId, revision])
    const one = selected.length === 1 ? joints.find(j => j.id === selected[0]) : undefined
    // Animate's controls and their values, for the card.
    const controlList = useMemo(() => animate ? magerie.mesh?.controls(skeletonId, controlDefaults) ?? [] : [], [animate, skeletonId, controlDefaults, revision])
    const controlValues = useMemo(() => !animate ? [] : editing ? magerie.mesh?.keyedValues(skeletonId, editing.clip, editing.frame) ?? [] : magerie.mesh?.controlPose(skeletonId) ?? [],
        [animate, skeletonId, revision, editing])
    const picked = pickedControl ? controlList.find(c => c.name === pickedControl) : undefined
    const limb = limbOf(controlList, picked, picked ? undefined : one)
    /** A limb to IK or FK, nothing moving: to IK its square picked, to FK its hand or foot. */
    const switchLimb = useCallback((name: string, to: "ik" | "fk") => {
        const ik = (magerie.mesh?.controls(skeletonId, controlDefaults) ?? []).find(c => c.name === name)
        const open = editingRef.current
        const op: MeshOp = open ? { op: "key", clip: open.clip, at: open.frame, ikfk: { control: name, to }, controls: controlDefaults } : { op: "pose", ikfk: { control: name, to }, controls: controlDefaults }
        if (!ik || !run(op)) return
        if (to === "ik") view.current?.pickControl(name)
        else selectJoints([ik.drives[2]])
    }, [skeletonId, controlDefaults, run, view, selectJoints])
    const slideControl = useCallback((name: string, field: PoseField, value: number, done: boolean) => {
        view.current?.poseControl({ control: name, [field]: value }, done)
    }, [view])
    // The meshes on the glass, the own mesh among them: the hint asks for a wire only with none.
    const wearers = glassNodes(board, nodeId).length
    // The card and the readout stand over Animate's timeline: its whole
    // height with a clip open, its one-line pill without.
    const spacing = useSpacing()
    const sizing = useSizing()
    const dockLift = spacing.md + (editing ? SKELETON_TIMELINE_HEIGHT : sizing.controlHeight + spacing.sm * 2)
    // A and F frame between the title bar's pills and, in Animate, the dock.
    const frameInsets = useMemo(() => ({ top: TITLEBAR_PILLS_BOTTOM, bottom: animate ? dockLift : 0 }), [animate, dockLift])
    // Animate opening, and a clip opening (the timeline grows): framed as A
    // frames, between the title bar and the timeline.
    const clipOpen = editing !== null
    useEffect(() => {
        if (animate) view.current?.frame(true)
    }, [animate, clipOpen])
    const hint = joints.length === 0
        ? (wearers === 0 ? "No joints. Right-click for Add Skeleton, or press J and click to place joints. Wire a Mesh node in, or make a body in Model, to see it here." : "No joints. Right-click for Add Skeleton, or press J and click on the body.")
        : null

    return (
        <View testID="mesh-editor" style={FILL} onLayout={opening.onLayout} onPointerMoveCapture={actionBar.onPointerMoveCapture} onPointerLeave={actionBar.onPointerLeave}>
            <View testID="mesh-editor-backdrop" style={{ ...FILL, backgroundGradient: BACKDROP, opacity: opening.shown ? 1 : 0, transition: FADE }} />
            <View testID="mesh-editor-stage" style={{ ...opening.stage, pointerEvents: opening.moving ? "none" : "auto" }}
                  onPointerDownCapture={voice.onPointerDownCapture} onPointerMoveCapture={voice.onPointerMoveCapture} onPointerUp={voice.onRelease}>
                <magerie-mesh-view
                    ref={view}
                    testID="mesh-editor-viewport"
                    meshId={glassId ?? ""}
                    skeleton={skeletonId}
                    jointTool={editor.jointTool && !editor.laser && !animate}
                    posing={animate}
                    skeletonNode={nodeId}
                    controlDefaults={controlDefaults}
                    hiddenGroups={hiddenGroups}
                    overlaySize={overlaySize}
                    overlayScale={overlayScale}
                    frameInsets={frameInsets}
                    mode="object"
                    tool={animate && !editor.laser && (editor.tool === "move" || editor.tool === "rotate") ? editor.tool : "select"}
                    xray
                    symmetry={editor.mirrorJoints ? "x" : "none"}
                    bare={opening.moving}
                    camera={camera}
                    meshRevision={revision}
                    onAction={onAction}
                    style={WHOLE}
                />
            </View>
            {!opening.moving && animate && (
                <SkeletonTimelineDock skeletonId={skeletonId} view={view} controls={controlList} joints={joints} hidden={hiddenGroups} revision={revision} keys={timelineKeys}
                    run={run} controlOp={controlOp} onClip={onClip}
                    style={{ position: "absolute", left: spacing.md, right: spacing.md, bottom: spacing.md }} />
            )}
            <LiveReadout sink={readout} notice={readoutNotice} lift={animate ? dockLift : 0} />
            {!opening.moving && !animate && <SkeletonCard joint={one} count={joints.length} hint={hint} onRename={name => { if (one && name !== one.name) run({ op: "renameJoint", joint: one.id, name }) }}
                run={run} openMenu={(items, at) => openContextMenu(items, { x: at.x, y: at.y + at.height })} />}
            {!opening.moving && animate && (
                <PoseCard
                    name={picked ? picked.name : one ? controlName(skeletonId, controlDefaults, one) : undefined}
                    side={picked ? picked.side : one?.side}
                    empty={joints.length === 0}
                    hasIk={controlList.some(c => c.kind === "ik")}
                    limb={limb ? { name: limb.name, ik: inIk(limb, controlValues) } : undefined}
                    sliders={picked ? slidersOf(picked, controlValues) : []}
                    revision={revision}
                    onSwitch={switchLimb}
                    onSlide={slideControl}
                    lift={dockLift}
                />
            )}
            {report && <ConformReport shown={report} onClose={() => setReport(null)} />}
            <MeshViewName flash={viewName} />
            {!opening.moving && actionBar.element}
            <View style={LASER_LAYER} onPointerDownCapture={voice.onPointerDownCapture} onPointerMoveCapture={voice.onPointerMoveCapture}>
                <LaserPointerOverlay active={editor.laser && !opening.moving} color={laserColor} testIDPrefix="mesh-editor-" onRelease={voice.onRelease} />
            </View>
        </View>
    )
}

/** Low left: the selected joint's name, renamed in place (Enter), with its
 *  side and how it may turn (JointMotionRows); else the joint count, or what
 *  to do first when there are none. */
type SkeletonCardProps = {
    joint: MeshJointInfo | undefined
    count: number
    hint: string | null
    onRename: (name: string) => void
} & Omit<JointMotionRowsProps, "joint">

function SkeletonCard({ joint, count, hint, onRename, run, openMenu }: SkeletonCardProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const [draft, setDraft] = useState(joint?.name ?? "")
    useEffect(() => { setDraft(joint?.name ?? "") }, [joint?.id, joint?.name])
    const side = joint ? (joint.side === "left" ? "Left" : joint.side === "right" ? "Right" : "Centre") : ""
    return (
        <View style={{ position: "absolute", left: spacing.xl, bottom: spacing.xl, maxWidth: 420, pointerEvents: "box-none" }}>
            <GlassPill testID="skeleton-editor-card" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                       style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                {joint ? (
                    <View style={{ width: 320 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                            <TextInput
                                testID="skeleton-editor-name"
                                value={draft}
                                onChangeText={setDraft}
                                onKeyDown={e => {
                                    if (e.key === "Enter") {
                                        e.preventDefault()
                                        const name = draft.trim()
                                        if (name.length > 0) onRename(name)
                                        else setDraft(joint.name)
                                    } else if (e.key === "Escape") {
                                        e.stopPropagation()
                                        setDraft(joint.name)
                                    }
                                }}
                                onBlur={() => setDraft(joint.name)}
                                style={{ width: 200, height: 28, fontSize: typography.fontSizeMd, color: colors.text }}
                            />
                            <Text testID="skeleton-editor-side" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>{side}</Text>
                        </View>
                        <JointMotionRows joint={joint} run={run} openMenu={openMenu} />
                    </View>
                ) : (
                    <BodyText testID="skeleton-editor-count" style={{ fontSize: typography.fontSizeMd, color: hint ? colors.text : colors.textSecondary }}>
                        {hint ?? `${count} ${count === 1 ? "joint" : "joints"}. Click one to select it, drag to move it, ${isWindowsPlatform() ? "Ctrl" : "Cmd"}-drag to move it alone.`}
                    </BodyText>
                )}
            </GlassPill>
        </View>
    )
}

/** The control on a joint, by name (its joint's name when it has none). */
function controlName(skeletonId: string, defaults: ReturnType<typeof controlDefaultsFor>, joint: MeshJointInfo): string {
    return magerie.mesh?.controls(skeletonId, defaults)?.find(c => c.drives.includes(joint.id))?.name ?? joint.name
}

type PoseField = "roll" | "rock" | "toeTap" | "curl" | "spread"
type PoseSlider = { field: PoseField; label: string; min: number; max: number; value: number; unit: string }

/** The IK limb a picked control or joint belongs to: a square itself, a
 *  pole's square, or the square whose chain (or toe) holds the joint. */
function limbOf(list: MeshControlInfo[], picked: MeshControlInfo | undefined, joint: MeshJointInfo | undefined): MeshControlInfo | undefined {
    if (picked?.kind === "ik") return picked
    if (picked?.kind === "pole") return list.find(c => c.kind === "ik" && c.pole === picked.name)
    if (!joint) return undefined
    return list.find(c => c.kind === "ik" && (c.drives.includes(joint.id) || c.toe === joint.id))
}

function inIk(ik: MeshControlInfo, values: MeshControlValue[]): boolean {
    return values.find(v => v.control === ik.name)?.ik ?? ik.ik ?? false
}

/** A foot's square: roll, rock and toe tap (degrees); a hand's gear: curl and spread. */
function slidersOf(c: MeshControlInfo, values: MeshControlValue[]): PoseSlider[] {
    const v = values.find(x => x.control === c.name)
    if (c.kind === "ik" && c.toe) {
        return [
            { field: "roll", label: "Roll", min: -60, max: 60, value: v?.roll ?? 0, unit: "°" },
            { field: "rock", label: "Rock", min: -30, max: 30, value: v?.rock ?? 0, unit: "°" },
            { field: "toeTap", label: "Toe Tap", min: -45, max: 45, value: v?.toeTap ?? 0, unit: "°" },
        ]
    }
    if (c.kind === "curl") {
        return [
            { field: "curl", label: "Curl", min: 0, max: 1, value: v?.curl ?? 0, unit: "" },
            { field: "spread", label: "Spread", min: -1, max: 1, value: v?.spread ?? 0, unit: "" },
        ]
    }
    return []
}

type PoseCardProps = {
    /** The picked control's name (a joint's circle, a square, a pole or a gear), else none. */
    name: string | undefined
    side: "left" | "right" | "centre" | undefined
    empty: boolean
    /** The skeleton has an IK limb (a template's arm or leg): the hint names the switch. */
    hasIk: boolean
    /** The IK limb it belongs to, with its mode now: the IK / FK switch. */
    limb: { name: string; ik: boolean } | undefined
    sliders: PoseSlider[]
    /** The skeleton's step count: a drag's drafts give way to the kept values. */
    revision: number
    onSwitch: (limb: string, to: "ik" | "fk") => void
    onSlide: (control: string, field: PoseField, value: number, done: boolean) => void
    /** Raised over the timeline along the bottom edge. */
    lift: number
}

/** Animate's card, low left: the picked control and its side, its limb's IK
 *  / FK switch, a foot's roll or a hand's curl sliders; else what to do. */
function PoseCard({ name, side, empty, hasIk, limb, sliders, revision, onSwitch, onSlide, lift }: PoseCardProps) {
    const colors = useColors()
    const buttons = useButtonColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    // A slider's value while it drags; the kept value once the step lands.
    const [drafts, setDrafts] = useState<Partial<Record<PoseField, number>>>({})
    useEffect(() => setDrafts({}), [name, revision])
    // The plain name carries a sided control's side; a joint named with no
    // side suffix (a custom rig) still says which side it is on.
    const plain = name === undefined ? "" : plainControlName(name)
    const sideWord = side === "left" ? "Left" : side === "right" ? "Right" : ""
    const shownName = sideWord !== "" && !plain.startsWith(`${sideWord} `) ? `${sideWord} ${plain}` : plain
    return (
        <View style={{ position: "absolute", left: spacing.xl, bottom: spacing.xl + lift, maxWidth: 420, pointerEvents: "box-none" }}>
            <GlassPill testID="skeleton-editor-card" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                       style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: spacing.sm }}>
                {name !== undefined ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                        <Text testID="skeleton-editor-control" style={{ fontSize: typography.fontSizeMd, color: colors.text }}>{shownName}</Text>
                        {limb && (
                            <View style={{ flexDirection: "row", gap: 2, marginLeft: spacing.sm }}>
                                {(["ik", "fk"] as const).map(mode => {
                                    const active = limb.ik === (mode === "ik")
                                    return (
                                        <Pressable
                                            key={mode}
                                            testID={`skeleton-editor-ikfk-${mode}`}
                                            onPress={() => { if (!active) onSwitch(limb.name, mode) }}
                                            style={({ hovered, pressed }) => ({
                                                height: 24, paddingHorizontal: spacing.sm, borderRadius: 6, justifyContent: "center" as const,
                                                backgroundColor: active ? (pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill)
                                                    : pressed ? buttons.ghostBackgroundPressed : hovered ? buttons.ghostBackgroundHover : "transparent",
                                            })}
                                        >
                                            <Text style={{ fontSize: typography.fontSizeSm, fontWeight: 600, color: colors.text }}>{mode === "ik" ? "IK" : "FK"}</Text>
                                        </Pressable>
                                    )
                                })}
                            </View>
                        )}
                    </View>
                ) : (
                    <BodyText testID="skeleton-editor-count" style={{ fontSize: typography.fontSizeMd, color: colors.text }}>
                        {empty ? "Animate: no joints to pose yet. Tab back to Build to add a skeleton." : `Animate: click a control or the body to pick it. E rotates, W moves, Shift+R resets.${hasIk ? " Pick an arm or leg to switch it between IK and FK." : ""}`}
                    </BodyText>
                )}
                {name !== undefined && sliders.map(sl => {
                    const value = drafts[sl.field] ?? sl.value
                    return (
                        <View key={sl.field} style={{ width: 240 }}>
                            <Slider
                                testID={`skeleton-editor-${sl.field}`}
                                value={value}
                                min={sl.min}
                                max={sl.max}
                                step={sl.unit ? 1 : 0.01}
                                formatValue={v => `${sl.label}  ${sl.unit ? Math.round(v as number) : (v as number).toFixed(2)}${sl.unit}`}
                                onChange={v => {
                                    setDrafts(prev => ({ ...prev, [sl.field]: v as number }))
                                    onSlide(name, sl.field, v as number, false)
                                }}
                                onChangeEnd={v => onSlide(name, sl.field, v as number, true)}
                            />
                        </View>
                    )
                })}
            </GlassPill>
        </View>
    )
}

// A refused op's notice stays this long.
const NOTICE_MS = 4000
