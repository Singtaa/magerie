// `FixtureBuilder` turns `addNode` / `connect` calls into a `DocumentGraph`.
//
// - Node and connection ids are deterministic (`n001-<type>`, `c001`): the
//   round-trip test in `js/tests/fixtures-roundtrip.test.tsx` relies on
//   the same builder producing the same ids every run.
// - Ports come from the node registry, so a fixture spells out only topology
//   and params.
// - Saved port ids are prefixed with the node id (`<nodeId>-<portId>`), as
//   `createGraphNode` and the GUI persist them; callers pass bare ids. Bare
//   ids still execute (the pipeline matches by port name) but the
//   connections don't draw, because the board looks up prefixed ids.

import type { Connection, Port } from "../graph-model"
import { toLocalPortId } from "../graph-model"
import type {
    AnyDocumentNode,
    DocumentGraph,
    DocumentNode,
} from "../document"
import type { NodeType, NodeParamsMap } from "../node-types"
import { nodeRegistry } from "../nodes"

export interface NodeSpec<T extends NodeType> {
    /** Must be a registered node. */
    type: T
    /** World space. */
    x: number
    y: number
    /** Defaults to the registry's `displayName`. */
    label?: string
    /** Merges over the registry defaults. */
    params?: Partial<NodeParamsMap[T]>
    /** World space. */
    width?: number
    height?: number
}

export class FixtureBuilder {
    private nodes: AnyDocumentNode[] = []
    private connections: Connection[] = []
    private nodeCounter = 0
    private connCounter = 0

    addNode<T extends NodeType>(spec: NodeSpec<T>): DocumentNode<T> {
        const def = nodeRegistry.get(spec.type)
        if (!def) throw new Error(`FixtureBuilder.addNode: unknown node type "${spec.type}"`)

        const id = `n${pad3(++this.nodeCounter)}-${spec.type}`
        const defaults = def.getDefaultParams() as NodeParamsMap[T]
        const params = { ...defaults, ...(spec.params ?? {}) } as NodeParamsMap[T]

        // Prefixed to match createGraphNode / the GUI; `connect()` re-derives
        // the prefixed id from the caller's bare one.
        const node: DocumentNode<T> = {
            id,
            type: spec.type,
            x: spec.x,
            y: spec.y,
            label: spec.label ?? def.displayName,
            inputs: def.ports.inputs.map(p => prefixPort(p, id)),
            outputs: def.ports.outputs.map(p => prefixPort(p, id)),
            params,
        }
        if (spec.width != null) node.width = spec.width
        if (spec.height != null) node.height = spec.height
        // Stamp the definition's current params version. Without it the loader
        // treats the node as v1 and replays every migration over params that
        // are already current (benign for most types, not for brush).
        if (def.paramsVersion != null) node.paramsVersion = def.paramsVersion

        this.nodes.push(node as AnyDocumentNode)
        return node
    }

    /** Takes bare registry port ids ("out-image", "in-a"). Throws on a missing
     *  port, so a fixture fails at build time rather than at load. */
    connect(
        from: DocumentNode<NodeType>,
        fromPortId: string,
        to: DocumentNode<NodeType>,
        toPortId: string,
    ): Connection {
        const fromPrefixed = `${from.id}-${fromPortId}`
        const toPrefixed = `${to.id}-${toPortId}`
        if (!from.outputs.some(p => p.id === fromPrefixed)) {
            throw new Error(
                `FixtureBuilder.connect: node "${from.id}" (${from.type}) has no output port "${fromPortId}". ` +
                `Available: ${from.outputs.map(p => toLocalPortId(from.id, p.id)).join(", ")}`,
            )
        }
        if (!to.inputs.some(p => p.id === toPrefixed)) {
            throw new Error(
                `FixtureBuilder.connect: node "${to.id}" (${to.type}) has no input port "${toPortId}". ` +
                `Available: ${to.inputs.map(p => toLocalPortId(to.id, p.id)).join(", ")}`,
            )
        }
        const conn: Connection = {
            id: `c${pad3(++this.connCounter)}`,
            fromNodeId: from.id,
            fromPortId: fromPrefixed,
            toNodeId: to.id,
            toPortId: toPrefixed,
        }
        this.connections.push(conn)
        return conn
    }

    /** A snapshot; safe to call more than once. */
    build(): DocumentGraph {
        return {
            nodes: this.nodes.slice(),
            connections: this.connections.slice(),
        }
    }
}

function pad3(n: number): string {
    return String(n).padStart(3, "0")
}

function prefixPort(p: Port, nodeId: string): Port {
    return { ...p, id: `${nodeId}-${p.id}` }
}

