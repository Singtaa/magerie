// Native graph shadow (#142 G5): a singleton GraphHandle mirroring the JS
// graph, for consumers that read topology without React (the
// NativePipelineEngine). React state is the input directly; nothing on the
// production read path derives from native. A render-authority flip (reading
// React state back through `handle.snapshotNodes()`) was tried and reverted;
// a retry needs a purpose-built mergeNativeNode contract.
//
// Pinned by js/tests/graph-native-shadow.test.tsx (lifecycle, round-trip) and
// subgraph-transition-clear.test.tsx.

import type { Graph, GraphNode, Connection, PortType, ChildGraphSyncProvider, NodeTypeSchemaDef } from "./types"
// No value-import of nodes/ (#316): nodes/index.ts injects the registry
// through registerNodeTypeSchemaSource at import, and every path that
// creates the root handle loads nodes/ first.
import type {
    GraphHandle,
    GraphPortType,
    GraphNodeData,
    GraphConnectionData,
    GraphPortDef,
} from "../magerie"
import { registerSuiteGlobal } from "../utils"

/**
 * Survives JS hot reload: the native registry outlives the QuickJS VM.
 */
let rootHandle: GraphHandle | null = null

/**
 * Creates the handle and registers every NodeType schema on first call.
 * Null if native create fails, which makes the shadow a no-op.
 */
export function getRootGraphHandle(): GraphHandle | null {
    if (rootHandle) return rootHandle
    const handle = magerie.graph.create()
    if (!handle) return null
    registerAllNodeTypeSchemas(handle)
    rootHandle = handle
    return rootHandle
}

let nodeTypeSchemaSource: (() => readonly NodeTypeSchemaDef[]) | null = null

/** Read lazily at handle creation, so registering only has to precede the
 *  first getRootGraphHandle(). */
export function registerNodeTypeSchemaSource(source: () => readonly NodeTypeSchemaDef[]): void {
    nodeTypeSchemaSource = source
}

/** Called once at handle creation; a node type added later needs
 *  `handle.registerNodeType(...)`. Re-registering is harmless (hot reload). */
export function registerAllNodeTypeSchemas(handle: GraphHandle): void {
    if (!nodeTypeSchemaSource) {
        console.warn("[nativeShadow] no node-type schema source registered - handle created before nodes/ loaded")
        return
    }
    for (const def of nodeTypeSchemaSource()) {
        handle.registerNodeType({
            type: def.type,
            inputs:  def.ports.inputs.map(portDefToSchema),
            outputs: def.ports.outputs.map(portDefToSchema),
            // A per-node function (Particles) registers as "may be": native keeps
            // one flag per type, and its schema queries are a conservative superset.
            isTimeDependent: def.capabilities?.timeDependent === true || typeof def.capabilities?.timeDependent === "function",
            followsInput: def.capabilities?.followsInput === true,
            takesCharacter: def.capabilities?.takesCharacter === true,
            displayName: def.displayName,
        })
    }
}

function portDefToSchema(p: { id: string; type: PortType; alignWithParam?: string }): GraphPortDef {
    return {
        id: p.id,
        type: portTypeToNative(p.type),
        ...(p.alignWithParam !== undefined ? { alignWithParam: p.alignWithParam } : {}),
    }
}

/**
 * The unions match today; the switch keeps a divergence from leaking
 * through as an undeclared native enum.
 */
function portTypeToNative(t: PortType): GraphPortType {
    switch (t) {
        case "image":      return "image"
        case "number":     return "number"
        case "vector2":    return "vector2"
        case "vector3":    return "vector3"
        case "vector4":    return "vector4"
        case "color":      return "color"
        case "text":       return "text"
        case "video":      return "video"
        case "renderer2d": return "renderer2d"
        case "material":   return "material"
        case "imageArray": return "imageArray"
        case "signal":     return "signal"
        case "mesh":       return "mesh"
        case "skeleton":   return "skeleton"
        case "effect":     return "effect"
        case "path":       return "path"
        case "table":      return "table"
        case "any":        return "any"
    }
    // A PortType member without a case fails tsc here instead of degrading to
    // "any" at runtime, which is how `material` shipped broken: native
    // validation took material ports as wildcards while the JS validators
    // isolated them, so production accepted wires tests rejected (#287 item
    // 11). When this errors, also extend the native PortType enum
    // (GraphCore.h), StringToPortType / PortTypeToString (GraphBindings.cpp)
    // and GraphPortType (magerie.d.ts).
    const _exhaustive: never = t
    return _exhaustive
}

/** `params` and `ports` pass through; the binding stringifies them.
 *
 *  `subgraphId` (AGR P5.1, #321): the native child GraphCore mirroring this
 *  node's interior, from the child-graph sync provider. Without it native
 *  treats the node as a non-subgraph and the "subgraph" executor outputs
 *  nothing. */
export function nodeToNative(n: GraphNode, subgraphId?: string): GraphNodeData {
    return {
        id: n.id,
        type: n.type,
        x: n.x,
        y: n.y,
        ...(n.label !== undefined ? { label: n.label } : {}),
        ...(n.width !== undefined ? { width: n.width } : {}),
        ...(n.height !== undefined ? { height: n.height } : {}),
        ...(n.rotation !== undefined ? { rotation: n.rotation } : {}),
        ...(n.params !== undefined ? { params: n.params } : {}),
        // Per instance: dynamic-port nodes (Plot, subgraphs) vary by params.
        ports: { inputs: n.inputs, outputs: n.outputs },
        ...(n.hidden ? { hidden: true } : {}),
        ...(n.minimal ? { minimal: true } : {}),
        ...(n.exported ? { exported: true } : {}),
        ...(n.instanceOf ? { instanceOf: n.instanceOf } : {}),
        // The JS sidecar `n.subgraph` stays the editing authority; this is
        // the id of the child GraphCore the provider expanded it into.
        ...(subgraphId ? { subgraph: subgraphId } : {}),
        ...(n.managedBy ? { managedBy: n.managedBy } : {}),
    }
}

export function connectionToNative(c: Connection): GraphConnectionData {
    return {
        id: c.id,
        fromNodeId: c.fromNodeId,
        fromPortId: c.fromPortId,
        toNodeId: c.toNodeId,
        toPortId: c.toPortId,
        ...(c.managed ? { managed: true } : {}),
    }
}

// Pipeline-owned phantom connections (#266)
//
// Image instances are fed by `_phantom:*` connections that exist only in
// the pipeline, never in the React graph, so any other writer's push
// (useGraphHistory commit/restore) would wipe them from the shadow. The
// funnel re-asserts the pipeline's live phantom set on EVERY push, whoever
// the writer, which is what makes the targeted setNodeParams path (#266)
// safe. NativePipelineEngine.syncGraph refreshes the set, cross-doc
// phantoms already resolved.
let registeredPhantomConnections: Connection[] = []

/**
 * Pipeline layer only.
 */
export function setShadowPhantomConnections(conns: Connection[]): void {
    registeredPhantomConnections = [...conns]
}

// Child-graph sync provider (AGR P5.1, #321)
//
// Mirroring a subgraph interior into a native child GraphCore needs
// node-graph's sidecar-to-runtime expansion (`subgraphToRuntimeGraph`) and
// dynamic-port reconciliation, and graph-model must not import node-graph.
// So node-graph registers a provider at init (`childGraphShadow.ts`); each
// push calls it to create, sync and release the child GraphCores and get a
// `nodeId → childGraphId` map for the parents' `subgraph` links. Unset
// (tests without node-graph, or pre-init), subgraph nodes output nothing.
let childGraphSyncProvider: ChildGraphSyncProvider | null = null

/** The last registration wins (hot reload). */
export function setChildGraphSyncProvider(provider: ChildGraphSyncProvider | null): void {
    childGraphSyncProvider = provider
}

const EMPTY_SUBGRAPH_LINKS: ReadonlyMap<string, string> = new Map()

// Engine-only params (a Frame's `_members`) are derived from the graph
// model, never stored in it, and only the pipeline's push injects them; any
// other writer's push would wipe them (after a document open every Frame
// rendered as an empty fill). Like the phantoms, the funnel re-asserts them
// on every push through a node-graph provider, filling only keys the pushed
// node lacks, so a writer that injected them is never overridden.
export type ShadowTransientParamsProvider = (graph: Graph) => ReadonlyMap<string, Record<string, unknown>>

let transientParamsProvider: ShadowTransientParamsProvider | null = null

/** The last registration wins. */
export function setShadowTransientParamsProvider(provider: ShadowTransientParamsProvider | null): void {
    transientParamsProvider = provider
}

const EMPTY_TRANSIENT_PARAMS: ReadonlyMap<string, Record<string, unknown>> = new Map()

function withTransientParams(n: GraphNode, extra: Record<string, unknown> | undefined): GraphNode {
    if (!extra) return n
    const own = (n.params ?? {}) as Record<string, unknown>
    let params: Record<string, unknown> | null = null
    for (const k of Object.keys(extra)) {
        if (k in own) continue
        params ??= { ...own }
        params[k] = extra[k]
    }
    return params ? { ...n, params: params as GraphNode["params"] } : n
}

/**
 * Atomic: when native rejects the snapshot (duplicate ids, dangling
 * endpoints) it keeps its prior state, so a transient bad JS graph can't
 * poison the shadow. A rejection means the shadow has diverged from React,
 * so it warns. No-op without the native binding.
 */
export function syncGraphToNativeShadow(graph: Graph, options?: { keepView?: boolean }): boolean {
    const handle = getRootGraphHandle()
    if (!handle) return false
    // Children first, so their links are ready to stamp onto the parents.
    const subgraphLinks = childGraphSyncProvider
        ? childGraphSyncProvider(graph)
        : EMPTY_SUBGRAPH_LINKS
    const transient = transientParamsProvider ? transientParamsProvider(graph) : EMPTY_TRANSIENT_PARAMS
    const nodes = graph.nodes.map((n) => nodeToNative(withTransientParams(n, transient.get(n.id)), subgraphLinks.get(n.id)))
    // Dedup by id (the pipeline's own pushes carry phantoms) and drop
    // phantoms whose endpoints aren't in this push (an undo past the
    // instance's creation): one dangling endpoint rejects the whole push.
    const pushedIds = new Set(graph.connections.map((c) => c.id))
    const nodeIds = new Set(graph.nodes.map((n) => n.id))
    const phantoms = registeredPhantomConnections.filter(
        (c) => !pushedIds.has(c.id) && nodeIds.has(c.fromNodeId) && nodeIds.has(c.toNodeId),
    )
    const connections = [...graph.connections, ...phantoms].map(connectionToNative)
    const ok = handle.setGraph(nodes, connections, options)
    if (!ok) {
        console.warn(
            "[graph-native-shadow] native rejected setGraph(",
            nodes.length, "nodes,", connections.length, "connections",
            "); shadow now stale vs. React state",
        )
    }
    return ok
}

/**
 * Releases the native graph too: otherwise every test that touches the
 * shadow leaves a GraphCore in `magerie.graph.list()`.
 */
export function _resetRootGraphHandleForTests(): void {
    registeredPhantomConnections = []
    if (rootHandle) {
        try { rootHandle.release() } catch { /* test env best-effort */ }
    }
    rootHandle = null
}

// The root graph's CONTENT: a board or pipeline that owns a graph pushes it
// here and nothing takes it back, so a later board with no graph owner of its
// own checked its wires against the leftover. The handle itself is never
// released between suites: every live pipeline engine is bound to it.
registerSuiteGlobal("native graph shadow", {
    capture: () => rootHandle?.nodeCount() ?? 0,
    restore: () => { syncGraphToNativeShadow({ nodes: [], connections: [] }) },
})
