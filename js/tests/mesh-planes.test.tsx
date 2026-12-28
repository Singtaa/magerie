// Image planes (docs/design/3d-character-workflow.md, Set A 1): an Image
// node's picture pinned as the Front, Side or Top plane of a Mesh node,
// drawn behind the mesh in the orthographic view along its axis, at a
// height in metres, see-through, never picked. The planes are the node's
// `planes` param: one undo step a change.

import {
    describeIf, test, expect, afterEach, expectElement, click, clickAt, getRect, auditLayout, pixelAt, flushAll, pressKey, elementExists, getText,
} from "./framework"
import { releaseAllMeshes, peekMeshForNode } from "../src/mesh"
import { createGraphNode } from "../src/node-graph"
import { MESH_VIEW, host, mountBoard, state, openEditor, settle, dragIn, centre, clickIn, pickMode, flyoutRow } from "./mesh-editor-harness"

const RED = 16

/** A solid red picture, square, as an Image node's output. */
function redPicture(): string {
    const px = new Uint8Array(RED * RED * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = 255; px[i + 3] = 255 }
    return magerie.gpu!.createTextureFromRGBA(px, RED, RED)
}

/** Red on its left half, blue on its right: a Flip swaps them. */
function halvesPicture(): string {
    const px = new Uint8Array(RED * RED * 4)
    for (let i = 0; i < RED * RED; i++) {
        const left = i % RED < RED / 2
        px[i * 4] = left ? 255 : 0
        px[i * 4 + 2] = left ? 0 : 255
        px[i * 4 + 3] = 255
    }
    return magerie.gpu!.createTextureFromRGBA(px, RED, RED)
}

function mountWithPicture(picture: () => string = redPicture): void {
    const image = createGraphNode({ type: "image", x: 400, y: 80, id: "img1", label: "Goblin Front" })
    host.textures = new Map([["img1", picture()]])
    mountBoard("m1", [image])
    openEditor()
}

/** Opens the panel and pins the picture on `view`. */
function pin(view: "front" | "side" | "top" = "front"): void {
    flyoutRow("mesh-editor-planes")
    settle()
    if (view !== "front") click(`mesh-editor-planes-${view}`)
    click("mesh-editor-planes-picture-toggle")
    settle()
    // The Select's rows: None, then the board's pictures.
    click("mesh-editor-planes-picture-menu-option-img1")
    settle()
    // The camera is at the plane's view at once, as the view cube puts it.
    // Closed, so the viewport takes the pointer again.
    pressKey("Escape", "Escape")
    settle()
    expect(elementExists("mesh-editor-planes-panel")).toBe(false)
}

function planesParam(): Record<string, { image: string; height: number }> {
    const node = host.graph!.nodes.find(n => n.id === "m1")!
    return ((node.params as { planes?: Record<string, { image: string; height: number }> } | undefined)?.planes) ?? {}
}

/** A point on the Front plane in screen pixels: world (x, y), from where the
 *  mesh's corners land (orthographic, so it is linear). */
function frontPoint(meshId: string, wx: number, wy: number): { x: number; y: number } {
    const b = magerie.mesh!.info(meshId)!.bounds!
    // A vertex selected alone is the pivot, in Vertex mode.
    pickMode("vertex")
    const corner = (co: [number, number, number]) => {
        const v = magerie.mesh!.elements(meshId)!.verts.find(w => w.co.every((c, k) => Math.abs(c - co[k]) < 1e-6))!
        magerie.mesh!.apply(meshId, { op: "select", verts: [v.id] })
        settle()
        return state().pivot!
    }
    const hi = corner([b.max[0], b.max[1], b.max[2]])
    const lo = corner([b.min[0], b.min[1], b.max[2]])
    magerie.mesh!.apply(meshId, { op: "select", verts: [] })
    pickMode("object")
    settle()
    const r = getRect("mesh-editor-viewport")
    const sx = (hi.x - lo.x) / (b.max[0] - b.min[0])
    const sy = (hi.y - lo.y) / (b.max[1] - b.min[1])
    return { x: r.x + lo.x + (wx - b.min[0]) * sx, y: r.y + lo.y + (wy - b.min[1]) * sy }
}

describeIf(MESH_VIEW, "3D editor - image planes", () => {
    afterEach(() => { releaseAllMeshes(); host.textures = new Map() })

    test("the picture button opens the panel, inside the editor and readable", () => {
        mountWithPicture()
        flyoutRow("mesh-editor-planes")
        settle()
        expectElement("mesh-editor-planes-panel").toBeVisible()
        expectElement("mesh-editor-planes-panel").toBeInsideOf("editor-host")
        expectElement("mesh-editor-planes-front").toBeVisible()
        expectElement("mesh-editor-planes-picture-toggle").toBeVisible()
        auditLayout("mesh-editor-planes-panel")
    })

    test("pinning a picture writes the node's planes, turns to Front and draws it behind the mesh", () => {
        mountWithPicture()
        pin("front")
        expect(planesParam().front).toMatchObject({ image: "img1", height: 2 })
        expect(state().camera).toMatchObject({ yaw: 0, pitch: 0, ortho: true })
        expect(state().planes).toBe(1)
        flyoutRow("mesh-editor-planes")
        settle()
        expectElement("mesh-editor-planes-height").toBeVisible()
        expectElement("mesh-editor-planes-height").toBeInsideOf("mesh-editor-planes-panel")
        // The property kit's rows: one value column, a field a row.
        const fields = ["mesh-editor-planes-height", "mesh-editor-planes-across", "mesh-editor-planes-up", "mesh-editor-planes-opacity"].map(getRect)
        for (const f of fields) expect(Math.abs(f.x - fields[0].x)).toBeLessThan(1)
        // No key marks in a tool's panel, so no empty slot: a field runs to
        // the panel's padding, as the picture choice above it does.
        const panel = getRect("mesh-editor-planes-panel"), picture = getRect("mesh-editor-planes-picture-toggle")
        for (const f of fields) expect(Math.abs(f.x + f.width - (picture.x + picture.width))).toBeLessThan(1)
        expect(panel.x + panel.width - (picture.x + picture.width)).toBeLessThan(20)
        expectElement("mesh-editor-planes-flip-row-switch").toBeInsideOf("mesh-editor-planes-panel")
        for (let i = 1; i < fields.length; i++) expect(fields[i].y).toBeGreaterThanOrEqual(fields[i - 1].y + fields[i - 1].height)
        expect(getText("mesh-editor-planes-height-text")).toBe("2.00 m")
        expectElement("mesh-editor-planes-height-text").toMeetWCAG("AA", "mesh-editor-planes-panel")
        expect(auditLayout("mesh-editor-planes-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    // An image plane is framed when it first shows.
    test("pinned close up, the camera frames the whole plane and the mesh as the plane first shows", () => {
        mountWithPicture()
        const id = peekMesh()
        // Close in on the cube: a 2 m plane would not fit.
        host.editor!.viewRef.current!.setCamera({ yaw: 30, pitch: 20, distance: 1.4, target: [0, 0.5, 0] })
        settle()
        pin("front")
        expect(state().planes).toBe(1)
        expect(state().camera).toMatchObject({ yaw: 0, pitch: 0, ortho: true })
        // The square picture 2 m tall stands on the ground: x -1..1, y 0..2.
        const r = getRect("mesh-editor-viewport")
        const corners = [frontPoint(id, -1, 0), frontPoint(id, 1, 0), frontPoint(id, -1, 2), frontPoint(id, 1, 2)]
        for (const c of corners) {
            expect(c.x).toBeGreaterThan(r.x)
            expect(c.x).toBeLessThan(r.x + r.width)
            expect(c.y).toBeGreaterThan(r.y)
            expect(c.y).toBeLessThan(r.y + r.height)
        }
        // Framed, not lost in the middle: the plane takes most of the height.
        expect(corners[0].y - corners[2].y).toBeGreaterThan(r.height * 0.5)
        // Red just inside its top edge.
        const top = pixelAt((corners[2].x + corners[3].x) / 2, corners[2].y + 6)
        expect(top.r - top.b).toBeGreaterThan(60)
    })

    // Pictures already in use are marked.
    test("a picture already on another view is marked in the list", () => {
        mountWithPicture()
        pin("front")
        flyoutRow("mesh-editor-planes")
        settle()
        click("mesh-editor-planes-side")
        click("mesh-editor-planes-picture-toggle")
        settle()
        expect(getText("mesh-editor-planes-picture-menu-option-img1-label")).toBe("Goblin Front (on Front)")
        expectElement("mesh-editor-planes-picture-menu-option-img1-label").toBeVisible()
        expectElement("mesh-editor-planes-picture-menu-option-img1-label").toNotBeTruncated()
        expectElement("mesh-editor-planes-picture-menu-option-img1-label").toMeetWCAG("AA")
        // On its own view it reads plain.
        click("mesh-editor-planes-picture-menu-option-none")
        settle()
        expect(planesParam().side).toBeUndefined()
        click("mesh-editor-planes-front")
        click("mesh-editor-planes-picture-toggle")
        settle()
        expect(getText("mesh-editor-planes-picture-menu-option-img1-label")).toBe("Goblin Front")
    })

    test("the plane shows red over the backdrop above the mesh, half see-through, and only in its view", () => {
        mountWithPicture()
        const id = peekMesh()
        pin("front")
        settle()
        // Above the cube, as the pin framed it; then the backdrop there, the
        // plane undone (the camera stays).
        const b = magerie.mesh!.info(id)!.bounds!
        const at = frontPoint(id, (b.min[0] + b.max[0]) / 2, b.max[1] + 0.3)
        const after = pixelAt(at.x, at.y)
        host.log!.undo()
        settle()
        expect(state().planes).toBe(0)
        const before = pixelAt(at.x, at.y)
        host.log!.redo()
        settle()
        expect(state().planes).toBe(1)
        // Half see-through red: red climbs, green and blue keep about half.
        expect(after.r - before.r).toBeGreaterThan(60)
        expect(after.g).toBeLessThan(before.g + 4)
        // Orbit away: a perspective view draws no plane.
        dragIn(centre(), 60, 0, 0, magerie.Modifier.Alt)
        settle()
        expect(state().camera.ortho).toBe(false)
        expect(state().planes).toBe(0)
    })

    test("the plane is never picked: a click on it alone selects nothing", () => {
        mountWithPicture()
        const id = peekMesh()
        const at = frontPointFront(id)
        pin("front")
        clickIn({ x: at.x, y: at.y })
        settle()
        expect(state().objectSelected).toBe(false)
    })

    test("one undo step takes the plane away; None clears it", () => {
        mountWithPicture()
        pin("front")
        expect(state().planes).toBe(1)
        host.log!.undo()
        flushAll()
        settle()
        expect(planesParam().front).toBeUndefined()
        expect(state().planes).toBe(0)
        host.log!.redo()
        flushAll()
        settle()
        expect(state().planes).toBe(1)
        flyoutRow("mesh-editor-planes")
        settle()
        click("mesh-editor-planes-picture-toggle")
        settle()
        click("mesh-editor-planes-picture-menu-option-none")
        settle()
        expect(planesParam().front).toBeUndefined()
        expect(state().planes).toBe(0)
    })

    // The bug: the Flip toggle did nothing. The Switch took no click (no
    // onPressSelf, no pressable row), and every test set the param. These
    // click the control on screen, as a hand does.
    test("a click on Flip flips the Front plane left for right on screen, one undo step", () => {
        mountWithPicture(halvesPicture)
        const id = peekMesh()
        host.editor!.viewRef.current!.setCamera({ yaw: 0, pitch: 0, ortho: true })
        settle()
        const b = magerie.mesh!.info(id)!.bounds!
        pin("front")
        // Where they land as the pin framed the plane.
        const left = frontPoint(id, -0.3, b.max[1] + 0.3)
        const right = frontPoint(id, 0.3, b.max[1] + 0.3)
        const redness = (p: { x: number; y: number }) => { const c = pixelAt(p.x, p.y); return c.r - c.b }
        // Unflipped: red on the left, blue on the right.
        expect(redness(left)).toBeGreaterThan(40)
        expect(redness(right)).toBeLessThan(-40)
        flyoutRow("mesh-editor-planes")
        settle()
        expectElement("mesh-editor-planes-flip-row-switch").toBeVisible()
        expectElement("mesh-editor-planes-flip-row-switch").toBeInsideOf("mesh-editor-planes-panel")
        click("mesh-editor-planes-flip-row-switch")
        settle()
        expect(planesParam().front).toMatchObject({ flip: true })
        pressKey("Escape", "Escape")
        settle()
        expect(redness(left)).toBeLessThan(-40)
        expect(redness(right)).toBeGreaterThan(40)
        host.log!.undo()
        flushAll()
        settle()
        expect(planesParam().front).toMatchObject({ flip: false })
        expect(redness(left)).toBeGreaterThan(40)
    })

    test("Flip takes a click on its label too, and in the perspective view after an orbit", () => {
        mountWithPicture()
        pin("front")
        dragIn(centre(), 60, 0, 0, magerie.Modifier.Alt)
        settle()
        expect(state().camera.ortho).toBe(false)
        flyoutRow("mesh-editor-planes")
        settle()
        click("mesh-editor-planes-flip-row-switch")
        settle()
        expect(planesParam().front).toMatchObject({ flip: true })
        // The label's end of the row, away from the pill.
        const row = getRect("mesh-editor-planes-flip-row")
        clickAt(row.x + 12, row.y + row.height / 2)
        settle()
        expect(planesParam().front).toMatchObject({ flip: false })
    })

    test("a Side plane shows in the side view, not the front one", () => {
        mountWithPicture()
        pin("side")
        expect(planesParam().side).toMatchObject({ image: "img1" })
        expect(state().camera).toMatchObject({ yaw: 90, pitch: 0, ortho: true })
        expect(state().planes).toBe(1)
        host.editor!.viewRef.current!.setCamera({ yaw: 0, pitch: 0, ortho: true })
        settle()
        expect(state().planes).toBe(0)
    })
}, { platformGated: !MESH_VIEW })

// #1266 is a Mac layout: the panels open on the right, where the view's
// name flashes. Windows swaps the title bar's sides, so the planes panel
// opens on the left (x 15..295) and the name stays on the right (x 1205):
// nothing there to paint over.
const NAME_OVER_PANEL = MESH_VIEW && magerie.platform === "macos"

describeIf(NAME_OVER_PANEL, "3D editor - image planes: the view's name under the panel", () => {
    afterEach(() => { releaseAllMeshes(); host.textures = new Map() })

    // #1266: pinning turns the camera, and the view's name flashed over the
    // open panel (a later sibling paints over a fixed Popover).
    test("the view's name that flashes as the camera turns stays under the open panel", () => {
        mountWithPicture()
        flyoutRow("mesh-editor-planes")
        settle()
        click("mesh-editor-planes-picture-toggle")
        settle()
        click("mesh-editor-planes-picture-menu-option-img1")
        settle()
        expect(getText("mesh-editor-view-name")).toBe("Front")
        const name = getRect("mesh-editor-view-name"), panel = getRect("mesh-editor-planes-panel")
        console.log(`view name ${JSON.stringify(name)}, panel ${JSON.stringify(panel)}`)
        // Liveness: the flash lands inside the panel, else the claim is free.
        expect(name.x >= panel.x && name.x + name.width <= panel.x + panel.width && name.y >= panel.y && name.y + name.height <= panel.y + panel.height).toBe(true)
        magerie.forceRender()
        let brightest = 0
        for (let x = name.x; x < name.x + name.width; x += 1) {
            const p = pixelAt(x, name.y + name.height / 2)
            brightest = Math.max(brightest, p.r + p.g + p.b)
        }
        // The name's ink is near white; the panel's grounds stay dark.
        expect(brightest).toBeLessThan(450)
    })
}, { platformGated: !NAME_OVER_PANEL })

function peekMesh(): string {
    return peekMeshForNode("m1")!
}

/** A point 0.3 m above the cube's top, in its middle, in the Front view. */
function frontPointFront(meshId: string): { x: number; y: number } {
    host.editor!.viewRef.current!.setCamera({ yaw: 0, pitch: 0, ortho: true })
    settle()
    const b = magerie.mesh!.info(meshId)!.bounds!
    return frontPoint(meshId, (b.min[0] + b.max[0]) / 2, b.max[1] + 0.3)
}
