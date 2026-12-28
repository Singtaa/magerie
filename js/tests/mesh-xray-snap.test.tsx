// Phase 2c, the tool pill's toggles (docs/design/3d-mesh.md 9.3, 14): X-ray
// draws the mesh see-through and lets a box select take the parts behind;
// the magnet makes a snap (Grid, Vertices, Edges) hold with no key. A
// see-through body shows its nearest layer whatever order its parts draw in
// (the Rig editor once drew a far arm over the torso).

import {
    describe, describeIf, test, expect, afterEach, expectElement, click, elementExists, getRect, pointerSequence, pressKey, pixelAt,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { editorCenterShift, editorCenterCompact, editorCenterRoom, editorCenterWrapped } from "../src/panels"
import { MESH_VIEW, mountBoard, state, openEditor, settle, pickMode, dragIn, findHandle, clickIn, openMenu, pickRow, titleMenuRow } from "./mesh-editor-harness"

/** A box select over the whole viewport, from empty space at its top left. */
function selectEverything(): void {
    const r = getRect("mesh-editor-viewport")
    dragIn({ x: r.x + 30, y: r.y + 90 }, r.width - 60, r.height - 120)
    settle()
}

/** Where a vertex sits on screen: selected alone, the gizmo's pivot is it. */
function vertexOnScreen(meshId: string, id: number): { x: number; y: number } {
    magerie.mesh!.apply(meshId, { op: "select", verts: [id] })
    settle()
    const r = getRect("mesh-editor-viewport")
    const p = state().pivot!
    return { x: r.x + p.x, y: r.y + p.y }
}

/** X-ray on or off from the right-click menu, opened over empty space at
 *  the viewport's top left: View > Shading opens the Shading menu there,
 *  and X-ray is its last row. */
function toggleXray(): void {
    const r = getRect("mesh-editor-viewport")
    openMenu({ x: r.x + 40, y: r.y + 110 })
    pickRow("View", "Shading")
    pickRow("X-ray")
}

/** A box `s` across centred on `c`, its faces counter-clockwise from outside. */
function box(c: [number, number, number], s: number, base: number): { verts: Array<[number, number, number]>; faces: number[][] } {
    const verts: Array<[number, number, number]> = []
    for (let i = 0; i < 8; i++) verts.push([c[0] + ((i & 1) - 0.5) * s, c[1] + (((i >> 1) & 1) - 0.5) * s, c[2] + (((i >> 2) & 1) - 0.5) * s])
    const faces = [[4, 5, 7, 6], [0, 2, 3, 1], [1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4]].map(f => f.map(v => v + base))
    return { verts, faces }
}

describeIf(MESH_VIEW, "3D editor - X-ray and Snap", () => {
    afterEach(() => releaseAllMeshes())

    test("X-ray: a part behind another stays behind, though it draws last (the nearest layer shows, not the last drawn)", () => {
        const meshId = mountBoard()
        const engine = magerie.mesh!
        // A red box in front, a blue box straight behind it on a later slot,
        // so its triangles draw after the red's.
        const near = box([0, 0.5, 0.5], 0.5, 0), far = box([0, 0.5, -0.5], 0.5, 8)
        expect(engine.apply(meshId, { op: "clear" })).not.toBe(null)
        expect(engine.apply(meshId, { op: "build", verts: [...near.verts, ...far.verts], faces: [...near.faces, ...far.faces] })).not.toBe(null)
        const els = engine.elements(meshId)!
        const z = new Map(els.verts.map(v => [v.id, v.co[2]]))
        const farFaces = els.faces.filter(f => f.verts.every(v => z.get(v)! < 0)).map(f => f.id)
        const nearVerts = els.verts.filter(v => v.co[2] > 0).map(v => v.id)
        expect(farFaces.length).toBe(6)
        expect(engine.apply(meshId, { op: "slots", set: [{ slot: 0, color: [1, 0, 0, 1] }, { slot: 1, color: [0, 0, 1, 1] }] })).not.toBe(null)
        expect(engine.apply(meshId, { op: "part", part: "new", faces: farFaces })).not.toBe(null)
        const parts = engine.info(meshId)!.parts!
        expect(engine.apply(meshId, { op: "parts", set: [{ part: parts[parts.length - 1].part, slot: 1 }] })).not.toBe(null)
        engine.clearHistory(meshId)
        openEditor()
        // Front, from the view cube's +Z disc: the red box covers the blue.
        const r = getRect("mesh-editor-viewport")
        const disc = state().cube.parts.z
        clickIn({ x: r.x + disc.x, y: r.y + disc.y })
        settle()
        // The red box's middle on screen: its vertices' pivot, then none selected.
        pickMode("vertex")
        engine.apply(meshId, { op: "select", verts: nearVerts })
        settle()
        const p = state().pivot!
        const at = { x: r.x + p.x, y: r.y + p.y }
        engine.apply(meshId, { op: "select", verts: [] })
        settle()
        const solid = pixelAt(at.x, at.y)
        expect(solid.r - solid.b).toBeGreaterThan(60)
        toggleXray()
        settle()
        expect(state().xray).toBe(true)
        // See-through, still the red in front: the blue drew last, behind it.
        const through = pixelAt(at.x, at.y)
        expect(through.r - through.b).toBeGreaterThan(30)
    })

    test("X-ray: the button lights, a box select takes the hidden vertex too, and the hidden vertex shows through", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        pickMode("vertex")
        // Off the toolbar since the redesign: a View row in the right-click menu.
        expect(elementExists("mesh-editor-xray")).toBe(false)
        expectElement("mesh-editor-snap").toBeInsideOf("titlebar-tools-pill")
        // Without X-ray the box takes the seven vertices the camera sees.
        selectEverything()
        const seen = state().selected
        expect(seen.length).toBe(7)
        const hidden = magerie.mesh!.elements(meshId)!.verts.find(v => !seen.includes(v.id))!.id
        // The hidden vertex, selected: its orange point is not drawn.
        const at = vertexOnScreen(meshId, hidden)
        const covered = pixelAt(at.x, at.y)
        expect(covered.r - covered.b).toBeLessThan(40)
        toggleXray()
        settle()
        expect(state().xray).toBe(true)
        // Now it shows through the faces in the selected vertex's orange.
        const through = pixelAt(at.x, at.y)
        expect(through.r - through.b).toBeGreaterThan(120)
        magerie.mesh!.apply(meshId, { op: "select", verts: [] })
        selectEverything()
        expect(state().selected.length).toBe(8)
        toggleXray()
        settle()
        expect(state().xray).toBe(false)
    })

    // Box select in the flat views (Front, Side, Top) selects through, front
    // and back, without X-ray; perspective keeps today's rule.
    test("in a flat view a box takes the back too, X-ray off; a click still takes what it sees; orbited away the old rule is back", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        pickMode("vertex")
        expect(state().xray).toBe(false)
        // Front, from the view cube's +Z disc.
        const r = getRect("mesh-editor-viewport")
        const disc = state().cube.parts.z
        clickIn({ x: r.x + disc.x, y: r.y + disc.y })
        settle()
        expect([state().camera.ortho, state().camera.yaw, state().camera.pitch]).toEqual([true, 0, 0])
        // The cube's right half (x > 0), boxed: its four corners, front and back.
        const right = magerie.mesh!.elements(meshId)!.verts.filter(v => v.co[0] > 0).map(v => v.id).sort((a, b) => a - b)
        const c = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        dragIn({ x: c.x + 2, y: r.y + 90 }, r.width / 2 - 40, r.height - 120)
        settle()
        expect([...state().selected].sort((a, b) => a - b)).toEqual(right)
        // Faces: the whole view boxed takes all six, the back one too.
        pickMode("face")
        selectEverything()
        expect(state().selected.length).toBe(6)
        // A click on the front face takes that one face, not the one behind it.
        clickIn(c)
        settle()
        const el = magerie.mesh!.elements(meshId)!
        const z = new Map(el.verts.map(v => [v.id, v.co[2]]))
        const front = el.faces.find(f => f.verts.every(v => z.get(v)! > 0.4))!
        expect(state().selected).toEqual([front.id])
        // Orbited off the flat view (Alt + drag): perspective again, and
        // the box takes only the corners it sees.
        pickMode("vertex")
        dragIn({ x: r.x + 40, y: r.y + r.height - 40 }, 80, 60, 0, magerie.Modifier.Alt)
        settle()
        expect(state().camera.ortho).toBe(false)
        selectEverything()
        expect(state().selected.length).toBe(7)
    })

    test("the magnet's Grid holds a snap with no key: a Move on the X arrow lands on the grid; Off lets go", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("w", "KeyW")
        expect(state().snap).toBe("none")
        titleMenuRow("mesh-editor-snap", "Grid")
        expect(elementExists("mesh-editor-snap-flyout")).toBe(false)
        expect(state().snap).toBe("grid")
        const step = state().gridStep
        const at = findHandle("x", 70)
        const x0 = magerie.mesh!.info(meshId)!.bounds!.min[0]
        // An odd distance: unsnapped, it would not land on a grid line.
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + 20, y: at.y + 3, button: 0, buttons: 1 },
            { type: "move", x: at.x + 47, y: at.y + 7, button: 0, buttons: 1 },
            { type: "up", x: at.x + 47, y: at.y + 7, button: 0, buttons: 0 },
        ])
        const moved = magerie.mesh!.info(meshId)!.bounds!.min[0] - x0
        expect(Math.abs(moved)).toBeGreaterThan(step / 2)
        expect(Math.abs(moved / step - Math.round(moved / step))).toBeLessThan(1e-4)
        // The menu shows the choice, and Off lets go.
        titleMenuRow("mesh-editor-snap", "Off")
        expect(state().snap).toBe("none")
    })

    test("the tools pill never slides under the breadcrumb: the centre pill moves clear", () => {
        // At the test window's 1280 the centred pill (518 wide here) would end
        // at 899, past the tools pill's 865 since the Parts button came (Windows found it first, its text wider).
        mountBoard()
        openEditor()
        settle()
        const tools = getRect("titlebar-tools-pill")
        const center = getRect("titlebar-editor-center")
        const apart = tools.x >= center.x + center.width + 8 || tools.x + tools.width + 8 <= center.x
        expect(apart ? "apart" : `overlap: tools ${tools.x}..${tools.x + tools.width}, centre ${center.x}..${center.x + center.width}`).toBe("apart")
        expectElement("mesh-editor-panels").toBeVisible()
        expectElement("mesh-editor-breadcrumb-board").toBeVisible()
    })
}, { platformGated: !MESH_VIEW })

describe("3D editor - the title bar's centre pill", () => {
    test("moves just clear of a side pill that reaches it", () => {
        // Room both sides: centred.
        expect(editorCenterShift({ left: 200, right: 1000, width: 1200, center: 400 })).toBe(0)
        // A wide left pill (Windows' tools): moved right, 8 clear.
        expect(editorCenterShift({ left: 450, right: 1100, width: 1200, center: 400 })).toBe(58)
        // A wide right pill: moved left.
        expect(editorCenterShift({ left: 100, right: 700, width: 1200, center: 400 })).toBe(-108)
        // Not measured yet: no move.
        expect(editorCenterShift({ left: 0, right: 0, width: 0, center: 0 })).toBe(0)
    })

    test("compact when the whole pill misses the room between the side pills, by its whole width, so dropping the name never flickers back", () => {
        // 800 between the pills, 16 of clearance: a 700 pill fits, 790 does not.
        expect(editorCenterCompact({ left: 200, right: 1000, width: 1200, center: 700 }, 700)).toBe(false)
        expect(editorCenterCompact({ left: 200, right: 1000, width: 1200, center: 790 }, 790)).toBe(true)
        // Compact, the pill measures narrower, but the whole width decides.
        expect(editorCenterCompact({ left: 200, right: 1000, width: 1200, center: 600 }, 790)).toBe(true)
        // Not measured yet: whole.
        expect(editorCenterCompact({ left: 0, right: 0, width: 0, center: 0 }, 0)).toBe(false)
    })

    test("the room: the gap between the side pills less the clearance both sides, never below 0", () => {
        // Windows at 800: tools to 283, menu from 560.
        expect(editorCenterRoom({ left: 283, right: 560, width: 800, center: 280 })).toBe(261)
        expect(editorCenterRoom({ left: 500, right: 505, width: 800, center: 280 })).toBe(0)
        // Not measured yet: no cap.
        expect(editorCenterRoom({ left: 0, right: 0, width: 0, center: 0 })).toBeUndefined()
    })

    test("wraps to its own row when the room is under the floor plus the pill's padding and border (#1265)", () => {
        // Windows at 760: 221 of room. Windows' modes, dividers and Done (219)
        // plus the name's minimum (24) make a 243 floor; with 14 of padding
        // and border the pill needs 257.
        expect(editorCenterWrapped({ left: 292, right: 529, width: 760, center: 221 }, 243)).toBe(true)
        // 800: 261 of room holds it.
        expect(editorCenterWrapped({ left: 283, right: 560, width: 800, center: 261 }, 243)).toBe(false)
        // No floor (an editor that does not report one), or not measured: never.
        expect(editorCenterWrapped({ left: 292, right: 529, width: 760, center: 221 }, undefined)).toBe(false)
        expect(editorCenterWrapped({ left: 0, right: 0, width: 0, center: 0 }, 243)).toBe(false)
    })
})
