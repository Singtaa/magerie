// A .glb into a Mesh node, the one way both a file drop on the board and an
// agent's import op take: the file read and checked, its triangles, parts,
// skeleton and clips into the node's mesh, and each material slot's picture
// and glow as Image nodes and a Material node wired into the mesh (the caller
// adds them).

import { boardPortId } from "../graph-model"
import type { Connection, GraphNode } from "../graph-model"
import { generateConnectionId, base64Encode } from "../document"
import { meshForNode, MESH_MAX_SLOTS, meshMaterialPort } from "../mesh"
import { createGraphNode } from "./nodeFactory"
import { embedAndProbeImage, createImportedImageNode } from "./imageImport"
import type { ImageImportDocAccess } from "./imageImport"
import { yBelow } from "./spawnPlacement"
import { rgbToHex } from "../utils"

/** The largest .glb a Mesh import reads. */
export const MESH_IMPORT_MAX_BYTES = 64 * 1048576
/** The largest .glb a Scene import reads: a place is bigger than a thing
 *  (a full world tile is about 67 MB). */
export const SCENE_IMPORT_MAX_BYTES = 256 * 1048576

export const GLB_FILE_EXTENSIONS = [".glb"]

/** The file's bytes, or why it cannot be imported. */
export function readGlbFile(path: string, maxBytes = MESH_IMPORT_MAX_BYTES): { ok: true; bytes: ArrayBuffer } | { ok: false; error: string } {
    const file = magerie.fs.readFileBuffer(path)
    if (!file.ok) return { ok: false, error: `Could not read the file: ${file.error.message}` }
    if (file.value.byteLength > maxBytes) return { ok: false, error: tooLarge(file.value.byteLength, maxBytes) }
    return { ok: true, bytes: file.value }
}

function tooLarge(bytes: number, maxBytes: number): string {
    return `The file is ${Math.round(bytes / 1048576)} MB; an import takes up to ${maxBytes / 1048576} MB.`
}

/** The import rule (docs/design/3d-scene-node.md 6.1) read from the file's
 *  node tree: true when it is a place (reuse, instancing, lights, several
 *  roots, many mesh nodes), false for one object (a skin, or one root's pieces). */
export function glbOpensAsScene(bytes: ArrayBuffer): boolean {
    return magerie.scene?.probeGlb(bytes)?.opensAsScene === true
}

/** Why a Mesh cannot take this file, or null: the Scene's cap is higher. */
export function meshImportTooLarge(bytes: ArrayBuffer): string | null {
    return bytes.byteLength > MESH_IMPORT_MAX_BYTES ? tooLarge(bytes.byteLength, MESH_IMPORT_MAX_BYTES) : null
}

/** A new node's mesh made from the file: where the node starts, so no undo
 *  step of the mesh's own (the node's add is the step). */
export function seedMeshFromGlb(nodeId: string, bytes: ArrayBuffer): { ok: true } | { ok: false; error: string } {
    const meshId = magerie.mesh ? meshForNode(nodeId) : null
    if (meshId === null) return { ok: false, error: "The 3D engine is not available." }
    const out = magerie.mesh!.apply(meshId, { op: "import", data: base64Encode(bytes) })
    if (!out) return { ok: false, error: magerie.mesh!.lastError() || "The file is not a model Magerie can read." }
    magerie.mesh!.clearHistory(meshId)
    return { ok: true }
}

/** Each of the file's slot pictures and glows (docs/design/3d-material-slots.md
 *  section 4) as Image nodes and a Material node to the mesh node's left,
 *  wired picture to albedo, glow picture to emissive (the glow's colour in
 *  the Material's Emissive), to the slot's Material input (slot 0's is
 *  in-material, slot n's in-material-(n+1)). A slot with only a glow gets a
 *  Material too. Slots, and a slot's two inputs, that share a picture
 *  share the one Image node: it is embedded, decoded and held once, and
 *  painting it shows on all of them. Each kind is a column, a node under the
 *  last by its own height, an Image level with the first Material it feeds or
 *  under the Image before it, whichever is lower. `materialSlots` is how many
 *  Material inputs the node shows for them (the mesh's slot count, once it
 *  is more than one). A picture that does not decode gets no nodes: its slot
 *  draws in its plain colour, or without its glow, and `unreadable` names it
 *  ("<slot>", "<slot> glow") for the caller to say so (a node that could only
 *  say "Failed to load" helps no one). `noRoom` names the slots whose glow
 *  lies by a second set of UVs the mesh has no draw slot left for: left out.
 *  Undefined when there is nothing to add or say and the mesh has the one
 *  slot. */
export function glbPictureNodes(meshNode: GraphNode, bytes: ArrayBuffer, doc: ImageImportDocAccess):
    { nodes: GraphNode[]; connections: Connection[]; materialSlots?: number; unreadable?: string[]; noRoom?: string[] } | undefined {
    const meshId = magerie.mesh ? meshForNode(meshNode.id) : null
    const slots = meshId !== null ? magerie.mesh!.info(meshId)?.slots ?? [] : []
    const materialSlots = slots.length > 1 ? Math.min(slots.length, MESH_MAX_SLOTS) : undefined
    const nodes: GraphNode[] = []
    const connections: Connection[] = []
    const pictures = doc.embedFile ? magerie.mesh?.glbPictures?.(bytes) ?? [] : []
    const read = doc.embedFile ? magerie.mesh?.glbGlows?.(bytes) ?? [] : []
    // By the first UVs such a glow would light the wrong places.
    const noRoom = read.flatMap((g, s) => g?.noRoom ? [slots[s]?.name ?? `slot ${s + 1}`] : [])
    const glows = read.map(g => g && !g.noRoom
        ? { color: g.color, picture: g.baseOf !== undefined ? pictures[g.baseOf] ?? null : g.picture }
        : null)
    // An asset is embedded from a file: each picture goes through one of this process's own.
    const folder = pictures.some(p => p) || glows.some(g => g?.picture) ? magerie.fs.processCacheDir("glb-picture") : null
    const name = meshNode.label ?? "Mesh"
    const unreadable: string[] = []
    // Each picture's Image node, by the picture (one object for the slots
    // that share it); null: it could not be made.
    const images = new Map<object, GraphNode | null>()
    const count = Math.min(Math.max(pictures.length, glows.length), MESH_MAX_SLOTS)
    // The next free place in each column.
    let imageY = meshNode.y, materialY = meshNode.y, sharedPictures = 0
    type Picture = NonNullable<(typeof pictures)[number]>
    const makeImage = (picture: Picture, slot: number, title: string, y: number): GraphNode | null => {
        if (!folder) return null
        const path = magerie.fs.join(folder, `${meshNode.id.replace(/[^A-Za-z0-9_-]/g, "_")}-${images.size}.${picture.extension}`)
        if (!magerie.fs.writeFileBuffer(path, picture.bytes).ok) return null
        const { assetRef, dims } = embedAndProbeImage(path, doc)
        magerie.fs.delete(path)
        // Not embedded: the node would point at the file just deleted.
        if (assetRef === path) return null
        // Not a picture the GPU reads (with no GPU, a unit test, it cannot tell).
        if (magerie.gpu && !dims) {
            for (let s = 0; s < count; s++) {
                const slotName = slots[s]?.name ?? `slot ${s + 1}`
                if (pictures[s] === picture) unreadable.push(slotName)
                else if (glows[s]?.picture === picture) unreadable.push(`${slotName} glow`)
            }
            return null
        }
        // One slot's picture is named for it; one that several share, for the mesh.
        let shared = false
        for (let s = slot + 1; s < count; s++) shared ||= pictures[s] === picture || glows[s]?.picture === picture
        if (shared) sharedPictures++
        const label = !shared ? `${title} ${pictures[slot] === picture ? "picture" : "glow"}` : `${name} picture${sharedPictures > 1 ? ` ${sharedPictures}` : ""}`
        return createImportedImageNode(assetRef, dims, meshNode.x - 600, y, label)
    }
    const wire = (from: GraphNode, fromPort: string, to: GraphNode, toPort: string): void => {
        connections.push({ id: generateConnectionId(), fromNodeId: from.id, fromPortId: boardPortId(from.id, fromPort), toNodeId: to.id, toPortId: boardPortId(to.id, toPort) })
    }
    for (let slot = 0; slot < count; slot++) {
        const picture = pictures[slot], glow = glows[slot]
        if (!picture && !glow) continue
        // The one slot keeps the names it always had; more are named for theirs.
        const slotName = slots[slot]?.name
        const title = materialSlots && slotName ? `${name} ${slotName}` : name
        const imageOf = (p: Picture): GraphNode | null => {
            let image = images.get(p)
            if (image === undefined) {
                image = makeImage(p, slot, title, Math.max(imageY, materialY))
                images.set(p, image)
                if (image) {
                    nodes.push(image)
                    imageY = yBelow(image)
                }
            }
            return image
        }
        const image = picture ? imageOf(picture) : null
        const glowImage = glow?.picture ? imageOf(glow.picture) : null
        // Without its picture the colour would light the whole surface.
        const lit = glow && (!glow.picture || glowImage) ? glow : null
        if (!image && !lit) continue
        // White over a picture is the picture as it is: the Material's own None.
        const color = lit ? rgbToHex(lit.color[0], lit.color[1], lit.color[2]) : null
        const material = createGraphNode({
            type: "material", x: meshNode.x - 300, y: materialY, label: `${title} material`,
            ...(color && !(glowImage && color === "#ffffff") ? { params: { emissive: color } } : {}),
        })
        nodes.push(material)
        materialY = yBelow(material)
        if (image) wire(image, "out-image", material, "in-albedo")
        if (glowImage) wire(glowImage, "out-image", material, "in-emissive")
        wire(material, "out-material", meshNode, meshMaterialPort(slot))
    }
    if (nodes.length === 0 && !materialSlots && unreadable.length === 0 && noRoom.length === 0) return undefined
    return { nodes, connections, ...(materialSlots ? { materialSlots } : {}), ...(unreadable.length ? { unreadable } : {}), ...(noRoom.length ? { noRoom } : {}) }
}
