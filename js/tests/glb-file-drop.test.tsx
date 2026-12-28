// A .glb dropped on the board: through the app's drop entry
// (magerie.injectFileDrop on the NodeGraph), not the import op. The drop makes
// a Mesh node named for the file, its mesh the file's (parts, skeleton,
// clips), one undo step; a file the board cannot take says so in a toast.
// The files are the stand-in of glb-standin.ts, written to a folder whose
// name has spaces, as a person's folders do: no private model is opened.

import React from "react"
import { describeIf, test, expect, mountTestHarness, fileDrop, fileDropAt, settle, getRect } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"
import { createGraphNode } from "../src/node-graph"
import { isWindowsPlatform } from "../src/utils"
import { peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { standinGlb, standinParts, manyMaterialGlb, STANDIN_PARTS, STANDIN_JOINTS } from "./glb-standin"

const HAS_DROP = typeof magerie.injectFileDrop === "function" && magerie.mesh !== undefined

let counter = 0
function folder(): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `glb drop ${Date.now()}-${counter++}`, "2026-11-15 glb", "bodies")
    magerie.fs.mkdir(dir, true)
    return dir
}
function writeBytes(path: string, bytes: ArrayBuffer): string {
    const w = magerie.fs.writeFileBuffer(path, bytes)
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

type AddNodes = Extract<NodeGraphAction, { type: "addNodes" }>
const addNodesOf = (log: NodeGraphAction[]): AddNodes[] => log.filter((a): a is AddNodes => a.type === "addNodes")

function mountBoard(log: NodeGraphAction[], nodes: GraphNode[] = []): void {
    mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes, connections: [] }} onAction={(a) => log.push(a)} />)
}

function failedToast(label: string): string | undefined {
    const entry = magerie.progress.getSnapshot().find(e => e.label === label)
    return entry?.error
}

describeIf(HAS_DROP, "a .glb dropped on the board", () => {
    test("on empty board, from a folder with spaces: a Mesh node named for the file, its mesh the file's parts, skeleton and clips, one undo step", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const path = writeBytes(magerie.fs.join(folder(), "villager body.glb"), standinGlb())
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("an addNodes action", () => addNodesOf(log).length > 0)
            const actions = addNodesOf(log)
            expect(actions.length).toBe(1)
            expect(actions[0].label).toBe("Import model")
            const node = actions[0].nodes.find(n => n.type === "mesh")!
            expect(node.label).toBe("villager body")
            const meshId = peekMeshForNode(node.id)!
            const info = magerie.mesh!.info(meshId)!
            expect(info.parts!.map(p => p.name)).toEqual(STANDIN_PARTS.map(p => p.name))
            expect(info.skeleton!.length).toBe(STANDIN_JOINTS.length + 1)
            expect(info.clips!.length).toBe(2)
            // The file is where the node starts: no mesh step to undo under the add.
            expect(magerie.mesh!.history(meshId)!.undo).toBe(0)
            expect(getRect(`node-${node.id}`).width).toBeGreaterThan(0)
        } finally {
            releaseAllMeshes()
        }
    })

    test("a 2-part Mesh exported and dropped back opens as a Mesh node with its 2 parts, not a Scene", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const made = magerie.mesh!.create()!
        try {
            magerie.mesh!.apply(made, { op: "primitive", shape: "cube" })
            expect(magerie.mesh!.apply(made, { op: "part", part: 2, faces: [4] })).not.toBeNull()
            const shape = (id: string) => magerie.mesh!.info(id)!.parts!.map(p => `${p.triangles} triangles in "${p.group}"`)
            expect(shape(made)).toEqual(["10 triangles in \"\"", "2 triangles in \"\""])
            // One root over the parts, named for the mesh: the file is one object.
            const bytes = magerie.mesh!.toGlb(made, "Box")!.bytes
            expect(magerie.scene!.probeGlb(bytes)!.roots).toBe(1)
            const path = writeBytes(magerie.fs.join(folder(), "two parts.glb"), bytes)
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("an addNodes action", () => addNodesOf(log).length > 0)
            const nodes = addNodesOf(log)[0].nodes
            expect(nodes.filter(n => n.type === "scene").length).toBe(0)
            const node = nodes.find(n => n.type === "mesh")!
            expect(node.label).toBe("two parts")
            // The root over them is no folder: each part comes back at the top.
            expect(shape(peekMeshForNode(node.id)!)).toEqual(shape(made))
        } finally {
            magerie.mesh!.release(made)
            releaseAllMeshes()
        }
    })

    test("on a node: a new Mesh node beside it, the node under it untouched", async () => {
        const log: NodeGraphAction[] = []
        const under = createGraphNode({ type: "mesh", x: 100, y: 100, id: "under" })
        mountBoard(log, [under])
        const path = writeBytes(magerie.fs.join(folder(), "cape.glb"), standinGlb())
        try {
            const r = getRect("node-under")
            fileDropAt(r.x + r.width / 2, r.y + r.height / 2, [path])
            await settle("an addNodes action", () => addNodesOf(log).length > 0)
            const made = addNodesOf(log)[0].nodes.filter(n => n.type === "mesh")
            expect(made.map(n => n.label)).toEqual(["cape"])
            expect(made[0].id).not.toBe("under")
            const underMesh = peekMeshForNode("under")
            if (underMesh !== undefined) expect(magerie.mesh!.info(underMesh)!.parts).toBeUndefined()
        } finally {
            releaseAllMeshes()
        }
    })

    test("a full character's size: 60 part nodes, about 850 KB, all 60 parts in", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const parts = standinParts(10, 70)
        const bytes = standinGlb(parts)
        expect(bytes.byteLength).toBeGreaterThan(800 * 1024)
        const path = writeBytes(magerie.fs.join(folder(), "full body.glb"), bytes)
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("an addNodes action", () => addNodesOf(log).length > 0)
            const node = addNodesOf(log)[0].nodes.find(n => n.type === "mesh")!
            const info = magerie.mesh!.info(peekMeshForNode(node.id)!)!
            expect(info.parts!.length).toBe(60)
            expect(info.parts!.filter(p => !p.visible).length).toBe(20)
        } finally {
            releaseAllMeshes()
        }
    })

    test("a file the board cannot take, or a .glb it cannot read, says why in a toast; nothing is added", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const dir = folder()
        const notes = magerie.fs.join(dir, "notes.xyz")
        expect(magerie.fs.writeFile(notes, "hello").ok).toBe(true)
        const broken = writeBytes(magerie.fs.join(dir, "broken.glb"), new Uint8Array([1, 2, 3, 4]).buffer)
        expect(fileDrop("node-graph", [notes])).toBe(true)
        await settle("the skipped file's toast", () => failedToast("Can't import notes.xyz") !== undefined)
        expect(failedToast("Can't import notes.xyz")).toContain(".glb models")
        expect(failedToast("Can't import notes.xyz")).toContain(".xlsx")
        expect(fileDrop("node-graph", [broken])).toBe(true)
        await settle("the bad model's toast", () => failedToast("Importing broken.glb") !== undefined)
        expect(failedToast("Importing broken.glb")!.length).toBeGreaterThan(0)
        expect(addNodesOf(log).length).toBe(0)
        releaseAllMeshes()
    })
})

// The window's own drag destination: injectExternalDrag has a seam on the Mac
// only (record-external-drag.test.tsx gates the same way).
describeIf(HAS_DROP, "a .glb with more materials than slots, dropped", () => {
    test("the drop says which materials share the first slot, by name", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const path = writeBytes(magerie.fs.join(folder(), "crowd.glb"), manyMaterialGlb(34))
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("an addNodes action", () => addNodesOf(log).length > 0)
            expect(failedToast("2 materials have no slot in crowd")).toBe("A mesh has 32 slots. m33, m34: drawn with the first slot's picture.")
        } finally {
            releaseAllMeshes()
        }
    })
})

describeIf(HAS_DROP && !isWindowsPlatform(), "a .glb dragged in through the window", () => {
    test("through the window's own drag destination, as a Finder drag arrives: the same Mesh node", async () => {
        // magerie.injectExternalDrag runs MagerieWindow's NSDraggingDestination
        // methods on a file-URL pasteboard: the native half of a Finder drag,
        // short of moving the person's own pointer.
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const path = writeBytes(magerie.fs.join(folder(), "villager body.glb"), standinGlb())
        try {
            const r = getRect("node-graph")
            const x = r.x + r.width / 2, y = r.y + r.height / 2
            expect(magerie.injectExternalDrag("enter", x - 40, y, [path])).toBe(true)
            expect(magerie.injectExternalDrag("move", x, y, [path])).toBe(true)
            expect(magerie.injectExternalDrag("drop", x, y, [path])).toBe(true)
            await settle("an addNodes action", () => addNodesOf(log).length > 0)
            const node = addNodesOf(log)[0].nodes.find(n => n.type === "mesh")!
            expect(node.label).toBe("villager body")
            expect(magerie.mesh!.info(peekMeshForNode(node.id)!)!.parts!.length).toBe(STANDIN_PARTS.length)
        } finally {
            releaseAllMeshes()
        }
    })
}, { platformGated: isWindowsPlatform() })
