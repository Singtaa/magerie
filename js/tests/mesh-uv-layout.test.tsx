// Add Layout to Picture (docs/design/3d-character-workflow.md, Set A 5),
// through the UV Editor's right-click menu: the mesh's UV outlines land as a
// new "UV Layout" layer on the Image node wired into its Material's Albedo,
// at that picture's size, on the lines the faces' UVs name, as one undo
// step; with nothing wired it makes the Image and Material first.

import {
    describeIf, test, expect, afterEach, click, getRect, getText, elementExists, expectElement, pressKey, primaryModifier, readTexture, type, flushAll, moveTo,
} from "./framework"
import { connectPorts } from "./node-graph-utils"
import { releaseAllMeshes } from "../src/mesh"
import { getPaintSession } from "../src/canvas"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import { MESH_VIEW, host, mountBoard, openEditor, settle, centre, menuIndex, openMenu, flyoutRow } from "./mesh-editor-harness"

const SIZE = 64

function wiredBoard(): string {
    const material = createGraphNode({ type: "material", x: 500, y: 80, id: "mat", label: "Skin" })
    const image = createGraphNode({ type: "image", x: 500, y: 400, id: "img", label: "Face Paint" })
    image.params = { ...image.params, canvasWidth: SIZE, canvasHeight: SIZE }
    const connections: Graph["connections"] = [
        { id: "c1", fromNodeId: "img", fromPortId: "out-image", toNodeId: "mat", toPortId: "in-albedo" },
        { id: "c2", fromNodeId: "mat", fromPortId: "out-material", toNodeId: "m1", toPortId: "in-material" },
    ]
    return mountBoard("m1", [material, image], connections)
}

function unwrapAndOpenUV(): void {
    openEditor()
    openMenu(centre())
    click(`context-menu-item-${menuIndex("UV")}`)
    settle()
    for (let i = 0; i < 12; i++) {
        if (elementExists(`context-menu-submenu-item-${i}-label`) && getText(`context-menu-submenu-item-${i}-label`) === "Unwrap") {
            click(`context-menu-submenu-item-${i}`)
            break
        }
    }
    settle()
    flyoutRow("mesh-editor-uv")
    settle()
}

function addLayout(): void {
    const r = getRect("mesh-editor-uv-view")
    openMenu({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
    click(`context-menu-item-${menuIndex("Add Layout to Picture")}`)
    settle()
}

function imageLayers(): Layer[] {
    return ((host.graph!.nodes.find(n => n.id === "img")!.params as { layers?: Layer[] }).layers) ?? []
}

/** Each native layer's opaque pixel count, bottom first. */
function inkPerLayer(): number[] {
    const session = getPaintSession("img")!
    const canvas = magerie.canvas!.get(session.canvasId)!
    return canvas.listLayers().map(id => readTexture(canvas.layerTextureId(id)).channel("a").filter(a => a > 128).length)
}

describeIf(MESH_VIEW, "3D editor - Add Layout to Picture", () => {
    afterEach(() => { releaseAllMeshes(); host.textures.clear() })

    test("adds the UV outlines as a UV Layout layer on the albedo's Image node, at its size, one undo step", () => {
        const meshId = wiredBoard()
        unwrapAndOpenUV()
        const before = imageLayers().length
        const activeId = () => (host.graph!.nodes.find(n => n.id === "img")!.params as { activeLayerId?: string }).activeLayerId
        const wasActive = activeId()
        addLayout()
        const layers = imageLayers()
        expect(layers.length).toBe(before + 1)
        // A guide: on top, locked, left out of the output
        // (merge-down-keeps-picture.test.tsx pins the output), and painting
        // stays on the layer it was on.
        const added = layers[layers.length - 1]
        expect([added.name, added.visible, added.guide, added.locked]).toEqual(["UV Layout", true, true, true])
        expect(activeId()).toBe(wasActive)
        expectElement("mesh-editor-notice").toBeVisible()
        expect(getText("mesh-editor-notice-text")).toBe("UV Layout added to Face Paint")

        // The new layer is the picture's size and carries the lines; the
        // pixel under a face's UV corner is inked, one inside its island clear.
        const session = getPaintSession("img")!
        const canvas = magerie.canvas!.get(session.canvasId)!
        const ids = canvas.listLayers()
        const ink = inkPerLayer()
        const top = ids[ink.findIndex(n => n > 0)]
        expect(ink.filter(n => n > 0)).toHaveLength(1)
        const tex = canvas.layerTextureId(top)
        expect(magerie.gpu!.getTextureSize(tex)).toEqual({ width: SIZE, height: SIZE })
        const px = readTexture(tex)
        const alphaAt = (u: number, v: number) => px.at(Math.min(SIZE - 1, Math.floor(u * SIZE)), Math.min(SIZE - 1, Math.floor((1 - v) * SIZE))).a
        const uvs = magerie.mesh!.elements(meshId)!.faces[0].uvs!
        const lo = [Math.min(...uvs.map(p => p[0])), Math.min(...uvs.map(p => p[1]))]
        const hi = [Math.max(...uvs.map(p => p[0])), Math.max(...uvs.map(p => p[1]))]
        // Along the island's bottom edge, its middle: on the line.
        const edgeU = (lo[0] + hi[0]) / 2
        expect(Math.max(alphaAt(edgeU, lo[1]), alphaAt(edgeU, lo[1] + 0.5 / SIZE), alphaAt(edgeU, lo[1] - 0.5 / SIZE))).toBeGreaterThan(128)
        expect(alphaAt((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2)).toBe(0)
        // Black lines.
        const i = px.channel("a").findIndex(a => a > 200)
        const line = px.at(i % SIZE, Math.floor(i / SIZE))
        expect(line.r + line.g + line.b).toBeLessThan(30)

        // One undo step takes the layer and its lines away; redo brings both back.
        pressKey("Escape", "Escape")
        settle()
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(imageLayers().some(l => l.name === "UV Layout")).toBe(false)
        expect(inkPerLayer().every(n => n === 0)).toBe(true)
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift)
        settle()
        expect(imageLayers().some(l => l.name === "UV Layout")).toBe(true)
        expect(inkPerLayer().filter(n => n > 0)).toHaveLength(1)
    })

    test("Add Layout again replaces the guide: one UV Layout layer, one more undo step", () => {
        wiredBoard()
        unwrapAndOpenUV()
        addLayout()
        const first = imageLayers().filter(l => l.name === "UV Layout")
        expect(first).toHaveLength(1)
        const nativeLayers = inkPerLayer().length
        const steps = host.log!.getState().undoCount
        addLayout()
        const layers = imageLayers().filter(l => l.name === "UV Layout")
        expect(layers).toHaveLength(1)
        expect(layers[0].id).toBe(first[0].id)
        expect(getText("mesh-editor-notice-text")).toBe("UV Layout updated on Face Paint")
        expect(inkPerLayer().length).toBe(nativeLayers)
        expect(inkPerLayer().filter(n => n > 0)).toHaveLength(1)
        expect(host.log!.getState().undoCount).toBe(steps + 1)
    })

    // With nothing wired, Add Layout makes what is missing. One undo step
    // takes it all back.
    test("with nothing wired it adds an Image and a Material, wires them to the Mesh, and puts the guide on the picture: one undo step", () => {
        mountBoard("m1", [], [], true)
        unwrapAndOpenUV()
        const steps = host.log!.getState().undoCount
        const nodesBefore = host.graph!.nodes.length
        addLayout()
        expect(getText("mesh-editor-notice-text")).toBe("Image and Material added, with the UV Layout")
        const g = host.graph!
        const material = g.nodes.find(n => n.type === "material")!
        const image = g.nodes.find(n => n.type === "image")!
        expect(g.nodes.length).toBe(nodesBefore + 2)
        const wired = (from: string, to: string, port: string) =>
            g.connections.some(c => c.fromNodeId === from && c.toNodeId === to && c.toPortId.endsWith(port))
        expect([wired(image.id, material.id, "in-albedo"), wired(material.id, "m1", "in-material")]).toEqual([true, true])
        // Left of the Mesh node, in a row: Image, Material, Mesh.
        const mesh = g.nodes.find(n => n.id === "m1")!
        expect(image.x < material.x && material.x + (material.width ?? 0) < mesh.x).toBe(true)
        const layers = ((image.params as { layers?: Layer[] }).layers) ?? []
        expect(layers.filter(l => l.guide && l.name === "UV Layout")).toHaveLength(1)
        expect(host.log!.getState().undoCount).toBeGreaterThan(steps)

        pressKey("Escape", "Escape")
        settle()
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(host.graph!.nodes.length).toBe(nodesBefore)
        expect(host.graph!.connections.length).toBe(0)
    })

    test("a Material with nothing in its Albedo gets just the Image, wired, with the guide", () => {
        const material = createGraphNode({ type: "material", x: 500, y: 80, id: "mat", label: "Skin" })
        mountBoard("m1", [material], [{ id: "c2", fromNodeId: "mat", fromPortId: "out-material", toNodeId: "m1", toPortId: "in-material" }])
        unwrapAndOpenUV()
        const steps = host.log!.getState().undoCount
        addLayout()
        expect(getText("mesh-editor-notice-text")).toBe("Image added, with the UV Layout")
        const g = host.graph!
        expect(g.nodes.filter(n => n.type === "material")).toHaveLength(1)
        const image = g.nodes.find(n => n.type === "image")!
        expect(g.connections.some(c => c.fromNodeId === image.id && c.toNodeId === "mat" && c.toPortId.endsWith("in-albedo"))).toBe(true)
        expect((((image.params as { layers?: Layer[] }).layers) ?? []).some(l => l.guide)).toBe(true)
        expect(host.log!.getState().undoCount).toBeGreaterThan(steps)
        // One undo takes the Image and its wire; the Material stays.
        pressKey("Escape", "Escape")
        settle()
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect([host.graph!.nodes.some(n => n.type === "image"), host.graph!.connections.map(c => c.id)]).toEqual([false, ["c2"]])
    })

    // Add Layout to Picture once said "No Picture to add it to" with the
    // Image -> Material -> Mesh all wired up. A wire dragged on the board
    // names its port with the node's id in front ("<id>-in-albedo"); the rule
    // matched only the bare id the test boards above use. Here the board is
    // made as a person makes it: Tab adds each node, the wires are dragged
    // from port to port.
    test("a board made by hand (Tab adds Image and Material, wires dragged): the layout lands on that Image", () => {
        mountBoard("m1", [], [], true)
        const add = (name: string, x: number, y: number) => {
            moveTo(x, y)
            magerie.setFocusByTestId("node-graph")
            flushAll()
            pressKey("Tab", "Tab")
            type("omni-search", name)
            pressKey("Enter", "Enter")
            settle()
            return host.graph!.nodes.find(n => n.type === name.toLowerCase())!
        }
        const image = add("Image", 700, 120)
        const material = add("Material", 420, 420)
        expect([image?.type, material?.type]).toEqual(["image", "material"])
        const port = (ports: Array<{ id: string }>, local: string) => ports.find(p => p.id === local || p.id.endsWith(`-${local}`))!.id
        expect(connectPorts(image.id, port(image.outputs, "out-image"), material.id, port(material.inputs, "in-albedo"))).toBe(true)
        settle()
        const mesh = host.graph!.nodes.find(n => n.id === "m1")!
        const matNow = host.graph!.nodes.find(n => n.id === material.id)!
        expect(connectPorts(matNow.id, port(matNow.outputs, "out-material"), mesh.id, port(mesh.inputs, "in-material"))).toBe(true)
        settle()
        // Liveness: both wires exist, in the shape the board gives them.
        const wires = host.graph!.connections.map(c => `${c.fromNodeId}:${c.fromPortId} > ${c.toNodeId}:${c.toPortId}`)
        expect(wires).toContain(`${image.id}:${image.id}-out-image > ${material.id}:${material.id}-in-albedo`)
        expect(wires).toContain(`${material.id}:${material.id}-out-material > m1:m1-in-material`)

        unwrapAndOpenUV()
        const layersOf = () => ((host.graph!.nodes.find(n => n.id === image.id)!.params as { layers?: Layer[] }).layers) ?? []
        const before = layersOf().length
        addLayout()
        expect(getText("mesh-editor-notice-text")).toBe(`UV Layout added to ${image.label || "Image"}`)
        expect(layersOf().length).toBe(before + 1)
        expect(layersOf().some(l => l.name === "UV Layout")).toBe(true)
    })
})
