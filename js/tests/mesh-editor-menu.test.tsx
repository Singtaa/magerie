// The 3D editor's right-click menu (mesh-editor/meshMenus.ts): show only what
// applies, and group the rest. In each mode, through the real right-click on
// a cube: the top rows are the mode's most-used ops that apply now, the rest
// sit in the groups (Mode, Cut, Join, Delete, Shading, UV, Select, View), a
// group with nothing in it is not shown, and no row is greyed: every row
// listed does something.

import { describeIf, test, expect, afterEach, elementExists, rightClick, getText, expectElement } from "./framework"
import { foreignGlb } from "./test-helpers"
import { releaseAllMeshes } from "../src/mesh"
import type { MeshElements } from "../src/magerie"
import { MESH_VIEW, mountBoard, openEditor, settle, pickMode, centre, openMenu, submenuRows, pickRow, state, flyoutRow } from "./mesh-editor-harness"

const GROUPS = ["Mode", "Cut", "Join", "Delete", "Shading", "UV", "Symmetry", "Check", "Select", "View"]

function els(meshId: string): MeshElements {
    return magerie.mesh!.elements(meshId)!
}

/** The open menu as "Row" and "Group > Row, Row" lines, every group opened. */
function menuShape(): string[] {
    const top = openMenu(centre())
    const lines: string[] = []
    for (const row of top) {
        if (!GROUPS.includes(row)) {
            lines.push(row)
            continue
        }
        lines.push(`${row} > ${submenuRows(row).join(", ")}`)
    }
    return lines
}

/** No row of the open menu or of an open submenu is greyed. */
function greyedRows(): number {
    let n = 0
    for (let i = 0; i < 40; i++) {
        for (const id of [`context-menu-item-${i}`, `context-menu-submenu-item-${i}`]) {
            if (!elementExists(id)) continue
            // A greyed row is drawn at half opacity (ContextMenu.tsx).
            if (((magerie.findElementByTestId(id)!.getStyle("opacity") as number | undefined) ?? 1) < 1) n++
        }
    }
    return n
}

/** Escape closes an open submenu first, then the menu. */
function closeMenu(): void {
    for (let i = 0; i < 3 && elementExists("context-menu"); i++) {
        magerie.injectKey("Escape", "Escape")
        settle()
    }
    expect(elementExists("context-menu")).toBe(false)
}

describeIf(MESH_VIEW, "3D editor - the right-click menu shows only what applies", () => {
    afterEach(() => { releaseAllMeshes() })

    test("Object Mode: Mode, the cube's ops, Shading, UV, View; a flat cube offers Shade Smooth, not Shade Flat", () => {
        mountBoard()
        openEditor()
        const shape = menuShape()
        expect(shape).toEqual([
            "Mode > Object, Vertex, Edge, Face",
            "Mirror",
            "Subdivide",
            "Cut > Triangulate",
            "Shading > Shade Smooth, Flip",
            "UV > Unwrap, Pack",
            "Symmetry > Symmetrize +X to -X, Symmetrize -X to +X, Select Unpaired, Snap to Symmetry, Symmetry Tolerance...",
            "Check > Check Body...",
            "View > Frame Selection, Frame All, Shading",
        ])
        expect(greyedRows()).toBe(0)
        closeMenu()
    })

    test("Object Mode on an imported, triangulated model: Join > Tris to Quads joins it and says how many", () => {
        const meshId = mountBoard()
        // The cube through a .glb, as another tool hands a model over: 12 triangles.
        const glb = foreignGlb(magerie.mesh!.toGlb(meshId, "Cube")!.bytes)
        expect(magerie.mesh!.apply(meshId, { op: "import", data: magerie.crypto.base64Encode(glb) }) !== null).toBe(true)
        expect(magerie.mesh!.info(meshId)!.triangles).toBe(12)
        expect(els(meshId).faces.length).toBe(12)
        openEditor()
        expect(menuShape()).toContain("Join > Tris to Quads, Tris to Quads Options...")
        closeMenu()
        openMenu(centre())
        pickRow("Join", "Tris to Quads")
        settle()
        expect(els(meshId).faces.map(f => f.verts.length)).toEqual([4, 4, 4, 4, 4, 4])
        expect(getText("mesh-editor-notice-text")).toBe("Tris to Quads (6 quads, 0 triangles left)")
        expectElement("mesh-editor-notice").toBeVisible()
        expectElement("mesh-editor-notice").toBeInsideOf("mesh-editor")
        expectElement("mesh-editor-notice-text").toMeetWCAG("AA", "mesh-editor-notice")
        // Nothing left to join: the row goes.
        expect(menuShape().some(l => l.includes("Tris to Quads"))).toBe(false)
        closeMenu()
    })

    test("Vertex Mode: with nothing selected only what needs no selection; with two vertices on one edge, their ops (Connect left out: they are joined already)", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("vertex")
        expect(menuShape()).toEqual([
            "Mode > Object, Vertex, Edge, Face",
            "Mirror",
            "Cut > Loop Cut, Knife",
            "UV > Unwrap, Pack",
            "Symmetry > Symmetrize +X to -X, Symmetrize -X to +X, Select Unpaired, Snap to Symmetry, Symmetry Tolerance...",
            "Check > Check Body...",
            "Select > All, Invert",
            "View > Frame All, Shading",
        ])
        closeMenu()
        magerie.mesh!.apply(meshId, { op: "select", verts: [els(meshId).verts[0].id, els(meshId).verts[1].id] })
        settle()
        expect(menuShape()).toEqual([
            "Mode > Object, Vertex, Edge, Face",
            "Merge at Centre",
            "Mirror",
            "Cut > Loop Cut, Knife",
            "Join > Merge by Distance",
            "Delete > Delete, Dissolve",
            "UV > Unwrap, Pack",
            "Transform",
            "Symmetry > Symmetrize +X to -X, Symmetrize -X to +X, Select Unpaired, Snap to Symmetry, Symmetry Tolerance...",
            "Check > Check Body...",
            "Select > All, None, Invert, Linked, Grow, Shrink",
            "View > Frame Selection, Frame All, Shading",
        ])
        expect(greyedRows()).toBe(0)
        closeMenu()
    })

    test("Edge Mode with an edge: Bevel, Loop Cut, Edge Slide, Split at Selected Loops at the top; seams under UV; Loop and Ring under Select", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("edge")
        magerie.mesh!.apply(meshId, { op: "select", edges: [els(meshId).edges[0].id] })
        settle()
        expect(menuShape()).toEqual([
            "Mode > Object, Vertex, Edge, Face",
            "Bevel",
            "Loop Cut",
            "Edge Slide",
            "Split at Selected Loops",
            "Mirror",
            "Cut > Knife",
            "Delete > Delete, Dissolve",
            "Shading > Mark Hard",
            "UV > Mark Seam, Unwrap, Pack",
            "Transform",
            "Symmetry > Symmetrize +X to -X, Symmetrize -X to +X, Select Unpaired, Snap to Symmetry, Symmetry Tolerance...",
            "Check > Check Body...",
            "Select > All, None, Invert, Loop, Ring, Linked, Grow, Shrink",
            "View > Frame Selection, Frame All, Shading",
        ])
        expect(greyedRows()).toBe(0)
        closeMenu()
    })

    test("Face Mode with a face: Extrude, Inset, Duplicate at the top; a row picked in a group runs", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        magerie.mesh!.apply(meshId, { op: "select", faces: [els(meshId).faces[0].id] })
        settle()
        expect(menuShape()).toEqual([
            "Mode > Object, Vertex, Edge, Face",
            "Extrude",
            "Inset",
            "Duplicate",
            "Mirror",
            "Cut > Subdivide, Loop Cut, Knife, Triangulate",
            "Delete > Delete, Dissolve",
            "Shading > Shade Smooth, Flip",
            "UV > Unwrap, Pack",
            "Transform",
            "Symmetry > Symmetrize Selection +X to -X, Symmetrize Selection -X to +X, Select Unpaired, Snap to Symmetry, Symmetry Tolerance...",
            "Check > Check Body...",
            "Select > All, None, Invert, Linked, Grow, Shrink",
            "View > Frame Selection, Frame All, Shading",
        ])
        expect(greyedRows()).toBe(0)
        closeMenu()
        // Delete > Delete takes the face away, one step; Mode > Object switches.
        openMenu(centre())
        pickRow("Delete", "Delete")
        expect(els(meshId).faces.length).toBe(5)
        openMenu(centre())
        pickRow("Mode", "Object")
        expect(state().mode).toBe("object")
    })

    test("the board's Mesh node menu and the UV Editor's menu grey nothing either", () => {
        mountBoard()
        rightClick("node-m1")
        settle()
        const rows: string[] = []
        for (let i = 0; i < 40; i++) if (elementExists(`context-menu-item-${i}-label`)) rows.push(getText(`context-menu-item-${i}-label`))
        expect(rows).toContain("Edit Mesh")
        expect(rows).toContain("Export glb...")
        expect(greyedRows()).toBe(0)
        closeMenu()
        openEditor()
        openMenu(centre())
        pickRow("Mode", "Face")
        // The UV Editor, its menu over nothing selected.
        flyoutRow("mesh-editor-uv")
        settle()
        const uv = magerie.findElementByTestId("mesh-editor-uv-view")!.getScreenRect()
        openMenu({ x: uv.x + uv.width / 2, y: uv.y + uv.height / 2 })
        expect(greyedRows()).toBe(0)
    })
}, { platformGated: !MESH_VIEW })
