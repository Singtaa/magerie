// A native result in the JS shape consumers expect (NodeExecutionResult):
// one batched settle record, or a node's outputs read back from the handle
// for a "nodeComplete" event. Split from NativePipelineEngine.ts at the size
// cap; translation with no state of its own (a cache hit is told to a node
// that keeps state from its runs).

import type { NativeNodePortOutput, PipelineHandle } from "../magerie"
import type { NodeType } from "../node-types"
import type { ExecutableNode, NodeExecutionResult, NodeResolver, PortOutput, Renderable } from "./types"
import { DIRECTIVE_TYPE_TO_PORT_TYPE, directiveManifest } from "./nativePipelineHelpers"
import { translateNativeOutputToNodeOutput } from "./nativeOutputCodec"

/** What the translation reads from its engine. */
export interface ResultDeps {
    readonly handle: PipelineHandle
    readonly nodeResolver: NodeResolver
    readonly nodeMap: ReadonlyMap<string, ExecutableNode>
    readonly renderer2dStash: Map<string, Renderable>
}

// Translate one batched settle record (AGR P2.4): outputs arrive
// inline, so this is pure local work — node lookup from the JS
// mirror (no paramsJson re-parse), port types from the registry
// def, no native calls. Port ids in the cache are executor-returned
// (short form); tolerate the prefixed form like native's
// GetNodeOutput does.
export function translateSettledRecord(deps: ResultDeps, rec: { nodeId: string; fromCache: boolean; outputs: NativeNodePortOutput[] }): NodeExecutionResult | null {
    const mirrorNode = deps.nodeMap.get(rec.nodeId)
    let nodeType = mirrorNode?.type as NodeType | undefined
    let nodeParams: unknown = mirrorNode?.params
    if (!nodeType) {
        // Raw-handle harnesses (bindGraph + handle.execute without
        // engine.setGraph) never populate the JS mirror — fall back
        // to the bound graph. One FFI lookup, never hit on the
        // production path where the mirror is authoritative.
        const graphId = deps.handle.boundGraphId()
        const g = graphId ? magerie.graph.get(graphId) : null
        const nativeNode = g?.getNode(rec.nodeId)
        nodeType = nativeNode?.type as NodeType | undefined
        nodeParams = nativeNode?.params
    }
    if (!nodeType) return null
    const def = deps.nodeResolver.getDefinition(nodeType)
    if (!def) return null
    const prefix = `${rec.nodeId}-`
    const outputs: PortOutput[] = []
    for (const portDef of def.ports.outputs) {
        const native = rec.outputs.find(
            (o) => o.portId === portDef.id || o.portId === prefix + portDef.id
                || portDef.id === prefix + o.portId,
        )
        if (!native) continue
        outputs.push({
            portId: portDef.id,
            output: translateNativeOutputToNodeOutput(native, portDef.type, deps.renderer2dStash),
        })
    }
    // Script-node dynamic outputs (//@output → params.outputManifest) are
    // invisible to the static-port loop — the same static-def blindness
    // as dispatchExecutor's input map (#451). Fold them in with the same
    // dual-form id matching; decode types come from the manifest.
    for (const entry of directiveManifest(nodeParams, "outputManifest")) {
        const shortId = `out-${entry.name}`
        if (outputs.some((o) => o.portId === shortId)) continue
        const native = rec.outputs.find(
            (o) => o.portId === shortId || o.portId === prefix + shortId,
        )
        if (!native) continue
        const destType = DIRECTIVE_TYPE_TO_PORT_TYPE[entry.type ?? ""] ?? "number"
        outputs.push({
            portId: shortId,
            output: translateNativeOutputToNodeOutput(native, destType, deps.renderer2dStash),
        })
    }
    // A node whose output ports are its own (a Subgraph's boundary
    // ports): typed by the node's port, so its video reaches the playback
    // store (#874). Its inside answers by the full id, a fed one (#1060)
    // by the short one. A directive port is already in, by its short id.
    if (def.ports.outputs.length === 0) {
        for (const port of mirrorNode?.outputs ?? []) {
            if (outputs.some((o) => o.portId === port.id || prefix + o.portId === port.id)) continue
            const native = rec.outputs.find((o) => o.portId === port.id || prefix + o.portId === port.id)
            if (!native) continue
            outputs.push({
                portId: port.id,
                output: translateNativeOutputToNodeOutput(native, port.type, deps.renderer2dStash),
            })
        }
    }
    // Sink pass-through (#418 regression). A node with NO declared output
    // ports (the Export node) may still emit an owned-copy image on an
    // internal port ("result") purely so its texture reaches
    // nodeOutputTextures for the node preview. The
    // declared-port loop above skips it (nothing to match), which silently
    // broke image export. Forward any image-bearing native output for such
    // sinks - restores the pre-#304-refactor behavior WITHOUT making the node
    // chainable (it still declares no output, so it stays out of the
    // "Export Image..." menu + the graph topology). Skips ports the
    // manifest pass already surfaced.
    if (def.ports.outputs.length === 0) {
        for (const native of rec.outputs) {
            if (native.textureId && !outputs.some((o) => o.portId === native.portId)) {
                outputs.push({
                    portId: native.portId,
                    output: translateNativeOutputToNodeOutput(native, "image", deps.renderer2dStash),
                })
            }
        }
    }
    // A cache hit shows an earlier output: a node that keeps state from its
    // own runs follows it (NodeDefinition.recall).
    if (rec.fromCache) def.recall?.(rec.nodeId, outputs)
    return { nodeId: rec.nodeId, outputs, duration: 0, fromCache: rec.fromCache }
}

// Reconstruct the JS-shaped NodeExecutionResult for the
// "nodeComplete" event. Native emits only nodeId; the shim looks
// up the node-type via the bound GraphCore handle, enumerates
// output ports from the registry, and translates each port's
// NativeNodePortOutput back into the tagged NodeOutput shape
// consumers expect.
export function buildNodeExecutionResult(deps: ResultDeps, nodeId: string, fromCache: boolean): NodeExecutionResult | null {
    const graphId = deps.handle.boundGraphId()
    if (!graphId) return null
    const graph = magerie.graph.get(graphId)
    if (!graph) return null
    const node = graph.getNode(nodeId)
    if (!node) return null
    const def = deps.nodeResolver.getDefinition(node.type)
    if (!def) return null
    const outputs: PortOutput[] = []
    for (const portDef of def.ports.outputs) {
        const native = deps.handle.getNodeOutput(nodeId, portDef.id)
        if (!native) continue
        outputs.push({
            portId: portDef.id,
            output: translateNativeOutputToNodeOutput(native, portDef.type, deps.renderer2dStash),
        })
    }
    // Script-node dynamic outputs — same manifest pass as
    // translateSettledRecord (#451); the executor emits short port ids,
    // with the prefixed form as a fallback.
    for (const entry of directiveManifest(node.params, "outputManifest")) {
        const shortId = `out-${entry.name}`
        if (outputs.some((o) => o.portId === shortId)) continue
        const native = deps.handle.getNodeOutput(nodeId, shortId)
            ?? deps.handle.getNodeOutput(nodeId, `${nodeId}-${shortId}`)
        if (!native) continue
        const destType = DIRECTIVE_TYPE_TO_PORT_TYPE[entry.type ?? ""] ?? "number"
        outputs.push({
            portId: shortId,
            output: translateNativeOutputToNodeOutput(native, destType, deps.renderer2dStash),
        })
    }
    // duration isn't tracked native-side yet — placeholder until
    // P4 follow-up adds per-node timing to NodeExecuted events.
    return { nodeId, outputs, duration: 0, fromCache }
}
