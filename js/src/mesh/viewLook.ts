// How a Mesh node's views light its surface (docs/design/3d-hand-paint-workflow.md,
// item 2; the named light, docs/design/mesh-light.md): one choice a node, shared by the 3D editor's views and the node's
// preview on the board, kept while the document is open. A view setting, as
// X-ray is: never saved, never an undo step. node-graph's useMeshViewLook
// re-renders a view on a change. The words and keys the menus
// show live here, once (keys.ts repeats the chords, as the Handbook's key
// table reads that file): working names, not yet final.

import type { MeshShading } from "../magerie"
import type { MeshViewLook } from "./types"

/** The shading rows, in menu order, with the keys that pick them inside
 *  the 3D editor's Shading menu (Z; the digits themselves are the Action
 *  Bar's). Maya's 5 6 7 were the editor's Flat and Top views, so the row
 *  is 8 9 0; Slots, each material slot in its swatch, is M (Material). Weights, the
 *  selected joints' weights as a heat ramp, has no key and only the 3D
 *  editor's Rig menu offers it (`rigOnly`): a mesh with no skeleton has no
 *  weights, and the board's preview selects no joint. */
export const MESH_SHADING_ROWS: ReadonlyArray<{ shading: MeshShading; label: string; key: string; rigOnly?: boolean }> = [
    { shading: "lit", label: "Lit", key: "8" },
    { shading: "unlit", label: "Unlit", key: "9" },
    { shading: "value", label: "Value", key: "0" },
    { shading: "slots", label: "Slots", key: "M" },
    { shading: "weights", label: "Weights", key: "", rigOnly: true },
]

/** The albedo drawn nearest: a texel a square. */
export const MESH_PIXELS_LABEL = "Pixels"
export const MESH_PIXELS_KEY = "P"

const DEFAULT_LOOK: MeshViewLook = { shading: "lit", pixels: false, light: "studio" }
const looks = new Map<string, MeshViewLook>()
const before = new Map<string, MeshShading>()   // the shading a key left, for its second press
const listeners = new Set<(nodeId: string) => void>()

/** The node's look now (Lit, no Pixels, the Studio light, until set). */
export function meshViewLook(nodeId: string): MeshViewLook {
    return looks.get(nodeId) ?? DEFAULT_LOOK
}

/** Changes the node's look; its views follow. */
export function setMeshViewLook(nodeId: string, change: Partial<MeshViewLook>): void {
    const prev = meshViewLook(nodeId)
    const next = { ...prev, ...change }
    if (next.shading === prev.shading && next.pixels === prev.pixels && next.light === prev.light) return
    looks.set(nodeId, next)
    for (const listener of [...listeners]) listener(nodeId)
}

/** A shading key: the view, or pressed again in it, the view before (else M
 *  into Slots has no way back). */
export function toggleMeshShading(nodeId: string, shading: MeshShading): void {
    const now = meshViewLook(nodeId).shading
    if (now !== shading) {
        before.set(nodeId, now)
        setMeshViewLook(nodeId, { shading })
        return
    }
    const back = before.get(nodeId) ?? "lit"
    before.delete(nodeId)
    setMeshViewLook(nodeId, { shading: back === shading ? "lit" : back })
}

/** Called with the node's id when its look changes. */
export function onMeshViewLook(listener: (nodeId: string) => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/** The document went: every node's look goes back to Lit under Studio. */
export function clearMeshViewLooks(): void {
    looks.clear()
    before.clear()
}
