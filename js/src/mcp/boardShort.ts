// `magerie board`'s short form (#1355): what a cold agent needs first, in a
// couple of KB where the full JSON runs to tens. One line per window, one per
// node (id, type, name), and under each node what feeds its inputs, by name.
// Params, ports, positions and layers stay in the full form (--full) and in
// the node resource; the last line says where.

import type { GraphSnapshot, NodeSnapshot, WindowInfo } from "./types"

const q = (s: string) => JSON.stringify(s.replace(/[\r\n]+/g, " "))

/** A node as a wire end: its name when no other node on the level has it
 *  (a node argument takes either), else its id. */
function refName(n: NodeSnapshot, labelCount: Map<string, number>): string {
    return n.label && labelCount.get(n.label) === 1 ? q(n.label) : n.id
}

/** A port's name, from the node's own list; else the id without the node's
 *  `<nodeId>-` prefix (production port ids are prefixed). */
function portName(n: NodeSnapshot | undefined, portId: string, side: "inputs" | "outputs"): string {
    const p = n?.[side].find(x => x.id === portId)
    if (p?.name) return p.name
    return n && portId.startsWith(`${n.id}-`) ? portId.slice(n.id.length + 1) : portId
}

export function boardShortText(instance: string, windows: WindowInfo[], activeId: string, graph: GraphSnapshot): string {
    const out: string[] = [`# ${instance}`]
    for (const w of windows) {
        const at = w.userGraphPath.length > 0 ? `, the person is inside ${w.userGraphPath.join(" > ")}` : ""
        out.push(`# window ${w.id} ${q(w.documentName)} ${w.filePath ?? "untitled"}${w.isDirty ? " (unsaved)" : ""}${w.id === activeId ? ", shown below" : ""}${at}`)
    }
    const byId = new Map(graph.nodes.map(n => [n.id, n]))
    const labelCount = new Map<string, number>()
    for (const n of graph.nodes) if (n.label) labelCount.set(n.label, (labelCount.get(n.label) ?? 0) + 1)
    out.push(`# ${graph.nodes.length} nodes, ${graph.connections.length} wires. A node: id, type, "name"; under it, what feeds each input. A name or an id works as a node argument.`)
    for (const n of graph.nodes) {
        const flags = [
            n.isSelected ? "selected" : "",
            n.isHidden ? "hidden" : "",
            n.runtimeError ? "error" : "",
            n.type === "subgraph" ? `inside: magerie read magerie://window/${activeId}/graph/${n.id}` : "",
        ].filter(Boolean)
        out.push(`${n.id} ${n.type}${n.label ? ` ${q(n.label)}` : ""}${flags.length ? ` (${flags.join(", ")})` : ""}`)
        for (const c of graph.connections) {
            if (c.toNodeId !== n.id) continue
            const from = byId.get(c.fromNodeId)
            const src = from ? refName(from, labelCount) : c.fromNodeId
            const fromPort = from && from.outputs.length === 1 ? "" : `.${portName(from, c.fromPortId, "outputs")}`
            out.push(`    ${portName(n, c.toPortId, "inputs")} <- ${src}${fromPort}`)
        }
    }
    out.push(`# Params, ports and positions: magerie board --full, or one node: magerie read magerie://window/${activeId}/node/<id>`)
    return out.join("\n")
}
