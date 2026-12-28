// Public types of the 3D editor (docs/design/3d-mesh.md section 9).

import type { Element, MeshCamera, MeshOp, MeshOpOutcome, MeshOrientation, MeshSnap, MeshSoftSelect, MeshSymmetry, MeshViewElement, MeshWeightBrush } from "../magerie"
import type { ReactNode } from "react"
import type { ActionLog } from "../actions"
import type { ReplayableCommand, ViewBarKeys, ViewBarStore } from "../action-bar"
import type { TitleBarEditorFlyout } from "../panels"
import type { MeshNodeParams } from "../node-types"

/** What opening needs of a Mesh or Skeleton node (a GraphNode is one). */
export interface MeshEditorNode {
    id: string
    /** "skeleton" opens the Skeleton editor; anything else the Mesh editor. */
    type?: string
    label?: string
    params?: unknown
}

/** Which editor a session is: a Mesh node's, or a Skeleton node's
 *  (docs/design/3d-rigging-plan.md section 2), which shows the meshes wired
 *  to it as a glass body and edits the joints. */
export type EditorKind = "mesh" | "skeleton"

/** Object Mode, or Component Mode with its selection type (section 11). */
export type MeshEditMode = "object" | "vertex" | "edge" | "face"

/** The title bar's tools: Q, W, E, R. */
/** "paint": the board's brush on the model (docs/design/3d-paint-on-model.md).
 *  "weights": the weight brush, the selected joint's skin weights
 *  (docs/design/3d-weight-brush.md), on a mesh with joints. */
export type MeshEditTool = "select" | "move" | "rotate" | "scale" | "paint" | "weights"

/** A Skeleton node's editor: Model its own mesh (the Mesh editor's body),
 *  Build its joints, Animate its pose and clips. */
export type SkeletonView = "model" | "build" | "animate"

/** The node the editor has open. */
export interface MeshEditorSession {
    nodeId: string
    /** Default "mesh". */
    kind?: EditorKind
    /** The node's name, for the breadcrumb. */
    label: string
    /** The node's preview camera: the editor starts where the board's view was. */
    camera?: Partial<MeshCamera>
}

/** A session just left: the editor's picture shrinks back into the node
 *  (9.2 step 4) while the board is already live under it. */
export interface MeshEditorClosing {
    nodeId: string
    kind?: EditorKind
    /** The camera it left with, which the node's preview now has too. */
    camera: MeshCamera | null
    /** Changes on each leave, so a quick second leave restarts it. */
    seq: number
}

/** The editor's state and its verbs (useMeshEditor). The app holds one; the
 *  overlay (MeshEditor) and the title bar content read it. */
export interface MeshEditorController {
    session: MeshEditorSession | null
    /** The last session's closing picture, until it ends (endClosing). */
    closing: MeshEditorClosing | null
    mode: MeshEditMode
    tool: MeshEditTool
    /** X-ray: the mesh drawn see-through, and hidden parts pickable. */
    xray: boolean
    /** The magnet's snap: what a drag snaps to with no key held. */
    snap: MeshSnap
    /** Symmetry: moves and ops in Component Mode mirrored across the plane
     *  of that axis through the origin (Maya's Symmetry: Object X). */
    symmetry: MeshSymmetry
    /** Soft selection (Blender's Proportional Editing, Maya's Soft Select):
     *  its panel turns it on and sets the radius and falloff, the
     *  wheel resizes it mid-drag. Lasts across sessions. */
    softSelect: MeshSoftSelect
    /** The weight brush's settings (mode, size in points, strength,
     *  Replace's value); `on` is the Weights tool's. Lasts across sessions. */
    weightBrush: MeshWeightBrush
    /** The gizmo's axes: Global, Normal (the selection's) or Custom. */
    orientation: MeshOrientation
    /** The soft selection panel (the tools pill's button) is open. */
    softOpen: boolean
    /** The laser (G) is on: a drag draws a fading trail over the viewport
     *  instead of reaching it. A tool, Escape or G again turns it off. */
    laser: boolean
    /** The image planes panel (the title bar's picture button) is open. */
    planesOpen: boolean
    /** The parts list (the title bar's layers button) is open. */
    partsOpen: boolean
    /** The UV Editor (the title bar's UV button) fills the right half beside the 3D view. */
    uvOpen: boolean
    /** The Skeleton editor's Joint tool (J): a click on the body adds a joint. */
    jointTool: boolean
    /** The Skeleton editor's Mirror: joints added, moved and deleted on one
     *  side do the same to their twins (by name, across X). On by default. */
    mirrorJoints: boolean
    /** The Skeleton editor's view (Tab): Build places the joints at rest,
     *  Animate poses them with the rig controls. Build on each opening. */
    skeletonView: SkeletonView
    /** Painting on the model: paint thins where the surface turns away from
     *  the eye. Off (the default): every face the eye sees takes full paint,
     *  as a hand painter working round a limb at a grazing angle wants. */
    grazingFade: boolean
    open(session: MeshEditorSession): void
    /** Opens a Mesh node: its name and its preview camera from the node. */
    editNode(node: MeshEditorNode): void
    /** Leaves: the node's preview takes the editor's last camera. The board
     *  is live at once; `closing` holds the picture that shrinks away. */
    leave(): void
    /** The closing picture is done. */
    endClosing(): void
    setMode(mode: MeshEditMode): void
    /** Tab (1) and Shift+Tab (-1): the next or previous of Object, Vertex,
     *  Edge, Face, round again. */
    stepMode(by: 1 | -1): void
    /** Picks the tool and turns the laser off. */
    setTool(tool: MeshEditTool): void
    setLaser(on: boolean): void
    setPlanesOpen(on: boolean): void
    setPartsOpen(on: boolean): void
    setUVOpen(on: boolean): void
    setJointTool(on: boolean): void
    setMirrorJoints(on: boolean): void
    /** Build or Animate; the Joint tool goes off, Animate starts on Select. */
    setSkeletonView(view: SkeletonView): void
    setXray(on: boolean): void
    setSnap(snap: MeshSnap): void
    setSymmetry(symmetry: MeshSymmetry): void
    /** Merges into the soft selection (B: { on: !on }). */
    setSoftSelect(soft: Partial<MeshSoftSelect>): void
    /** Merges into the weight brush's settings. */
    setWeightBrush(brush: Partial<MeshWeightBrush>): void
    /** [ and ] (brush.sizeDown / sizeUp in edit:mesh): a step of the weight
     *  brush's size while the Weights tool is up, true; else false, and the
     *  keys size the board's brush, as for the Paint tool. */
    nudgeWeightBrush(up: boolean): boolean
    setOrientation(orientation: MeshOrientation): void
    setSoftOpen(on: boolean): void
    /** Undo and Redo: a selection step on top of the mesh's history (a
     *  selection or a mode switch, docs/design/3d-selection-undo.md), else
     *  the board's, one history across the board and the editor. The mode
     *  comes back with the step. */
    setGrazingFade(on: boolean): void
    /** The board's Undo and Redo: one history across the board and the editor. */
    undo(): void
    redo(): void
    /** One step in the document's journal for an edit the viewport made;
     *  `command`, when an op made it, is noted as the Action Bar's last
     *  command with that step. `renamedClip`: the edit renamed a clip, and
     *  the Scenes playing it follow in the same step. */
    recordEdit(label: string, command?: ReplayableCommand | null, renamedClip?: { from: string; to: string }): void
    /** `op` on each node's mesh, all one step in the board's history (Bind
     *  over a skeleton's wearers). Stops at the first refusal, its words in
     *  `error`; what ran before it stays, still one step. */
    runOnNodes(nodeIds: readonly string[], op: MeshOp): { outcomes: Array<{ nodeId: string; outcome: MeshOpOutcome }>; error?: string }
    /** The view made a selection step: a redo it ended ends on the board too. */
    noteSelection(): void
    /** The viewport while the editor is up. */
    viewRef: { current: MeshViewElement | null }
}

export interface UseMeshEditorOptions {
    /** Called on leaving, with the viewport's camera: the app keeps it on the
     *  node (a param write with no undo step). Null when it is the camera the
     *  node opened with, so a look and Done leaves the board saved. */
    onLeave?: (nodeId: string, camera: MeshCamera | null) => void
    /** The board's Undo and Redo. The board's own keys for them sit in the
     *  board scope, which the editor's modal scope stops, so the editor binds
     *  Cmd+Z and Cmd+Shift+Z itself and calls these. */
    onUndo?: () => void
    onRedo?: () => void
    /** The document's journal: each edit in the viewport is one step in it,
     *  so the board's Undo walks the editor's edits too. */
    getLog?: () => ActionLog | null
    /** Each edit made here, after its step: the app marks the board unsaved
     *  (the steps go into the journal past the board's own dirty path). */
    onEdited?: () => void
}

/** A Mesh node's image planes (its `planes` param), one an axis at most. */
export type MeshImagePlanes = NonNullable<MeshNodeParams["planes"]>

/** The board as the editor reads and writes it for image planes (the app
 *  wires it to the graph and the pipeline's outputs). */
export interface MeshEditorBoard {
    /** Called when the graph or a node's output changed. */
    subscribe(listener: () => void): () => void
    /** The node's planes, as its params hold them. */
    planes(nodeId: string): MeshImagePlanes
    /** The board's pictures that can stand as a plane (Image nodes), by name. */
    pictures(): Array<{ id: string; label: string }>
    /** A node's output picture now, as a texture id. */
    textureOf(nodeId: string): string | undefined
    /** A Mesh node's further material slots' pictures now, by slot (index 0
     *  and a slot with none undefined). */
    slotTexturesOf?(nodeId: string): Array<string | undefined>
    /** The light each of a Mesh node's material slots gives off now, by slot,
     *  slot 0's first. */
    slotGlowsOf?(nodeId: string): Array<string | undefined>
    /** A Mesh node's settle count: up by one each time its output is made
     *  again. A stroke repaints the albedo in place under the same id, so
     *  this, not the id, says the picture changed. */
    revisionOf(nodeId: string): number
    /** The canvas the Mesh node's albedo is painted on, when an Image node
     *  is wired straight into its material's Albedo (albedoImageNode): the
     *  views draw its live output while a stroke is ahead of the settled
     *  albedo. `slot`: a further material slot's (0 without it). Null or
     *  absent: the settled albedo only. */
    liveCanvasOf?(nodeId: string, slot?: number): string | null
    /** The board's name for the picture a Mesh node's material slot draws
     *  with: the node wired into that slot's Material's Albedo. */
    slotPictureName?(nodeId: string, slot: number): string | undefined
    /** A colour picked off the model (an Alt-click, "#rrggbb") becomes the
     *  brush colour. */
    pickColor?(hex: string): void
    /** Paint on the model through the board's painting: absent where the
     *  board cannot paint (the Paint tool then says so). */
    paint?: MeshModelPaint
    /** Writes the node's planes: one undo step, or with `live` a step of a
     *  drag that the drag's last write records. */
    setPlanes(nodeId: string, planes: MeshImagePlanes, live?: boolean): void
    /** Add Layout to Picture: the UV outlines as a new layer on the Image
     *  node wired as the albedo (addUVLayoutToPicture), one undo step.
     *  `slots`: the material slots that draw with the picture meant, their
     *  outlines alone; without it slot 0's, every face. */
    addLayout(nodeId: string, meshId: string, slots?: number[]): UVLayoutResult
    /** The Mesh nodes wired into a Skeleton node's Mesh inputs, Mesh 1
     *  first, whose meshes are its editor's glass body. */
    wearers?(skeletonNodeId: string): string[]
    /** True when a Mesh node is wired into the Skeleton's Mesh 1, standing
     *  in for its own mesh. */
    meshOneWired?(skeletonNodeId: string): boolean
    /** A node's name on the board ("" for none). */
    labelOf?(nodeId: string): string
    meshNodes?(): Array<{ id: string; label: string; camera?: Partial<MeshCamera> }>
}

/** The board's painting as the Paint tool drives it: window points
 *  throughout, the brush, sizes, pressure, tilt and undo the board's. */
export interface MeshModelPaint {
    /** The picture the part under the pen draws with, and the parts that
     *  share it; or what to wire first, said to the person. */
    target(meshNodeId: string, meshId: string, part: number): { imageNodeId: string; parts: number[] } | { problem: string }
    begin(spec: import("../node-graph").SurfaceStrokeSpec, x: number, y: number, pressure: number, tiltX: number, tiltY: number, timestamp: number, pointerType: string): { ok: true } | { error: string }
    move(x: number, y: number, pressure: number, tiltX: number, tiltY: number, timestamp: number, injected?: boolean): void
    end(): void
    /** The brush a stroke would paint with now: its size in screen points
     *  (the Pixel brush's in picture pixels, `pixel`). */
    brush(): { size: number; pixel: boolean }
    /** The board's brush settings, live: the editor's brush ring follows
     *  them (a [ / ] press, a new brush) as the board's does. */
    settings: import("../brush").BrushSettingsSource
    /** The picture's size in pixels, for a Pixel brush's ring (its size
     *  counts them); null when the node cannot be painted. */
    pictureSize(imageNodeId: string): { width: number; height: number } | null
}

/** What Add Layout to Picture needs from the board (addUVLayoutToPicture). */
export interface UVLayoutTarget {
    graph: import("../graph-model").Graph
    /** A node's output picture now, as a texture id. */
    textureOf(nodeId: string): string | undefined
    /** Runs a layer op on an Image node (GraphCommandBridge.imageLayerAction). */
    layerAction(nodeId: string, action: import("../nodes").LayerAction): void
    /** Puts the nodes, then the wires, on the board as graph actions, the
     *  board brought up to date before it returns (a layer op on a new node
     *  needs it there). The board's graph after, or null when it cannot. */
    addNodes(nodes: import("../graph-model").GraphNode[], connections: import("../graph-model").Connection[]): import("../graph-model").Graph | null
}

export interface UVLayoutResult {
    ok: boolean
    /** Said to the person either way: what was added, or what to wire. */
    message: string
    /** The Image node it went onto. */
    imageNodeId?: string
}

export interface MeshEditorProps {
    editor: MeshEditorController
    /** The laser's colour, the board laser's (the left rail picks it). */
    laserColor?: string
    /** Image planes come from the board through this; none, no planes. */
    board?: MeshEditorBoard
    /** While the Paint tool is on, the element the board's brush and colour
     *  bar draws into (a portal, over the editor), and null when it goes. The
     *  same bar the board shows under the Brush tool, not a second one. */
    onBrushBarHost?: (host: Element | null) => void
    /** The editors' Action Bars in the document (Action Bar 2): the 3D
     *  editor's and the Skeleton editor's. None (examples, tests without a
     *  document): no bar. */
    bars?: { mesh: ViewBarStore; skeleton: ViewBarStore }
    /** The bar keys of the editor up, null as it leaves: the app runs the
     *  Action Bar's commands on them. */
    onBarKeys?: (keys: ViewBarKeys | null) => void
}

/** The title bar's content while the editor is up, pill by pill: the chrome
 *  stays, only what is in it changes (9.2 step 3). */
export interface MeshEditorTitleBarContent {
    /** After the menu button: Undo and Redo. */
    meta: ReactNode
    /** The breadcrumb, the mode switch and Done; `compact` leaves out the
     *  board's name. */
    center: (compact: boolean) => ReactNode
    /** The centre's narrowest: the modes and Done as measured, plus the
     *  node's name at its minimum; narrower, the title bar wraps the centre
     *  pill to its own row (#1265). Undefined until measured. */
    centerFloor?: number
    /** Select, Transform, Paint, the laser, then Snap, Symmetry, Panels. */
    tools: ReactNode
    /** The board's colour swatch after the tools: while Paint is on. */
    colorSwatch?: boolean
    /** The Transform or Panels flyout, while open. */
    flyout?: TitleBarEditorFlyout
}

export interface MeshEditorTitleBarOptions {
    /** The board's name, the breadcrumb's first step: a click leaves. */
    boardName: string
}
