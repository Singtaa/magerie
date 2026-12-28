// The Hierarchy panel's rows (HierarchyPanel.tsx), as plain data: a tree of
// folders (an item's `folder` is its path, "Body/Arms") with the items in
// the caller's order. At each level the items come first, then the folders
// in the order their first item comes. A folder's row stands for every item
// under it, so its eye, lock and count cover them all. Pure, so the tests
// read it without a view.

import type { HierarchyItem, HierarchyRow, HierarchyMove } from "./types"

/** The row's key, stable across edits: "g:<folder>" or "p:<item key>". */
export function hierarchyRowKey(row: HierarchyRow): string {
    return row.kind === "folder" ? `g:${row.folder}` : `p:${row.item.key}`
}

/** Whether `path` is the folder `folder` or inside it. */
export function isUnder(path: string, folder: string): boolean {
    return path === folder || path.startsWith(`${folder}/`)
}

/** The folder above a path ("" at the top). */
export function parentFolder(path: string): string {
    const i = path.lastIndexOf("/")
    return i < 0 ? "" : path.slice(0, i)
}

/** A folder's own name, its path's last. */
function folderName(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1)
}

/** `path` with the folder `from` (it or a folder in it) moved to `to`. */
export function refolder(path: string, from: string, to: string): string {
    const rest = path.slice(from.length)
    return to === "" ? rest.replace(/^\//, "") : to + rest
}

function matches(item: HierarchyItem, query: string): boolean {
    if (!query) return true
    const q = query.toLowerCase()
    return [item.name, item.folder, item.detail ?? ""].some(s => s.toLowerCase().includes(q))
}

interface Folder { path: string; items: HierarchyItem[]; kids: Folder[] }

/** The rows the panel shows. A search keeps the items that match by name,
 *  folder or detail under their folders, every folder open; a folded
 *  folder shows its row only. */
export function buildRows(items: readonly HierarchyItem[], folded: ReadonlySet<string>, query = ""): HierarchyRow[] {
    const searching = query.trim() !== ""
    const shown = items.filter(p => matches(p, query.trim()))
    const top: Folder = { path: "", items: [], kids: [] }
    const byPath = new Map<string, Folder>([["", top]])
    const folderAt = (path: string): Folder => {
        const known = byPath.get(path)
        if (known) return known
        const made: Folder = { path, items: [], kids: [] }
        byPath.set(path, made)
        folderAt(parentFolder(path)).kids.push(made)
        return made
    }
    for (const p of shown) folderAt(p.folder).items.push(p)
    const under = (f: Folder): HierarchyItem[] => [...f.items, ...f.kids.flatMap(under)]
    const rows: HierarchyRow[] = []
    const emit = (f: Folder, depth: number) => {
        for (const p of f.items) rows.push({ kind: "item", item: p, depth })
        for (const k of f.kids) {
            const isFolded = !searching && folded.has(k.path)
            rows.push({ kind: "folder", folder: k.path, name: folderName(k.path), depth, items: under(k), folded: isFolded })
            if (!isFolded) emit(k, depth + 1)
        }
    }
    emit(top, 0)
    return rows
}

/** How many of `values` are true: all, none or some. */
export function allSomeNone(values: readonly boolean[]): "all" | "none" | "some" {
    const n = values.filter(Boolean).length
    return n === values.length ? "all" : n === 0 ? "none" : "some"
}

/** The items a row stands for (a folder's every item, its folders' too). */
export function itemsOfRow(row: HierarchyRow): HierarchyItem[] {
    return row.kind === "folder" ? row.items : [row.item]
}

/** A row dragged from `from` to `to` (ReorderableList's indices over
 *  `rows`): every item's order after it (the items shown in the rows'
 *  order, a moved or folded folder's items together where its row is, the
 *  rest where they were) and each moved item's new folder. It lands in the
 *  folder of the row above (a folder's row: in it; "" above the first). A
 *  folder goes with everything in it, never into itself. Null for no move. */
export function moveResult(rows: HierarchyRow[], all: readonly HierarchyItem[], from: number, to: number): HierarchyMove | null {
    const row = rows[from]
    if (!row || from === to) return null
    const moved = rows.slice()
    moved.splice(from, 1)
    moved.splice(to, 0, row)
    const inside = (r: HierarchyRow) => row.kind === "folder" && r !== row && isUnder(r.kind === "folder" ? r.folder : r.item.folder, row.folder)
    let parent = ""
    for (let i = to - 1; i >= 0; i--) {
        const r = moved[i]
        if (inside(r)) continue
        parent = r.kind === "folder" ? r.folder : r.item.folder
        break
    }
    const order: string[] = []
    for (const r of moved) {
        const here = r.kind === "item" ? [r.item] : r.folded || r === row ? r.items : []
        for (const p of here) if (!order.includes(p.key)) order.push(p.key)
    }
    for (const p of all) if (!order.includes(p.key)) order.push(p.key)
    if (row.kind === "item") {
        return { order, set: row.item.folder === parent ? [] : [{ key: row.item.key, folder: parent }] }
    }
    if (isUnder(parent, row.folder)) return null
    const dest = parent === "" ? row.name : `${parent}/${row.name}`
    const set = dest === row.folder ? [] : all.filter(p => isUnder(p.folder, row.folder)).map(p => ({ key: p.key, folder: refolder(p.folder, row.folder, dest) }))
    return { order, set, folder: { from: row.folder, to: dest } }
}

/** Alt-click: only `keys` shown; when they are already the only ones shown,
 *  every item again. The items whose state changes. */
export function soloSet(all: readonly HierarchyItem[], shown: (key: string) => boolean, keys: readonly string[]): Array<{ key: string; shown: boolean }> {
    const only = new Set(keys)
    const alone = all.every(p => shown(p.key) === only.has(p.key))
    return all.filter(p => shown(p.key) !== (alone || only.has(p.key))).map(p => ({ key: p.key, shown: !shown(p.key) }))
}
