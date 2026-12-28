// JavaScript nodes run only on Run or Play (#1383): until then they and
// everything fed by them have nothing to show. A build script runs the ones a
// read needs (runCodeFor), and a refusal of an empty output names the node
// that has not run and how to run it (whyEmpty).

import { getJavaScriptRuntimeError, isJavaScriptArmed, isJavaScriptDocumentTrusted } from "../nodes"
import type { GraphSnapshot, MCPContext } from "./types"

const CODE_TYPE = "javascript"

/** The JavaScript nodes `nodeId` reads from on the person's level, itself
 *  included, nearest first. */
function codeNodesFeeding(graph: GraphSnapshot, nodeId: string): string[] {
    const types = new Map(graph.nodes.map(n => [n.id, n.type]))
    const found: string[] = []
    const seen = new Set<string>()
    const queue = [nodeId]
    while (queue.length > 0) {
        const id = queue.shift()!
        if (seen.has(id)) continue
        seen.add(id)
        if (types.get(id) === CODE_TYPE) found.push(id)
        for (const c of graph.connections) if (c.toNodeId === id) queue.push(c.fromNodeId)
    }
    return found
}

function levelOf(ctx: MCPContext, windowId: string): GraphSnapshot | null {
    return ctx.getGraph(windowId, ctx.getUserGraphPath(windowId))
}

/** Before a script reads `nodeId`: presses Run on each JavaScript node
 *  feeding it that never ran or that `touched` holds (made or changed by the
 *  script since its last run), and takes those out of `touched`. The press
 *  is the Run button's own, so an untrusted document still refuses it. */
export function runCodeFor(ctx: MCPContext, windowId: string, nodeId: string, touched: Set<string>): void {
    const level = levelOf(ctx, windowId)
    if (!level) return
    for (const id of codeNodesFeeding(level, nodeId)) {
        if (!touched.has(id) && isJavaScriptArmed(id)) continue
        touched.delete(id)
        ctx.pressNodeButton(windowId, id, "run")
    }
}

function nameOf(graph: GraphSnapshot, id: string): string {
    const node = graph.nodes.find(n => n.id === id)
    return node?.label ? `"${node.label}" (${id})` : id
}

/** Why `nodeId`'s output is empty, when a JavaScript node feeding it is the
 *  cause; else null. */
export function whyEmpty(ctx: MCPContext, windowId: string, nodeId: string): string | null {
    const level = levelOf(ctx, windowId)
    if (!level) return null
    const code = codeNodesFeeding(level, nodeId)
    if (code.length === 0) return null
    const subject = (id: string) => id === nodeId ? `JavaScript node ${nameOf(level, id)}` : `Node ${nodeId} waits on JavaScript node ${nameOf(level, id)}, which`
    for (const id of code) {
        const failed = getJavaScriptRuntimeError(id)
        if (failed) return `${subject(id)} failed: ${failed}`
    }
    if (!isJavaScriptDocumentTrusted()) {
        return `${subject(code[0])} has not run: this document is not trusted, so its code does not run until the person trusts it (a board opened from someone else's .mage).`
    }
    const idle = code.find(id => !isJavaScriptArmed(id))
    if (!idle) return null
    return `${subject(idle)} has not run yet: a JavaScript node runs on its Run button or on Play. ` +
        `Press it: graph_action {"action":"triggerButton","nodeId":"${idle}","buttonKey":"run","awaitCompletion":true}. A build script runs it itself when it reads a node it feeds.`
}
