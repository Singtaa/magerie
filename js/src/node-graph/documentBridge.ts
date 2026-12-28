// Runtime <-> Document conversion bridge.
//
// The runtime graph (`Graph` / `GraphNode` from `graph-model`) and the
// document graph (`DocumentGraph` / `DocumentNode` from `document`) are
// the same data with different lifetimes: the runtime form lives in
// React state and drives the editor UI; the document form is the
// JSON-serialisable snapshot that gets written into `.mage` manifests.
//
// Two helpers walk between them. They MUST stay in step on every field
// a node carries outside `params` (hidden, minimal, exported, etc.) or
// state silently disappears on save / load. The `minimal` field was the
// regression that motivated extracting these into their own module:
// hidden in `index.tsx` they had no test coverage, and the new field
// stayed unsaved for a release.
//
// Tested in `js/tests/node-state-persistence.test.tsx`.

import type { Graph } from "../graph-model"
import { validateInstanceOfReferences } from "../graph-model"
import type { GraphNode } from "../graph-model"
import type { AnyDocumentNode, DocumentGraph, NodeType } from "../document"
import { getNodeRegistry, keepsRotation } from "../nodes"
import { createGraphNode } from "./nodeFactory"

/** Union of GraphNode's OPTIONAL keys, derived from the type itself. */
type OptionalGraphNodeField = {
    [K in keyof GraphNode]-?: undefined extends GraphNode[K] ? K : never
}[keyof GraphNode]

/** Compile-time bridge checklist: every optional `GraphNode` field must
 *  appear here, and `tsc --noEmit` (gated in ./test.sh) fails the moment
 *  a new optional field is added to `GraphNode` without a matching entry.
 *  When that happens: wire the field through BOTH converters below and
 *  add a sample value to the combined round-trip test in
 *  `js/tests/node-state-persistence.test.tsx` (which iterates this
 *  object). This is the enforcement the `minimal` and `rotation`
 *  regressions were missing — both fields shipped without bridge wiring
 *  and silently dropped on save / load. (#287 item 5) */
export const BRIDGED_OPTIONAL_FIELDS = {
    width: true,
    height: true,
    rotation: true,
    params: true,
    hidden: true,
    minimal: true,
    managedBy: true,
    exported: true,
    instanceOf: true,
    subgraph: true,
    paramsVersion: true,
} as const satisfies Record<OptionalGraphNodeField, true>

/** Drop `_`-prefixed params from the persisted document. Engine-only params
 *  (`_members`, script arm state, ...) are injected at pipeline-push time and
 *  must never round-trip (#536).
 *  Returns the input object untouched when there is nothing to strip. */
function stripEngineOnlyParams(params: Record<string, unknown>): Record<string, unknown> {
    let dirty = false
    for (const k in params) {
        if (k.startsWith("_")) { dirty = true; break }
    }
    if (!dirty) return params
    const out: Record<string, unknown> = {}
    for (const k in params) {
        if (!k.startsWith("_")) out[k] = params[k]
    }
    return out
}

/** Convert a runtime `Graph` snapshot into a `DocumentGraph` for
 *  persistence. Every per-node field that needs to round-trip lives in
 *  the object literal below; adding a new one means adding a line here
 *  AND a matching line in `documentNodeToGraphNode`. */
export function graphToDocumentGraph(graph: Graph): DocumentGraph {
    const registry = getNodeRegistry()
    const nodes = graph.nodes.map(node => {
        const def = registry.get(node.type)
        const docNode: Record<string, unknown> = {
            id: node.id,
            type: node.type as NodeType,
            x: node.x,
            y: node.y,
            label: node.label,
            inputs: node.inputs,
            outputs: node.outputs,
            params: stripEngineOnlyParams((node.params ?? {}) as Record<string, unknown>),
            width: node.width,
            height: node.height,
            rotation: node.rotation,
            // Registry first: a type this build knows has current params by
            // construction, so its definition is the authority and a stale
            // stored number must never be written back. `node.paramsVersion`
            // is set ONLY for an unregistered type (see the load direction),
            // so the two are never both defined — this is the same answer
            // `packageNode` gives, written in the order that makes the
            // precedence obvious. Without the fallback an unregistered type
            // wrote `undefined`, JSON dropped the key, and the reader's
            // "missing means v1" rule re-ran the whole migration chain over
            // already-current params (#607).
            paramsVersion: def?.paramsVersion ?? node.paramsVersion,
            hidden: node.hidden,
            minimal: node.minimal,
            managedBy: node.managedBy,
            exported: node.exported,
            instanceOf: node.instanceOf,
        }
        if (node.subgraph) docNode.subgraph = node.subgraph
        return docNode
    }) as unknown as AnyDocumentNode[]
    const docGraph: DocumentGraph = { nodes, connections: graph.connections }
    // EVERY annotation collection must appear in this gate or it is silently
    // dropped on save (#536 P0 finding). `groups` was missing (#621): a frame
    // whose only content is groups lost them on save.
    if (graph.annotations && (
        graph.annotations.strokes.length > 0 ||
        (graph.annotations.paths?.length ?? 0) > 0 ||
        (graph.annotations.texts?.length ?? 0) > 0 ||
        (graph.annotations.images?.length ?? 0) > 0 ||
        (graph.annotations.groups?.length ?? 0) > 0
    )) {
        docGraph.annotations = graph.annotations
    }
    return docGraph
}

/** Strip the JavaScript node's Run nonce on load (#281). This build arms only
 *  on the Run button's runtime request, never on params (#1383), so a saved
 *  nonce is inert here; the strip stays because a document can travel to an
 *  older build that would honour it. Applied on BOTH load paths: a code node
 *  this build does not register is carried verbatim. */
function scrubRunNonce(node: GraphNode): void {
    if (node.params && "_runNonce" in node.params) {
        delete (node.params as Record<string, unknown>)._runNonce
    }
}

/** Load path for a type this build does not register: the document is the
 *  ONLY authority, so the node is a verbatim carry. No `createGraphNode`,
 *  no registry lookup, no `calculateNodeMinSize` clamp: the factory knows
 *  nothing about the type, and every registry-derived default it would
 *  substitute (empty ports, a 220x80 floor, no params) is a lossy guess
 *  that `graphToDocumentGraph` then writes back over the real values on the
 *  next save. #607 (paramsVersion) and #615 (ports) each patched one such
 *  field back after the fact; the width/height clamp was the next one in
 *  line. Carrying the whole node closes the class: for an unregistered
 *  node `graphToDocumentGraph(documentNodeToGraphNode(doc))` is the
 *  identity on every field the document form carries. Fields `GraphNode`
 *  requires that the document lacks get neutral values. */
function carryUnregisteredDocumentNode(n: AnyDocumentNode): GraphNode {
    const node: GraphNode = {
        id: n.id,
        type: n.type,
        x: n.x ?? 0,
        y: n.y ?? 0,
        label: n.label ?? n.type,
        inputs: Array.isArray(n.inputs) ? n.inputs.map(port => ({ ...port })) : [],
        outputs: Array.isArray(n.outputs) ? n.outputs.map(port => ({ ...port })) : [],
    }
    if (n.params !== undefined) node.params = { ...(n.params as Record<string, unknown>) }
    // Every optional GraphNode field, in the checklist's own order, copied
    // whenever the document has a value (falsy included; `hidden: false` is
    // a value, not an absence).
    const source = n as unknown as Record<string, unknown>
    const target = node as unknown as Record<string, unknown>
    for (const key of Object.keys(BRIDGED_OPTIONAL_FIELDS) as (keyof typeof BRIDGED_OPTIONAL_FIELDS)[]) {
        if (key === "params") continue
        if (source[key] !== undefined) target[key] = source[key]
    }
    scrubRunNonce(node)
    return node
}

/** Convert a single `DocumentNode` back into a runtime `GraphNode`.
 *
 *  Two paths, decided by whether this build registers the type:
 *  - Registered: go through `createGraphNode` first to resolve
 *    registry-driven defaults (ports, sizing, default params), then layer
 *    the document's per-node fields on top. The order matters: registry
 *    first, doc overrides second, so saved fields win against drift in
 *    registry defaults.
 *  - Unregistered: the document is carried verbatim (see
 *    `carryUnregisteredDocumentNode`). The registry is the authority only
 *    for types it knows. */
export function documentNodeToGraphNode(n: AnyDocumentNode): GraphNode {
    if (!getNodeRegistry().has(n.type)) return carryUnregisteredDocumentNode(n)
    // `minimal` flows INTO createGraphNode (not layered on after) so the
    // min-size floor uses the minimal-rect dimensions. Otherwise the
    // saved minimal width/height get clamped up to the non-minimal min
    // and ports place against an oversized rect even though the body
    // renders minimal. See `js/src/node-graph/nodeFactory.ts` for the
    // size-floor logic.
    const node = createGraphNode({
        type: n.type as NodeType,
        x: n.x ?? 0,
        y: n.y ?? 0,
        id: n.id,
        label: n.label,
        width: n.width,
        height: n.height,
        params: n.params as Record<string, unknown>,
        minimal: n.minimal,
        restoring: true,
    })
    if (n.params) {
        node.params = { ...(node.params ?? {}), ...n.params }
    }
    scrubRunNonce(node)
    if (n.hidden) node.hidden = n.hidden
    // 0 is the default, so only a real rotation needs restoring (mirrors
    // the nodePackage transport path, which uses the same guard), and only
    // on a type that draws one (#999).
    if (n.rotation && keepsRotation(node.type)) node.rotation = n.rotation
    if (n.managedBy) node.managedBy = n.managedBy
    if (n.exported) node.exported = n.exported
    if (n.instanceOf) node.instanceOf = n.instanceOf
    if (n.subgraph) node.subgraph = n.subgraph
    // `paramsVersion` is deliberately NOT copied for a registered type: the
    // registry is the authority (params are already current here, since
    // `migrateDocumentNodes` ran during load), and copying a stale number
    // onto the runtime node would write it straight back out and re-trigger
    // the migration on the next open (#607). The unregistered path above is
    // where the document's own version (and ports, #615) are kept.
    return node
}

/** Convenience: convert a whole `DocumentGraph.nodes` array. Wraps the
 *  per-node converter with the standard `validateInstanceOfReferences`
 *  pass so dangling `instanceOf` pointers get cleaned up on load. Every
 *  document-load path uses this; callers that needed only the per-node
 *  conversion still have `documentNodeToGraphNode`. */
export function documentNodesToGraphNodes(nodes: AnyDocumentNode[]): GraphNode[] {
    return validateInstanceOfReferences(nodes.map(documentNodeToGraphNode))
}
