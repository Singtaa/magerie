// The scene's objects as the Hierarchy's items (editor3d): a mesh or an
// instance set is a row, keyed by its object id; every folder above it
// names a folder on its path, so the file's tree shows as folders. Sibling
// names that repeat are told apart ("Tree", "Tree 2"), since a path names a
// folder. Eyes act on each object's own flag (3d-scene-node.md 4.2).

import type { SceneObjectRow } from "../magerie"
import type { HierarchyItem } from "../editor3d"

/** A count as the row shows it: 1,240 up to 10k, then 12.4k and 1.2M. */
export function countText(n: number): string {
    if (n < 10000) return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    if (n < 1e6) return `${(n / 1000).toFixed(n < 1e5 ? 1 : 0)}k`
    return `${(n / 1e6).toFixed(1)}M`
}

export interface SceneTree {
    items: HierarchyItem[]
    byId: Map<number, SceneObjectRow>
}

export function sceneTree(rows: readonly SceneObjectRow[], triangles: (row: SceneObjectRow) => number): SceneTree {
    const byId = new Map<number, SceneObjectRow>()
    for (const r of rows) byId.set(r.id, r)
    // Each object's path word, unique among its siblings.
    const word = new Map<number, string>()
    const taken = new Map<number | null, Map<string, number>>()
    for (const r of rows) {
        const base = r.name.replace(/\//g, "-").trim() || (r.kind === "set" ? "Set" : r.kind === "folder" ? "Folder" : "Mesh")
        let names = taken.get(r.parent)
        if (!names) taken.set(r.parent, names = new Map())
        const n = (names.get(base) ?? 0) + 1
        names.set(base, n)
        word.set(r.id, n === 1 ? base : `${base} ${n}`)
    }
    // Folders only: an object hung from a mesh (a fireball from a hand)
    // sits in its parent's folder, not in a folder named for the mesh beside
    // the mesh's own row; its card says what it hangs from.
    const pathOf = (id: number | null): string => {
        const parts: string[] = []
        for (let at = id, guard = 0; at !== null && guard < 256; guard++) {
            const r = byId.get(at)
            if (!r) break
            if (r.kind === "folder") parts.unshift(word.get(at)!)
            at = r.parent
        }
        return parts.join("/")
    }
    const items: HierarchyItem[] = []
    for (const r of rows) {
        if (r.kind === "folder") continue
        items.push({
            key: String(r.id),
            name: word.get(r.id)!,
            folder: pathOf(r.parent),
            count: countText(r.placements),
            // An effect or a light has no triangles: its kind says what it is.
            detail: r.kind === "effect" ? "Effect" : r.kind === "light" ? "Light" : `${countText(triangles(r))} tris`,
        })
    }
    return { items, byId }
}
