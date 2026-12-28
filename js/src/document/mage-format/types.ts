// The stored graph shape of subgraph sidecars (../subgraphSidecar.ts). The
// document itself persists as a JSON manifest (../io.ts).

export interface MageGraph {
    nodes: MageGraphNode[]
    connections: MageGraphConnection[]
}

export interface MageGraphNode {
    /** UUID v4. */
    id: string
    type: string
    label: string
    params: Record<string, unknown>
    /** Omitted in a sidecar: current (see ./convert.ts). */
    paramsVersion?: number
    hidden?: boolean
    /** Square image-only rendering. */
    minimal?: boolean
    /** E.g. an Import node. */
    managedBy?: string
    exported?: boolean
    /** Shares that node's internal definition. */
    instanceOf?: string
    subgraph?: MageGraph
}

export interface MageGraphConnection {
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
    /** The user cannot delete or replace it. */
    managed?: boolean
}
