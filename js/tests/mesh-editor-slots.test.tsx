// Material slots in the 3D editor (docs/design/3d-material-slots.md section
// 6): each part row's slot mark once the mesh has more than one slot, a
// row's Material submenu, the Materials button's menu; the node's Material
// inputs follow the slot count; and what a stroke on a part paints
// (slotPaintTarget). The model is the stand-in of glb-standin.ts: no
// private model is opened.

import { describe, describeIf, test, expect, afterEach, click, getText, elementExists, expectElement, auditLayout, rightClick, primaryModifier, pressKey, readRegion, hover, moveTo, getRect } from "./framework"
import { meshForNode, materialSlotsChange, releaseAllMeshes, meshViewLook } from "../src/mesh"
import { slotPaintTarget } from "../src/mesh-editor"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { MESH_VIEW, mountBoard, openEditor, settle, view, pickRow, submenuRows, closeMenu, openMenu, centre, flyoutRow } from "./mesh-editor-harness"
import { standinGlb, STANDIN_PARTS } from "./glb-standin"

const parts = (meshId: string) => magerie.mesh!.info(meshId)!.parts ?? []
const slots = (meshId: string) => magerie.mesh!.info(meshId)!.slots

function openWithParts(): string {
    const meshId = mountBoard()
    expect(magerie.mesh!.apply(meshId, { op: "import", data: magerie.crypto.base64Encode(standinGlb()) }) !== null).toBe(true)
    openEditor()
    view().turnTo("z")
    settle()
    flyoutRow("mesh-editor-parts")
    settle()
    return meshId
}

describeIf(MESH_VIEW, "3D editor - material slots in the Hierarchy panel", () => {
    afterEach(() => { releaseAllMeshes() })

    test("one slot: no mark; a row's Material > New Slot makes a second, and every row shows its slot's mark", () => {
        const meshId = openWithParts()
        expect(slots(meshId).length).toBe(1)
        for (let i = 0; i < STANDIN_PARTS.length; i++) expect(elementExists(`mesh-editor-part-${i}-mark`)).toBe(false)

        rightClick("mesh-editor-part-5")
        settle()
        pickRow("Material", "New Slot")
        expect(slots(meshId).map(s => s.name)).toEqual(["Material", "Material 2"])
        expect(parts(meshId).map(p => p.slot)).toEqual([0, 0, 0, 0, 0, 1])
        for (let i = 0; i < STANDIN_PARTS.length; i++) {
            // The slot's name: the slot has the variant's column.
            expect(getText(`mesh-editor-part-${i}-mark-text`)).toBe(i === 5 ? "Material 2" : "Material")
            expectElement(`mesh-editor-part-${i}-mark`).toBeVisible()
            expectElement(`mesh-editor-part-${i}-mark`).toBeInsideOf("mesh-editor-parts-panel")
        }
        // The digit on its swatch.
        expectElement("mesh-editor-part-5-mark-text").toMeetWCAG("AA", "mesh-editor-part-5-mark")
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)

        // The row menu ticks the part's own slot, and moves another onto it.
        rightClick("mesh-editor-part-0")
        settle()
        pickRow("Material", "Material 2")
        expect(parts(meshId)[0].slot).toBe(1)
        expect(getText("mesh-editor-part-0-mark-text")).toBe("Material 2")
        // A folder's Material moves every part in it.
        rightClick("mesh-editor-group-body")
        settle()
        pickRow("Material", "Material")
        expect(parts(meshId).filter(p => p.group === "body").map(p => p.slot)).toEqual([0, 0, 0])
        // Each a step of its own.
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId)[0].slot).toBe(1)
    })

    test("the Materials button sets a slot's mode, sides and light, deletes it (its parts to the first), and makes one", () => {
        const meshId = openWithParts()
        click("mesh-editor-parts-materials")
        settle()
        pickRow("New Slot")
        expect(slots(meshId).length).toBe(2)
        magerie.mesh!.apply(meshId, { op: "parts", set: [{ part: 5, slot: 1 }] })
        settle()

        const choose = (row: string) => {
            click("mesh-editor-parts-materials")
            settle()
            pickRow("2  Material 2", row)
        }
        choose("Alpha Test")
        expect(slots(meshId)[1].mode).toBe("alphaTest")
        choose("Two-Sided")
        expect(slots(meshId)[1].twoSided).toBe(true)
        choose("Unlit")
        expect(slots(meshId)[1].unlit).toBe(true)
        choose("Additive")
        expect(slots(meshId)[1].mode).toBe("additive")
        choose("Delete")
        expect(slots(meshId).length).toBe(1)
        expect(parts(meshId)[5].slot).toBe(0)
        expect(elementExists("mesh-editor-part-5-mark")).toBe(false)
    })
})

describe("material slots: the node's inputs and the paint target", () => {
    afterEach(() => { releaseAllMeshes() })

    test("materialSlots follows the mesh's slot count: a change when they differ, none when they agree", () => {
        const meshId = meshForNode("slots-node")!
        expect(materialSlotsChange(undefined, meshId)).toBe(null)
        magerie.mesh!.apply(meshId, { op: "slots", set: [{ slot: 1 }, { slot: 2 }] })
        expect(materialSlotsChange(undefined, meshId)).toEqual({ value: 3 })
        expect(materialSlotsChange({ materialSlots: 3 }, meshId)).toBe(null)
        magerie.mesh!.apply(meshId, { op: "slots", remove: [2, 1] })
        expect(materialSlotsChange({ materialSlots: 3 }, meshId)).toEqual({ value: undefined })
    })

    test("a stroke on a part paints the Image in its slot's Material Albedo, kept to the parts on that slot", () => {
        const meshNode = createGraphNode({ type: "mesh", x: 0, y: 0, id: "paint-mesh" })
        const meshId = meshForNode(meshNode.id)!
        magerie.mesh!.apply(meshId, { op: "import", data: magerie.crypto.base64Encode(standinGlb()) })
        magerie.mesh!.apply(meshId, { op: "slots", set: [{ slot: 1, name: "hair" }] })
        magerie.mesh!.apply(meshId, { op: "parts", set: [{ part: 5, slot: 1 }] })
        const skin = createGraphNode({ type: "image", x: -600, y: 0, id: "skin-pic" })
        const skinMat = createGraphNode({ type: "material", x: -300, y: 0, id: "skin-mat" })
        const hair = createGraphNode({ type: "image", x: -600, y: 300, id: "hair-pic" })
        const hairMat = createGraphNode({ type: "material", x: -300, y: 300, id: "hair-mat" })
        const graph: Graph = {
            nodes: [meshNode, skin, skinMat, hair, hairMat],
            connections: [
                { id: "c1", fromNodeId: "skin-pic", fromPortId: "out-image", toNodeId: "skin-mat", toPortId: "in-albedo" },
                { id: "c2", fromNodeId: "skin-mat", fromPortId: "out-material", toNodeId: "paint-mesh", toPortId: "in-material" },
                { id: "c3", fromNodeId: "hair-pic", fromPortId: "hair-pic-out-image", toNodeId: "hair-mat", toPortId: "hair-mat-in-albedo" },
                // As a wire dragged on the board names the port.
                { id: "c4", fromNodeId: "hair-mat", fromPortId: "out-material", toNodeId: "paint-mesh", toPortId: "paint-mesh-in-material-2" },
            ],
        }
        expect(slotPaintTarget(graph, meshNode.id, meshId, 5)).toEqual({ imageNodeId: "hair-pic", slot: 1, parts: [5] })
        expect(slotPaintTarget(graph, meshNode.id, meshId, 0)).toEqual({ imageNodeId: "skin-pic", slot: 0, parts: [0, 1, 2, 3, 4] })
        // Both slots on one Image: a stroke on either keeps to the parts of both.
        const wire = (from: string, to: string) => ({ ...graph.connections[2], id: `${from}-${to}`, fromNodeId: from, toNodeId: to })
        const shared: Graph = { ...graph, connections: [...graph.connections.filter(c => c.id !== "c3"), wire("skin-pic", "hair-mat")] }
        expect(slotPaintTarget(shared, meshNode.id, meshId, 5)).toEqual({ imageNodeId: "skin-pic", slot: 1, parts: [0, 1, 2, 3, 4, 5] })
        expect(slotPaintTarget(shared, meshNode.id, meshId, 0)).toEqual({ imageNodeId: "skin-pic", slot: 0, parts: [0, 1, 2, 3, 4, 5] })
        // A slot with nothing wired: nothing to paint.
        const bare: Graph = { ...graph, connections: graph.connections.filter(c => c.id !== "c4") }
        expect(slotPaintTarget(bare, meshNode.id, meshId, 5)).toBe(null)
    })
})

// Slots on the model, easy to see and change there: each slot's swatch,
// stable per number, on its row's mark and in both menus, and the Slots view
// drawing each slot's faces in it.
const hex = (s: string) => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16))
const chroma = (c: number[]) => { const sum = c[0] + c[1] + c[2] || 1; return c.map(v => v / sum) }
/** The viewport's pixels on a grid, as chromaticity: what colours the model shows. */
function viewportChroma(): number[][] {
    const px = readRegion("mesh-editor-viewport")
    const out: number[][] = []
    for (let y = 40; y < px.height - 40; y += 8) {
        for (let x = 40; x < px.width - 40; x += 8) {
            const p = px.at(x, y)
            out.push(chroma([p.r, p.g, p.b]))
        }
    }
    return out
}
const shows = (seen: number[][], swatch: string) => {
    const want = chroma(hex(swatch))
    return seen.some(c => Math.abs(c[0] - want[0]) + Math.abs(c[1] - want[1]) + Math.abs(c[2] - want[2]) < 0.04)
}

describeIf(MESH_VIEW, "3D editor - slot colours", () => {
    afterEach(() => { releaseAllMeshes() })

    test("each slot has its own swatch, by number, never the selection's orange; the rows and both menus show it", () => {
        const meshId = openWithParts()
        for (let i = 1; i < 8; i++) {
            click("mesh-editor-parts-materials")
            settle()
            pickRow("New Slot")
        }
        const swatches = slots(meshId).map(s => s.swatch)
        expect(swatches.length).toBe(8)
        expect(new Set(swatches).size).toBe(8)
        for (const s of swatches) {
            expect(s).toMatch(/^#[0-9a-f]{6}$/)
            // Not orange or gold: red well above green well above blue is the selection's family.
            const [r, g, b] = hex(s)
            expect(r > g + 20 && g > b + 40).toBe(false)
        }
        // By number: deleting slot 1 moves slot 2 down, and it takes slot 1's swatch.
        click("mesh-editor-parts-materials")
        settle()
        pickRow("2  Material 2", "Delete")
        expect(slots(meshId).map(s => s.swatch)).toEqual(swatches.slice(0, 7))

        rightClick("mesh-editor-part-5")
        settle()
        pickRow("Material", "Material 4")
        expect(parts(meshId)[5].slot).toBe(2)
        expectElement("mesh-editor-part-5-mark").toHaveStyle({ backgroundColor: swatches[2] })
        expectElement("mesh-editor-part-0-mark").toHaveStyle({ backgroundColor: swatches[0] })
        expectElement("mesh-editor-part-5-mark-text").toMeetWCAG("AA", "mesh-editor-part-5-mark")

        // A row's Material submenu: a swatch on each slot's row, New Slot none.
        rightClick("mesh-editor-part-5")
        settle()
        const rows = submenuRows("Material")
        expect(rows.length).toBe(8)
        for (let i = 0; i < 7; i++) {
            expectElement(`context-menu-submenu-item-${i}-swatch`).toBeVisible()
            expectElement(`context-menu-submenu-item-${i}-swatch`).toHaveStyle({ backgroundColor: swatches[i] })
        }
        expect(elementExists("context-menu-submenu-item-7-swatch")).toBe(false)
        closeMenu()
        // The Materials list: the same swatch before each slot's number.
        click("mesh-editor-parts-materials")
        settle()
        expect(getText("context-menu-item-2-label")).toContain("Material 4")
        expectElement("context-menu-item-2-swatch").toHaveStyle({ backgroundColor: swatches[2] })
        expectElement("context-menu-item-2-swatch").toBeInsideOf("context-menu-item-2")
        closeMenu()
    })

    test("Slots (M) draws each slot's faces in its swatch, Lit (8) brings the plain surface back", () => {
        const meshId = openWithParts()
        rightClick("mesh-editor-part-0")
        settle()
        pickRow("Material", "New Slot")
        expect(parts(meshId)[0].slot).toBe(1)
        const [skin, hair] = slots(meshId).map(s => s.swatch)
        const lit = viewportChroma()
        expect(shows(lit, skin)).toBe(false)
        expect(shows(lit, hair)).toBe(false)

        pressKey("z", "KeyZ")

        pressKey("m", "KeyM")
        settle()
        expect(meshViewLook("m1").shading).toBe("slots")
        const slotted = viewportChroma()
        expect(shows(slotted, skin)).toBe(true)
        expect(shows(slotted, hair)).toBe(true)

        pressKey("z", "KeyZ")

        pressKey("8", "Digit8")
        settle()
        expect(meshViewLook("m1").shading).toBe("lit")
        expect(shows(viewportChroma(), hair)).toBe(false)
    })

    // After M turned the model to colour there was no way back to normal. M
    // again goes back, and a chip names the view.
    test("M again returns to the view before; a chip names any view but Lit, and a click on it returns to Lit", () => {
        const meshId = openWithParts()
        rightClick("mesh-editor-part-0")
        settle()
        pickRow("Material", "New Slot")
        const hair = slots(meshId).map(s => s.swatch)[1]
        expect(elementExists("mesh-editor-triangles")).toBe(true)
        expect(elementExists("mesh-editor-view-chip")).toBe(false)

        pressKey("z", "KeyZ")

        pressKey("m", "KeyM")
        settle()
        expect(meshViewLook("m1").shading).toBe("slots")
        expect(getText("mesh-editor-view-chip-label")).toBe("Slots")
        expectElement("mesh-editor-view-chip").toBeVisible()
        expectElement("mesh-editor-view-chip").toBeInsideOf("mesh-editor-viewport")
        expectElement("mesh-editor-view-chip-label").toMeetWCAG("AA", "mesh-editor-view-chip")
        expectElement("mesh-editor-view-chip-label").toBeInsideOf("mesh-editor-view-chip")
        // Above the triangle count, not on it.
        const chip = getRect("mesh-editor-view-chip"), count = getRect("mesh-editor-triangles")
        expect(chip.y + chip.height).toBeLessThanOrEqual(count.y)
        expect(auditLayout("mesh-editor-view-chip").filter(i => i.severity === "error")).toHaveLength(0)

        // M again: back to Lit, the swatches gone, the chip too.
        pressKey("z", "KeyZ")
        pressKey("m", "KeyM")
        settle()
        expect(meshViewLook("m1").shading).toBe("lit")
        expect(shows(viewportChroma(), hair)).toBe(false)
        expect(elementExists("mesh-editor-view-chip")).toBe(false)

        // From Value, M and M again come back to Value, not Lit.
        pressKey("z", "KeyZ")
        pressKey("0", "Digit0")
        settle()
        expect(getText("mesh-editor-view-chip-label")).toBe("Value")
        pressKey("z", "KeyZ")
        pressKey("m", "KeyM")
        pressKey("z", "KeyZ")
        pressKey("m", "KeyM")
        settle()
        expect(meshViewLook("m1").shading).toBe("value")

        // Pixels joins the name; the chip's click is the way out of both.
        pressKey("z", "KeyZ")
        pressKey("p", "KeyP")
        settle()
        expect(getText("mesh-editor-view-chip-label")).toBe("Value, Pixels")
        click("mesh-editor-view-chip-back")
        settle()
        expect(meshViewLook("m1")).toEqual({ shading: "lit", pixels: false, light: "studio" })
        expect(elementExists("mesh-editor-view-chip")).toBe(false)
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "3D editor - slot names on the rows", () => {
    afterEach(() => { releaseAllMeshes() })

    test("a row says its slot's name where it has room beside the part's whole name, and the number where it has not", () => {
        const meshId = openWithParts()
        magerie.mesh!.apply(meshId, { op: "slots", set: [{ slot: 0, name: "skin" }] })
        // Through the panel, so it reads the names: the new slot, and arm_L onto it.
        rightClick("mesh-editor-part-2")
        settle()
        pickRow("Material", "New Slot")
        magerie.mesh!.apply(meshId, { op: "slots", set: [{ slot: 1, name: "a material whose name runs to the full sixty-four characters lon" }] })
        rightClick("mesh-editor-part-1")
        settle()
        pickRow("Material", "skin")
        expect(slots(meshId).map(s => s.name)).toEqual(["skin", "a material whose name runs to the full sixty-four characters lon"])

        // arm_L's slot name has no room beside it: its number. "skin" has, even beside glove_cuff_L.
        expect(getText("mesh-editor-part-2-mark-text")).toBe("2")
        // The hover narrows the name column; the mark keeps what it said.
        hover("mesh-editor-part-3")
        expect(getText("mesh-editor-part-3-mark-text")).toBe("skin")
        expectElement("mesh-editor-part-3-count").toBeVisible()
        moveTo(centre().x, centre().y)
        settle()
        expect(getText("mesh-editor-part-3-mark-text")).toBe("skin")
        expectElement("mesh-editor-part-name-3").toNotBeTruncated()
        expect(getText("mesh-editor-part-1-mark-text")).toBe("skin")
        expectElement("mesh-editor-part-1-mark-text").toNotBeTruncated()
        expectElement("mesh-editor-part-1-mark").toBeInsideOf("mesh-editor-parts-panel")
        expectElement("mesh-editor-part-1-mark-text").toMeetWCAG("AA", "mesh-editor-part-1-mark")
        expectElement("mesh-editor-part-name-1").toNotBeTruncated()
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })
}, { platformGated: !MESH_VIEW })

describeIf(MESH_VIEW, "3D editor - selecting and changing a slot's faces", () => {
    afterEach(() => { releaseAllMeshes() })

    test("Select Faces on a slot selects its shown parts' faces, as a selection step Cmd+Z takes back", () => {
        const meshId = openWithParts()
        rightClick("mesh-editor-part-2")
        settle()
        pickRow("Material", "New Slot")
        rightClick("mesh-editor-part-3")
        settle()
        pickRow("Material", "Material 2")
        expect(parts(meshId).map(p => p.slot)).toEqual([0, 0, 1, 1, 0, 0])
        const edits = magerie.mesh!.info(meshId)!.hash

        click("mesh-editor-parts-materials")
        settle()
        pickRow("2  Material 2", "Select Faces")
        expect(view().viewState()!.mode).toBe("face")
        expect(parts(meshId).map(p => p.selected > 0)).toEqual([false, false, true, true, false, false])
        expect(magerie.mesh!.info(meshId)!.hash).toBe(edits)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId).every(p => p.selected === 0)).toBe(true)
        expect(parts(meshId).map(p => p.slot)).toEqual([0, 0, 1, 1, 0, 0])
    })

    test("the view's menu has Material while faces are selected: it moves every part they touch, as one step", () => {
        const meshId = openWithParts()
        rightClick("mesh-editor-part-2")
        settle()
        pickRow("Material", "New Slot")
        // Nothing selected: no Material row.
        expect(openMenu(centre())).not.toContain("Material")
        closeMenu()

        click("mesh-editor-parts-materials")
        settle()
        pickRow("1  Material", "Select Faces")
        magerie.mesh!.apply(meshId, { op: "select", parts: [0], mode: "set" })
        settle()
        expect(openMenu(centre())).toContain("Material")
        const rows = submenuRows("Material")
        expect(rows).toEqual(["Material", "Material 2", "New Slot"])
        expectElement("context-menu-submenu-item-1-swatch").toHaveStyle({ backgroundColor: slots(meshId)[1].swatch })
        click("context-menu-submenu-item-1")
        settle()
        expect(parts(meshId).map(p => p.slot)).toEqual([1, 0, 1, 0, 0, 0])
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(parts(meshId).map(p => p.slot)).toEqual([0, 0, 1, 0, 0, 0])
    })

    test("with two slots the slot takes the variant's column, the variant its tooltip; with one the variant shows", () => {
        const meshId = openWithParts()
        expect(getText("mesh-editor-part-detail-3")).toBe("leather")
        rightClick("mesh-editor-part-2")
        settle()
        pickRow("Material", "New Slot")
        expect(slots(meshId).length).toBe(2)
        for (let i = 0; i < STANDIN_PARTS.length; i++) expect(elementExists(`mesh-editor-part-detail-${i}`)).toBe(false)
        expectElement("mesh-editor-part-3-mark").toBeVisible()
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })
}, { platformGated: !MESH_VIEW })
