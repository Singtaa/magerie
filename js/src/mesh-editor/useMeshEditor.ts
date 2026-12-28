// The 3D editor's state (9.4): which Mesh node is open, the mode, the tool,
// X-ray and the magnet's snap; the laser is off on each opening. App state, not node state: the app holds one
// controller and renders MeshEditor over the board while a session is open.
// They all last across sessions, as Maya keeps them.

import { useCallback, useMemo, useRef, useState } from "react"
import { flushSync } from "../reconciler"
import type { MeshCamera, MeshOp, MeshOpOutcome, MeshOrientation, MeshSnap, MeshSoftSelect, MeshSymmetry, MeshViewElement, MeshWeightBrush } from "../magerie"
import { runAsOneStep } from "../actions"
import { noteMeshChanged, peekMeshForNode } from "../mesh"
import { meshStep } from "../node-graph"
import { appendedBy } from "../actions"
import { commandMemoryFor, type ReplayableCommand } from "../action-bar"
import type { MeshEditMode, MeshEditTool, MeshEditorClosing, MeshEditorController, MeshEditorNode, MeshEditorSession, SkeletonView, UseMeshEditorOptions } from "./types"

// Tab's order: Object, then the three component types.
const MODE_ORDER: MeshEditMode[] = ["object", "vertex", "edge", "face"]

// Soft selection starts off, a quarter metre wide (about a forearm's length
// on a person-sized body), with Blender's Smooth curve.
const DEFAULT_SOFT: MeshSoftSelect = { on: false, radius: 0.25, falloff: "smooth", connected: false }

// The weight brush starts on Add, 40 points wide, at half strength.
const DEFAULT_WEIGHT_BRUSH: MeshWeightBrush = { on: false, mode: "add", radius: 40, strength: 0.5, value: 1 }
export const WEIGHT_BRUSH_MIN = 4
export const WEIGHT_BRUSH_MAX = 400

/** [ and ]: a step of a fifth of the size, at least 2 points. */
function weightBrushStep(radius: number, up: boolean): number {
    const step = Math.max(2, Math.round(radius * 0.2))
    return Math.min(WEIGHT_BRUSH_MAX, Math.max(WEIGHT_BRUSH_MIN, radius + (up ? step : -step)))
}

export function useMeshEditor(options: UseMeshEditorOptions = {}): MeshEditorController {
    const [session, setSession] = useState<MeshEditorSession | null>(null)
    const [closing, setClosing] = useState<MeshEditorClosing | null>(null)
    const [mode, setModeState] = useState<MeshEditMode>("object")
    const [tool, setToolState] = useState<MeshEditTool>("move")
    const [laser, setLaser] = useState(false)
    const [planesOpen, setPlanesOpenState] = useState(false)
    const [partsOpen, setPartsOpenState] = useState(false)
    // The Image Planes popover hangs from the title bar; the Parts panel
    // docks at the right and stays open, editor to editor, until closed.
    const setPlanesOpen = useCallback((on: boolean) => setPlanesOpenState(on), [])
    const setPartsOpen = useCallback((on: boolean) => setPartsOpenState(on), [])
    const [uvOpen, setUVOpen] = useState(false)
    const [jointTool, setJointToolState] = useState(false)
    const [mirrorJoints, setMirrorJoints] = useState(true)
    const [skeletonView, setSkeletonViewState] = useState<SkeletonView>("build")
    const setSkeletonView = useCallback((view: SkeletonView) => {
        setSkeletonViewState(view)
        setJointToolState(false)
        if (view === "animate") setToolState("select")
    }, [])
    const setTool = useCallback((next: MeshEditTool) => {
        setToolState(next)
        setLaser(false)
        setJointToolState(false)
    }, [])
    const setJointTool = useCallback((on: boolean) => {
        setJointToolState(on)
        setLaser(false)
    }, [])
    const [xray, setXray] = useState(false)
    const [snap, setSnap] = useState<MeshSnap>("none")
    const [symmetry, setSymmetry] = useState<MeshSymmetry>("none")
    const [softSelect, setSoftState] = useState<MeshSoftSelect>(DEFAULT_SOFT)
    const setSoftSelect = useCallback((soft: Partial<MeshSoftSelect>) => setSoftState(prev => ({ ...prev, ...soft })), [])
    const [weightBrush, setWeightBrushState] = useState<MeshWeightBrush>(DEFAULT_WEIGHT_BRUSH)
    const setWeightBrush = useCallback((brush: Partial<MeshWeightBrush>) => setWeightBrushState(prev => ({ ...prev, ...brush })), [])
    // The brush keys read the tool as it is now, not as the last render had it.
    const weightsUp = useRef(false)
    weightsUp.current = session !== null && tool === "weights" && !laser && (session.kind !== "skeleton" || skeletonView === "model")
    const nudgeWeightBrush = useCallback((up: boolean) => {
        if (!weightsUp.current) return false
        setWeightBrushState(prev => ({ ...prev, radius: weightBrushStep(prev.radius, up) }))
        return true
    }, [])
    const [orientation, setOrientation] = useState<MeshOrientation>("global")
    const [softOpen, setSoftOpen] = useState(false)
    const [grazingFade, setGrazingFade] = useState(false)
    const viewRef = useRef<MeshViewElement | null>(null)
    const sessionRef = useRef(session)
    sessionRef.current = session
    const historyRef = useRef(options)
    historyRef.current = options
    const modeRef = useRef(mode)
    modeRef.current = mode
    const openMesh = useCallback((): string | undefined => {
        const nodeId = sessionRef.current?.nodeId
        return nodeId ? peekMeshForNode(nodeId) : undefined
    }, [])
    // A switch is named to the engine before the view carries the selection,
    // so the view's step holds both.
    const changeMode = useCallback((next: MeshEditMode) => {
        const meshId = openMesh()
        if (meshId !== undefined && next !== modeRef.current) magerie.mesh?.setMode(meshId, next)
        setModeState(next)
    }, [openMesh])
    // After any move through the history: the mode the step was made in,
    // then the selection's count and the panel's rows from the view.
    const moved = useCallback(() => {
        const meshId = openMesh()
        const at = meshId === undefined ? undefined : magerie.mesh?.history(meshId)?.mode
        if (at && at !== modeRef.current && (MODE_ORDER as string[]).includes(at)) {
            modeRef.current = at as MeshEditMode
            flushSync(() => setModeState(at as MeshEditMode))
        }
        viewRef.current?.noteSelection()
    }, [openMesh])
    const undo = useCallback(() => {
        const meshId = openMesh()
        if (meshId === undefined || !magerie.mesh?.undoSelection(meshId)) historyRef.current.onUndo?.()
        moved()
    }, [openMesh, moved])
    const redo = useCallback(() => {
        const meshId = openMesh()
        if (meshId === undefined || !magerie.mesh?.redoSelection(meshId)) historyRef.current.onRedo?.()
        moved()
    }, [openMesh, moved])
    const noteSelection = useCallback(() => {
        const nodeId = sessionRef.current?.nodeId
        const log = historyRef.current.getLog?.()
        if (nodeId && log) meshStep(log, nodeId, { selected: true })
    }, [])
    const recordEdit = useCallback((label: string, command?: ReplayableCommand | null, renamedClip?: { from: string; to: string }) => {
        const nodeId = sessionRef.current?.nodeId
        if (!nodeId) return
        const log = historyRef.current.getLog?.()
        if (log) {
            const step = appendedBy(log, () => meshStep(log, nodeId, { made: label, renamedClip }))
            if (command) commandMemoryFor(log).note(command, step)
        }
        noteMeshChanged(nodeId)
        historyRef.current.onEdited?.()
    }, [])

    const runOnNodes = useCallback((nodeIds: readonly string[], op: MeshOp) => {
        const log = historyRef.current.getLog?.()
        const outcomes: Array<{ nodeId: string; outcome: MeshOpOutcome }> = []
        if (!log) return { outcomes, error: "No document is open." }
        let edited = false
        const ran = runAsOneStep(() => {
            for (const nodeId of nodeIds) {
                const one = meshStep(log, nodeId, [op])
                if (one.applied.length) edited = true
                if (one.error !== undefined) return { outcomes, error: one.error }
                for (const outcome of one.applied) outcomes.push({ nodeId, outcome })
            }
            return { outcomes }
        })
        if (edited) historyRef.current.onEdited?.()
        return ran
    }, [])

    const open = useCallback((next: MeshEditorSession) => {
        setClosing(null)
        setLaser(false)
        setSkeletonViewState("build")
        setPlanesOpen(false)
        setSession(next)
    }, [])
    const editNode = useCallback((node: MeshEditorNode) => {
        const camera = (node.params as { camera?: Partial<MeshCamera> } | undefined)?.camera
        setClosing(null)
        setLaser(false)
        setPlanesOpen(false)
        setSkeletonViewState("build")
        const kind = node.type === "skeleton" ? "skeleton" : "mesh"
        setSession({ nodeId: node.id, kind, label: node.label || (kind === "skeleton" ? "Skeleton" : "Mesh"), camera })
    }, [])
    const leave = useCallback(() => {
        const current = sessionRef.current
        if (!current) return
        const camera = viewRef.current?.getCamera() ?? null
        // The camera it opened with goes unwritten: a look and Done leaves the board saved.
        historyRef.current.onLeave?.(current.nodeId, camera && current.camera && sameCamera(camera, current.camera) ? null : camera)
        setSession(null)
        setPlanesOpen(false)
        setSoftOpen(false)
        setClosing(prev => ({ nodeId: current.nodeId, kind: current.kind, camera, seq: (prev?.seq ?? 0) + 1 }))
    }, [])
    const endClosing = useCallback(() => setClosing(null), [])
    const setMode = changeMode
    const stepMode = useCallback((by: 1 | -1) => {
        const i = MODE_ORDER.indexOf(modeRef.current)
        changeMode(MODE_ORDER[(i + by + MODE_ORDER.length) % MODE_ORDER.length])
    }, [changeMode])

    return useMemo(() => ({
        session, closing, mode, tool, laser, planesOpen, partsOpen, uvOpen, jointTool, mirrorJoints, skeletonView, xray, snap, symmetry, softSelect, weightBrush, orientation, softOpen, grazingFade, open, editNode, leave, endClosing,
        setMode, stepMode, setTool, setLaser, setPlanesOpen, setPartsOpen, setUVOpen, setJointTool, setMirrorJoints, setSkeletonView, setXray, setSnap, setSymmetry, setSoftSelect, setWeightBrush, nudgeWeightBrush, setOrientation, setSoftOpen, setGrazingFade,
        undo, redo, recordEdit, runOnNodes, noteSelection, viewRef,
    }), [session, closing, mode, tool, laser, planesOpen, partsOpen, uvOpen, jointTool, mirrorJoints, skeletonView, xray, snap, symmetry, softSelect, weightBrush, orientation, softOpen, grazingFade, open, editNode, leave,
        endClosing, setMode, stepMode, setTool, setJointTool, setSkeletonView, setSoftSelect, setWeightBrush, nudgeWeightBrush, undo, redo, recordEdit, runOnNodes, noteSelection])
}

/** The same camera, to float noise; a field the kept one leaves out counts
 *  as its default (perspective). */
function sameCamera(a: MeshCamera, b: Partial<MeshCamera>): boolean {
    const near = (x: number, y: number | undefined) => y !== undefined && Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x))
    return near(a.yaw, b.yaw) && near(a.pitch, b.pitch) && near(a.distance, b.distance) && near(a.fovY, b.fovY)
        && !!a.ortho === !!b.ortho && !!b.target && a.target.every((v, i) => near(v, b.target![i]))
}
