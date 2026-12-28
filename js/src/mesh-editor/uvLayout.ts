// Add Layout to Picture (docs/design/3d-character-workflow.md, Set A 5): the
// mesh's UV outlines as a guide layer on the Image node wired into its
// material's Albedo, at that picture's size, so a painter sees on the board
// where each island lies. A guide (Layer.guide) is left out of the node's
// output, so the lines never reach the material or Export glb.
// The layer goes in through the Image node's own layer op
// (`addPicture`, one undo step, hidden or deleted like any layer); adding it
// again redraws the same guide layer instead of stacking another.
// With nothing wired, it makes what is missing first: an
// Image node and a Material node left of the Mesh node, wired Image to the
// Material's Albedo and the Material to the Mesh, then the guide on the new
// picture, all one undo step. A Material with an empty Albedo gets just the
// Image. Something else wired where a Material or an Image belongs is the
// person's: it is refused, as before, not rewired.
// App's board and the test board both call this, so the wiring rules live
// once.

import { runAsOneStep } from "../actions"
import { generateConnectionId, isSamePortId } from "../graph-model"
import type { Connection, Graph, GraphNode } from "../graph-model"
import { createGraphNode } from "../node-graph"
import { meshMaterialPort } from "../mesh"
import type { UVLayoutResult, UVLayoutTarget } from "./types"

/** The layer's name in the Image node's Layers panel. */
const UV_LAYOUT_LAYER = "UV Layout"

/** The node wired into `nodeId`'s input `localPortId`. A wire made on the
 *  board names the port with its node's id in front ("<id>-in-albedo"), a
 *  stored or scripted one may not: both match (a hand-wired
 *  board was refused while every test board passed). */
function wiredInto(graph: Graph, nodeId: string, localPortId: string) {
    const c = graph.connections.find(k => k.toNodeId === nodeId && isSamePortId(nodeId, k.toPortId, localPortId))
    return c ? graph.nodes.find(n => n.id === c.fromNodeId) : undefined
}

type Found =
    | { id: string; label: string }
    | { error: string }
    /** Nothing wired into the Mesh node's Material input. */
    | { missing: "material" }
    /** A Material node with nothing in its Albedo. */
    | { missing: "image"; materialId: string }

/** The input's name as the node shows it. */
function slotInputName(slot: number): string {
    return slot > 0 ? `Material ${slot + 1}` : "Material"
}

/** The Image node wired as the albedo of the Mesh node's slot `slot`, what
 *  is missing on the way to it, or why it cannot be had: each refusal names
 *  the input it looked in and what it found there. */
function albedoImageNode(graph: Graph, meshNodeId: string, slot = 0): Found {
    const mesh = graph.nodes.find(n => n.id === meshNodeId)
    const meshName = mesh?.label || "Mesh"
    const material = wiredInto(graph, meshNodeId, meshMaterialPort(slot))
    if (!material) return { missing: "material" }
    const materialName = material.label || "Material"
    if (material.type !== "material") {
        return { error: `No picture to add it to: ${meshName}'s ${slotInputName(slot)} input comes from ${materialName}, not a Material node. Wire a Material node there, with an Image node in its Albedo.` }
    }
    const image = wiredInto(graph, material.id, "in-albedo")
    if (!image) return { missing: "image", materialId: material.id }
    if (image.type !== "image") {
        return { error: `No picture to add it to: ${materialName}'s Albedo comes from ${image.label || "a node"}, not an Image node. Wire an Image node into the Albedo to paint on it.` }
    }
    return { id: image.id, label: image.label || "Image" }
}

/** The material slot `part` is drawn with (0-based; native, MeshInfo.parts).
 *  0 for a mesh with no slots, or a part it does not list. */
export function partSlot(meshId: string, part: number): number {
    return magerie.mesh?.info(meshId)?.parts?.find(p => p.part === part)?.slot ?? 0
}

/** The picture a stroke on `part` paints (docs/design/3d-paint-on-model.md):
 *  the Image node wired straight into the Albedo of the Material on that
 *  part's slot input (Material for slot 0, Material 2 for slot 1, ...), the
 *  slot, and every part drawn with that picture, by that slot or another one
 *  wired to the same Image (one picture, one UV layout).
 *  Null when that chain is not Image, Material, Mesh (paintTargetProblem
 *  says what to wire). The slot is read at pen-down: a stroke never jumps
 *  pictures as it crosses into another slot's part. */
export function slotPaintTarget(graph: Graph, meshNodeId: string, meshId: string, part: number): { imageNodeId: string; slot: number; parts: number[] } | null {
    const slot = partSlot(meshId, part)
    const found = albedoImageNode(graph, meshNodeId, slot)
    if (!("id" in found)) return null
    const info = magerie.mesh?.info(meshId)
    const drawsIt = new Set((info?.slots ?? []).map((_, i) => i).filter(i => {
        const other = i === slot ? found : albedoImageNode(graph, meshNodeId, i)
        return "id" in other && other.id === found.id
    }))
    const parts = info?.parts ? info.parts.filter(p => drawsIt.has(p.slot ?? 0)).map(p => p.part) : [0]
    return { imageNodeId: found.id, slot, parts: parts.length > 0 ? parts : [part] }
}

/** The name of the picture slot `slot` of a Mesh node draws with: the node
 *  wired into its Material's Albedo. Undefined with nothing wired there. */
export function slotPictureName(graph: Graph, meshNodeId: string, slot: number): string | undefined {
    const material = wiredInto(graph, meshNodeId, meshMaterialPort(slot))
    const picture = material && wiredInto(graph, material.id, "in-albedo")
    return picture ? picture.label || "Image" : undefined
}

/** Why a stroke on the Mesh node's model (on a part of slot `slot`) has no
 *  picture to paint, as the person reads it: what to wire. */
export function paintTargetProblem(graph: Graph, meshNodeId: string, slot = 0): string {
    const found = albedoImageNode(graph, meshNodeId, slot)
    if ("error" in found) return found.error.replace("No picture to add it to", "Nothing to paint")
    if ("missing" in found) {
        if (found.missing === "material") {
            return slot > 0
                ? `Nothing to paint: wire a Material node into the Mesh node's ${slotInputName(slot)} input, with an Image node in its Albedo.`
                : "Nothing to paint: wire a Material node into the Mesh node, with an Image node in its Albedo. Add Layout to Picture in the UV Editor makes both."
        }
        return "Nothing to paint: wire an Image node into the Material's Albedo."
    }
    return ""
}

/** A board port id: the node's id in front, as the factory makes them. */
function portOf(node: GraphNode, localPortId: string, output: boolean): string {
    const ports = output ? node.outputs : node.inputs
    return ports.find(p => isSamePortId(node.id, p.id, localPortId))?.id ?? `${node.id}-${localPortId}`
}

function wire(from: GraphNode, fromPort: string, to: GraphNode, toPort: string): Connection {
    return { id: generateConnectionId(), fromNodeId: from.id, fromPortId: portOf(from, fromPort, true), toNodeId: to.id, toPortId: portOf(to, toPort, false) }
}

/** The nodes and wires that complete Mesh <- Material <- Image for the slots
 *  `slots`, left of the node they feed, top edges level: one Image, wired to
 *  every one of the slots that has none. */
function missingChain(graph: Graph, meshNodeId: string, found: Extract<Found, { missing: string }>, slots: number[]): { nodes: GraphNode[]; connections: Connection[]; image: GraphNode } {
    const GAP = 80
    const mesh = graph.nodes.find(n => n.id === meshNodeId)!
    let material = found.missing === "image" ? graph.nodes.find(n => n.id === found.materialId)! : null
    const nodes: GraphNode[] = []
    const connections: Connection[] = []
    if (!material) {
        material = createGraphNode({ type: "material", x: 0, y: mesh.y })
        material = { ...material, x: mesh.x - GAP - (material.width ?? 220) }
        nodes.push(material)
    }
    let image = createGraphNode({ type: "image", x: 0, y: material.y })
    image = { ...image, x: material.x - GAP - (image.width ?? 240) }
    nodes.unshift(image)
    connections.push(wire(image, "out-image", material, "in-albedo"))
    const fed = new Set([material.id])
    for (const slot of slots) {
        const at = albedoImageNode(graph, meshNodeId, slot)
        if (!("missing" in at)) continue
        if (at.missing === "material") {
            // One new Material serves them all; an empty one of their own is kept.
            if (found.missing === "material") connections.push(wire(material, "out-material", mesh, meshMaterialPort(slot)))
        } else if (!fed.has(at.materialId)) {
            fed.add(at.materialId)
            connections.push(wire(image, "out-image", graph.nodes.find(n => n.id === at.materialId)!, "in-albedo"))
        }
    }
    return { nodes, connections, image }
}

/** `slots`: the material slots that draw with the picture meant (the UV
 *  Editor's), their outlines alone; without it slot 0's picture, every face. */
export function addUVLayoutToPicture(target: UVLayoutTarget, meshNodeId: string, meshId: string, slots?: number[]): UVLayoutResult {
    const found = albedoImageNode(target.graph, meshNodeId, slots?.[0])
    if ("error" in found) return { ok: false, message: found.error }
    if ("missing" in found) {
        // Tried before anything lands: a layout that cannot be drawn makes
        // no nodes. The new picture draws its own at its size.
        const probe = magerie.mesh?.uvLayout(meshId, { width: 64, height: 64, slots })
        if (!probe) return layoutRefusal()
        magerie.gpu?.releaseTexture(probe.textureId)
        const missing = found
        const chain = missingChain(target.graph, meshNodeId, missing, slots ?? [0])
        let result: UVLayoutResult = { ok: false, message: "The board is not ready yet." }
        runAsOneStep(() => {
            const graph = target.addNodes(chain.nodes, chain.connections)
            if (!graph) return
            const made = graph.nodes.find(n => n.id === chain.image.id)
            if (!made) return
            const added = layoutOnto({ ...target, graph }, { id: made.id, label: made.label || "Image" }, meshId, slots)
            result = added.ok
                ? { ...added, message: missing.missing === "material" ? `Image and Material added, with the UV Layout` : `Image added, with the UV Layout` }
                : added
        })
        return result
    }
    return layoutOnto(target, found, meshId, slots)
}

/** Why the layout could not be drawn, in the person's terms. */
function layoutRefusal(): UVLayoutResult {
    const why = magerie.mesh?.lastError() ?? ""
    return why.includes("no UVs")
        ? { ok: false, message: "The mesh has no UVs yet. Unwrap it first (right-click, UV, Unwrap)." }
        : { ok: false, message: `The layout could not be drawn: ${why}` }
}

function layoutOnto(target: UVLayoutTarget, found: { id: string; label: string }, meshId: string, slots: number[] | undefined): UVLayoutResult {
    // At the picture's own size: its output now, else its canvas params.
    const node = target.graph.nodes.find(n => n.id === found.id)!
    const params = node.params as { canvasWidth?: number; canvasHeight?: number }
    const out = target.textureOf(found.id)
    const size = (out ? magerie.gpu?.getTextureSize(out) : null)
        ?? { width: params.canvasWidth || 1024, height: params.canvasHeight || 1024 }
    const layout = magerie.mesh?.uvLayout(meshId, { width: size.width, height: size.height, slots })
    if (!layout) return layoutRefusal()
    const layers = (node.params as { layers?: Array<{ name: string; guide?: boolean }> }).layers ?? []
    const again = layers.some(l => l.guide && l.name === UV_LAYOUT_LAYER)
    target.layerAction(found.id, { type: "addPicture", name: UV_LAYOUT_LAYER, textureId: layout.textureId, guide: true })
    return { ok: true, message: `UV Layout ${again ? "updated on" : "added to"} ${found.label}`, imageNodeId: found.id }
}
