// The 3D editor, phase 2a (docs/design/3d-mesh.md sections 9 to 11 and 14):
// a double-click on a Mesh node (or Edit Mesh in its menu) opens the editor
// over the board, Escape runs its chain and leaves; Maya's and Unity's
// camera on the mouse; Object Mode and the three component types, stepped
// with Tab and Shift+Tab; click and box select with Maya's modifiers; the Move gizmo makes one
// undo step in the board's own history, with X held snapping to the grid.

import {
    describeIf, test, expect, afterEach, expectElement, rightClick, click,
    pressKey, getRect, getText, elementExists, pointerSequence, moveTo, auditLayout, primaryModifier, flushAll,
    pixelAt, contrastRatio,
} from "./framework"
import { isWindowsPlatform } from "../src/utils"
import { releaseAllMeshes } from "../src/mesh"
import { createGraphNode } from "../src/node-graph"
import {
    MESH_VIEW, host, mountBoard, view, state, openEditor, settle, finishMotion, closeMenu, menuIndex, pickMode, centre, dragIn, clickIn, centreX, findHandle,
    openMenu, counts, submenuRows, pickRow, flyoutRow,
} from "./mesh-editor-harness"


describeIf(MESH_VIEW, "3D editor - entering and leaving", () => {
    afterEach(() => { releaseAllMeshes(); host.left = null })

    test("a double-click on a Mesh node opens the editor over the board, drawn", () => {
        mountBoard()
        expect(elementExists("mesh-editor")).toBe(false)
        openEditor()
        expectElement("mesh-editor").toBeVisible()
        expectElement("mesh-editor-viewport").toBeVisible()
        expectElement("mesh-editor-viewport").toBeInsideOf("editor-host")
        expect(state()).toMatchObject({ mode: "object", objectSelected: true, rendered: true })
        auditLayout("editor-host")
    })

    test("Escape clears the selection first, then leaves; the node keeps the camera", () => {
        mountBoard()
        openEditor()
        pressKey("Escape", "Escape")
        expect(elementExists("mesh-editor")).toBe(true)
        expect(state().objectSelected).toBe(false)
        pressKey("Escape", "Escape")
        expect(elementExists("mesh-editor")).toBe(false)
        expect(host.left?.nodeId).toBe("m1")
        expect(host.left?.camera?.distance ?? 0).toBeGreaterThan(0)
    })

    test("leaving with the camera it opened with writes nothing (the board stays saved); a camera moved is kept", () => {
        const kept = createGraphNode({ type: "mesh", x: 420, y: 80, id: "kept", label: "Kept" })
        kept.params = { ...kept.params, camera: { yaw: 30, pitch: 20, distance: 6, fovY: 35, target: [0, 0.5, 0] } }
        mountBoard("m1", [kept])
        openEditor("kept")
        // It opened on the node's camera.
        expect(`${view().getCamera()!.yaw} ${view().getCamera()!.distance}`).toBe("30 6")
        click("mesh-editor-done")
        settle()
        expect(`${host.left?.nodeId} ${host.left?.camera === null}`).toBe("kept true")
        finishMotion()
        openEditor("kept")
        view().setCamera({ yaw: 60 })
        settle()
        click("mesh-editor-done")
        settle()
        expect(`${host.left?.nodeId} ${host.left?.camera?.yaw}`).toBe("kept 60")
    })

    test("Edit Mesh in the node's right-click menu opens it", () => {
        mountBoard()
        rightClick("node-m1")
        click(`context-menu-item-${menuIndex("Edit Mesh")}`)
        settle()
        expectElement("mesh-editor").toBeVisible()
    })

    test("the board's keys are not reached inside: E is Rotate here, not the eraser", () => {
        mountBoard()
        openEditor()
        pressKey("e", "KeyE")
        expect(host.editor!.tool).toBe("rotate")
        expect(state().tool).toBe("rotate")
        pressKey("r", "KeyR")
        expect(state().tool).toBe("scale")
        pressKey("q", "KeyQ")
        expect(state().tool).toBe("select")
        pressKey("w", "KeyW")
        expect(state().tool).toBe("move")
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "3D editor - the camera", () => {
    afterEach(() => releaseAllMeshes())

    test("Alt + left orbits, middle pans, Alt + right dollies; nothing is selected by them", () => {
        mountBoard()
        openEditor()
        pressKey("Escape", "Escape")  // clear the object selection: a camera drag must not bring it back
        const c = centre()
        const start = state().camera
        dragIn(c, 80, 0, 0, magerie.Modifier.Alt)
        const orbited = state().camera
        expect(Math.abs(orbited.yaw - start.yaw)).toBeGreaterThan(10)
        expect(orbited.distance).toBeCloseTo(start.distance, 5)
        dragIn(c, 60, 40, 1)
        const panned = state().camera
        const moved = Math.hypot(panned.target[0] - orbited.target[0], panned.target[1] - orbited.target[1], panned.target[2] - orbited.target[2])
        expect(moved).toBeGreaterThan(0.01)
        expect(panned.yaw).toBeCloseTo(orbited.yaw, 5)
        dragIn(c, 80, 0, 2, magerie.Modifier.Alt)
        expect(state().camera.distance).toBeLessThan(panned.distance)
        expect(state().objectSelected).toBe(false)
        expect(state().drag).toBe("none")
    })

    test("F and A frame; a right click that does not move opens the menu with the mode switch", () => {
        mountBoard()
        openEditor()
        const c = centre()
        dragIn(c, 300, 0, 1)
        const away = state().camera.target
        pressKey("a", "KeyA")
        const framed = state().camera.target
        expect(Math.hypot(framed[0] - away[0], framed[1] - away[1], framed[2] - away[2])).toBeGreaterThan(0.01)
        pointerSequence([
            { type: "down", x: c.x, y: c.y, button: 2, buttons: 2 },
            { type: "up", x: c.x, y: c.y, button: 2, buttons: 0 },
        ])
        settle()
        expect(getText("context-menu-item-0-label")).toBe("Mode")
        expect(submenuRows("Mode")).toEqual(["Object", "Vertex", "Edge", "Face"])
        pickRow("Mode", "Face")
        expect(state().mode).toBe("face")
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "3D editor - modes and selection", () => {
    afterEach(() => releaseAllMeshes())

    test("the title bar's buttons pick a mode directly; F8 to F11 are no mode keys", () => {
        mountBoard()
        openEditor()
        click("mesh-editor-mode-edge")
        expect(state().mode).toBe("edge")
        click("mesh-editor-mode-face")
        expect(state().mode).toBe("face")
        for (const key of ["F8", "F9", "F10", "F11"]) pressKey(key, key)
        expect(state().mode).toBe("face")
        click("mesh-editor-mode-object")
        expect(state().mode).toBe("object")
    })

    test("Tab steps Object, Vertex, Edge, Face and round, Shift+Tab back; the board's Tab is back on leaving", () => {
        mountBoard()
        openEditor()
        expect(state().mode).toBe("object")
        const seen: string[] = []
        for (let i = 0; i < 5; i++) {
            pressKey("Tab", "Tab")
            seen.push(state().mode)
        }
        expect(seen).toEqual(["vertex", "edge", "face", "object", "vertex"])
        const back: string[] = []
        for (let i = 0; i < 5; i++) {
            pressKey("Tab", "Tab", magerie.Modifier.Shift)
            back.push(state().mode)
        }
        expect(back).toEqual(["object", "face", "edge", "vertex", "object"])
        // From a mode picked on the title bar, Tab goes on from there.
        click("mesh-editor-mode-edge")
        pressKey("Tab", "Tab")
        expect(state().mode).toBe("face")
        // The editor took each Tab: the board's node search never opened.
        expect(elementExists("omni-menu")).toBe(false)
        pressKey("Escape", "Escape")
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("mesh-editor")).toBe(false)
        pressKey("Tab", "Tab")
        flushAll()
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("a click picks the face under the cursor; Shift toggles, Cmd removes, Cmd + Shift adds", () => {
        mountBoard()
        openEditor()
        pickMode("face")
        const c = centre()
        const left = { x: c.x - 40, y: c.y + 40 }
        const right = { x: c.x + 40, y: c.y + 40 }
        clickIn(left)
        const a = state().selected
        expect(a.length).toBe(1)
        clickIn(right, magerie.Modifier.Shift)
        const both = state().selected
        expect(both.length).toBe(2)
        clickIn(right, magerie.Modifier.Shift)
        expect(state().selected).toEqual(a)
        clickIn(right, primaryModifier() | magerie.Modifier.Shift)
        expect(state().selected).toEqual(both)
        clickIn(right, primaryModifier() | magerie.Modifier.Shift)
        expect(state().selected).toEqual(both)
        clickIn(left, primaryModifier())
        expect(state().selected.length).toBe(1)
        expect(state().selected).not.toEqual(a)
        // A plain click on empty space clears.
        const r = getRect("mesh-editor-viewport")
        clickIn({ x: r.x + 10, y: r.y + r.height - 10 })
        expect(state().selected).toEqual([])
    })

    test("a drag on empty space box-selects the visible vertices; Escape clears", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("vertex")
        const r = getRect("mesh-editor-viewport")
        dragIn({ x: r.x + 6, y: r.y + 60 }, r.width - 12, r.height - 66)
        // A cube from above and to the side: seven corners face the eye.
        expect(state().selected.length).toBe(7)
        expect(magerie.mesh!.info(meshId)!.selected.verts.length).toBe(7)
        pressKey("Escape", "Escape")
        expect(state().selected).toEqual([])
        expect(elementExists("mesh-editor")).toBe(true)
    })

    test("an unselected vertex dot reads on the dark backdrop and on the grey face alike", () => {
        mountBoard()
        openEditor()
        pickMode("vertex")
        // The cube's top corner, alone in a box under the title bar: the
        // pivot of that selection is the vertex's place on screen.
        const r = getRect("mesh-editor-viewport")
        dragIn({ x: r.x + r.width / 2 - 60, y: r.y + 60 }, 120, 110)
        expect(state().selected.length).toBe(1)
        const at = { x: r.x + state().pivot!.x, y: r.y + state().pivot!.y }
        pressKey("Escape", "Escape")
        expect(state().selected).toEqual([])
        moveTo(r.x + 20, r.y + r.height - 20)
        settle()
        // The dot is a light fill (2.5 pt radius) in a dark ring (out to
        // 4 pt). Above the corner is the backdrop, which the fill must stand
        // out from; below it the cube's top face, which the ring must.
        const fill = pixelAt(at.x, at.y)
        const ringOverFace = pixelAt(at.x, at.y + 3.25)
        const backdrop = pixelAt(at.x, at.y - 10)
        const face = pixelAt(at.x, at.y + 12)
        expect(contrastRatio(fill, backdrop)).toBeGreaterThan(3)
        expect(contrastRatio(ringOverFace, face)).toBeGreaterThan(3)
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "3D editor - the Move gizmo", () => {
    afterEach(() => releaseAllMeshes())

    test("dragging the X arrow moves the mesh along X as one undo step in the board's history", () => {
        const meshId = mountBoard()
        openEditor()
        expect(state().tool).toBe("move")
        const x0 = centreX(meshId)
        const b0 = magerie.mesh!.info(meshId)!.bounds!
        const at = findHandle("x", 70)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const dir = { x: at.x - (r.x + pivot.x), y: at.y - (r.y + pivot.y) }
        const len = Math.hypot(dir.x, dir.y)
        dragIn(at, dir.x / len * 50, dir.y / len * 50)
        const x1 = centreX(meshId)
        expect(Math.abs(x1 - x0)).toBeGreaterThan(0.05)
        const b1 = magerie.mesh!.info(meshId)!.bounds!
        expect(b1.min[1]).toBeCloseTo(b0.min[1], 4)
        expect(b1.min[2]).toBeCloseTo(b0.min[2], 4)
        const steps = host.log!.getActionsByScope("node:m1")
        expect(steps.map(s => s.kind)).toEqual(["mesh-edit"])
        expect(steps[0].label.startsWith("Move")).toBe(true)
        // The app's Undo, from inside the editor, walks the same history.
        pressKey("z", "KeyZ", primaryModifier())
        expect(centreX(meshId)).toBeCloseTo(x0, 5)
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift)
        expect(centreX(meshId)).toBeCloseTo(x1, 5)
    })

    test("with X held, the move lands the pivot on the grid", () => {
        const meshId = mountBoard()
        openEditor()
        const step = state().gridStep
        const at = findHandle("x", 70)
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const dir = { x: at.x - (r.x + pivot.x), y: at.y - (r.y + pivot.y) }
        const len = Math.hypot(dir.x, dir.y)
        magerie.injectKeyboardEvent("down", "x", "KeyX")
        dragIn(at, dir.x / len * 90, dir.y / len * 90)
        magerie.injectKeyboardEvent("up", "x", "KeyX")
        flushAll()
        const x = centreX(meshId)
        expect(Math.abs(x)).toBeGreaterThan(step / 2)
        expect(Math.abs(x / step - Math.round(x / step))).toBeLessThan(1e-4)
    })

    test("Escape during a gizmo drag cancels it: nothing moves, no undo step", () => {
        const meshId = mountBoard()
        openEditor()
        const x0 = centreX(meshId)
        const at = findHandle("x", 70)
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + 30, y: at.y + 10, button: 0, buttons: 1 },
        ])
        expect(state().drag).toBe("gizmo")
        pressKey("Escape", "Escape")
        pointerSequence([{ type: "up", x: at.x + 30, y: at.y + 10, button: 0, buttons: 0 }])
        expect(centreX(meshId)).toBeCloseTo(x0, 6)
        expect(host.log!.getActionsByScope("node:m1").length).toBe(0)
        expect(elementExists("mesh-editor")).toBe(true)
        expect(state().objectSelected).toBe(true)
    })
}, { platformGated: !MESH_VIEW })

// Move in one motion (select and drag a vertex, edge or face at once), Maya's
// tweak: with Move (W) in Component Mode, a press on a part and a drag moves
// it in the view plane.
describeIf(MESH_VIEW, "3D editor - Move in one motion", () => {
    afterEach(() => releaseAllMeshes())

    function positions(meshId: string): Map<number, [number, number, number]> {
        return new Map(magerie.mesh!.elements(meshId)!.verts.map(v => [v.id, v.co]))
    }

    function faceVerts(meshId: string, faceId: number): number[] {
        return magerie.mesh!.elements(meshId)!.faces.find(f => f.id === faceId)!.verts
    }

    /** How far each vertex moved, by id. */
    function moved(before: Map<number, [number, number, number]>, after: Map<number, [number, number, number]>): Map<number, number> {
        const out = new Map<number, number>()
        for (const [id, a] of before) {
            const b = after.get(id)!
            out.set(id, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]))
        }
        return out
    }

    /** A point on a face of the mode's kind, off every gizmo handle. */
    function partAt(points: Array<{ x: number; y: number }>): { x: number; y: number } {
        for (const p of points) {
            moveTo(p.x, p.y)
            if (state().hover !== 0 && state().handle === "none") return p
        }
        throw new Error("no part off the gizmo")
    }

    function meshSteps(): string[] {
        return host.log!.getActionsByScope("node:m1").map(s => s.label)
    }

    test("a press on an unselected face and a drag moves it at once: it is the selection, one Move step", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        expect(state()).toMatchObject({ tool: "move", selected: [] })
        const c = centre()
        const at = { x: c.x - 40, y: c.y + 40 }
        moveTo(at.x, at.y)
        const face = state().hover
        expect(face).not.toBe(0)
        const hash0 = magerie.mesh!.info(meshId)!.hash
        const before = positions(meshId)
        dragIn(at, 40, -20)
        expect(state().selected).toEqual([face])
        const d = moved(before, positions(meshId))
        const mine = faceVerts(meshId, face)
        for (const [id, dist] of d) {
            if (mine.includes(id)) expect(dist).toBeGreaterThan(0.05)
            else expect(dist).toBeLessThan(1e-6)
        }
        // One translation: every corner of the face moved the same way.
        const ds = mine.map(id => d.get(id)!)
        expect(Math.max(...ds) - Math.min(...ds)).toBeLessThan(1e-4)
        expect(meshSteps().length).toBe(1)
        expect(meshSteps()[0].startsWith("Move")).toBe(true)
        pressKey("z", "KeyZ", primaryModifier())
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash0)
    })

    test("a press on a part of the selection drags the whole selection; the selection stays", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        const c = centre()
        clickIn({ x: c.x - 40, y: c.y + 40 })
        clickIn({ x: c.x + 40, y: c.y + 40 }, magerie.Modifier.Shift)
        const sel = state().selected
        expect(sel.length).toBe(2)
        // On the left face, off the gizmo's handles.
        const tries: Array<{ x: number; y: number }> = []
        for (let dy = 20; dy <= 120; dy += 10) for (const dx of [-60, -80, -100, -40]) tries.push({ x: c.x + dx, y: c.y + dy })
        const at = partAt(tries)
        expect(sel).toContain(state().hover)
        const before = positions(meshId)
        dragIn(at, 30, 30)
        expect(state().selected).toEqual(sel)
        const d = moved(before, positions(meshId))
        const mine = new Set([...faceVerts(meshId, sel[0]), ...faceVerts(meshId, sel[1])])
        for (const [id, dist] of d) {
            if (mine.has(id)) expect(dist).toBeGreaterThan(0.05)
            else expect(dist).toBeLessThan(1e-6)
        }
        expect(meshSteps().length).toBe(1)
    })

    test("in Vertex selection a pressed vertex follows the pointer; with X held it lands on the grid", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("vertex")
        const r = getRect("mesh-editor-viewport")
        // The vertex nearest the bottom of the view: hover down a column.
        let at: { x: number; y: number } | null = null
        for (let y = r.y + r.height - 40; y > r.y + 40 && !at; y -= 3) {
            for (let x = r.x + 40; x < r.x + r.width - 40; x += 6) {
                moveTo(x, y)
                if (state().hover !== 0 && state().handle === "none") { at = { x, y }; break }
            }
        }
        expect(at).not.toBe(null)
        const vertex = state().hover
        const step = state().gridStep
        magerie.injectKeyboardEvent("down", "x", "KeyX")
        dragIn(at!, 70, -50)
        magerie.injectKeyboardEvent("up", "x", "KeyX")
        flushAll()
        expect(state().selected).toEqual([vertex])
        const co = positions(meshId).get(vertex)!
        for (const k of co) expect(Math.abs(k / step - Math.round(k / step))).toBeLessThan(1e-4)
        // It moved from where it began (a cube corner is at +-0.5).
        expect(co.some(k => Math.abs(Math.abs(k) - 0.5) > 1e-3)).toBe(true)
    })

    test("with Select (Q) a press-drag on a face box-selects as before: nothing moves", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        pressKey("q", "KeyQ")
        expect(state().tool).toBe("select")
        const hash0 = magerie.mesh!.info(meshId)!.hash
        const c = centre()
        const at = { x: c.x - 40, y: c.y + 40 }
        moveTo(at.x, at.y)
        expect(state().hover).not.toBe(0)
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + 40, y: at.y + 15, button: 0, buttons: 1 },
            { type: "move", x: at.x + 80, y: at.y + 30, button: 0, buttons: 1 },
        ])
        expect(state().drag).toBe("box")
        pointerSequence([{ type: "up", x: at.x + 80, y: at.y + 30, button: 0, buttons: 0 }])
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash0)
        expect(meshSteps()).toEqual([])
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "3D editor - the title bar", () => {
    afterEach(() => releaseAllMeshes())

    test("the pills hold the editor's content: Undo and Redo, the breadcrumb, the modes and Done, the tools", () => {
        mountBoard()
        expectElement("titlebar-snap-grid-button").toBeVisible()
        openEditor()
        for (const id of ["mesh-editor-undo", "mesh-editor-redo"]) expectElement(id).toBeInsideOf("titlebar-meta-pill")
        for (const id of ["mesh-editor-breadcrumb-board", "mesh-editor-node-name", "mesh-editor-mode-object", "mesh-editor-mode-face", "mesh-editor-done"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("titlebar-editor-center")
        }
        // Seven slots, tools only, in this order.
        const slots = ["mesh-editor-tool-select", "mesh-editor-tool-transform", "mesh-editor-tool-paint", "mesh-editor-tool-laser",
                       "mesh-editor-snap", "mesh-editor-symmetry", "mesh-editor-panels"]
        for (const id of slots) expectElement(id).toBeInsideOf("titlebar-tools-pill")
        const xs = slots.map(id => getRect(id).x)
        expect(xs).toEqual([...xs].sort((a, b) => a - b))
        for (const id of ["mesh-editor-xray", "mesh-editor-planes", "mesh-editor-orientation", "mesh-editor-tool-move"]) expect(elementExists(id)).toBe(false)
        // The modes are glyph cells, 32 wide.
        for (const mode of ["object", "vertex", "edge", "face"]) expect(getRect(`mesh-editor-mode-${mode}`).width).toBe(32)
        expect(getText("mesh-editor-node-name")).toBe("Tower")
        // The pill is frosted over the gradient backdrop, so contrast is read
        // in pixels: the brightest ink across the name against the pill's
        // ground beside it.
        magerie.forceRender()
        const name = getRect("mesh-editor-node-name")
        const ground = pixelAt(name.x + 1, name.y + 2)
        let ink = ground
        for (let x = name.x + 4; x < name.x + name.width - 4; x++) {
            const p = pixelAt(x, name.y + name.height / 2)
            if (p.r + p.g + p.b > ink.r + ink.g + ink.b) ink = p
        }
        expect(contrastRatio(ink, ground)).toBeGreaterThan(4.5)
        // The board's grid, play and tools give way.
        expect(elementExists("titlebar-snap-grid-button")).toBe(false)
        expect(elementExists("titlebar-playback-button")).toBe(false)
        expect(elementExists("titlebar-tool-pointer")).toBe(false)
        // The playback wrapper stays mounted at zero width (TitleBar), as the
        // title bar tests allow.
        expect(auditLayout("titlebar").filter(i => i.severity === "error" && i.testId !== "titlebar-playback-expand")).toEqual([])
    })

    test("Transform: a click takes its face's tool, a click on it in use opens the flyout; the face follows the last tool, by key too", () => {
        mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        expect(state().tool).toBe("select")
        click("mesh-editor-tool-transform")
        settle()
        expect(state().tool).toBe("move")
        expect(elementExists("mesh-editor-transform-flyout")).toBe(false)
        click("mesh-editor-tool-transform")
        settle()
        expectElement("mesh-editor-transform-flyout").toBeVisible()
        expect(auditLayout("mesh-editor-transform-flyout").filter(i => i.severity === "error")).toHaveLength(0)
        expectElement("mesh-editor-tool-rotate").toMeetWCAG("AA", "mesh-editor-transform-flyout")
        // Under the slot, not off the window's edge.
        const fly = getRect("mesh-editor-transform-flyout"), face = getRect("mesh-editor-tool-transform")
        expect(fly.x).toBeLessThanOrEqual(face.x + face.width / 2)
        expect(fly.x + fly.width).toBeGreaterThanOrEqual(face.x + face.width / 2)
        expect(fly.x + fly.width).toBeLessThanOrEqual(1280)
        click("mesh-editor-tool-rotate")
        settle()
        expect(state().tool).toBe("rotate")
        expect(elementExists("mesh-editor-transform-flyout")).toBe(false)
        // R from the keyboard, then Select: a click on the face takes Scale.
        pressKey("r", "KeyR")
        pressKey("q", "KeyQ")
        settle()
        click("mesh-editor-tool-transform")
        settle()
        expect(state().tool).toBe("scale")
        // A click away closes an open flyout.
        click("mesh-editor-tool-transform")
        settle()
        expect(elementExists("mesh-editor-transform-flyout")).toBe(true)
        click("titlebar-tool-flyout-backdrop")
        settle()
        expect(elementExists("mesh-editor-transform-flyout")).toBe(false)
    })

    test("a narrow window: the board's name drops from the breadcrumb first, the node's name and the tools stay clear of each other; wide again, it is back", () => {
        magerie.setWindowSize!(800, 700)
        try {
            mountBoard()
            openEditor()
            settle()
            flushAll()
            settle()
            expect(elementExists("mesh-editor-breadcrumb-board")).toBe(false)
            expectElement("mesh-editor-node-name").toBeVisible()
            expectElement("mesh-editor-done").toBeVisible()
            // The side pills by place, not name: Windows swaps them (the tools
            // on the left, the menu on the right, TitleBar's row-reverse).
            const center = getRect("titlebar-editor-center")
            const [left, right] = [getRect("titlebar-tools-pill"), getRect("titlebar-meta-pill")].sort((a, b) => a.x - b.x)
            const span = (r: { x: number; width: number }) => `${Math.round(r.x)}..${Math.round(r.x + r.width)}`
            const clear = center.x >= left.x + left.width && center.x + center.width <= right.x
            expect(clear ? "clear" : `left ${span(left)}, centre ${span(center)}, right ${span(right)}`).toBe("clear")
            // Drawn where it is laid out: the name's first letter is inked
            // (a transform once moved the pill off its frosted backdrop and
            // cut the "T" away), and the gap before the tools is the board.
            magerie.forceRender()
            const name = getRect("mesh-editor-node-name")
            let brightest = 0
            for (let x = name.x; x < name.x + 8; x++) {
                const p = pixelAt(x, name.y + name.height / 2)
                brightest = Math.max(brightest, p.r + p.g + p.b)
            }
            expect(brightest).toBeGreaterThan(450)
            const gap = pixelAt(center.x + center.width + 3, center.y + center.height / 2)
            const board = pixelAt(center.x + center.width + 3, center.y + center.height + 12)
            expect(Math.abs(gap.r - board.r) + Math.abs(gap.g - board.g) + Math.abs(gap.b - board.b)).toBeLessThan(30)
        } finally {
            magerie.setWindowSize!(1280, 800)
        }
        settle()
        flushAll()
        settle()
        expectElement("mesh-editor-breadcrumb-board").toBeVisible()
    })

    // At 800 on Windows the compact pill still ran 11 px into the menu pill
    // ("left 16..283, centre 291..571, right 560..678"). The squeeze the name
    // can absorb: room under the compact pill's ~280, above the floor of what
    // cannot give (pill padding and border, four modes, two dividers, Done:
    // 241 with DirectWrite). 760 on the Mac (room ~263); 800 on Windows
    // (261), whose menu pill holds the caption buttons. 760 on Windows leaves
    // 221, under the floor: #1265.
    test("narrower still: the node's name truncates, the modes and Done stay whole, every pill clear", () => {
        magerie.setWindowSize!(isWindowsPlatform() ? 800 : 760, 700)
        try {
            mountBoard()
            openEditor()
            settle()
            flushAll()
            settle()
            const center = getRect("titlebar-editor-center")
            const [left, right] = [getRect("titlebar-tools-pill"), getRect("titlebar-meta-pill")].sort((a, b) => a.x - b.x)
            const span = (r: { x: number; width: number }) => `${Math.round(r.x)}..${Math.round(r.x + r.width)}`
            const clear = center.x >= left.x + left.width && center.x + center.width <= right.x
            expect(clear ? "clear" : `left ${span(left)}, centre ${span(center)}, right ${span(right)}`).toBe("clear")
            for (const id of ["mesh-editor-mode-object", "mesh-editor-mode-face", "mesh-editor-done"]) {
                expectElement(id).toBeVisible()
                expectElement(id).toBeInsideOf("titlebar-editor-center")
            }
            expectElement("mesh-editor-node-name").toBeVisible()
        } finally {
            magerie.setWindowSize!(1280, 800)
        }
    })

    // #1265: under the floor (Windows about 780, the Mac about 720) the row
    // wraps: the centre pill takes its own row under the bar, centred on the
    // window, whole again; wide again, it is back in the bar.
    test("narrower than the floor: the centre pill wraps to its own row under the bar, whole and clickable; wide again, back in the bar", () => {
        magerie.setWindowSize!(700, 700)
        try {
            mountBoard()
            openEditor()
            settle()
            flushAll()
            settle()
            const center = getRect("titlebar-editor-center")
            const sides = [getRect("titlebar-tools-pill"), getRect("titlebar-meta-pill")]
            const span = (r: { x: number; y: number; width: number; height: number }) => `${Math.round(r.x)}..${Math.round(r.x + r.width)} x ${Math.round(r.y)}..${Math.round(r.y + r.height)}`
            const under = sides.every(r => center.y >= r.y + r.height + 4)
            expect(under ? "under" : `centre ${span(center)}, sides ${sides.map(span).join(", ")}`).toBe("under")
            expect(center.x).toBeGreaterThanOrEqual(8)
            expect(center.x + center.width).toBeLessThanOrEqual(692)
            expect(Math.abs(center.x + center.width / 2 - 350)).toBeLessThanOrEqual(1)
            for (const id of ["mesh-editor-node-name", "mesh-editor-mode-object", "mesh-editor-mode-face", "mesh-editor-done"]) {
                expectElement(id).toBeVisible()
                expectElement(id).toBeInsideOf("titlebar-editor-center")
            }
            // On its own row there is room for the whole breadcrumb again.
            expectElement("mesh-editor-breadcrumb-board").toBeVisible()
            // Drawn where it is laid out: Done's label is inked.
            magerie.forceRender()
            const done = getRect("mesh-editor-done")
            let brightest = 0
            for (let x = done.x + 8; x < done.x + done.width - 8; x++) {
                const p = pixelAt(x, done.y + done.height / 2)
                brightest = Math.max(brightest, p.r + p.g + p.b)
            }
            expect(brightest).toBeGreaterThan(450)
            // Below the bar, Done still takes the click.
            click("mesh-editor-done")
            settle()
            expect(elementExists("mesh-editor")).toBe(false)
            openEditor()
            settle()
        } finally {
            magerie.setWindowSize!(1280, 800)
        }
        settle()
        flushAll()
        settle()
        const center = getRect("titlebar-editor-center")
        const tools = getRect("titlebar-tools-pill")
        expect(Math.abs((center.y + center.height / 2) - (tools.y + tools.height / 2))).toBeLessThanOrEqual(1)
    })

    test("Panels: one slot opens Hierarchy, the UV Editor and Image Planes; it lights while one is open", () => {
        mountBoard()
        openEditor()
        click("mesh-editor-panels")
        settle()
        for (const id of ["mesh-editor-parts", "mesh-editor-uv", "mesh-editor-planes"]) expectElement(id).toBeInsideOf("mesh-editor-panels-flyout")
        expect(elementExists("mesh-editor-parts-check")).toBe(false)
        click("mesh-editor-parts")
        settle()
        expect(elementExists("mesh-editor-panels-flyout")).toBe(false)
        expectElement("mesh-editor-parts-panel").toBeVisible()
        click("mesh-editor-panels")
        settle()
        expect(elementExists("mesh-editor-parts-check")).toBe(true)
    })

    test("a mode or a tool clicked reaches the viewport; Done leaves and the board's pills come back", () => {
        mountBoard()
        openEditor()
        click("mesh-editor-mode-edge")
        expect(state().mode).toBe("edge")
        flyoutRow("mesh-editor-tool-scale")
        expect(state().tool).toBe("scale")
        click("mesh-editor-done")
        expect(elementExists("mesh-editor")).toBe(false)
        expectElement("titlebar-snap-grid-button").toBeVisible()
        expect(host.left?.nodeId).toBe("m1")
    })

    test("the board's name in the breadcrumb leaves too; Undo in the pill undoes the editor's edit", () => {
        const meshId = mountBoard()
        openEditor()
        const x0 = centreX(meshId)
        const at = findHandle("x", 70)
        dragIn(at, 40, 0)
        expect(Math.abs(centreX(meshId) - x0)).toBeGreaterThan(0.01)
        click("mesh-editor-undo")
        expect(centreX(meshId)).toBeCloseTo(x0, 5)
        click("mesh-editor-breadcrumb-board")
        expect(elementExists("mesh-editor")).toBe(false)
    })
}, { platformGated: !MESH_VIEW })

// Phase 2b (sections 12.2 and 13): the modeling ops on the selection, from
// the right-click menu or their keys. Extrude, inset, bevel and loop cut
// follow the pointer on a preview until a click or Enter applies them as
// one step; Escape or a right click drops them.
describeIf(MESH_VIEW, "3D editor - modeling (phase 2b)", () => {
    afterEach(() => releaseAllMeshes())

    /** The cube's top face, and its edge nearest the camera's side (+z). */
    function top(meshId: string): { face: number; edge: number; verts: number[] } {
        const el = magerie.mesh!.elements(meshId)!
        const y = new Map(el.verts.map(v => [v.id, v.co]))
        const face = el.faces.find(f => f.verts.every(v => y.get(v)![1] > 0.49))!
        const edge = el.edges.find(e => e.verts.every(v => y.get(v)![1] > 0.49 && y.get(v)![2] > 0.49))!
        return { face: face.id, edge: edge.id, verts: edge.verts }
    }

    function select(meshId: string, sel: { verts?: number[]; edges?: number[]; faces?: number[] }): void {
        magerie.mesh!.apply(meshId, { op: "select", mode: "set", ...sel })
        settle()
    }

    function steps(): string[] {
        return host.log!.getActionsByScope("node:m1").map(s => s.label)
    }

    test("Cmd+E extrudes the face live: the pointer sets the distance, drawn, and a click applies one undo step", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        const t = top(meshId)
        select(meshId, { faces: [t.face] })
        const c = centre()
        const r = getRect("mesh-editor-viewport")
        const pivot = state().pivot!
        // Sky above the cube, under the title bar (its pills grow with the
        // editor's tools), and left of the corner: the walls' edge line runs
        // straight up from the pivot, as dark as the sky.
        const probe = { x: r.x + pivot.x - 60, y: r.y + pivot.y - 120 }
        const bar = getRect("titlebar-editor-center")
        expect(probe.y).toBeGreaterThan(bar.y + bar.height + 8)
        const before = pixelAt(probe.x, probe.y)
        moveTo(c.x, c.y)
        pressKey("e", "KeyE", primaryModifier())
        expect(state().live?.name).toBe("extrude")
        moveTo(c.x, c.y - 250)
        settle()
        const op = state().live!.op as { op: "extrude"; distance: number }
        expect(op.distance).toBeGreaterThan(0.3)
        // Shown, not applied: the walls cover the backdrop above the cube.
        expect(counts(meshId)).toBe("8/12/6")
        // A grey wall against the dark sky: a small ratio, but well clear of none.
        expect(contrastRatio(before, pixelAt(probe.x, probe.y))).toBeGreaterThan(1.15)
        clickIn({ x: c.x, y: c.y - 250 })
        expect(state().live).toBe(null)
        expect(counts(meshId)).toBe("12/20/10")
        // The new cube rests on the ground: its top at y 1.
        expect(magerie.mesh!.info(meshId)!.bounds!.max[1]).toBeCloseTo(1 + op.distance, 4)
        expect(state().selected).toEqual([t.face])
        expect(steps()).toEqual(["Extrude 1 face"])
        pressKey("z", "KeyZ", primaryModifier())
        expect(counts(meshId)).toBe("8/12/6")
    })

    test("Escape drops a live inset, and so does a right click: nothing changes, no step", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        const t = top(meshId)
        select(meshId, { faces: [t.face] })
        const hash = magerie.mesh!.info(meshId)!.hash
        const c = centre()
        expect(openMenu(c).includes("Inset")).toBe(true)
        const row = getRect(`context-menu-item-${menuIndex("Inset")}`)
        click(`context-menu-item-${menuIndex("Inset")}`)
        expect(state().live?.name).toBe("inset")
        // It begins where the pointer is, on the row: right of that sizes it.
        moveTo(row.x + row.width / 2 + 40, row.y + row.height / 2)
        expect(state().live!.op === null ? "none" : "sized").toBe("sized")
        pressKey("Escape", "Escape")
        expect(state().live).toBe(null)
        expect(elementExists("mesh-editor")).toBe(true)
        expect(state().selected).toEqual([t.face])
        moveTo(c.x, c.y)
        pressKey("e", "KeyE", primaryModifier())
        moveTo(c.x, c.y - 60)
        pointerSequence([{ type: "down", x: c.x, y: c.y - 60, button: 2, buttons: 2 }, { type: "up", x: c.x, y: c.y - 60, button: 2, buttons: 0 }])
        expect(state().live).toBe(null)
        expect(elementExists("context-menu-item-0")).toBe(false)
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(steps()).toEqual([])
    })

    // Show only what applies, and group the rest.
    test("the menu offers the mode's ops that apply, with their keys; what does not apply is not listed", () => {
        const meshId = mountBoard()
        openEditor()
        const c = centre()
        const t = top(meshId)
        const ops = ["Extrude", "Inset", "Bevel", "Loop Cut", "Merge at Centre", "Bridge"]
        expect(openMenu(c).filter(l => ops.includes(l))).toEqual([])
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("context-menu-item-0")).toBe(false)
        pickMode("face")
        expect(state().mode).toBe("face")
        select(meshId, { faces: [t.face] })
        const rows = openMenu(c)
        expect(rows.filter(l => ops.includes(l))).toEqual(["Extrude", "Inset"])
        expect(getText(`context-menu-item-${menuIndex("Extrude")}-shortcut`)).toBe(magerie.platform === "macos" ? "⌘E" : "Ctrl+E")
        // Bridge needs two faces: with one it is in no row, top or Join.
        expect(view().availableOps()!.bridge).toBe(false)
        expect(rows).not.toContain("Join")
        closeMenu()
        pickMode("edge")
        select(meshId, { edges: [t.edge] })
        expect(openMenu(c).filter(l => ops.includes(l))).toEqual(["Bevel", "Loop Cut"])
        expect(getText(`context-menu-item-${menuIndex("Bevel")}-shortcut`)).toBe(magerie.platform === "macos" ? "⌘B" : "Ctrl+B")
        closeMenu()
        // Delete > Delete, from the menu, applies at once.
        pickMode("face")
        select(meshId, { faces: [t.face] })
        openMenu(c)
        pickRow("Delete", "Delete")
        expect(counts(meshId)).toBe("8/12/5")
        expect(steps()).toEqual(["Delete 1 face"])
    })

    // First user, 15 Nov 2026: an inset from the menu jumped at once, sized
    // from wherever the pointer last crossed the viewport (the viewport sees
    // no move while the menu is up), and a few pixels more turned the face
    // inside out.
    test("an inset from the menu begins at the pointer, and stops before the face turns inside out", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        const t = top(meshId)
        select(meshId, { faces: [t.face] })
        const c = centre()
        // The pointer last crossed the viewport far to the left.
        moveTo(c.x - 200, c.y)
        openMenu(c)
        const row = getRect(`context-menu-item-${menuIndex("Inset")}`)
        click(`context-menu-item-${menuIndex("Inset")}`)
        expect(state().live?.name).toBe("inset")
        expect(state().live!.op === null ? "none yet" : "sized at once").toBe("none yet")
        const at = { x: row.x + row.width / 2, y: row.y + row.height / 2 }
        moveTo(at.x + 10, at.y)
        const small = (state().live!.op as { thickness: number }).thickness
        expect(small).toBeGreaterThan(0)
        expect(small).toBeLessThan(0.1)
        // Far past half the face's 1 m width: held just short of 0.5 m.
        moveTo(at.x + 300, at.y)
        const most = (state().live!.op as { thickness: number }).thickness
        expect(most).toBeGreaterThan(0.4)
        expect(most).toBeLessThan(0.5)
        pressKey("Enter", "Enter")
        expect(state().live).toBe(null)
        expect(counts(meshId)).toBe("12/20/10")
        // The inner face still faces up: its corners wind as the top's did.
        const el = magerie.mesh!.elements(meshId)!
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        const p = el.faces.find(f => f.id === t.face)!.verts.map(v => co.get(v)!)
        let ny = 0
        for (let i = 0; i < p.length; i++) {
            const a = p[i], b = p[(i + 1) % p.length]
            ny += a[2] * b[0] - a[0] * b[2]
        }
        expect(ny).toBeGreaterThan(0)
        expect(steps()).toEqual(["Inset 1 face"])
    })

    test("Cmd+B bevels the edge live, wider to the right; Enter applies", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("edge")
        const t = top(meshId)
        select(meshId, { edges: [t.edge] })
        const c = centre()
        moveTo(c.x, c.y)
        pressKey("b", "KeyB", primaryModifier())
        expect(state().live?.name).toBe("bevel")
        moveTo(c.x + 15, c.y)
        const narrow = (state().live!.op as { width: number }).width
        moveTo(c.x + 30, c.y)
        const wide = (state().live!.op as { width: number }).width
        expect(wide).toBeGreaterThan(narrow)
        pressKey("Enter", "Enter")
        expect(state().live).toBe(null)
        expect(counts(meshId)).toBe("10/15/7")
        expect(steps()).toEqual(["Bevel 1 edge"])
    })

    test("Loop Cut follows the edge under the pointer and a click cuts the ring there", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("edge")
        const c = centre()
        openMenu(c)
        click(`context-menu-item-${menuIndex("Loop Cut")}`)
        expect(state().live?.name).toBe("loopCut")
        // The cube's corner nearest the camera stands in the middle.
        let at: { x: number; y: number } | null = null
        for (let dx = -30; dx <= 30 && !at; dx += 2) {
            moveTo(c.x + dx, c.y + 30)
            if (state().live!.op !== null) at = { x: c.x + dx, y: c.y + 30 }
        }
        expect(at === null ? "no edge under the pointer" : "an edge").toBe("an edge")
        const op = state().live!.op as { op: "loopCut"; edge: number; factor: number }
        expect(op.factor).toBeGreaterThan(0)
        expect(op.factor).toBeLessThan(1)
        clickIn(at!)
        expect(counts(meshId)).toBe("12/20/10")
        expect(steps()).toEqual(["Loop cut"])
        expect(state().selected.length).toBe(4)
    })

    test("in Vertex selection: Merge at Centre, Cmd+Backspace dissolves, Backspace deletes", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("vertex")
        const t = top(meshId)
        select(meshId, { verts: t.verts })
        const c = centre()
        openMenu(c)
        click(`context-menu-item-${menuIndex("Merge at Centre")}`)
        expect(counts(meshId)).toBe("7/11/6")
        expect(state().selected).toEqual([Math.min(...t.verts)])
        pressKey("z", "KeyZ", primaryModifier())
        select(meshId, { verts: [t.verts[0]] })
        pressKey("Backspace", "Backspace", primaryModifier())
        expect(counts(meshId)).toBe("7/9/4")
        pressKey("z", "KeyZ", primaryModifier())
        select(meshId, { verts: [t.verts[0]] })
        pressKey("Backspace", "Backspace")
        expect(counts(meshId)).toBe("7/9/3")
        // Each undone step left the history.
        expect(steps()).toEqual(["Delete 1 vertex"])
    })
}, { platformGated: !MESH_VIEW })

// The ground grid is a backdrop: the mesh covers it wherever the mesh is,
// even where a part of the mesh sits below the ground (a cube is centred on
// the origin, so its lower half does).
describeIf(MESH_VIEW, "3D editor - the ground grid", () => {
    afterEach(() => releaseAllMeshes())

    test("the grid never draws over a face: a flat face below the ground reads as one colour", () => {
        mountBoard()
        openEditor()
        const r = getRect("mesh-editor-viewport")
        // The pointer off the mesh: no hover light.
        moveTo(r.x + 8, r.y + r.height - 8)
        settle()
        // Down the cube's left face, below the ground line (the face is flat,
        // so it shades to one colour; a grid line across it shows as a step).
        const c = centre()
        const x = c.x - 120
        magerie.forceRender()
        const lum: number[] = []
        for (let y = c.y + 10; y <= c.y + 200; y += 2) {
            const p = magerie.readPixel(x, y)!
            lum.push(0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b)
        }
        // Liveness: the column is on the face, not the backdrop.
        const face = pixelAt(x, c.y + 100)
        const sky = pixelAt(r.x + 8, r.y + r.height / 2)
        expect(contrastRatio(face, sky)).toBeGreaterThan(1.5)
        expect(Math.round(Math.max(...lum) - Math.min(...lum))).toBeLessThanOrEqual(2)
    })
}, { platformGated: !MESH_VIEW })
