// Show Weights: the 3D editor draws each vertex's weight
// on the selected joints as a ramp, Blender's order (cyan, green, yellow, red
// at full) rising out of a dark neutral at zero, natively on the surface.

import { describeIf, test, expect, afterEach, getRect, pixelAt, elementExists, getText, click, expectElement } from "./framework"
import type { MeshViewElement } from "../src/magerie"
import { meshViewLook, releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, mountBoard, state, openEditor, settle, pickMode, clickIn, centre, openMenu, pickRow } from "./mesh-editor-harness"

/** A box `s` across centred on `c`, its faces counter-clockwise from outside. */
function box(c: [number, number, number], s: number, base: number): { verts: Array<[number, number, number]>; faces: number[][] } {
    const verts: Array<[number, number, number]> = []
    for (let i = 0; i < 8; i++) verts.push([c[0] + ((i & 1) - 0.5) * s, c[1] + (((i >> 1) & 1) - 0.5) * s, c[2] + (((i >> 2) & 1) - 0.5) * s])
    const faces = [[4, 5, 7, 6], [0, 2, 3, 1], [1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4]].map(f => f.map(v => v + base))
    return { verts, faces }
}

/** Where the named vertices' middle sits on screen (their pivot). */
function onScreen(meshId: string, verts: number[]): { x: number; y: number } {
    magerie.mesh!.apply(meshId, { op: "select", verts })
    settle()
    const r = getRect("mesh-editor-viewport")
    const p = state().pivot!
    magerie.mesh!.apply(meshId, { op: "select", verts: [] })
    settle()
    return { x: r.x + p.x, y: r.y + p.y }
}

describeIf(MESH_VIEW, "3D editor - Show Weights", () => {
    afterEach(() => releaseAllMeshes())

    test("Show Weights: the selected joint's full weight red, none a dark neutral; another joint swaps them; the chip names it and Lit comes back", () => {
        const meshId = mountBoard()
        const engine = magerie.mesh!
        // Two boxes, the upper all on "high", the lower all on "low".
        const upper = box([0, 1.1, 0], 0.6, 0), lower = box([0, 0.2, 0], 0.6, 8)
        expect(engine.apply(meshId, { op: "clear" })).not.toBe(null)
        expect(engine.apply(meshId, { op: "build", verts: [...upper.verts, ...lower.verts], faces: [...upper.faces, ...lower.faces] })).not.toBe(null)
        expect(engine.apply(meshId, { op: "skeleton", joints: [{ name: "low", at: [0, 0, 0] }, { name: "high", at: [0, 0.8, 0], parent: "low" }] })).not.toBe(null)
        const els = engine.elements(meshId)!
        const top = els.verts.filter(v => v.co[1] > 0.65).map(v => v.id)
        const bottom = els.verts.filter(v => v.co[1] < 0.65).map(v => v.id)
        expect(top.length).toBe(8)
        expect(engine.apply(meshId, { op: "weights", verts: top, weights: [["high", 1]] })).not.toBe(null)
        expect(engine.apply(meshId, { op: "weights", verts: bottom, weights: [["low", 1]] })).not.toBe(null)
        engine.clearHistory(meshId)
        openEditor()
        // Front, from the view cube's +Z disc.
        const r = getRect("mesh-editor-viewport")
        const disc = state().cube.parts.z
        clickIn({ x: r.x + disc.x, y: r.y + disc.y })
        settle()
        pickMode("vertex")
        // The two boxes' front faces, a little off their middles (the
        // joints draw at the middles once shown).
        const hi = onScreen(meshId, top), lo = onScreen(meshId, bottom)
        hi.x += 12
        lo.x += 12
        const lit = pixelAt(hi.x, hi.y)
        // Lit: the plain grey surface, no channel far from the others.
        expect(Math.abs(lit.r - lit.g)).toBeLessThan(20)

        openMenu(centre())
        pickRow("Show Weights")
        settle()
        expect(meshViewLook("m1").shading).toBe("weights")
        expect(state().joints).not.toBe(undefined)
        // No joint selected: every corner at zero weight, a dim neutral grey,
        // lit, so the body's form reads (#1d1f22 to #33353a), clear of the
        // backdrop beside it.
        const none = pixelAt(hi.x, hi.y)
        const backdrop = pixelAt(r.x + 24, hi.y)
        console.log(`zero weight ${none.r},${none.g},${none.b}; backdrop ${backdrop.r},${backdrop.g},${backdrop.b}`)
        expect(Math.max(none.r, none.g, none.b)).toBeGreaterThan(28)
        expect(Math.max(none.r, none.g, none.b)).toBeLessThan(64)
        expect(Math.max(none.r, none.g, none.b) - Math.max(backdrop.r, backdrop.g, backdrop.b)).toBeGreaterThan(8)
        expect(Math.abs(none.r - none.b)).toBeLessThan(25)

        const view = magerie.findElementByTestId("mesh-editor-viewport") as unknown as MeshViewElement
        const id = (name: string) => engine.info(meshId)!.skeleton!.find(j => j.name === name)!.id
        view.selectJoints([id("high")])
        settle()
        // The upper box's full weight: red. The lower box's none: dark.
        const full = pixelAt(hi.x, hi.y), zero = pixelAt(lo.x, lo.y)
        expect(full.r - full.g).toBeGreaterThan(80)
        expect(full.r - full.b).toBeGreaterThan(80)
        expect(Math.max(zero.r, zero.g, zero.b)).toBeLessThan(90)
        // The other joint: they swap.
        view.selectJoints([id("low")])
        settle()
        const swappedHi = pixelAt(hi.x, hi.y), swappedLo = pixelAt(lo.x, lo.y)
        expect(Math.max(swappedHi.r, swappedHi.g, swappedHi.b)).toBeLessThan(90)
        expect(swappedLo.r - swappedLo.g).toBeGreaterThan(80)

        // The view chip names it, clear of the joint card above it.
        expect(getText("mesh-editor-view-chip-label")).toBe("Weights")
        expectElement("mesh-editor-view-chip").toBeVisible()
        expect(elementExists("mesh-editor-joint-card")).toBe(true)
        const chip = getRect("mesh-editor-view-chip"), card = getRect("mesh-editor-joint-card")
        expect(card.y + card.height).toBeLessThanOrEqual(chip.y)
        // A click goes back to Lit.
        click("mesh-editor-view-chip-back")
        settle()
        expect(meshViewLook("m1").shading).toBe("lit")
        expect(elementExists("mesh-editor-view-chip")).toBe(false)
        const back = pixelAt(lo.x, lo.y)
        expect(Math.abs(back.r - back.g)).toBeLessThan(20)
    })

    test("Show Joints: a joint no vertex leans on (a socket far from its parent) is a small dot with no bone; a weighted joint keeps its bone", () => {
        const meshId = mountBoard()
        const engine = magerie.mesh!
        const upper = box([0, 1.1, 0], 0.6, 0), lower = box([0, 0.2, 0], 0.6, 8)
        expect(engine.apply(meshId, { op: "clear" })).not.toBe(null)
        expect(engine.apply(meshId, { op: "build", verts: [...upper.verts, ...lower.verts], faces: [...upper.faces, ...lower.faces] })).not.toBe(null)
        // "socket" hangs from "low" beside "high", out in the empty view to the right, and carries no weight.
        expect(engine.apply(meshId, { op: "skeleton", joints: [
            { name: "low", at: [0, 0, 0] }, { name: "high", at: [0, 0.8, 0], parent: "low" }, { name: "socket", at: [1.0, 0.2, 0], parent: "low" },
        ] })).not.toBe(null)
        const els = engine.elements(meshId)!
        expect(engine.apply(meshId, { op: "weights", verts: els.verts.filter(v => v.co[1] > 0.65).map(v => v.id), weights: [["high", 1]] })).not.toBe(null)
        expect(engine.apply(meshId, { op: "weights", verts: els.verts.filter(v => v.co[1] < 0.65).map(v => v.id), weights: [["low", 1]] })).not.toBe(null)
        engine.clearHistory(meshId)
        openEditor()
        const r = getRect("mesh-editor-viewport")
        const disc = state().cube.parts.z
        clickIn({ x: r.x + disc.x, y: r.y + disc.y })
        settle()
        openMenu(centre())
        pickRow("Show Joints")
        settle()
        const idOf = (name: string) => String(engine.info(meshId)!.skeleton!.find(j => j.name === name)!.id)
        const at = (name: string) => { const p = state().joints!.at[idOf(name)]; return { x: r.x + p.x, y: r.y + p.y } }
        const low = at("low"), high = at("high"), socket = at("socket")
        const bright = (x: number, y: number) => { const c = pixelAt(Math.round(x), Math.round(y)); return Math.min(c.r, c.g, c.b) }
        // Low to high: a bone, the pale bone colour across the gap between the boxes.
        const gap = { x: low.x + (high.x - low.x) * 0.81, y: low.y + (high.y - low.y) * 0.81 }
        // Low to the socket, halfway: empty view, no bone.
        const midSocket = { x: (low.x + socket.x) / 2, y: (low.y + socket.y) / 2 }
        console.log(`bone low-high ${bright(gap.x, gap.y)}, low-socket ${bright(midSocket.x, midSocket.y)}, socket dot ${bright(socket.x, socket.y)}`)
        expect(bright(gap.x, gap.y)).toBeGreaterThan(150)
        expect(bright(midSocket.x, midSocket.y)).toBeLessThan(90)
        // The socket itself still shows, as a dot.
        expect(bright(socket.x, socket.y)).toBeGreaterThan(150)
    })
})
