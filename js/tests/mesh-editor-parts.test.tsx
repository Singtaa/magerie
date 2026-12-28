// The 3D editor's Parts panel: docked at the right, open while you work and
// from editor to editor; the parts under their groups, an eye each (a drag
// down the eyes paints them, Alt-click shows one alone), a row click selects
// the part's faces and a pick in the view lights its row, hover tints the
// part, a lock keeps it from being picked, search, fold, rename, reorder, and
// the row menu. The model is the stand-in of glb-standin.ts: no private model
// is opened.

import {
    describeIf, test, expect, afterEach, click, getText, getRect, elementExists, expectElement, auditLayout, primaryModifier, pressKey, pixelAt,
    pointerSequence, moveTo, hover, clickAt, rightClick, type, clearInput, wallSleep,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, mountBoard, openEditor, settle, centre, view, state, pickRow, flyoutRow } from "./mesh-editor-harness"
import { standinGlb, STANDIN_PARTS } from "./glb-standin"

function pixel(x: number, y: number): [number, number, number] {
    const p = pixelAt(Math.round(x), Math.round(y))
    return [p.r, p.g, p.b]
}

function near(a: [number, number, number], b: [number, number, number], by: number): boolean {
    return a.every((c, i) => Math.abs(c - b[i]) <= by)
}

function mid(id: string): { x: number; y: number } {
    const r = getRect(id)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** A row's own fill, left of its grip: lit, or not. */
function rowFill(part: number): [number, number, number] {
    const r = getRect(`mesh-editor-part-${part}`)
    return pixel(r.x + 2, r.y + r.height / 2)
}

const parts = (meshId: string) => magerie.mesh!.info(meshId)!.parts ?? []

/** One row of the eye button's menu: Show All, Hide All, Reset to Default, Set as Default. */
function fromMenu(label: string): void {
    click("mesh-editor-parts-menu")
    settle()
    pickRow(label)
    settle()
}

/** The stand-in on the board, its editor open facing front, the panel open. */
function openWithParts(): string {
    const meshId = mountBoard()
    expect(magerie.mesh!.apply(meshId, { op: "import", data: magerie.crypto.base64Encode(standinGlb()) }) !== null).toBe(true)
    openEditor()
    view().turnTo("z")
    settle()
    flyoutRow("mesh-editor-parts")
    settle()
    view().frame(true)
    settle()
    return meshId
}

describeIf(MESH_VIEW, "3D editor - the Parts panel", () => {
    afterEach(() => { releaseAllMeshes() })

    test("docks at the right beside the view, groups the parts, and stays open from editor to editor", () => {
        openWithParts()
        expectElement("mesh-editor-parts-panel").toBeVisible()
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
        // The view gives the panel its room: they do not overlap.
        expect(getRect("mesh-editor-viewport").x + getRect("mesh-editor-viewport").width).toBeLessThanOrEqual(getRect("mesh-editor-parts-panel").x)
        for (const g of ["body", "gloves", "back", "hair"]) expectElement(`mesh-editor-group-${g}-name`).toBeVisible()
        STANDIN_PARTS.forEach((p, i) => {
            expect(getText(`mesh-editor-part-name-${i}`)).toBe(p.name)
            expect(getText(`mesh-editor-part-detail-${i}`)).toBe(p.variant)
            // The count is the hover's.
            hover(`mesh-editor-part-${i}`)
            expect(getText(`mesh-editor-part-${i}-count`)).toBe("4")
            for (const id of [`mesh-editor-part-name-${i}`, `mesh-editor-part-${i}-count`]) {
                expectElement(id).toBeInsideOf("mesh-editor-parts-panel")
                expectElement(id).toMeetWCAG("AA", "mesh-editor-parts-panel")
            }
        })
        expect(getText("mesh-editor-group-body-count")).toBe("3/3")
        expect(getText("mesh-editor-parts-shown")).toBe("4 of 6 shown")
        // Leave the editor; the panel is open again in the next one.
        click("mesh-editor-done")
        settle()
        expect(elementExists("mesh-editor-viewport")).toBe(false)
        openEditor()
        expectElement("mesh-editor-parts-panel").toBeVisible()
        flyoutRow("mesh-editor-parts")
        settle()
        expect(elementExists("mesh-editor-parts-panel")).toBe(false)
    })

    test("an eye hides a part from the view, a drag down the eyes hides several in one undo step, Alt-click shows one alone", () => {
        const meshId = openWithParts()
        // Left of the centre is torso, with the hidden cape behind it.
        const c = centre()
        const at = { x: c.x - 40, y: c.y + 10 }
        const sky = pixel(c.x - 300, at.y)
        const torso = pixel(at.x, at.y)
        expect(near(torso, sky, 6)).toBe(false)
        hover("mesh-editor-part-0")
        click("mesh-editor-part-eye-0")
        // Off the panel: a hovered row lights its part in the view.
        moveTo(c.x + 200, c.y + 200)
        settle()
        expect(parts(meshId)[0].visible).toBe(false)
        expect(near(pixel(at.x, at.y), sky, 6)).toBe(true)
        expect(magerie.mesh!.info(meshId)!.faces).toBe(24)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId)[0].visible).toBe(true)
        expect(near(pixel(at.x, at.y), torso, 2)).toBe(true)

        // Down the eyes from torso to the glove: all four shown parts hidden
        // at once. The torso's eye is the hover's; the drag keeps it.
        hover("mesh-editor-part-0")
        const from = mid("mesh-editor-part-eye-0"), to = { x: from.x, y: mid("mesh-editor-part-3").y }
        pointerSequence([
            { type: "down", x: from.x, y: from.y, button: 0, buttons: 1 },
            { type: "move", x: from.x, y: (from.y + to.y) / 2, buttons: 1 },
            { type: "move", x: to.x, y: to.y, buttons: 1 },
            { type: "up", x: to.x, y: to.y, button: 0, buttons: 0 },
        ])
        settle()
        expect(parts(meshId).map(p => p.visible)).toEqual([false, false, false, false, false, false])
        expect(getText("mesh-editor-parts-shown")).toBe("0 of 6 shown")
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId).map(p => p.visible)).toEqual(STANDIN_PARTS.map(p => p.visible))

        // Alt-click the cape's eye: the cape alone; again: every part.
        const cape = mid("mesh-editor-part-eye-4")
        clickAt(cape.x, cape.y, { modifiers: magerie.Modifier.Alt })
        settle()
        expect(parts(meshId).map(p => p.visible)).toEqual([false, false, false, false, true, false])
        clickAt(cape.x, cape.y, { modifiers: magerie.Modifier.Alt })
        settle()
        expect(parts(meshId).every(p => p.visible)).toBe(true)
        // Reset: each part as its default (here, as the file showed them).
        fromMenu("Reset to Default")
        expect(parts(meshId).map(p => p.visible)).toEqual(STANDIN_PARTS.map(p => p.visible))
        fromMenu("Hide All")
        expect(parts(meshId).every(p => !p.visible)).toBe(true)
        fromMenu("Show All")
        expect(parts(meshId).every(p => p.visible)).toBe(true)
    })

    test("a row click selects the part's faces, a pick in the view lights the row, and hover tints the part", () => {
        const meshId = openWithParts()
        const unlit = rowFill(1)
        click("mesh-editor-part-1")
        settle()
        expect(state().mode).toBe("face")
        expect(parts(meshId).map(p => p.selected)).toEqual([0, 4, 0, 0, 0, 0])
        expect(near(rowFill(1), unlit, 10)).toBe(false)
        expect(near(rowFill(0), unlit, 2)).toBe(true)
        // A face of the torso picked in the view lights the torso's row instead.
        const c = centre()
        clickAt(c.x - 40, c.y + 10)
        settle()
        expect(parts(meshId)[0].selected).toBe(1)
        expect(parts(meshId)[1].selected).toBe(0)
        expect(near(rowFill(0), unlit, 10)).toBe(false)
        expect(near(rowFill(1), unlit, 2)).toBe(true)
        // Shift-click adds the arm.
        const arm = mid("mesh-editor-part-2")
        clickAt(arm.x, arm.y, { modifiers: magerie.Modifier.Shift })
        settle()
        expect(parts(meshId).map(p => p.selected)).toEqual([1, 0, 4, 0, 0, 0])

        // Hover the torso's row (nothing selected): the torso lights in the view.
        pressKey("Escape", "Escape")
        moveTo(c.x + 200, c.y + 200)
        settle()
        const torsoAt = { x: c.x - 40, y: c.y + 10 }
        const before = pixel(torsoAt.x, torsoAt.y)
        const torsoRow = mid("mesh-editor-part-0")
        moveTo(torsoRow.x, torsoRow.y)
        settle()
        expect(near(pixel(torsoAt.x, torsoAt.y), before, 4)).toBe(false)
        moveTo(c.x + 200, c.y + 200)
        settle()
        expect(near(pixel(torsoAt.x, torsoAt.y), before, 2)).toBe(true)
    })

    test("a locked part cannot be picked in the view or selected from its row", () => {
        const meshId = openWithParts()
        hover("mesh-editor-part-0")
        click("mesh-editor-part-0-lock")
        settle()
        expect(parts(meshId)[0].locked).toBe(true)
        // A locked part's lock shows at rest; another's is the hover's.
        moveTo(centre().x, centre().y)
        settle()
        expectElement("mesh-editor-part-0-lock").toBeVisible()
        expect(elementExists("mesh-editor-part-1-lock")).toBe(false)
        const afterLock = magerie.mesh!.history(meshId)!.selectionUndo
        click("mesh-editor-part-1")
        settle()
        const c = centre()
        clickAt(c.x - 40, c.y + 10)
        settle()
        expect(parts(meshId)[0].selected).toBe(0)
        click("mesh-editor-part-0")
        settle()
        expect(getText("mesh-editor-notice-text")).toBe("body_torso is locked: unlock it to select it")
        expect(parts(meshId)[0].selected).toBe(0)
        // The selections made since (Face Mode, the row, the click) undo
        // first, one step each; the refused row made none. Then the lock.
        const since = magerie.mesh!.history(meshId)!.selectionUndo - afterLock
        expect(since).toBe(3)
        for (let i = 0; i < since; i++) {
            pressKey("z", "KeyZ", primaryModifier())
            settle()
            expect(parts(meshId)[0].locked).toBe(true)
        }
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId)[0].locked).toBe(false)
    })

    test("search keeps the matching parts, a group folds, and a double-click renames", () => {
        const meshId = openWithParts()
        type("mesh-editor-parts-search", "hair")
        settle()
        expect(elementExists("mesh-editor-part-5")).toBe(true)
        expect(elementExists("mesh-editor-part-0")).toBe(false)
        type("mesh-editor-parts-search", "zz")
        settle()
        expectElement("mesh-editor-parts-no-match").toBeVisible()
        clearInput("mesh-editor-parts-search")
        settle()
        click("mesh-editor-group-body-fold")
        settle()
        expect(elementExists("mesh-editor-part-0")).toBe(false)
        expect(getText("mesh-editor-group-body-count")).toBe("3/3")
        click("mesh-editor-group-body-fold")
        settle()
        expect(elementExists("mesh-editor-part-0")).toBe(true)

        rightClick("mesh-editor-part-4")
        settle()
        pickRow("Rename")
        type("mesh-editor-part-rename-4", "Cape")
        pressKey("Enter", "Enter")
        settle()
        expect(parts(meshId)[4].name).toBe("Cape")
        expect(getText("mesh-editor-part-name-4")).toBe("Cape")
    })

    test("the menu makes a part from the selection, merges the selected parts into one and deletes one; the grip reorders", () => {
        const meshId = openWithParts()
        click("mesh-editor-part-1")
        settle()
        rightClick("mesh-editor-part-0")
        settle()
        pickRow("New Submesh from Selection")
        expect(parts(meshId).map(p => p.name)).toEqual([...STANDIN_PARTS.map(p => p.name), "Submesh 6"])
        expect(parts(meshId)[6].faces).toBe(4)
        expect(parts(meshId)[1].faces).toBe(0)
        // The new part's rename is open: name it.
        type("mesh-editor-part-rename-6", "Face")
        pressKey("Enter", "Enter")
        settle()
        expect(parts(meshId)[6].name).toBe("Face")
        // Its faces still selected: merge them into the torso.
        rightClick("mesh-editor-part-0")
        settle()
        pickRow("Merge Face Here")
        expect(parts(meshId).find(p => p.name === "Face")).toBeUndefined()
        expect(parts(meshId)[0].faces).toBe(8)
        rightClick("mesh-editor-part-2")
        settle()
        pickRow("Delete Submesh")
        expect(parts(meshId).find(p => p.name === "arm_L")).toBeUndefined()
        expect(magerie.mesh!.info(meshId)!.faces).toBe(20)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId)[2].name).toBe("arm_L")

        // The glove's grip dragged above the body group: first, ungrouped.
        const grip = mid("mesh-editor-part-3-grip")
        const top = getRect("mesh-editor-group-body")
        pointerSequence([
            { type: "down", x: grip.x, y: grip.y, button: 0, buttons: 1 },
            { type: "move", x: grip.x, y: grip.y - 20, buttons: 1 },
            { type: "move", x: grip.x, y: top.y + 2, buttons: 1 },
            { type: "up", x: grip.x, y: top.y + 2, button: 0, buttons: 0 },
        ])
        settle()
        expect(parts(meshId)[0].name).toBe("glove_cuff_L")
        expect(parts(meshId)[0].group).toBe("")
    })

    test("one left edge and one right edge for the title, search, rows, empty text and buttons; the search text sits by its icon", () => {
        openWithParts()
        hover("mesh-editor-part-0")
        const panel = getRect("mesh-editor-parts-panel")
        const left = (id: string) => Math.round(getRect(id).x - panel.x)
        const right = (id: string) => Math.round(panel.x + panel.width - (getRect(id).x + getRect(id).width))
        const edge = left("mesh-editor-parts-title")
        expect(edge).toBe(12)
        // The field's box, and the glyphs (a top folder's grip, the bottom
        // buttons', the eye's glyph, last on a row) on the one edge; a part in a folder is
        // one column in, its grip under the folder's arrow.
        expect(left("mesh-editor-parts-menu") + (getRect("mesh-editor-parts-menu").width - 14) / 2).toBe(edge)
        for (const id of ["mesh-editor-parts-search-field", "mesh-editor-group-body-grip"]) expect(`${id} ${left(id)}`).toBe(`${id} ${edge}`)
        expect(left("mesh-editor-part-0-grip")).toBe(left("mesh-editor-group-body-fold"))
        for (const id of ["mesh-editor-parts-shown", "mesh-editor-parts-search-field"]) expect(`${id} ${right(id)}`).toBe(`${id} ${edge}`)
        expect(`eye ${right("mesh-editor-part-eye-0") + (getRect("mesh-editor-part-eye-0").width - 14) / 2}`).toBe(`eye ${edge}`)
        expect(getRect("mesh-editor-part-0-lock").x + getRect("mesh-editor-part-0-lock").width).toBeLessThanOrEqual(getRect("mesh-editor-part-eye-0").x)
        // The typed text starts an icon-to-label gap (4) after the magnifier.
        const field = getRect("mesh-editor-parts-search-field")
        expect(Math.round(getRect("mesh-editor-parts-search").x - (field.x + 8 + 14))).toBe(4)
        // The empty line on the same edge, with room above and below.
        type("mesh-editor-parts-search", "zz")
        settle()
        expect(left("mesh-editor-parts-no-match")).toBe(edge)
        expect(getRect("mesh-editor-parts-no-match").y - (field.y + field.height)).toBeGreaterThanOrEqual(12)
        expectElement("mesh-editor-parts-no-match").toMeetWCAG("AA", "mesh-editor-parts-panel")
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Set as Default in the eye menu makes what shows the default: Reset returns to it", () => {
        const meshId = openWithParts()
        hover("mesh-editor-part-1")
        click("mesh-editor-part-eye-1")
        settle()
        fromMenu("Set as Default")
        expect(parts(meshId).map(p => p.shownByDefault)).toEqual(parts(meshId).map(p => p.visible))
        expect(parts(meshId)[1].shownByDefault).toBe(false)
        fromMenu("Show All")
        fromMenu("Reset to Default")
        expect(parts(meshId)[1].visible).toBe(false)
        expect(parts(meshId)[0].visible).toBe(true)
        pressKey("z", "KeyZ", primaryModifier())
        pressKey("z", "KeyZ", primaryModifier())
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId)[1].shownByDefault).toBe(true)
    })

    test("the clear button empties the search and keeps the focus in it; Escape does the same", () => {
        openWithParts()
        expect(elementExists("mesh-editor-parts-search-clear")).toBe(false)
        type("mesh-editor-parts-search", "hair")
        settle()
        expect(elementExists("mesh-editor-part-0")).toBe(false)
        expectElement("mesh-editor-parts-search-clear").toBeInsideOf("mesh-editor-parts-search-field")
        click("mesh-editor-parts-search-clear")
        settle()
        expect(elementExists("mesh-editor-part-0")).toBe(true)
        expect(elementExists("mesh-editor-parts-search-clear")).toBe(false)
        expect(magerie.getFocusedTestId()).toBe("mesh-editor-parts-search")
        type("mesh-editor-parts-search", "cape")
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("mesh-editor-part-0")).toBe(true)
        // The editor is still open: that Escape only cleared the field.
        expectElement("mesh-editor-parts-panel").toBeVisible()
    })

    test("New Folder takes the selected parts; Rename Folder and Delete Folder (parts kept) from its menu; New Part makes an empty one", () => {
        const meshId = openWithParts()
        expect(getText("mesh-editor-parts-title")).toBe("Hierarchy")
        click("mesh-editor-part-3")
        settle()
        click("mesh-editor-parts-new-folder")
        settle()
        // The new folder is in the folder the glove was in.
        expect(parts(meshId)[3].group).toBe("gloves/Folder 1")
        type("mesh-editor-group-gloves/Folder 1-rename", "Hands")
        pressKey("Enter", "Enter")
        settle()
        expect(parts(meshId)[3].group).toBe("gloves/Hands")
        expectElement("mesh-editor-group-gloves/Hands-name").toBeVisible()
        rightClick("mesh-editor-group-gloves/Hands")
        settle()
        pickRow("Rename Folder")
        type("mesh-editor-group-gloves/Hands-rename", "Left")
        pressKey("Enter", "Enter")
        settle()
        expect(parts(meshId).filter(p => p.group === "gloves/Left").map(p => p.name)).toEqual(["glove_cuff_L"])
        rightClick("mesh-editor-group-gloves")
        settle()
        pickRow("Delete Folder")
        expect(parts(meshId)[3].group).toBe("Left")
        expect(magerie.mesh!.info(meshId)!.faces).toBe(24)
        // Nothing selected: New Part is an empty part, its rename open.
        pressKey("Escape", "Escape")
        settle()
        click("mesh-editor-parts-new-part")
        settle()
        expect(parts(meshId).map(p => [p.name, p.faces]).at(-1)).toEqual(["Submesh 6", 0])
        type("mesh-editor-part-rename-6", "Scarf")
        pressKey("Enter", "Enter")
        settle()
        expect(parts(meshId)[6].name).toBe("Scarf")
    })

    test("folders in folders: a folder dragged into another, eye, lock and count over all in it, New Folder inside, search keeps the path, F2 renames", async () => {
        const meshId = openWithParts()
        const cuff = () => parts(meshId).find(p => p.name === "glove_cuff_L")!
        const body = () => parts(meshId).filter(p => ["body_torso", "body_head", "arm_L", "glove_cuff_L"].includes(p.name))
        // The gloves folder, folded, its grip dropped under the body's row: into body.
        click("mesh-editor-group-gloves-fold")
        settle()
        const grip = mid("mesh-editor-group-gloves-grip")
        const into = getRect("mesh-editor-part-0")
        pointerSequence([
            { type: "down", x: grip.x, y: grip.y, button: 0, buttons: 1 },
            { type: "move", x: grip.x, y: grip.y - 20, buttons: 1 },
            { type: "move", x: grip.x, y: into.y + 2, buttons: 1 },
            { type: "up", x: grip.x, y: into.y + 2, button: 0, buttons: 0 },
        ])
        settle()
        expect(cuff().group).toBe("body/gloves")
        // The list takes its press again once the drop has settled.
        await wallSleep(200)
        settle()
        // Still folded where it went, and the drag selected nothing.
        expect(elementExists("mesh-editor-part-3")).toBe(false)
        expect(cuff().selected).toBe(0)
        click("mesh-editor-group-body/gloves-fold")
        settle()
        expect(getText("mesh-editor-group-body-count")).toBe("4/4")
        expectElement("mesh-editor-group-body/gloves-name").toBeVisible()
        // One column per folder: the cuff's grip under its folder's arrow.
        expect(Math.round(getRect("mesh-editor-part-3-grip").x)).toBe(Math.round(getRect("mesh-editor-group-body/gloves-fold").x))
        expect(getRect("mesh-editor-group-body/gloves-grip").x).toBeGreaterThan(getRect("mesh-editor-group-body-grip").x)

        // The body's eye and lock reach the cuff in the folder inside it.
        hover("mesh-editor-group-body")
        click("mesh-editor-group-eye-body")
        settle()
        expect(body().map(p => p.visible)).toEqual([false, false, false, false])
        expect(getText("mesh-editor-group-body-count")).toBe("0/4")
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        hover("mesh-editor-group-body")
        click("mesh-editor-group-body-lock")
        settle()
        expect(body().every(p => p.locked)).toBe(true)
        click("mesh-editor-group-body-lock")
        settle()
        expect(body().every(p => !p.locked)).toBe(true)

        // New Folder with the cuff selected: a folder in the cuff's folder.
        click("mesh-editor-part-3")
        settle()
        click("mesh-editor-parts-new-folder")
        settle()
        expect(cuff().group).toBe("body/gloves/Folder 1")
        pressKey("Escape", "Escape")
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(cuff().group).toBe("body/gloves")

        // A search keeps a match under the folders it is in.
        type("mesh-editor-parts-search", "cuff")
        settle()
        for (const id of ["mesh-editor-group-body", "mesh-editor-group-body/gloves", "mesh-editor-part-3"]) expect(`${id} ${elementExists(id)}`).toBe(`${id} true`)
        expect(elementExists("mesh-editor-part-0")).toBe(false)
        clearInput("mesh-editor-parts-search")
        settle()

        // A folder's row selects everything in it; F2 renames that folder.
        click("mesh-editor-group-body")
        settle()
        expect(body().every(p => p.selected === p.faces)).toBe(true)
        expect(parts(meshId).find(p => p.name === "hair_long")!.selected).toBe(0)
        pressKey("F2", "F2")
        settle()
        type("mesh-editor-group-body-rename", "Person")
        pressKey("Enter", "Enter")
        settle()
        expect(body().map(p => p.group).sort()).toEqual(["Person", "Person", "Person", "Person/gloves"])
        // Delete Folder: what was in it moves up a level, faces kept.
        rightClick("mesh-editor-group-Person")
        settle()
        pickRow("Delete Folder")
        expect(body().map(p => p.group).sort()).toEqual(["", "", "", "gloves"])
        expect(magerie.mesh!.info(meshId)!.faces).toBe(24)
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a mesh of one part says so, and New Part starts the parts from the selection", () => {
        const meshId = mountBoard()
        openEditor()
        flyoutRow("mesh-editor-parts")
        settle()
        expectElement("mesh-editor-parts-none").toBeVisible()
        expectElement("mesh-editor-parts-none").toBeInsideOf("mesh-editor-parts-panel")
        const faces = magerie.mesh!.elements(meshId)!.faces.slice(0, 2).map(f => f.id)
        magerie.mesh!.apply(meshId, { op: "select", mode: "set", faces })
        settle()
        click("mesh-editor-parts-new-part")
        settle()
        expect(parts(meshId).map(p => p.faces).sort()).toEqual([2, magerie.mesh!.info(meshId)!.faces - 2].sort())
        expect(elementExists("mesh-editor-parts-none")).toBe(false)
        flyoutRow("mesh-editor-parts")
        settle()
        expect(elementExists("mesh-editor-parts-panel")).toBe(false)
    })
})
