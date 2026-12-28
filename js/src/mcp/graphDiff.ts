// What one graph step changed, field by field, from the before and after
// graphs the step keeps for undo (Action.retainedGraphs): for `changes`, so an
// agent reads "Blur's radius went 4 -> 12" instead of a label. Untouched
// nodes keep their reference from one snapshot to the next, so they cost one
// comparison. A Subgraph's interior is compared too; its rows carry the
// graphPath graph_action takes.

import type { StepChange } from "./types"

/** At most this many rows a step; the rest are counted in `more`. */
const MAX_ROWS = 40
/** A value whose JSON is longer is named by its kind and size instead. */
const MAX_VALUE_CHARS = 200

interface NodeLike {
    id: string
    type: string
    label?: string
    x?: number
    y?: number
    width?: number
    height?: number
    params?: Record<string, unknown>
    subgraph?: unknown
    [key: string]: unknown
}

interface GraphLike {
    nodes: NodeLike[]
    connections: Array<{ fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }>
    /** A Subgraph's interior keeps positions here, not on its nodes. */
    layout?: Record<string, { x: number; y: number; width?: number; height?: number }>
    annotations?: unknown
}

// Compared on their own rows (position, size), recursed (subgraph), or derived
// from params and the type (ports).
const NOT_FIELDS = new Set(["id", "type", "x", "y", "width", "height", "params", "subgraph", "inputs", "outputs", "paramsVersion"])

function isGraphLike(v: unknown): v is GraphLike {
    return typeof v === "object" && v !== null && Array.isArray((v as GraphLike).nodes) && Array.isArray((v as GraphLike).connections)
}

function same(a: unknown, b: unknown): boolean {
    if (a === b) return true
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
    try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
}

/** A value an answer can carry: itself, or its kind and size when large. */
function shownValue(v: unknown): unknown {
    if (v === undefined) return null
    if (typeof v === "number" || typeof v === "boolean" || v === null) return v
    let json: string
    try { json = JSON.stringify(v) ?? "null" } catch { return "<unreadable>" }
    if (json.length <= MAX_VALUE_CHARS) return v
    if (typeof v === "string") return `<text, ${v.length} chars>`
    if (Array.isArray(v)) return `<list of ${v.length}, ${json.length} chars>`
    return `<object, ${json.length} chars>`
}

function wireName(c: GraphLike["connections"][number]): string {
    return `${c.fromNodeId}.${c.fromPortId} -> ${c.toNodeId}.${c.toPortId}`
}

function diffLevel(before: GraphLike, after: GraphLike, graphPath: string[], out: StepChange[]): void {
    const at = graphPath.length > 0 ? { graphPath } : {}
    const was = new Map(before.nodes.map(n => [n.id, n]))
    const is = new Map(after.nodes.map(n => [n.id, n]))
    const row = (n: NodeLike, field: string, old?: unknown, now?: unknown, both = true): void => {
        out.push({
            node: n.id, type: n.type, name: n.label ?? "", ...at, field,
            ...(both ? { old: shownValue(old), new: shownValue(now) } : {}),
        })
    }
    for (const n of after.nodes) if (!was.has(n.id)) row(n, "added", undefined, undefined, false)
    for (const n of before.nodes) if (!is.has(n.id)) row(n, "removed", undefined, undefined, false)
    for (const n of after.nodes) {
        const o = was.get(n.id)
        const lb = before.layout?.[n.id]
        const la = after.layout?.[n.id]
        if (!o || (o === n && lb === la)) continue
        const po = lb ?? { x: o.x, y: o.y, width: o.width, height: o.height }
        const pn = la ?? { x: n.x, y: n.y, width: n.width, height: n.height }
        if (po.x !== pn.x || po.y !== pn.y) row(n, "position", { x: po.x, y: po.y }, { x: pn.x, y: pn.y })
        if (po.width !== pn.width || po.height !== pn.height) row(n, "size", { width: po.width, height: po.height }, { width: pn.width, height: pn.height })
        if (o === n) continue
        const pa = o.params ?? {}
        const pb = n.params ?? {}
        if (pa !== pb) {
            for (const k of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
                if (!same(pa[k], pb[k])) row(n, `params.${k}`, pa[k], pb[k])
            }
        }
        for (const k of new Set([...Object.keys(o), ...Object.keys(n)])) {
            if (NOT_FIELDS.has(k)) continue
            if (!same(o[k], n[k])) row(n, k === "label" ? "name" : k, o[k], n[k])
        }
        if (o.subgraph !== n.subgraph && isGraphLike(o.subgraph) && isGraphLike(n.subgraph)) {
            diffLevel(o.subgraph, n.subgraph, [...graphPath, n.id], out)
        }
    }
    if (before.connections !== after.connections) {
        const wb = new Set(before.connections.map(wireName))
        const wa = new Set(after.connections.map(wireName))
        for (const w of wa) if (!wb.has(w)) out.push({ ...at, field: "wire", old: null, new: w })
        for (const w of wb) if (!wa.has(w)) out.push({ ...at, field: "wire", old: w, new: null })
    }
    if (!same(before.annotations, after.annotations)) out.push({ ...at, field: "annotations" })
}

/**
 * The rows one step changed, or null when the step kept no graphs (a
 * stroke, a mesh edit). `more`: rows past the cap, left out.
 */
export function diffStep(graphs: readonly unknown[] | undefined): { changes: StepChange[]; more?: number } | null {
    if (!graphs || graphs.length < 2) return null
    const [before, after] = graphs
    if (!isGraphLike(before) || !isGraphLike(after)) return null
    const out: StepChange[] = []
    diffLevel(before, after, [], out)
    if (out.length <= MAX_ROWS) return { changes: out }
    return { changes: out.slice(0, MAX_ROWS), more: out.length - MAX_ROWS }
}
