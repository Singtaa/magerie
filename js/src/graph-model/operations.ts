// Pure, immutable graph operations: test utilities (see index.ts).

import type { Graph, GraphNode, Connection } from "./types"

// Node Operations

export function addNode(graph: Graph, node: GraphNode): Graph {
    return {
        ...graph,
        nodes: [...graph.nodes, node],
    }
}

export function addNodes(graph: Graph, nodes: GraphNode[]): Graph {
    if (nodes.length === 0) return graph
    return {
        ...graph,
        nodes: [...graph.nodes, ...nodes],
    }
}

/** Removes their connections too. */
export function removeNodes(graph: Graph, nodeIds: Set<string>): Graph {
    if (nodeIds.size === 0) return graph

    return {
        nodes: graph.nodes.filter((n) => !nodeIds.has(n.id)),
        connections: graph.connections.filter(
            (c) => !nodeIds.has(c.fromNodeId) && !nodeIds.has(c.toNodeId)
        ),
    }
}

/** Removes its connections too. */
export function removeNode(graph: Graph, nodeId: string): Graph {
    return removeNodes(graph, new Set([nodeId]))
}

export function moveNodes(
    graph: Graph,
    nodeIds: Set<string>,
    dx: number,
    dy: number
): Graph {
    if (nodeIds.size === 0 || (dx === 0 && dy === 0)) return graph

    return {
        ...graph,
        nodes: graph.nodes.map((n) =>
            nodeIds.has(n.id)
                ? { ...n, x: n.x + dx, y: n.y + dy }
                : n
        ),
    }
}

export function moveNode(
    graph: Graph,
    nodeId: string,
    dx: number,
    dy: number
): Graph {
    return moveNodes(graph, new Set([nodeId]), dx, dy)
}

/**
 * Pass x/y when resizing from a non-bottom-right corner, so the opposite
 * corner stays anchored in world space.
 */
export function resizeNode(
    graph: Graph,
    nodeId: string,
    width: number,
    height: number,
    x?: number,
    y?: number
): Graph {
    return {
        ...graph,
        nodes: graph.nodes.map((n) =>
            n.id === nodeId
                ? {
                    ...n,
                    width,
                    height,
                    ...(x !== undefined ? { x } : {}),
                    ...(y !== undefined ? { y } : {}),
                }
                : n
        ),
    }
}

export function updateNodeParams(
    graph: Graph,
    nodeId: string,
    params: Record<string, unknown>
): Graph {
    return {
        ...graph,
        nodes: graph.nodes.map((n) =>
            n.id === nodeId
                ? { ...n, params: { ...n.params, ...params } }
                : n
        ),
    }
}

export function setNodeParams(
    graph: Graph,
    nodeId: string,
    params: Record<string, unknown>
): Graph {
    return {
        ...graph,
        nodes: graph.nodes.map((n) =>
            n.id === nodeId ? { ...n, params } : n
        ),
    }
}

export function setNodeLabel(
    graph: Graph,
    nodeId: string,
    label: string
): Graph {
    return {
        ...graph,
        nodes: graph.nodes.map((n) =>
            n.id === nodeId ? { ...n, label } : n
        ),
    }
}

export function updateNode(
    graph: Graph,
    nodeId: string,
    updates: Partial<Omit<GraphNode, "id">>
): Graph {
    return {
        ...graph,
        nodes: graph.nodes.map((n) =>
            n.id === nodeId ? { ...n, ...updates } : n
        ),
    }
}

// Connection Operations

export function addConnection(graph: Graph, connection: Connection): Graph {
    return {
        ...graph,
        connections: [...graph.connections, connection],
    }
}

export function removeConnections(graph: Graph, connectionIds: Set<string>): Graph {
    if (connectionIds.size === 0) return graph

    return {
        ...graph,
        connections: graph.connections.filter((c) => !connectionIds.has(c.id)),
    }
}

export function removeConnection(graph: Graph, connectionId: string): Graph {
    return removeConnections(graph, new Set([connectionId]))
}

// Bulk Operations

export function createEmptyGraph(): Graph {
    return {
        nodes: [],
        connections: [],
    }
}

/**
 * Returns the copies; the caller adds them. Params are copied verbatim, so
 * copies alias the same `assetRef` blobs: callers needing independent
 * assets remap refs themselves. Production duplication goes through
 * `useClipboard` → `packageFromNodes` → `importPackage`, which re-keys
 * assets.
 */
export function duplicateNodes(
    nodes: GraphNode[],
    nodeIds: Set<string>,
    offsetX: number,
    offsetY: number,
    generateId: () => string
): GraphNode[] {
    const nodesToDuplicate = nodes.filter((n) => nodeIds.has(n.id))

    return nodesToDuplicate.map((node) => ({
        ...node,
        id: generateId(),
        x: node.x + offsetX,
        y: node.y + offsetY,
    }))
}

// Query Helpers

export function findNode(graph: Graph, nodeId: string): GraphNode | undefined {
    return graph.nodes.find((n) => n.id === nodeId)
}
