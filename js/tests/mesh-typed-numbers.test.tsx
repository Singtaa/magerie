// Phase 2c, typed numbers (docs/design/3d-mesh.md 12 row 1): while a gizmo
// drag on an axis or a live extrude, inset or bevel runs, a typed number
// drives it instead of the pointer. The readout says what it does ("Move X
// 2 m"); Enter or the release applies it as one undo step; Backspace edits
// the number and never deletes; Escape drops it all.

import {
    describeIf, test, expect, afterEach, expectElement, pressKey, moveTo, elementExists, getText, getRect, pointerSequence,
    primaryModifier, pixelAt, contrastRatio, click,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, state, openEditor, settle, pickMode, centre, findHandle, counts, openMenu, menuIndex } from "./mesh-editor-harness"

function steps(): string[] {
    return host.log!.getActionsByScope("node:m1").map(s => s.label)
}

/** Types a number, key by key. */
function type(text: string): void {
    for (const ch of text) {
        if (ch === ".") pressKey(".", "Period")
        else if (ch === "-") pressKey("-", "Minus")
        else pressKey(ch, `Digit${ch}`)
    }
}

function readout(): string | null {
    return elementExists("mesh-editor-readout-text") ? getText("mesh-editor-readout-text") : null
}

/** The top face of the cube, selected, in Face mode. */
function selectTop(meshId: string): number {
    const el = magerie.mesh!.elements(meshId)!
    const y = new Map(el.verts.map(v => [v.id, v.co[1]]))
    const face = el.faces.find(f => f.verts.every(v => y.get(v)! > 0.49))!.id
    pickMode("face")
    magerie.mesh!.apply(meshId, { op: "select", faces: [face] })
    settle()
    return face
}

/** A handle, found on the first ring radius it sits at. */
function handleAt(handle: string, radii: number[]): { x: number; y: number } {
    for (const r of radii) {
        try {
            return findHandle(handle, r)
        } catch {
            // the next radius
        }
    }
    throw new Error(`no ${handle} handle at ${radii.join(", ")} px`)
}

describeIf(MESH_VIEW, "3D editor - typed numbers", () => {
    afterEach(() => releaseAllMeshes())

    test("Cmd+E then 0.5: the extrude is exactly half a metre, the pointer no longer moves it, Enter applies one step", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        selectTop(meshId)
        moveTo(centre().x, centre().y)
        pressKey("e", "KeyE", primaryModifier())
        expect(state().live?.name).toBe("extrude")
        expect(readout()).toBe("Extrude  0.00 m")
        expect(getText("mesh-editor-readout-hint")).toBe("Type a number")
        type("0.5")
        expect(state().typed).toBe("0.5")
        expect(readout()).toBe("Extrude  0.5 m")
        // Typed, the number is the readout: no hint.
        expect(elementExists("mesh-editor-readout-hint")).toBe(false)
        expectElement("mesh-editor-readout-text").toBeVisible()
        // The pill is glass over the 3D view: its contrast read in pixels.
        const text = getRect("mesh-editor-readout-text")
        const pill = getRect("mesh-editor-readout")
        const ground = pixelAt(pill.x + 4, pill.y + pill.height / 2)
        let ink = ground
        for (let x = text.x + 2; x < text.x + text.width - 2; x++) {
            const p = pixelAt(x, text.y + text.height / 2)
            if (p.r + p.g + p.b > ink.r + ink.g + ink.b) ink = p
        }
        expect(contrastRatio(ink, ground)).toBeGreaterThan(4.5)
        expectElement("mesh-editor-readout").toBeInsideOf("mesh-editor")
        moveTo(centre().x, centre().y - 150)
        expect((state().live!.op as { distance: number }).distance).toBe(0.5)
        pressKey("Enter", "Enter")
        expect(state().live).toBe(null)
        expect(readout()).toBe(null)
        // The new cube's top is at y 1 (it rests on the ground), half a metre up.
        expect(magerie.mesh!.info(meshId)!.bounds!.max[1]).toBeCloseTo(1.5, 5)
        expect(steps().length).toBe(1)
    })

    // Inset, Bevel and Extrude show their amount while dragging, not only
    // after typing, and the readout hints that a number can be typed.
    test("Extrude and Inset say their amount as the pointer drives it, with a hint to type", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        selectTop(meshId)
        const c = centre()
        moveTo(c.x, c.y)
        pressKey("e", "KeyE", primaryModifier())
        for (const dy of [40, 80, 120]) {
            moveTo(c.x, c.y - dy)
            settle()
            const d = (state().live!.op as { distance: number }).distance
            expect(d).toBeGreaterThan(0)
            expect(readout()).toBe(`Extrude  ${d.toFixed(2)} m`)
        }
        expectElement("mesh-editor-readout-hint").toBeVisible()
        expectElement("mesh-editor-readout-hint").toBeInsideOf("mesh-editor-readout")
        expectElement("mesh-editor-readout-text").toBeInsideOf("mesh-editor-readout")
        // The hint over the glass, read in pixels: its brightest ink against the pill.
        const hint = getRect("mesh-editor-readout-hint")
        const pill = getRect("mesh-editor-readout")
        const ground = pixelAt(pill.x + 4, pill.y + pill.height / 2)
        let ink = ground
        for (let x = hint.x + 1; x < hint.x + hint.width - 1; x++) {
            const p = pixelAt(x, hint.y + hint.height / 2)
            if (p.r + p.g + p.b > ink.r + ink.g + ink.b) ink = p
        }
        expect(contrastRatio(ink, ground)).toBeGreaterThan(4.5)
        pressKey("Escape", "Escape")
        expect(readout()).toBe(null)
        expect(counts(meshId)).toBe("8/12/6")

        // Inset from the menu, on the same face: the amount is the thickness.
        openMenu(c)
        const item = `context-menu-item-${menuIndex("Inset")}`
        const row = getRect(item)
        click(item)
        settle()
        expect(state().live?.name).toBe("inset")
        moveTo(row.x + row.width / 2 + 60, row.y + row.height / 2)
        settle()
        const t = (state().live!.op as { thickness: number }).thickness
        expect(t).toBeGreaterThan(0)
        expect(readout()).toBe(`Inset  ${t.toFixed(2)} m`)
        expect(getText("mesh-editor-readout-hint")).toBe("Type a number")
        pressKey("Enter", "Enter")
        expect(readout()).toBe(null)
        expect(steps()).toEqual(["Inset 1 face"])
    })

    test("Backspace edits the number and deletes nothing; minus flips it; Escape drops the op", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        selectTop(meshId)
        const before = counts(meshId)
        pressKey("e", "KeyE", primaryModifier())
        type("25")
        pressKey("Backspace", "Backspace")
        expect(state().typed).toBe("2")
        expect(readout()).toBe("Extrude  2 m")
        type("-")
        expect(readout()).toBe("Extrude  -2 m")
        expect((state().live!.op as { distance: number }).distance).toBe(-2)
        // Backspace back to nothing: the op is still live, nothing deleted.
        pressKey("Backspace", "Backspace")
        pressKey("Backspace", "Backspace")
        pressKey("Backspace", "Backspace")
        expect(state().live?.name).toBe("extrude")
        // The pointer drives it again: its amount, and the hint.
        expect(readout()).toBe("Extrude  0.00 m")
        expect(counts(meshId)).toBe(before)
        type("3")
        pressKey("Escape", "Escape")
        expect(state().live).toBe(null)
        expect(readout()).toBe(null)
        expect(counts(meshId)).toBe(before)
        expect(steps()).toEqual([])
        expect(elementExists("mesh-editor")).toBe(true)
    })

    test("a drag on the X arrow with 2 typed moves the mesh exactly 2 m along X on the release", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("w", "KeyW")
        const at = findHandle("x", 70)
        const b0 = magerie.mesh!.info(meshId)!.bounds!
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + 20, y: at.y, button: 0, buttons: 1 },
        ])
        expect(state().drag).toBe("gizmo")
        type("2")
        expect(readout()).toBe("Move X  2 m")
        // The pointer moving on changes nothing while a number is typed.
        pointerSequence([
            { type: "move", x: at.x + 90, y: at.y + 30, button: 0, buttons: 1 },
            { type: "up", x: at.x + 90, y: at.y + 30, button: 0, buttons: 0 },
        ])
        expect(readout()).toBe(null)
        const b1 = magerie.mesh!.info(meshId)!.bounds!
        expect(b1.min[0] - b0.min[0]).toBeCloseTo(2, 5)
        expect(b1.min[1]).toBeCloseTo(b0.min[1], 5)
        expect(b1.min[2]).toBeCloseTo(b0.min[2], 5)
        expect(steps().length).toBe(1)
    })

    test("Rotate on the Y ring with 90 and Enter turns the mesh a quarter about Y before the release", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("e", "KeyE")
        const v = magerie.mesh!.elements(meshId)!.verts[0]
        const at = handleAt("y", [100, 90, 110, 80, 120])
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + 10, y: at.y + 10, button: 0, buttons: 1 },
        ])
        type("90")
        expect(readout()).toBe("Rotate Y  90°")
        pressKey("Enter", "Enter")
        expect(state().drag).toBe("none")
        pointerSequence([{ type: "up", x: at.x + 10, y: at.y + 10, button: 0, buttons: 0 }])
        const after = magerie.mesh!.elements(meshId)!.verts.find(w => w.id === v.id)!.co
        // By the right hand about +Y: x takes z, z takes -x.
        expect(after[0]).toBeCloseTo(v.co[2], 5)
        expect(after[1]).toBeCloseTo(v.co[1], 5)
        expect(after[2]).toBeCloseTo(-v.co[0], 5)
        expect(steps().length).toBe(1)
    })

    test("Scale's centre with 2 doubles the mesh; the readout sits inside the viewport", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("r", "KeyR")
        const pivot = state().pivot!
        const r = getRect("mesh-editor-viewport")
        const at = { x: r.x + pivot.x, y: r.y + pivot.y }
        moveTo(at.x, at.y)
        expect(state().handle).toBe("view")
        const b0 = magerie.mesh!.info(meshId)!.bounds!
        pointerSequence([
            { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
            { type: "move", x: at.x + 15, y: at.y, button: 0, buttons: 1 },
        ])
        type("2")
        expect(readout()).toBe("Scale  2")
        expectElement("mesh-editor-readout").toBeInsideOf("mesh-editor-viewport")
        pointerSequence([{ type: "up", x: at.x + 15, y: at.y, button: 0, buttons: 0 }])
        const b1 = magerie.mesh!.info(meshId)!.bounds!
        expect(b1.max[0] - b1.min[0]).toBeCloseTo(2 * (b0.max[0] - b0.min[0]), 5)
        expect(b1.max[1] - b1.min[1]).toBeCloseTo(2 * (b0.max[1] - b0.min[1]), 5)
    })
}, { platformGated: !MESH_VIEW })
