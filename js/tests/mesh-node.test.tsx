// The Mesh node on the board (docs/design/3d-mesh.md section 8, phase 1):
// a new node is a Cube drawn by the GPU mesh pass; the title pill's chip
// opens the primitive list south of it, with an icon per row; picking one
// replaces the mesh, with a prompt only for edited work (each row of the
// table in 8.3, by clicks); the replace is one undo step, the origin with it.

import React from "react"
import {
    describe, describeIf, test, expect, afterEach, expectElement, mountTestHarness, flushAll, click, pressKey,
    getRect, getText, auditLayout, pixelAt, elementExists,
} from "./framework"
import type { ActionLog } from "../src/actions"
import { registerUiIcons } from "../src/components"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode, calculateNodeMinSize, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import { peekMeshForNode, releaseAllMeshes, noteMeshChanged } from "../src/mesh"
import type { MeshOrigin } from "../src/magerie"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "../src/pipeline/nativeOutputCodec"
import { createMockContext } from "./test-helpers"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph } from "../src/node-graph/types"

// The renderers with the mesh view pass: Metal and D3D11 (D2DRenderer+Mesh.cpp).
const MESH_VIEW = typeof magerie !== "undefined" && (magerie.platform === "macos" || magerie.platform === "windows")

/** The app's wiring (useGraphActions): param writes and mesh steps share one log. */
const host: { log: ActionLog | null } = { log: null }
let mountedId = ""

function Board({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.log = actionLog
    return <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)}
        initialViewport={{ x: 0, y: 0, scale: 1 }} withTooltips />
}

function originOf(id: string): MeshOrigin | undefined {
    const meshId = peekMeshForNode(id)
    return meshId ? magerie.mesh!.info(meshId)!.origin : undefined
}

function mountMesh(id: string, options: { label?: string } = {}): string {
    const node = createGraphNode({ type: "mesh", x: 60, y: 60, id, label: options.label ?? "Tower" })
    const graph: Graph = { nodes: [node], connections: [] }
    // The app registers its icons at boot (src/index.tsx); the harness does not.
    registerUiIcons()
    mountTestHarness(<Board initial={graph} />)
    flushAll()
    const meshId = peekMeshForNode(id)
    expect(meshId === undefined ? "no mesh" : "mesh").toBe("mesh")
    mountedId = id
    return meshId!
}

const faces = (meshId: string) => magerie.mesh!.info(meshId)!.faces

function openPrimitives(id: string): void {
    click(`node-${id}`)
    flushAll()
    click(`mesh-primitive-chip-${id}`)
    flushAll()
}

function pick(id: string, shape: string): void {
    openPrimitives(id)
    click(`node-dropdown-option-${shape}`)
    flushAll()
}

/** Work that is no primitive any more: the cube with one vertex moved. */
function editByHand(meshId: string): void {
    magerie.mesh!.apply(meshId, { op: "transform", verts: [magerie.mesh!.elements(meshId)!.verts[0].id], translate: [0, 0.3, 0] })
    // An edit from outside the board (an agent) says so, as the app's edit path does.
    noteMeshChanged(mountedId)
    flushAll()
    expect(originOf(mountedId)).toEqual({ kind: "edited" })
}

describe("mesh node - definition", () => {
    afterEach(() => releaseAllMeshes())

    test("type, 3D category, Material and Mesh inputs, one Mesh output, a Cube to start, user-sized like Image", () => {
        const def = getNodeRegistry().get("mesh")!
        expect(def === undefined ? "unregistered" : `${def.displayName} ${def.category}`).toBe("Mesh 3D")
        expect(def.getDefaultParams()).toEqual({})
        // Material 2 to 8 show only for a mesh of more slots (mesh-slot-draw.test.tsx).
        expect(def.ports.inputs.filter(p => !p.visibleWhen)).toEqual([{ id: "in-material", name: "Material", type: "material" }, { id: "in-mesh", name: "Mesh", type: "mesh" }])
        expect(def.ports.outputs).toEqual([{ id: "out-mesh", name: "Mesh", type: "mesh" }])
        expect(`${def.capabilities?.userSized} ${def.capabilities?.rotates ?? false}`).toBe("true false")
        expect(calculateNodeMinSize("mesh")).toEqual({ width: 120, height: 120 })
        expect(`${def.width}x${def.height}`).toBe("240x240")
    })

    test("its output is a snapshot of the node's mesh that survives the native round trip, and is freed", async () => {
        const def = getNodeRegistry().get("mesh")!
        const before = magerie.mesh!.snapshotCount()
        const outs = await def.execute(def.getDefaultParams(), createMockContext({ nodeId: "mesh-exec-1" }))
        const out = outs[0].output
        expect(out.type === "mesh" && out.handle.startsWith("mesh_") ? "snapshot" : JSON.stringify(out)).toBe("snapshot")
        const native = encodeNodeOutputToNative(outs[0])
        expect(`${native[0].handleKind} ${native[0].handleId === (out as { handle: string }).handle}`).toBe("mesh true")
        const back = translateNativeOutputToNodeOutput(native[0], "mesh")
        expect(back).toEqual(out)
        expect(magerie.mesh!.snapshotCount() - before).toBe(1)
        magerie.mesh!.releaseSnapshot((out as { handle: string }).handle)
        expect(magerie.mesh!.snapshotCount() - before).toBe(0)
    })
})

describe("mesh node - the primitive pill", () => {
    afterEach(() => releaseAllMeshes())

    test("the chip sits in the selected node's pill and opens six primitives with icons, south of the pill", () => {
        mountMesh("m1")
        // Unselected: no pill, no chip.
        expect(elementExists("mesh-primitive-chip-m1")).toBe(false)
        click("node-m1")
        flushAll()
        expectElement("mesh-primitive-chip-m1").toBeVisible()
        expectElement("mesh-primitive-chip-icon-m1").toBeInsideOf("node-title-pill-m1")
        click("mesh-primitive-chip-m1")
        flushAll()
        expectElement("node-dropdown").toBeVisible()
        const chip = getRect("mesh-primitive-chip-m1")
        const list = getRect("node-dropdown")
        expect(list.y >= chip.y + chip.height ? "south" : `list top ${list.y}, chip bottom ${chip.y + chip.height}`).toBe("south")
        for (const shape of ["cube", "sphere", "cylinder", "cone", "torus", "plane"]) {
            expectElement(`node-dropdown-option-${shape}-icon`).toBeVisible()
            expectElement(`node-dropdown-option-${shape}-icon`).toBeInsideOf(`node-dropdown-option-${shape}`)
            expectElement(`node-dropdown-option-${shape}-label`).toNotBeTruncated()
        }
        expect(getText("node-dropdown-option-torus-label")).toBe("Torus")
        expectElement("node-dropdown").toMeetWCAG("AA")
        expect(auditLayout("node-dropdown").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a primitive is replaced at once (no prompt), and one undo brings the cube back", () => {
        const meshId = mountMesh("m2")
        const log = host.log!
        expect(faces(meshId)).toBe(6)
        pick("m2", "sphere")
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(faces(meshId)).toBe(288)
        // Picking again from a primitive still asks nothing.
        pick("m2", "plane")
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(faces(meshId)).toBe(1)
        log.undo()
        flushAll()
        expect(faces(meshId)).toBe(288)
        log.undo()
        flushAll()
        expect(faces(meshId)).toBe(6)
        expect(log.getActionsByScope("node:m2").map(a => a.kind)).toEqual(["mesh-edit", "mesh-edit"])
        expect(originOf("m2")).toMatchObject({ kind: "primitive", shape: "cube" })
    })

    test("an empty mesh is replaced at once", () => {
        const meshId = mountMesh("m3")
        magerie.mesh!.apply(meshId, { op: "clear" })
        noteMeshChanged("m3")
        flushAll()
        expect(`${faces(meshId)} ${originOf("m3")!.kind}`).toBe("0 empty")
        pick("m3", "torus")
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(faces(meshId)).toBe(288)
    })

    test("edited work asks first; Cancel keeps it, Enter does not confirm", () => {
        const meshId = mountMesh("m4", { label: "Teapot" })
        editByHand(meshId)
        const hash = magerie.mesh!.info(meshId)!.hash
        pick("m4", "sphere")
        expectElement("confirm-dialog").toBeVisible()
        expect(getText("confirm-dialog-title")).toBe("Replace this mesh?")
        expect(getText("confirm-dialog-message")).toBe("Your edits to \"Teapot\" will be replaced by a Sphere.")
        expect(getText("confirm-dialog-confirm-label")).toBe("Replace")
        expect(getText("confirm-dialog-cancel-label")).toBe("Cancel")
        expectElement("confirm-dialog").toMeetWCAG("AA")
        // Enter is no reflex here: the prompt stays and nothing is replaced.
        pressKey("Enter", "Enter")
        flushAll()
        expectElement("confirm-dialog").toBeVisible()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        click("confirm-dialog-cancel")
        flushAll()
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
    })

    test("Replace on edited work replaces it; one undo brings the edits and the prompt back", () => {
        const meshId = mountMesh("m5")
        const log = host.log!
        editByHand(meshId)
        const hash = magerie.mesh!.info(meshId)!.hash
        pick("m5", "cone")
        click("confirm-dialog-confirm")
        flushAll()
        expect(faces(meshId)).toBe(25)
        expect(originOf("m5")).toMatchObject({ kind: "primitive", shape: "cone" })
        // Now a primitive: the next pick asks nothing.
        pick("m5", "cube")
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(faces(meshId)).toBe(6)
        log.undo()
        log.undo()
        flushAll()
        expect(magerie.mesh!.info(meshId)!.hash).toBe(hash)
        expect(originOf("m5")).toEqual({ kind: "edited" })
        // The origin came back with the geometry: edited work asks again.
        pick("m5", "torus")
        expectElement("confirm-dialog").toBeVisible()
        click("confirm-dialog-cancel")
        flushAll()
    })
})

describeIf(MESH_VIEW, "mesh node - the preview", () => {
    afterEach(() => releaseAllMeshes())

    test("the body shows the mesh, drawn by the GPU pass, inside the node", () => {
        const meshId = mountMesh("m6")
        expectElement("mesh-preview-m6").toBeVisible()
        expectElement("mesh-preview-m6").toBeInsideOf("node-m6")
        expect(auditLayout("node-m6").filter(i => i.severity === "error")).toHaveLength(0)
        // The cube's middle is shaded surface, its corner the node's own card.
        const r = getRect("mesh-preview-m6")
        const middle = pixelAt(r.x + r.width / 2, r.y + r.height / 2)
        const corner = pixelAt(r.x + 3, r.y + 3)
        // The centre is the cube's dark right face (73 grey); the card is darker.
        const grey = Math.abs(middle.r - middle.g) <= 3 && Math.abs(middle.g - middle.b) <= 3 && middle.r >= corner.r + 20
        expect(`${grey ? "shaded" : JSON.stringify(middle)} ${JSON.stringify(corner) === JSON.stringify(middle) ? "flat" : "card"}`)
            .toBe("shaded card")
        expect(faces(meshId)).toBe(6)
    })

    test("a replace redraws the preview", () => {
        mountMesh("m7")
        const r = getRect("mesh-preview-m7")
        const centre = () => pixelAt(r.x + r.width / 2, r.y + r.height / 2)
        const cube = centre()
        pick("m7", "torus")
        // The torus's hole is at the middle: the card shows through.
        const torus = centre()
        expect(JSON.stringify(torus) === JSON.stringify(cube) ? "unchanged" : "redrawn").toBe("redrawn")
    })
}, { platformGated: !MESH_VIEW })
