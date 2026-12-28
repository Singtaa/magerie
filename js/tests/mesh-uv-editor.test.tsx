// The 3D editor's UV half (docs/design/3d-character-workflow.md, Set A 5),
// through its real controls: UV > Mark Seam and UV > Unwrap in the
// right-click menu, the title bar's UV button opening the UV Editor beside
// the 3D view, and in it a click picking an island (lit in the 3D view too),
// a drag moving it, a corner scaling it, a drag just outside a corner turning
// it (Shift: 15 degree steps), each one undo step, and its own right-click
// menu.

import {
    describeIf, test, expect, afterEach, click, expectElement, auditLayout, getRect, elementExists, getText, pressKey, primaryModifier, pixelAt, pointerSequence,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import type { MeshElements, MeshViewElement, MeshViewState } from "../src/magerie"
import { MESH_VIEW, host, mountBoard, openEditor, settle, state, pickMode, centre, menuIndex, openMenu, dragIn, clickIn, flyoutRow } from "./mesh-editor-harness"

function uvView(): MeshViewElement {
    return magerie.findElementByTestId("mesh-editor-uv-view") as unknown as MeshViewElement
}

function uvState(): NonNullable<MeshViewState["uv"]> {
    return uvView().viewState()!.uv!
}

/** A UV point on screen, through the UV Editor's centre and reach. */
function onScreen(u: number, v: number): { x: number; y: number } {
    const r = getRect("mesh-editor-uv-view")
    const s = uvState()
    const k = Math.min(r.width, r.height) / (2 * s.reach)
    return { x: r.x + r.width / 2 + (u - s.centre[0]) * k, y: r.y + r.height / 2 - (v - s.centre[1]) * k }
}

function els(meshId: string): MeshElements {
    return magerie.mesh!.elements(meshId)!
}

/** A face's UV centre. */
function faceCentre(meshId: string, face: number): [number, number] {
    const uvs = els(meshId).faces.find(f => f.id === face)!.uvs!
    return [uvs.reduce((a, p) => a + p[0], 0) / uvs.length, uvs.reduce((a, p) => a + p[1], 0) / uvs.length]
}

/** Picks a row of the open menu's UV submenu. */
function uvRow(label: string): void {
    click(`context-menu-item-${menuIndex("UV")}`)
    settle()
    for (let i = 0; i < 12; i++) {
        if (elementExists(`context-menu-submenu-item-${i}-label`) && getText(`context-menu-submenu-item-${i}-label`) === label) {
            click(`context-menu-submenu-item-${i}`)
            settle()
            return
        }
    }
    throw new Error(`no UV row "${label}"`)
}

/** The editor open on a cube unwrapped by the menu's UV > Unwrap, the UV Editor open. */
function unwrappedCube(): string {
    const meshId = mountBoard()
    openEditor()
    openMenu(centre())
    uvRow("Unwrap")
    expect(els(meshId).faces.every(f => (f.uvs?.length ?? 0) === 4)).toBe(true)
    flyoutRow("mesh-editor-uv")
    settle()
    return meshId
}

describeIf(MESH_VIEW, "3D editor - UV Editor", () => {
    afterEach(() => {
        for (const id of host.textures.values()) magerie.gpu!.releaseTexture(id)
        host.textures = new Map()
        releaseAllMeshes()
    })

    test("UV > Mark Seam marks the selected edges and UV > Clear Seam clears them, one undo step each", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("edge")
        const edge = els(meshId).edges[0].id
        magerie.mesh!.apply(meshId, { op: "select", edges: [edge] })
        settle()
        const rows = openMenu(centre())
        expect(rows).toContain("UV")
        uvRow("Mark Seam")
        expect(els(meshId).edges.filter(e => e.seam).map(e => e.id)).toEqual([edge])
        openMenu(centre())
        uvRow("Clear Seam")
        expect(els(meshId).edges.some(e => e.seam)).toBe(false)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(els(meshId).edges.filter(e => e.seam).map(e => e.id)).toEqual([edge])
    })

    test("UV > Unwrap in Object Mode lays a cube out as six islands, one undo step", () => {
        const meshId = mountBoard()
        openEditor()
        const before = magerie.mesh!.info(meshId)!.hash
        openMenu(centre())
        uvRow("Unwrap")
        const faces = els(meshId).faces
        const keys = new Set(faces.map(f => f.uvs!.map(p => p.join(",")).join(";")))
        expect(keys.size).toBe(6)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(before)
    })

    test("the UV button opens the UV Editor on the right half beside the 3D view, the checker under the islands", () => {
        const meshId = unwrappedCube()
        expectElement("mesh-editor-uv-view").toBeVisible()
        expectElement("mesh-editor-uv-view").toBeInsideOf("editor-host")
        expectElement("mesh-editor-viewport").toBeVisible()
        const left = getRect("mesh-editor-viewport"), right = getRect("mesh-editor-uv-view"), host = getRect("editor-host")
        expect(Math.abs(left.width - right.width)).toBeLessThan(1.5)
        expect(right.x + right.width).toBeCloseTo(host.x + host.width, 0)
        expect(left.x + left.width).toBeLessThanOrEqual(right.x + 0.5)
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
        expect(uvState().checker).toBe(true)
        // An island's middle shows the checker at full strength; the picture
        // outside every island is dimmed; off the picture is clear (the backdrop).
        // Across the first face's middle (it spans several checker cells), the
        // brightest sample beats the backdrop by far.
        const uvs = els(meshId).faces[0].uvs!
        const lo = [Math.min(...uvs.map(p => p[0])), Math.min(...uvs.map(p => p[1]))]
        const hi = [Math.max(...uvs.map(p => p[0])), Math.max(...uvs.map(p => p[1]))]
        let brightest = 0
        for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) {
            const at = onScreen(lo[0] + (hi[0] - lo[0]) * i / 6, lo[1] + (hi[1] - lo[1]) * j / 6)
            const p = pixelAt(at.x, at.y)
            brightest = Math.max(brightest, p.r, p.g, p.b)
        }
        const off = onScreen(-0.03, 0.5)
        const backdrop = pixelAt(off.x, off.y)
        expect(brightest).toBeGreaterThan(Math.max(backdrop.r, backdrop.g, backdrop.b) + 60)
        // The button again closes it: the 3D view fills the window.
        flyoutRow("mesh-editor-uv")
        settle()
        expect(elementExists("mesh-editor-uv-view")).toBe(false)
        expect(getRect("mesh-editor-viewport").width).toBeCloseTo(host.width, 0)
    })

    test("a click picks the island under it: its faces selected, the 3D view in Face Mode showing them", () => {
        const meshId = unwrappedCube()
        expect(state().mode).toBe("object")
        const face = els(meshId).faces[2].id
        const [u, v] = faceCentre(meshId, face)
        const at = onScreen(u, v)
        const before = pixelAt(at.x, at.y)
        clickIn(at)
        settle()
        expect(state().mode).toBe("face")
        expect(state().selected).toEqual([face])
        const box = uvState().box!
        expect(box.uv[0]).toBeLessThan(u)
        expect(box.uv[2]).toBeGreaterThan(u)
        // Lit: the selected tint over the checker.
        const lit = pixelAt(at.x, at.y)
        expect(Math.abs(lit.r - before.r) + Math.abs(lit.g - before.g) + Math.abs(lit.b - before.b)).toBeGreaterThan(20)
        // A click on the picture's empty margin drops it.
        const empty = onScreen(-0.03, 0.5)
        clickIn(empty)
        settle()
        expect(state().selected).toEqual([])
        expect(uvState().box).toBeUndefined()
    })

    test("a drag moves the island it starts on by the pointer's travel, one undo step", () => {
        const meshId = unwrappedCube()
        const face = els(meshId).faces[1].id
        const [u, v] = faceCentre(meshId, face)
        const at = onScreen(u, v)
        const r = getRect("mesh-editor-uv-view")
        const perUV = Math.min(r.width, r.height) / (2 * uvState().reach)
        const before = els(meshId).faces.find(f => f.id === face)!.uvs!
        // Not selected yet: the drag picks it, then moves it.
        dragIn(at, 0.1 * perUV, -0.05 * perUV)
        settle()
        expect(uvState().drag).toBe("none")
        const after = els(meshId).faces.find(f => f.id === face)!.uvs!
        after.forEach(([au, av], k) => {
            expect(au - before[k][0]).toBeCloseTo(0.1, 2)
            expect(av - before[k][1]).toBeCloseTo(0.05, 2)
        })
        // The other faces stay.
        const other = els(meshId).faces.find(f => f.id !== face)!
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(els(meshId).faces.find(f => f.id === face)!.uvs).toEqual(before)
        expect(els(meshId).faces.find(f => f.id === other.id)!.uvs).toEqual(other.uvs)
    })

    test("a corner of the box scales the island from the opposite corner; just outside it, Shift turns in 15 degree steps", () => {
        const meshId = unwrappedCube()
        const face = els(meshId).faces[0].id
        const [u, v] = faceCentre(meshId, face)
        clickIn(onScreen(u, v))
        settle()
        const box = uvState().box!
        const [u0, v0, u1, v1] = box.uv
        const r = getRect("mesh-editor-uv-view")
        // Corner 2 (u1, v1) out to twice the box's size from corner 0.
        const corner = { x: r.x + box.corners[2].x, y: r.y + box.corners[2].y }
        const far = onScreen(u0 + 2 * (u1 - u0), v0 + 2 * (v1 - v0))
        dragIn(corner, far.x - corner.x, far.y - corner.y)
        settle()
        const scaled = uvState().box!.uv
        expect(scaled[0]).toBeCloseTo(u0, 3)
        expect(scaled[1]).toBeCloseTo(v0, 3)
        expect(scaled[2] - scaled[0]).toBeCloseTo(2 * (u1 - u0), 2)
        expect(scaled[3] - scaled[1]).toBeCloseTo(2 * (v1 - v0), 2)

        // A turn: from just outside corner 1 (u1, v0), a quarter way round the
        // box's middle, a little short; Shift lands it on 90 degrees.
        const turnBox = uvState().box!
        const [a0, b0, a1, b1] = turnBox.uv
        const cu = (a0 + a1) / 2, cv = (b0 + b1) / 2
        const uvsBefore = els(meshId).faces.find(f => f.id === face)!.uvs!
        const start = { x: r.x + turnBox.corners[1].x + 10, y: r.y + turnBox.corners[1].y + 10 }
        const mid = onScreen(cu, cv)
        const radius = Math.hypot(start.x - mid.x, start.y - mid.y)
        const a = Math.atan2(start.y - mid.y, start.x - mid.x) - (Math.PI / 2 - 0.1)
        const end = { x: mid.x + radius * Math.cos(a), y: mid.y + radius * Math.sin(a) }
        dragIn(start, end.x - start.x, end.y - start.y, 0, magerie.Modifier.Shift)
        settle()
        const turned = els(meshId).faces.find(f => f.id === face)!.uvs!
        // Counter-clockwise on screen is counter-clockwise in UV (v up): (u, v) -> (-v, u) about the middle.
        turned.forEach(([tu, tv], k) => {
            const du = uvsBefore[k][0] - cu, dv = uvsBefore[k][1] - cv
            expect(tu).toBeCloseTo(cu - dv, 3)
            expect(tv).toBeCloseTo(cv + du, 3)
        })
    })

    // The texture on the model follows the drag, not only the release. Each
    // move of a drag shows in the 3D view's next frame; the mesh itself
    // changes once, at the release, as one step.
    test("while a piece is dragged the model in the 3D view wears the picture where it is now; one undo step at the release", () => {
        // Red, with a green square in the picture's bottom-left fifth.
        const side = 64
        const px = new Uint8Array(side * side * 4)
        for (let y = 0; y < side; y++) {
            for (let x = 0; x < side; x++) {
                const i = (y * side + x) * 4
                const green = x < side * 0.2 && y >= side * 0.8
                px[i] = green ? 0 : 255
                px[i + 1] = green ? 255 : 0
                px[i + 3] = 255
            }
        }
        host.textures = new Map([["m1", magerie.gpu!.createTextureFromRGBA(px, side, side)]])
        const meshId = unwrappedCube()
        expect(state().textured).toBe(true)
        magerie.mesh!.apply(meshId, { op: "select", faces: els(meshId).faces.map(f => f.id) })
        settle()
        const box = uvState().box!
        const [u0, v0, u1, v1] = box.uv
        const r = getRect("mesh-editor-uv-view")
        const corner = { x: r.x + box.corners[2].x, y: r.y + box.corners[2].y }
        // Every island into the green square: the box to a tenth of its size.
        const to = onScreen(u0 + 0.1 * (u1 - u0), v0 + 0.1 * (v1 - v0))
        const v = getRect("mesh-editor-viewport")
        const probe = { x: v.x + v.width / 2 - 20, y: v.y + v.height / 2 + 20 }
        const before = pixelAt(probe.x, probe.y)
        expect(before.r).toBeGreaterThan(before.g * 2)
        const hash = magerie.mesh!.info(meshId)!.hash
        const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x: corner.x, y: corner.y, button: 0, buttons: 1 }]
        for (let i = 1; i <= 8; i++) events.push({ type: "move", x: corner.x + (to.x - corner.x) * i / 8, y: corner.y + (to.y - corner.y) * i / 8, button: 0, buttons: 1 })
        pointerSequence(events)
        // Mid-drag, button still down: the next frame shows the model green,
        // and no op has run.
        expect(uvState().drag).toBe("scale")
        const during = pixelAt(probe.x, probe.y)
        expect(during.g).toBeGreaterThan(during.r * 2)
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        pointerSequence([{ type: "up", x: to.x, y: to.y, button: 0, buttons: 0 }])
        settle()
        const after = pixelAt(probe.x, probe.y)
        expect(after.g).toBeGreaterThan(after.r * 2)
        expect(magerie.mesh!.info(meshId)!.hash).not.toBe(hash)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        const undone = pixelAt(probe.x, probe.y)
        expect(undone.r).toBeGreaterThan(undone.g * 2)
    })

    test("the UV Editor's right-click menu lists what applies: Unwrap and Pack, then the framing (Frame Selection with a selection)", () => {
        const meshId = unwrappedCube()
        const r = getRect("mesh-editor-uv-view")
        const rows = openMenu({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
        // No board here, so no Add Layout to Picture (mesh-uv-layout.test.tsx has one).
        expect(rows).toEqual(["Unwrap", "Pack", "Frame All"])
        // Moved out of its place, then Pack lays the islands out again.
        const face = els(meshId).faces[0].id
        magerie.mesh!.apply(meshId, { op: "uvTransform", faces: [face], matrix: [1, 0, 0, 1, 3, 3] })
        pressKey("Escape", "Escape")
        settle()
        openMenu({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
        click(`context-menu-item-${menuIndex("Pack")}`)
        settle()
        const [u, v] = faceCentre(meshId, face)
        expect(u).toBeLessThan(1)
        expect(v).toBeLessThan(1)
    })
})
