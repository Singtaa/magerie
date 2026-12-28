// The 3D editor's App wiring (mesh-editor): its history is the board's, and
// on leaving the node's preview keeps the editor's camera (a param write
// with no undo step). The board it reads image planes from is the level on
// screen: its Image nodes, their outputs in the playback store, the open
// node's `planes` param. Returns the controller, the title bar's content,
// the board, `boardChanged` for App to call on each graph change,
// `exportGlb` for the Mesh node's Export glb... row. The editors' Action
// Bars are useAppViewBars'.

import { albedoImageNode, skeletonMeshOneWired, skeletonWearers } from "../mesh"
import { liveCanvasOf } from "../canvas"
import { useCallback, useMemo, useRef, useState, type MutableRefObject } from "react"
import { flushSync } from "magerie-react"
import type { ActionLog } from "../actions"
import type { DocumentHandle } from "../document"
import type { Element } from "../magerie"
import type { MeshNodeParams } from "../node-types"
import { addUVLayoutToPicture, boardModelPaint, slotPictureName, useMeshEditor, useMeshEditorTitleBar } from "../mesh-editor"
import type { MeshEditorBoard, MeshImagePlanes } from "../mesh-editor"
import { writeMeshGlb } from "../mesh"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../node-graph"
import type { NodeOutput, PlaybackStore } from "../pipeline"
import { meshSlotTextureList } from "../pipeline"

interface AppMeshEditorRefs {
    /** Set by GraphContentArea, as are the history refs. */
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    graphUndoRef: MutableRefObject<(() => void) | null>
    graphRedoRef: MutableRefObject<(() => void) | null>
    historyLogRef: MutableRefObject<ActionLog | null>
    graphRef: MutableRefObject<Graph>
    /** The board's command bridge: Add Layout to Picture runs a layer op through it. */
    graphBridgeRef: MutableRefObject<GraphCommandBridge | null>
    getNodeOutput: (nodeId: string, portId: string) => unknown
    docHandleRef: MutableRefObject<DocumentHandle | null>
    /** An edit in the editor dirties the document. */
    markDirty: () => void
}

/** The node types whose picture can stand as a plane. */
const PICTURE_TYPES = new Set(["image"])

export function useAppMeshEditor(refs: AppMeshEditorRefs, documentName: string, playbackStore: PlaybackStore) {
    const { dispatchGraphActionRef, graphUndoRef, graphRedoRef, historyLogRef, graphRef, graphBridgeRef, getNodeOutput, docHandleRef, markDirty } = refs
    const markDirtyRef = useRef(markDirty)
    markDirtyRef.current = markDirty
    // GraphContentArea sets it: makes a "#rrggbb" picked off the model the brush colour.
    const pickedColorRef = useRef<((hex: string) => void) | null>(null)
    // While the editor's Paint tool is on, the board's brush bar draws into
    // this host over the editor (MeshEditorProps.onBrushBarHost).
    const [brushBarHost, setBrushBarHost] = useState<Element | null>(null)
    const editor = useMeshEditor({
        onLeave: (nodeId, camera) => {
            if (camera) dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey: "camera", value: camera, interim: false, transient: true })
        },
        onUndo: () => graphUndoRef.current?.(),
        onRedo: () => graphRedoRef.current?.(),
        getLog: () => historyLogRef.current,
        onEdited: () => markDirtyRef.current(),
    })
    const titleBar = useMeshEditorTitleBar(editor, { boardName: documentName })
    const { board, boardChanged } = useMemo(() => {
        const listeners = new Set<() => void>()
        let playing = 0
        const notify = () => { for (const l of listeners) l() }
        const nodeOf = (id: string) => graphRef.current.nodes.find(n => n.id === id)
        const board: MeshEditorBoard = {
            subscribe(listener) {
                listeners.add(listener)
                const off = playbackStore.subscribe(listener)
                // Playback calls no listeners. Rendered before the tick's old
                // textures are released, or the model shows a frame of grey.
                const offPlaying = playbackStore.registerNativeBinding(`mesh-editor-board-${++playing}`, () => flushSync(listener))
                return () => { listeners.delete(listener); off(); offPlaying() }
            },
            planes(nodeId) {
                return ((nodeOf(nodeId)?.params as { planes?: MeshImagePlanes } | undefined)?.planes) ?? {}
            },
            pictures() {
                return graphRef.current.nodes
                    .filter(n => PICTURE_TYPES.has(n.type))
                    .map(n => ({ id: n.id, label: n.label || "Image" }))
            },
            textureOf(nodeId) {
                return playbackStore.getSnapshot().nodeOutputTextures.get(nodeId)
            },
            revisionOf(nodeId) {
                return playbackStore.getSnapshot().nodeOutputRevisions.get(nodeId) ?? 0
            },
            slotTexturesOf(nodeId) {
                return meshSlotTextureList(playbackStore.getSnapshot().nodeMeshSlotTextures.get(nodeId))
            },
            slotGlowsOf(nodeId) {
                return meshSlotTextureList(playbackStore.getSnapshot().nodeMeshGlowTextures.get(nodeId))
            },
            liveCanvasOf(nodeId, slot) {
                const graph = graphRef.current
                const image = albedoImageNode(nodeId, id => graph.nodes.find(n => n.id === id)?.type, graph.connections, slot)
                return image ? liveCanvasOf(image) : null
            },
            slotPictureName(nodeId, slot) {
                return slotPictureName(graphRef.current, nodeId, slot)
            },
            pickColor(hex) {
                pickedColorRef.current?.(hex)
            },
            // The board's painting: its brush, dynamics and undo.
            paint: boardModelPaint(() => graphRef.current, () => graphBridgeRef.current),
            setPlanes(nodeId, planes, live) {
                dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey: "planes", value: planes, interim: live === true })
                notify()
            },
            wearers(skeletonNodeId) {
                return skeletonWearers(graphRef.current.connections, skeletonNodeId)
            },
            meshOneWired(skeletonNodeId) {
                return skeletonMeshOneWired(graphRef.current.connections, skeletonNodeId)
            },
            labelOf(nodeId) {
                return nodeOf(nodeId)?.label ?? ""
            },
            meshNodes() {
                return graphRef.current.nodes.filter(n => n.type === "mesh").map(n => ({
                    id: n.id, label: n.label || "Mesh", camera: (n.params as MeshNodeParams | undefined)?.camera,
                }))
            },
            addLayout(nodeId, meshId, slots) {
                const bridge = graphBridgeRef.current
                if (!bridge) return { ok: false, message: "The board is not ready yet." }
                return addUVLayoutToPicture({
                    graph: graphRef.current,
                    textureOf: id => playbackStore.getSnapshot().nodeOutputTextures.get(id),
                    layerAction: (id, action) => bridge.imageLayerAction(id, action),
                    addNodes: (nodes, connections) => {
                        const dispatch = dispatchGraphActionRef.current
                        if (!dispatch) return null
                        // Rendered before it returns: the board holds the new
                        // nodes when the layer op looks for them.
                        flushSync(() => {
                            for (const node of nodes) dispatch({ type: "addNode", node })
                            for (const connection of connections) dispatch({ type: "addConnection", connection })
                        })
                        return graphRef.current
                    },
                }, nodeId, meshId, slots)
            },
        }
        return { board, boardChanged: notify }
    }, [graphRef, playbackStore, dispatchGraphActionRef, graphBridgeRef, pickedColorRef])
    // Export glb...: where, then the mesh as the board has it, its
    // material's albedo inside. A failure says why.
    const exportGlb = useCallback((nodeId: string) => {
        const label = graphRef.current.nodes.find(n => n.id === nodeId)?.label
        const name = label && label.length > 0 ? label : "Mesh"
        magerie.dialog.showSaveDialog({
            title: "Export glb",
            defaultName: `${name}.glb`,
            filters: [{ name: "glTF Binary", extensions: ["glb"] }],
        }, (path: string) => {
            if (!path) return
            const out = getNodeOutput(nodeId, "out-mesh") as NodeOutput | null
            const albedo = out && out.type === "mesh" ? out.material?.albedo : undefined
            const slots = out && out.type === "mesh" ? Array.from(out.slotAlbedos ?? [], h => (h && h.isGPU ? h.textureId : undefined)) : []
            const filePath = /\.glb$/i.test(path) ? path : `${path}.glb`
            const written = writeMeshGlb(nodeId, filePath, { name, albedoTextureId: albedo && albedo.isGPU ? albedo.textureId : undefined, slotTextureIds: slots })
            if (!written.ok) magerie.dialog.showAlert({ title: "Export Failed", message: written.error, buttons: ["OK"] }, () => {})
        })
    }, [graphRef, getNodeOutput])
    return { editor, titleBar, board, boardChanged, exportGlb, pickedColorRef, brushBarHost, setBrushBarHost }
}
