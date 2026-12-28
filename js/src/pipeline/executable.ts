// The one GraphNode -> ExecutableNode cast, so call sites don't each repeat it.

import type { GraphNode } from "../graph-model"
import type { ExecutableNode } from "./types"
import type { NodeType, NodeParamsMap } from "../nodes"

export function toExecutableNode(node: GraphNode): ExecutableNode {
    return {
        ...node,
        type: node.type as NodeType,
        params: (node.params ?? {}) as NodeParamsMap[NodeType],
    }
}

export function toExecutableNodes(nodes: GraphNode[]): ExecutableNode[] {
    return nodes.map(toExecutableNode)
}
