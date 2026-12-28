// One graph step taken back out of turn (docs/design/agent-sign-and-own-undo.md):
// the step keeps the whole board before and after it, and later steps by
// someone else stay. So the step is reversed on the board as it is NOW, node by
// node: each node it changed goes back to how it was before it, a node it added
// goes, a node it removed comes back, and its wires the same. The caller first
// checks that nobody's later step touched those nodes (graphStepTouches).

import type { Connection, Graph, GraphNode } from "../graph-model"

/** What graphStepTouches names besides node ids: the board's annotations. */
const ANNOTATIONS_KEY = "annotations"

function sameNode(a: GraphNode, b: GraphNode): boolean {
    if (a === b) return true
    try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
}

function wireKey(c: Connection): string {
    return `${c.fromNodeId}.${c.fromPortId}>${c.toNodeId}.${c.toPortId}`
}

/** The node ids a step from `before` to `after` changed, added or removed,
 *  each end of a wire it made or cut, and ANNOTATIONS_KEY when it changed
 *  the annotations. */
export function graphStepTouches(before: Graph, after: Graph): Set<string> {
    const out = new Set<string>()
    const was = new Map(before.nodes.map(n => [n.id, n]))
    const is = new Map(after.nodes.map(n => [n.id, n]))
    for (const n of after.nodes) {
        const o = was.get(n.id)
        if (!o || !sameNode(o, n)) out.add(n.id)
    }
    for (const n of before.nodes) if (!is.has(n.id)) out.add(n.id)
    if (before.connections !== after.connections) {
        const wb = new Set(before.connections.map(wireKey))
        const wa = new Set(after.connections.map(wireKey))
        for (const c of after.connections) if (!wb.has(wireKey(c))) { out.add(c.fromNodeId); out.add(c.toNodeId) }
        for (const c of before.connections) if (!wa.has(wireKey(c))) { out.add(c.fromNodeId); out.add(c.toNodeId) }
    }
    if (before.annotations !== after.annotations) {
        let same = false
        try { same = JSON.stringify(before.annotations) === JSON.stringify(after.annotations) } catch { same = false }
        if (!same) out.add(ANNOTATIONS_KEY)
    }
    return out
}

/** `current` with the step from `before` to `after` reversed: what it touched
 *  goes back to `before`, everything else stays as `current` has it. */
export function revertGraphStepOn(current: Graph, before: Graph, after: Graph): Graph {
    const touched = graphStepTouches(before, after)
    const was = new Map(before.nodes.map(n => [n.id, n]))
    const nodes: GraphNode[] = []
    const present = new Set<string>()
    for (const n of current.nodes) {
        if (!touched.has(n.id)) { nodes.push(n); present.add(n.id); continue }
        const b = was.get(n.id)
        if (b) { nodes.push(b); present.add(n.id) }
    }
    // A node the step removed comes back where it stood in the stacking order.
    before.nodes.forEach((b, i) => {
        if (!touched.has(b.id) || present.has(b.id)) return
        nodes.splice(Math.min(i, nodes.length), 0, b)
        present.add(b.id)
    })
    const wb = new Set(before.connections.map(wireKey))
    const wa = new Set(after.connections.map(wireKey))
    const made = new Set([...wa].filter(k => !wb.has(k)))
    const connections = current.connections.filter(c => !made.has(wireKey(c)))
    const have = new Set(connections.map(wireKey))
    for (const c of before.connections) {
        const k = wireKey(c)
        if (!wa.has(k) && !have.has(k)) { connections.push(c); have.add(k) }
    }
    const next: Graph = { ...current, nodes, connections }
    if (touched.has(ANNOTATIONS_KEY)) {
        if (before.annotations === undefined) delete next.annotations
        else next.annotations = before.annotations
    }
    return next
}
