// The person's Run, for tests that execute a JavaScript node. The node arms
// on a Run only from the request the Run button makes, never from its params
// (#1383), so a test's `_runNonce` stands for how many times the person
// pressed Run: these make the matching request, for one node or for every
// JavaScript node of a board at every level.

import { _setJavaScriptRunRequestForTests } from "../../src/nodes/testing"
import { javaScriptNode } from "../../src/nodes/generators/javascript"
import type { ExecutionContext } from "../../src/pipeline"
import type { JavaScriptNodeParams } from "../../src/node-types"

interface NodeLike { id: string; type: string; params?: unknown; subgraph?: unknown }

/** `params._runNonce` Runs of `nodeId`; none when it marks none. */
export function requestRunsInParams(nodeId: string, params: unknown): void {
    const n = (params as { _runNonce?: unknown } | undefined)?._runNonce
    _setJavaScriptRunRequestForTests(nodeId, typeof n === "number" && n > 0 ? n : 0)
}

/** Every JavaScript node whose params mark a Run, Subgraph interiors
 *  included. */
export function requestRunsInGraph(nodes: readonly NodeLike[]): void {
    for (const node of nodes) {
        const n = (node.params as { _runNonce?: unknown } | undefined)?._runNonce
        if (node.type === "javascript" && typeof n === "number" && n > 0) _setJavaScriptRunRequestForTests(node.id, n)
        const inside = (node.subgraph as { nodes?: NodeLike[] } | undefined)?.nodes
        if (inside) requestRunsInGraph(inside)
    }
}

/** Execute a JavaScript node as the person would after the Runs its test
 *  params mark: `requestRunsInParams`, then the executor. */
export function runJavaScriptNode(params: unknown, context: ExecutionContext): ReturnType<typeof javaScriptNode.execute> {
    requestRunsInParams(context.nodeId, params)
    return javaScriptNode.execute(params as JavaScriptNodeParams, context)
}
