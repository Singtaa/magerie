// The 3D editor's right-click menus (docs/design/3d-mesh.md section 13).
// Show only what applies, and group the rest. A row
// that does not apply to the mode and the selection now is left out, not
// greyed; the mode's most-used ops stand at the top; the rest sit in a few
// submenus by purpose, and a submenu with nothing in it is left out too.
// The group names are the same in every mode: Mode, Cut, Join, Delete,
// Shading, UV, Transform, Symmetry, Check, Paint (with the Paint tool), Select, View. Transform holds the
// shaping tools (src/core/mesh/MeshShaping.h) by Blender's and Maya's names.

import { MESH_LIGHTS, MESH_LIGHT_GROUP_LABEL, MESH_PIXELS_KEY, MESH_PIXELS_LABEL, MESH_SHADING_ROWS, meshViewLook, setMeshViewLook, toggleMeshShading } from "../mesh"
import type { MenuItem, MenuItemOrSeparator } from "../components"
import type { MeshCheckBodyRow, MeshModelingOpName, MeshSelectBy, MeshShape, MeshViewElement } from "../magerie"
import { MESH_PRIMITIVES, checkBodyOp } from "../mesh"
import type { CheckBodyProfileFile } from "../mesh"
import type { MeshEditMode, MeshEditorController } from "./types"
import { flushSync } from "../reconciler"
import { quadsAngles } from "./MeshQuadsPanel"
import { openSymmetryPanel, symmetryParams } from "./MeshSymmetryPanel"
import { openCheckBodyPanel } from "./MeshCheckBodyPanel"

/** Tab and Shift+Tab step through them; no mode has a key of its own. */
const MODES: Array<{ mode: MeshEditMode; label: string }> = [
    { mode: "object", label: "Object" },
    { mode: "vertex", label: "Vertex" },
    { mode: "edge", label: "Edge" },
    { mode: "face", label: "Face" },
]

interface OpRow { label: string; op: MeshModelingOpName; at?: "centre" | "distance" | "+" | "-"; key?: string }
interface OpGroup { label: string; rows: OpRow[] }

const MIRROR: OpRow = { label: "Mirror", op: "mirror" }
const LOOP_CUT: OpRow = { label: "Loop Cut", op: "loopCut" }
const KNIFE: OpRow = { label: "Knife", op: "knife" }
const CONNECT: OpRow = { label: "Connect", op: "connect" }
const BRIDGE: OpRow = { label: "Bridge", op: "bridge" }
const SUBDIVIDE: OpRow = { label: "Subdivide", op: "subdivide" }
// Blender's Tris to Quads, Maya's Quadrangulate: an imported model's quads back.
const TRIS_TO_QUADS: OpRow = { label: "Tris to Quads", op: "trisToQuads" }
// Its two angles in a panel (Blender's Max Face Angle and Max Shape Angle).
const TRIS_TO_QUADS_OPTIONS: OpRow = { label: "Tris to Quads Options...", op: "trisToQuads" }
// A quad or an n-gon back to triangles, the selected faces or the whole mesh.
const TRIANGULATE: OpRow = { label: "Triangulate", op: "triangulate" }
const DELETE: OpGroup = { label: "Delete", rows: [{ label: "Delete", op: "delete", key: "Delete" }, { label: "Dissolve", op: "dissolve", key: "Cmd+Delete" }] }
// Maya keeps Reverse with the hard and soft edges (Mesh Display).
const SHADE_FACES: OpGroup = { label: "Shading", rows: [{ label: "Shade Smooth", op: "shadeSmooth" }, { label: "Shade Flat", op: "shadeFlat" }, { label: "Flip", op: "flip" }] }
// UV (Blender's U menu): Unwrap and Pack in every mode, the seams in Edge Mode.
const UV: OpGroup = { label: "UV", rows: [{ label: "Unwrap", op: "unwrap" }, { label: "Pack", op: "pack" }] }

// The shaping tools: Blender's Shrink/Fatten (Alt+S), Smooth Vertices and
// Slide Vertex (Shift+V), Maya's Relax. Each moves vertices only.
const SHRINK_FATTEN: OpRow = { label: "Shrink/Fatten", op: "shrinkFatten" }
const SMOOTH: OpRow = { label: "Smooth Vertices", op: "smooth" }
const RELAX: OpRow = { label: "Relax", op: "relax" }
const TRANSFORM: OpGroup = { label: "Transform", rows: [SHRINK_FATTEN, SMOOTH, RELAX] }

/** Each mode's ops: the most-used at the top, the rest by purpose, in Maya's order. */
const OPS: Record<MeshEditMode, { top: OpRow[]; groups: OpGroup[] }> = {
    object: {
        top: [MIRROR, SUBDIVIDE, { label: "Fill Holes", op: "fill" }],
        groups: [{ label: "Cut", rows: [TRIANGULATE] }, { label: "Join", rows: [TRIS_TO_QUADS, TRIS_TO_QUADS_OPTIONS] }, SHADE_FACES, UV],
    },
    vertex: {
        top: [{ label: "Merge at Centre", op: "merge", at: "centre" }, CONNECT, MIRROR],
        groups: [
            { label: "Cut", rows: [LOOP_CUT, KNIFE] },
            { label: "Join", rows: [{ label: "Merge by Distance", op: "merge", at: "distance" }] },
            DELETE,
            UV,
            { label: "Transform", rows: [{ label: "Slide Vertex", op: "vertexSlide" }, ...TRANSFORM.rows] },
        ],
    },
    edge: {
        // Split at Selected Loops: the loops cut the faces into submeshes.
        top: [{ label: "Bevel", op: "bevel", key: "Cmd+B" }, LOOP_CUT, { label: "Edge Slide", op: "edgeSlide" }, { label: "Split at Selected Loops", op: "splitAtLoops" }, MIRROR],
        groups: [
            { label: "Cut", rows: [KNIFE, CONNECT] },
            { label: "Join", rows: [BRIDGE, { label: "Fill Hole", op: "fill" }] },
            DELETE,
            { label: "Shading", rows: [{ label: "Mark Hard", op: "markHard" }, { label: "Mark Soft", op: "markSoft" }] },
            { label: "UV", rows: [{ label: "Mark Seam", op: "markSeam" }, { label: "Clear Seam", op: "clearSeam" }, ...UV.rows] },
            TRANSFORM,
        ],
    },
    face: {
        top: [{ label: "Extrude", op: "extrude", key: "Cmd+E" }, { label: "Inset", op: "inset" }, { label: "Duplicate", op: "duplicate" }, MIRROR],
        groups: [
            { label: "Cut", rows: [SUBDIVIDE, LOOP_CUT, KNIFE, TRIANGULATE] },
            { label: "Join", rows: [BRIDGE, TRIS_TO_QUADS, TRIS_TO_QUADS_OPTIONS] },
            DELETE,
            SHADE_FACES,
            UV,
            TRANSFORM,
        ],
    },
}

/** Drops a separator at either end or next to another. */
function tidy(items: MenuItemOrSeparator[]): MenuItemOrSeparator[] {
    const out: MenuItemOrSeparator[] = []
    for (const item of items) {
        const sep = "separator" in item
        if (sep && (out.length === 0 || "separator" in out[out.length - 1])) continue
        out.push(item)
    }
    while (out.length > 0 && "separator" in out[out.length - 1]) out.pop()
    return out
}

/** A submenu of the rows given, or nothing when none is given. */
function group(label: string, rows: MenuItem[]): MenuItemOrSeparator[] {
    return rows.length > 0 ? [{ label, submenu: rows }] : []
}

// Select > (13.2), in Component Mode: each row only when it would change
// something (Loop and Ring need selected edges).
interface SelectRow { label: string; by: MeshSelectBy; key?: string; needs: "any" | "selection" | "edges" }
const SELECT_ROWS: SelectRow[] = [
    { label: "All", by: "all", key: "Cmd+A", needs: "any" },
    { label: "None", by: "none", needs: "selection" },
    { label: "Invert", by: "invert", key: "Cmd+Shift+I", needs: "any" },
    { label: "Loop", by: "loop", needs: "edges" },
    { label: "Ring", by: "ring", needs: "edges" },
    { label: "Linked", by: "linked", needs: "selection" },
    { label: "Grow", by: "grow", key: ">", needs: "selection" },
    { label: "Shrink", by: "shrink", key: "<", needs: "selection" },
]

/** Symmetry > (every mode): Symmetrize keeping either side of the symmetry's
 *  plane (X when off), the selected faces in Face Mode, else the whole mesh;
 *  and Select Unpaired, where the two sides differ (the base meshes should be
 *  perfectly symmetrical). */
export function symmetryRows(editor: MeshEditorController, panelAt: { x: number; y: number }): MenuItem[] {
    const view = editor.viewRef.current
    if (!view || !(view.availableOps()?.symmetrize ?? false)) return []
    const axis = (editor.symmetry === "none" ? "x" : editor.symmetry).toUpperCase()
    const faces = editor.mode === "face" && (view.viewState()?.selected.length ?? 0) > 0
    const what = faces ? "Symmetrize Selection" : "Symmetrize"
    return [
        // Blender's words: the side kept, then the side it is copied onto.
        // Every row pairs by the Symmetry Tolerance panel's tolerance.
        { label: `${what} +${axis} to -${axis}`, onSelect: () => { view.runOp("symmetrize", "+", symmetryParams()) } },
        { label: `${what} -${axis} to +${axis}`, onSelect: () => { view.runOp("symmetrize", "-", symmetryParams()) } },
        { label: "Select Unpaired", onSelect: () => selectUnpaired(editor) },
        { label: "Snap to Symmetry", onSelect: () => { view.runOp("snapSymmetry", undefined, symmetryParams()) } },
        { label: "Symmetry Tolerance...", onSelect: () => openSymmetryPanel(panelAt) },
    ]
}

/** Select Unpaired by the panel's tolerance. Object Mode has no selection:
 *  the viewport goes to Vertex Mode before it selects. */
export function selectUnpaired(editor: MeshEditorController): void {
    if (editor.mode === "object") flushSync(() => editor.setMode("vertex"))
    editor.viewRef.current?.runOp("selectUnpaired", undefined, symmetryParams())
}

/** A Check Body row's offenders selected, in the mode they are: faces (a
 *  part's too) in Face Mode, edges in Edge Mode, vertices (a joint's: the
 *  ones it leads) in Vertex Mode. Answers how many it selected. */
export function pickCheckBodyRow(editor: MeshEditorController, row: MeshCheckBodyRow, file: CheckBodyProfileFile, body: string): boolean {
    const mode: MeshEditMode = row.kind === "faces" || row.kind === "parts" ? "face" : row.kind === "edges" ? "edge" : "vertex"
    if (editor.mode !== mode) flushSync(() => editor.setMode(mode))
    const { op: _op, ...params } = checkBodyOp(file.profile, { folder: file.folder, body, select: row.id })
    return editor.viewRef.current?.runOp("checkBody", undefined, params) ?? false
}

/** What a row opens beside running its op (a panel), by the row. */
export interface MenuPanels {
    quadsOptions?: () => void
    /** Where the menu opened: a panel a row opens stands there. */
    at?: { x: number; y: number }
    /** Opens the Shading menu (Z) there: the View group's one Shading row. */
    shadingMenu?: () => void
    /** Add Shape's rows: a primitive beside what is there, one step. */
    addShape?: (shape: MeshShape) => void
}

/** The 3D view's menu: Mode >, the mode's top ops, then the groups. */
export function menuItems(editor: MeshEditorController, panels: MenuPanels = {}): MenuItemOrSeparator[] {
    const view = editor.viewRef.current
    const mode = editor.mode
    const state = view?.viewState()
    const selected = mode === "object" ? (state?.objectSelected ?? false) : (state?.selected.length ?? 0) > 0
    const can = view?.availableOps()
    const leaf = (row: OpRow): MenuItem => ({
        label: row.label,
        shortcut: row.key,
        onSelect: () => {
            if (row === TRIS_TO_QUADS_OPTIONS) panels.quadsOptions?.()
            else if (row.op === "trisToQuads") view?.runOp(row.op, row.at, { ...quadsAngles() })
            else view?.runOp(row.op, row.at)
        },
    })
    const applies = (row: OpRow) => (can?.[row.op] ?? false) && (row !== TRIS_TO_QUADS_OPTIONS || panels.quadsOptions !== undefined)
    const ops = view ? OPS[mode] : { top: [], groups: [] }
    const select = mode === "object" || !view ? [] : SELECT_ROWS
        .filter(r => r.needs === "any" || (r.needs === "selection" ? selected : mode === "edge" && selected))
        .map(r => ({ label: r.label, shortcut: r.key, onSelect: () => { view.selectBy(r.by) } }))
    return tidy([
        ...group("Mode", MODES.map(m => ({ label: m.label, checked: mode === m.mode, onSelect: () => editor.setMode(m.mode) }))),
        { separator: true as const },
        ...ops.top.filter(applies).map(leaf),
        { separator: true as const },
        ...ops.groups.flatMap(g => group(g.label, g.rows.filter(applies).map(leaf))),
        ...(panels.addShape ? group("Add Shape", MESH_PRIMITIVES.map(p => ({ label: p.label, onSelect: () => panels.addShape!(p.shape) }))) : []),
        ...group("Symmetry", symmetryRows(editor, panels.at ?? { x: 0, y: 0 })),
        ...(view ? group("Check", [{ label: "Check Body...", onSelect: () => openCheckBodyPanel(panels.at ?? { x: 0, y: 0 }) }]) : []),
        // With the Paint tool: whether paint thins where the surface turns
        // away (off: a face the eye sees takes full paint at any angle).
        ...(editor.tool === "paint" ? group("Paint", [{ label: "Fade at Grazing Angles", checked: editor.grazingFade, onSelect: () => editor.setGrazingFade(!editor.grazingFade) }]) : []),
        ...group("Select", select),
        ...group("View", [
            ...(selected ? [{ label: "Frame Selection", shortcut: "F", onSelect: () => view?.frame(false) }] : []),
            { label: "Frame All", shortcut: "A", onSelect: () => view?.frame(true) },
            // One row that opens the Shading menu, not a second copy of its
            // rows (two lists of one thing is
            // one more to keep true).
            ...(panels.shadingMenu ? [{ label: "Shading", shortcut: "Z", onSelect: panels.shadingMenu }] : []),
        ]),
    ])
}

/** The Shading menu (Z, Action Bar 2 section 4): the view's look
 *  (mesh/viewLook.ts) for the node open, then X-ray, with the keys that pick
 *  inside it (8 9 0 M P X). The right-click View group's Shading row opens
 *  it. A shading row picked again goes back to the view before, as its key
 *  did (toggleMeshShading); Lit is always Lit. */
export function meshShadingItems(editor: MeshEditorController): MenuItemOrSeparator[] {
    const nodeId = editor.session?.nodeId
    const key = (k: string) => (k ? { shortcut: k } : {})
    const xray: MenuItem = { label: "X-ray", ...key("X"), checked: editor.xray, onSelect: () => editor.setXray(!editor.xray) }
    if (!nodeId) return [xray]
    const look = meshViewLook(nodeId)
    return [
        ...MESH_SHADING_ROWS.filter(row => !row.rigOnly).map(row => ({
            label: row.label,
            ...key(row.key),
            checked: look.shading === row.shading,
            onSelect: () => row.shading === "lit" ? setMeshViewLook(nodeId, { shading: "lit" }) : toggleMeshShading(nodeId, row.shading),
        })),
        { label: MESH_PIXELS_LABEL, ...key(MESH_PIXELS_KEY), checked: look.pixels, onSelect: () => setMeshViewLook(nodeId, { pixels: !look.pixels }) },
        // The light Lit draws with (mesh/lights.ts); no key.
        { label: MESH_LIGHT_GROUP_LABEL, submenu: MESH_LIGHTS.map(row => ({ label: row.label, checked: look.light === row.id, onSelect: () => setMeshViewLook(nodeId, { light: row.id }) })) },
        xray,
    ]
}

/** The UV Editor's menu: Unwrap, Pack, Flip and Unstack where they apply
 *  (Flip and Unstack on the selected faces' islands), Add Layout to
 *  Picture (with a board; with no Image node wired it says what to wire),
 *  then the framing. */
export function uvMenuItems(view: MeshViewElement | null, addLayout: (() => void) | null): MenuItemOrSeparator[] {
    if (!view) return []
    const can = view.availableOps()
    // Selected faces on the picture shown: the others are not here to act on.
    const selected = view.viewState()?.uv?.box !== undefined
    return tidy([
        ...(can?.unwrap ? [{ label: "Unwrap", onSelect: () => { view.runOp("unwrap") } }] : []),
        ...(can?.pack ? [{ label: "Pack", onSelect: () => { view.runOp("pack") } }] : []),
        ...(selected && can?.uvFlip ? [{ label: "Flip", onSelect: () => { view.runOp("uvFlip") } }] : []),
        ...(selected && can?.unstack ? [{ label: "Unstack", onSelect: () => { view.runOp("unstack") } }] : []),
        { separator: true as const },
        ...(addLayout ? [{ label: "Add Layout to Picture", onSelect: () => addLayout() }] : []),
        { separator: true as const },
        ...(selected ? [{ label: "Frame Selection", onSelect: () => view.frame(false) }] : []),
        { label: "Frame All", onSelect: () => view.frame(true) },
    ])
}
