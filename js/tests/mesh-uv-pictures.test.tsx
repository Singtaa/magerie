// The UV Editor on a mesh with more than one picture
// (docs/design/3d-material-slots.md section 6): it lies over one picture at a
// time with the islands of every slot that draws with it, goes to a selected
// face's picture, and lists them in a chip. Three planes here, skin, hair and
// face: skin and face on the red picture, hair on the blue. Skin takes the
// low left quarter, face the high right, hair the whole square, so hair's
// island lies over both of theirs.

import { describeIf, test, expect, afterEach, click, expectElement, auditLayout, elementExists, getRect, getText, pixelAt, readTexture } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import type { MeshElements, MeshViewElement, MeshViewState } from "../src/magerie"
import { MESH_VIEW, host, mountBoard, openEditor, settle, state, view, clickIn, dragIn, flyoutRow, openMenu, menuIndex, closeMenu } from "./mesh-editor-harness"

const SKIN = 0, HAIR = 1, FACE = 2
const LOW = [0.25, 0.25] as const, HIGH = [0.75, 0.75] as const, APART = [0.75, 0.25] as const

function picture(r: number, g: number, b: number): string {
    const px = new Uint8Array(8 * 8 * 4)
    for (let i = 0; i < px.length; i += 4) px.set([r, g, b, 255], i)
    return magerie.gpu!.createTextureFromRGBA(px, 8, 8)
}

const uvView = () => magerie.findElementByTestId("mesh-editor-uv-view") as unknown as MeshViewElement
const uv = (): NonNullable<MeshViewState["uv"]> => uvView().viewState()!.uv!

/** A UV point on screen, through the UV Editor's centre and reach. */
function onScreen([u, v]: readonly [number, number]): { x: number; y: number } {
    const r = getRect("mesh-editor-uv-view")
    const s = uv()
    const k = Math.min(r.width, r.height) / (2 * s.reach)
    return { x: r.x + r.width / 2 + (u - s.centre[0]) * k, y: r.y + r.height / 2 - (v - s.centre[1]) * k }
}

function apply(meshId: string, op: Parameters<NonNullable<typeof magerie.mesh>["apply"]>[1]): void {
    if (magerie.mesh!.apply(meshId, op) === null) throw new Error(magerie.mesh!.lastError())
}

const facesOf = (meshId: string, part: number): MeshElements["faces"] => magerie.mesh!.elements(meshId)!.faces.filter(f => (f.part ?? 0) === part)
const uvsOf = (meshId: string, part: number) => facesOf(meshId, part).map(f => f.uvs)

/** Selects a part's faces outside the UV Editor, as a click in the 3D view does. */
function select(meshId: string, ...parts: number[]): void {
    apply(meshId, { op: "select", faces: parts.flatMap(p => facesOf(meshId, p).map(f => f.id)) })
    view().noteSelection()
    settle()
}

/** The three planes on their slots (a fourth, cap, with a fourth picture
 *  named), the editor and the UV Editor open. */
function openPictures(pictures: Array<string | undefined>, nodes: Graph["nodes"] = [], wires: Graph["connections"] = []): string {
    if (pictures[0]) host.textures.set("m1", pictures[0])
    host.slotTextures.set("m1", [undefined, ...pictures.slice(1)])
    const meshId = mountBoard("m1", nodes, wires, true)
    apply(meshId, { op: "primitive", shape: "plane" })
    for (let i = 1; i < pictures.length; i++) apply(meshId, { op: "primitive", shape: "plane", add: true, beside: true, part: "new" })
    apply(meshId, { op: "slots", set: ["skin", "hair", "face", "cap"].slice(0, pictures.length).map((name, slot) => ({ slot, name })) })
    apply(meshId, { op: "parts", set: pictures.map((_, p) => ({ part: p, slot: p })) })
    const rects: Array<[number, number, number, number]> = [[0.05, 0.05, 0.45, 0.45], [0, 0, 1, 1], [0.55, 0.55, 0.95, 0.95]]
    rects.forEach((rect, p) => apply(meshId, { op: "uv", projection: "box", faces: facesOf(meshId, p).map(f => f.id), rect }))
    apply(meshId, { op: "select", faces: [] })
    openEditor()
    flyoutRow("mesh-editor-uv")
    settle()
    return meshId
}

const chipName = () => getText("mesh-editor-uv-picture-name")

function list(): string[] {
    click("mesh-editor-uv-picture-open")
    settle()
    const rows: string[] = []
    for (let i = 0; elementExists(`context-menu-item-${i}-label`); i++) rows.push(getText(`context-menu-item-${i}-label`))
    return rows
}

function choose(name: string): void {
    list()
    click(`context-menu-item-${menuIndex(name)}`)
    settle()
}

describeIf(MESH_VIEW, "3D editor - the UV Editor's pictures", () => {
    let red: string, blue: string
    const both = () => {
        red = picture(220, 30, 30)
        blue = picture(30, 30, 220)
    }
    afterEach(() => {
        for (const id of [red, blue]) if (id) magerie.gpu!.releaseTexture(id)
        red = blue = ""
        host.textures = new Map()
        host.slotTextures = new Map()
        releaseAllMeshes()
    })
    const colourAt = (at: readonly [number, number]) => {
        const p = onScreen(at)
        const c = pixelAt(p.x, p.y)
        return c.r > c.b * 2 ? "red" : c.b > c.r * 2 ? "blue" : "neither"
    }

    test("opens on the first picture with the islands of every slot on it, and no other slot's", () => {
        both()
        const meshId = openPictures([red, blue, red])
        expect(chipName()).toBe("Picture 1")
        expect([LOW, HIGH, APART].map(colourAt)).toEqual(["red", "red", "red"])
        // Hair's island covers all three points: a click finds skin and face
        // in their quarters, and nothing where only hair lies.
        clickIn(onScreen(LOW))
        settle()
        expect(state().selected).toEqual(facesOf(meshId, SKIN).map(f => f.id))
        clickIn(onScreen(HIGH))
        settle()
        expect(state().selected).toEqual(facesOf(meshId, FACE).map(f => f.id))
        clickIn(onScreen(APART))
        settle()
        expect(state().selected).toEqual([])
        expectElement("mesh-editor-uv-picture").toBeVisible()
        expectElement("mesh-editor-uv-picture").toBeInsideOf("mesh-editor-uv-view")
        expectElement("mesh-editor-uv-picture-name").toMeetWCAG("AA", "mesh-editor-uv-picture")
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a selected face brings its picture; one that reaches the picture shown leaves it", () => {
        both()
        const meshId = openPictures([red, blue, red])
        select(meshId, HAIR)
        // Hair alone draws with it: the picture has the material's name.
        expect(chipName()).toBe("hair")
        expect(uv().box!.uv.map(n => Math.round(n))).toEqual([0, 0, 1, 1])
        select(meshId, SKIN, HAIR)
        expect(chipName()).toBe("hair")
        select(meshId, SKIN, FACE)
        expect(chipName()).toBe("Picture 1")
        // Nothing selected: it stays where it is.
        select(meshId, HAIR)
        select(meshId)
        expect(chipName()).toBe("hair")
        expect(colourAt(APART)).toBe("blue")
    })

    test("the list has one entry a picture, ticks the one shown, and choosing one is no undo step and keeps the selection", () => {
        both()
        const meshId = openPictures([red, blue, red])
        select(meshId, SKIN)
        const steps = host.log!.getState().undoCount, hash = magerie.mesh!.info(meshId)!.hash
        expect(list()).toEqual(["Picture 1", "hair"])
        closeMenu()
        choose("hair")
        expect(chipName()).toBe("hair")
        expect(colourAt(APART)).toBe("blue")
        expect(host.log!.getState().undoCount).toBe(steps)
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(magerie.mesh!.info(meshId)!.parts!.filter(p => p.selected > 0).map(p => p.part)).toEqual([SKIN])
        // The selection lies on the other picture: no box here to drag.
        expect(uv().box).toBeUndefined()
        expect(openMenu(onScreen(APART))).toEqual(["Unwrap", "Pack", "Add Layout to Picture", "Frame All"])
    })

    test("a drag, Unwrap and Pack move only the islands shown", () => {
        both()
        const meshId = openPictures([red, blue, red])
        select(meshId, SKIN, HAIR, FACE)
        const hair = uvsOf(meshId, HAIR), skin = uvsOf(meshId, SKIN)
        const r = getRect("mesh-editor-uv-view")
        const perUV = Math.min(r.width, r.height) / (2 * uv().reach)
        expect(chipName()).toBe("Picture 1")
        dragIn(onScreen(LOW), 0.03 * perUV, 0)
        settle()
        // Every face is selected: skin's went, hair's, under it, did not.
        expect(uvsOf(meshId, SKIN)[0]![0][0] - skin[0]![0][0]).toBeCloseTo(0.03, 2)
        expect(uvsOf(meshId, HAIR)).toEqual(hair)
        select(meshId)
        for (const row of ["Pack", "Unwrap"]) {
            // Out of its place first: Pack and Unwrap put it back at one spot.
            apply(meshId, { op: "uvTransform", faces: facesOf(meshId, SKIN).map(f => f.id), matrix: [1, 0, 0, 1, 0.02, 0.02] })
            const before = uvsOf(meshId, SKIN)
            openMenu(onScreen(APART))
            click(`context-menu-item-${menuIndex(row)}`)
            settle()
            expect(uvsOf(meshId, SKIN)).not.toEqual(before)
            expect(uvsOf(meshId, HAIR)).toEqual(hair)
        }
    })

    test("Add Layout to Picture outlines the islands shown, on the picture of a further slot", () => {
        const image = createGraphNode({ type: "image", x: 200, y: 400, id: "hair-pic", label: "Hair Paint" })
        const material = createGraphNode({ type: "material", x: 450, y: 400, id: "hair-mat" })
        both()
        openPictures([red, blue, red], [image, material], [
            { id: "w1", fromNodeId: "hair-pic", fromPortId: "out-image", toNodeId: "hair-mat", toPortId: "in-albedo" },
            { id: "w2", fromNodeId: "hair-mat", fromPortId: "out-material", toNodeId: "m1", toPortId: "in-material-2" },
        ])
        const layers = () => ((host.graph!.nodes.find(n => n.id === "hair-pic")!.params as { layers?: Array<{ name: string }> }).layers ?? []).filter(l => l.name === "UV Layout")
        choose("hair")
        openMenu(onScreen(APART))
        click(`context-menu-item-${menuIndex("Add Layout to Picture")}`)
        settle()
        expect(getText("mesh-editor-notice-text")).toBe("UV Layout added to Hair Paint")
        expect(layers()).toHaveLength(1)
        // Skin and face have nothing wired: one Image and one Material serve both.
        const nodes = host.graph!.nodes.length
        choose("Picture 1")
        openMenu(onScreen(APART))
        click(`context-menu-item-${menuIndex("Add Layout to Picture")}`)
        settle()
        expect(host.graph!.nodes.length).toBe(nodes + 2)
        expect(host.graph!.connections.filter(c => c.toNodeId === "m1").map(c => c.toPortId.replace("m1-", "")).sort()).toEqual(
            ["in-material", "in-material-2", "in-material-3"])
        expect(layers()).toHaveLength(1)
    })

    test("the outlines Add Layout draws are the named slots' alone", () => {
        both()
        const meshId = openPictures([red, blue, red])
        // Opaque pixels in the band where only hair's outline runs (the picture's edge).
        const ink = (slots?: number[]) => {
            const made = magerie.mesh!.uvLayout(meshId, { width: 64, height: 64, slots })!
            const px = readTexture(made.textureId).channel("a")
            magerie.gpu!.releaseTexture(made.textureId)
            let edge = 0, inner = 0
            for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
                if (px[y * 64 + x] < 128) continue
                if (Math.min(x, y, 63 - x, 63 - y) < 2) edge++
                else inner++
            }
            return [edge > 0, inner > 0]
        }
        expect([ink(), ink([HAIR]), ink([SKIN, FACE])]).toEqual([[true, true], [true, false], [false, true]])
    })

    test("one picture on every slot, or none on any: the whole layout and no chip", () => {
        both()
        for (const one of [red, undefined]) {
            const meshId = openPictures([one, one, one])
            expect(elementExists("mesh-editor-uv-picture")).toBe(false)
            expect(uv().checker).toBe(!one)
            clickIn(onScreen(APART))
            settle()
            expect(state().selected).toEqual(facesOf(meshId, HAIR).map(f => f.id))
            clickIn(onScreen(HIGH))
            settle()
            expect(state().selected).toEqual(facesOf(meshId, FACE).map(f => f.id))
            host.textures = new Map()
            releaseAllMeshes()
        }
    })

    test("Add Layout with one picture, not the first slot's: every island, onto that picture", () => {
        const image = createGraphNode({ type: "image", x: 200, y: 400, id: "hair-pic", label: "Hair Paint" })
        const material = createGraphNode({ type: "material", x: 450, y: 400, id: "hair-mat" })
        both()
        openPictures([undefined, blue, undefined], [image, material], [
            { id: "w1", fromNodeId: "hair-pic", fromPortId: "out-image", toNodeId: "hair-mat", toPortId: "in-albedo" },
            { id: "w2", fromNodeId: "hair-mat", fromPortId: "out-material", toNodeId: "m1", toPortId: "in-material-2" },
        ])
        const mesh = magerie.mesh!, draw = mesh.uvLayout
        let asked: number[] | undefined
        mesh.uvLayout = (id, options) => {
            asked = options.slots
            return draw.call(mesh, id, options)
        }
        try {
            openMenu(onScreen(APART))
            click(`context-menu-item-${menuIndex("Add Layout to Picture")}`)
            settle()
        } finally {
            mesh.uvLayout = draw
        }
        expect(getText("mesh-editor-notice-text")).toBe("UV Layout added to Hair Paint")
        expect([...asked!].sort()).toEqual([SKIN, HAIR, FACE])
        expect(host.graph!.nodes.length).toBe(3)
    })

    // A prop on its stand: the picture on the prop, a plain colour under it.
    test("one picture beside slots with none: the whole layout over the picture, no chip", () => {
        both()
        const meshId = openPictures([undefined, blue, undefined])
        expect(elementExists("mesh-editor-uv-picture")).toBe(false)
        expect(uv().checker).toBe(false)
        expect(colourAt(APART)).toBe("blue")
        clickIn(onScreen(APART))
        settle()
        expect(state().selected).toEqual(facesOf(meshId, HAIR).map(f => f.id))
        // The plain slots' islands are here too: their selection has its box.
        for (const [part, low] of [[SKIN, 0.05], [FACE, 0.55]]) {
            select(meshId, part)
            expect(uv().box!.uv[0]).toBeCloseTo(low, 1)
            expect(uv().checker).toBe(false)
        }
    })

    test("beside more than one picture, the slots with none are the last entry, over the checker", () => {
        both()
        openPictures([undefined, blue, red])
        // The pictures come first, though a plain slot is the mesh's first.
        expect(chipName()).toBe("hair")
        expect(uv().checker).toBe(false)
        expect(list()).toEqual(["hair", "face", "skin"])
        closeMenu()
        choose("skin")
        expect(uv().checker).toBe(true)
        // Two plain slots share the entry.
        click("mesh-editor-done")
        settle()
        releaseAllMeshes()
        openPictures([undefined, blue, red, undefined])
        expect(list()).toEqual(["hair", "face", "No Picture"])
    })
})
