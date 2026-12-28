// NativePipelineEngine helpers — pure module-level config + predicates split
// out of NativePipelineEngine.ts (kept the engine class under the file-size
// cap). No engine state; every export here is a pure function or constant the
// engine imports back. PipelineConfig is re-exported from NativePipelineEngine
// (and pipeline/index.ts) so existing import paths stay stable.

import type { Connection, PortType } from "../graph-model"
import type { PortSlot } from "../node-types"
import { toLocalPortId } from "../graph-model"
import type { NativeExecuteRequest, NativeExecutorResult, NativeNodePortOutput, PipelineHandle } from "../magerie"
import type { ImageHandle, NodeDirtyState, NodeOutput, PipelineNodeDefinition, PortOutput, Renderable, PipelineConfig } from "./types"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "./nativeOutputCodec"
import { fedFeedHash, lowerFedFilter, renderedFedVideo, RENDERED_VIDEO_PARAM } from "../video"
import type { FedLiveVideo, FedVideoInput, FedVideoRender, VideoCompositionDesc } from "../video"
import { ensureAssetExtracted, mixTiles, signingPortId, SEED_INPUT_PORT_ID } from "../nodes"
import { coerceOutput } from "../pipeline-core"
import type { RetryTimers } from "../utils"

export const DEFAULT_CONFIG: PipelineConfig = {
    autoExecute: true,
    debounceMs: 100,
    defaultOutputSize: { width: 1024, height: 1024 },
    maxCacheSize: 512 * 1024 * 1024,
    maxCacheEntries: 100,
    sliceBudgetMs: 4,
}

/** //@input / //@output directive keyword → pipeline port type, for decoding
 *  script-node dynamic ports (wired inputs in dispatchExecutor, outputs in
 *  translateSettledRecord / buildNodeExecutionResult). renderer2d and text
 *  are output-only keywords. Mirrors SHADER_TYPE_TO_PORT_TYPE in
 *  node-graph/nodeFactory.ts (kept local: pipeline cannot import node-graph). */
export const DIRECTIVE_TYPE_TO_PORT_TYPE: Record<string, PortType> = {
    image: "image",
    float: "number",
    vec2: "vector2",
    vec3: "vector3",
    vec4: "vector4",
    color: "color",
    renderer2d: "renderer2d",
    text: "text",
}

/** Directive manifest entries (//@input portManifest, //@output
 *  outputManifest) from a script node's params blob. Empty for every
 *  non-script node. */
export function directiveManifest(params: unknown, key: "portManifest" | "outputManifest"): Array<{ name: string; type?: string }> {
    const arr = (params as Record<string, unknown> | null | undefined)?.[key]
    if (!Array.isArray(arr)) return []
    return arr.filter(
        (e): e is { name: string; type?: string } =>
            !!e && typeof (e as { name?: unknown }).name === "string",
    )
}

// Paint texture keys that need a JS-side retain so delete→undo
// preserves strokes across cache eviction.
export function isPaintTextureKey(key: string): boolean {
    return key === "paintCanvasTextureId" || key.startsWith("paintCanvasTextureId:")
}

// Ephemeral filter cache textures — released eagerly on delete, never
// tombstoned. (Mirror of the JS engine's isFilterTextureKey predicate.)
export function isFilterTextureKey(key: string): boolean {
    return key.startsWith("filteredTextureId:")
}

// Keys that own a GPU texture but aren't preserved across delete→undo.
// Released eagerly on removeNode / setGraph-drop / dispose.
export function isEagerReleaseTextureKey(key: string): boolean {
    return key === "snapshotTextureId"
        || key === "lastGeneratedTextureId"
        || isFilterTextureKey(key)
        || isMipChainTextureKey(key)
        || isHistoryTextureKey(key)
        || isKeptTextureKey(key)
}

// A texture a node keeps between its runs as a cache (a Bake's mesh bake
// data, #1381): rebuilt when missing, so never tombstoned.
function isKeptTextureKey(key: string): boolean {
    return key.startsWith("keptTextureId:")
}

// A Shader node's history for a program that reads `previous`
// (nodes/generators/sl/execute.ts): the raw picture of the last step and of
// this time. Redrawn from a clear after an undo, so never tombstoned.
function isHistoryTextureKey(key: string): boolean {
    return key.startsWith("historyTextureId:")
}

// A Shader node's mip chain for a `tex2Dlod` input, one per texture slot
// (nodes/generators/sl/execute.ts). Rebuilt from its input, so never
// tombstoned.
function isMipChainTextureKey(key: string): boolean {
    return key.startsWith("mipChainTextureId:")
}

// How many deleted nodes keep what their undo needs (#820). Two counts
// use it, over different sets, on purpose (#820 P4):
// - native's removed-instance-state LRU (maxRemovedInstanceStates, set
//   when the engine creates its pipeline) counts every deleted node with
//   instance state. The JS retain shim keeps no count: it releases the
//   nodes tombstoneNode reports dropped, since its retains mirror that
//   state. A second count there kept textures native had let go.
// - the paint-session directory (parkPaintEntry, one pool per document)
//   counts deleted paint entries only. It is a memory policy, not the
//   undo's limit: past it a zombie goes to the document (#804, #844)
//   and its undo still works, and ZOMBIE_BYTE_BUDGET bounds it too.
//   Following native's count would let unrelated deletes push paint out
//   and never count an entry whose node holds no state.
export const DELETED_NODE_UNDO_DEPTH = 20

let undoDepthForTests: number | null = null

/** Tests lower the depth to pass it with a few nodes; null restores it. An
 *  engine reads it as it is made, so set it before the board mounts. */
export function _setDeletedNodeUndoDepthForTests(depth: number | null): void {
    undoDepthForTests = depth
}

export function deletedNodeUndoDepth(): number {
    return undoDepthForTests ?? DELETED_NODE_UNDO_DEPTH
}

// Time-dependency lookup. PipelineNodeDefinition deliberately omits
// the `capabilities` field (it's not load-bearing for the pipeline's
// core contract), but JS-side time tracking needs it. Cast through
// an indexed shape rather than widening PipelineNodeDefinition's
// public surface.
export function isTimeDependentDef(def: PipelineNodeDefinition | undefined, params?: unknown): boolean {
    if (!def) return false
    const caps = (def as { capabilities?: { timeDependent?: boolean | ((p: Record<string, unknown>) => boolean) } }).capabilities
    const td = caps?.timeDependent
    // A function decides per node from its params (Particles: only while it moves).
    if (typeof td === "function") return td((params ?? {}) as Record<string, unknown>)
    return td === true
}

/** The moving Subgraph wrappers (`seeds`, the engine's subgraphTimeSeeds)
 *  that only feed layer filters: an Image layer names one as its filter, and
 *  nothing is wired from it (#1057). The layer runs that interior itself each
 *  tick (RunFilterChildGraph: a fresh epoch, the interior evicted after), so
 *  the wrapper's own board pass would run it again on an unwired Source, a
 *  picture nothing reads. Any other unwired wrapper keeps its pass: it is the
 *  only run of that interior, and the interior table it fills (#874) is read
 *  by path. */
export function filterOnlySubgraphIds(
    nodes: ReadonlyArray<{ id: string; type: string; params?: unknown }>,
    connections: ReadonlyArray<Connection>,
    seeds: ReadonlyMap<string, unknown>,
): Set<string> {
    const out = new Set<string>()
    if (seeds.size === 0) return out
    const wired = new Set<string>()
    for (const c of connections) wired.add(c.fromNodeId)
    for (const node of nodes) {
        if (node.type !== "image") continue
        for (const layer of (node.params as { layers?: Array<{ filterNodeId?: string }> } | undefined)?.layers ?? []) {
            const id = layer.filterNodeId
            if (id && seeds.has(id) && !wired.has(id)) out.add(id)
        }
    }
    return out
}

// Map native dirty-state strings ("errored") to the JS enum ("error").
export function nativeStateToJs(state: "clean" | "dirty" | "executing" | "errored"): NodeDirtyState {
    return state === "errored" ? "error" : state
}

/** Driven-value walk shared by the engine's getTimeDrivenValues (playback
 *  gate applied by the caller) and getDrivenParamDisplayValues (#465 K0).
 *  Two channels:
 *  1. Time nodes mirror their sampled output via instance state
 *     ("currentOutput").
 *  2. Any connection into an `alignWithParam` input port surfaces the
 *     upstream's number output under the aligned param key, via native
 *     cache lookup — this is what the read-only driven controls display.
 *  Pure: engine state arrives through the args/closures. */
export function collectDrivenParamValues(
    timeNodeIds: ReadonlySet<string>,
    connectionsByTarget: ReadonlyMap<string, readonly Connection[]>,
    nodeMap: ReadonlyMap<string, { type: string }>,
    getDefinition: (type: string) => PipelineNodeDefinition | undefined,
    readInstanceState: (nodeId: string, key: string) => string | null | undefined,
    readNativeOutput: (nodeId: string, portId: string) => NativeNodePortOutput | null | undefined,
    renderer2dStash: Map<string, Renderable>,
): Map<string, Record<string, number>> {
    const result = new Map<string, Record<string, number>>()

    // 1. Time node outputs — each Time node writes its current
    //    sampled value to instance-state key "currentOutput".
    for (const nodeId of timeNodeIds) {
        const v = readInstanceState(nodeId, "currentOutput")
        if (!v) continue
        try {
            const parsed = JSON.parse(v) as unknown
            if (typeof parsed === "number") {
                result.set(nodeId, { value: parsed })
            }
        } catch { /* malformed; skip */ }
    }

    // 2. Downstream nodes with param-aligned connected inputs: when an
    //    upstream number output feeds a node's `alignWithParam` input,
    //    the param control in the UI should mirror the flowing value.
    //    Walk every targeted connection, extract the upstream output
    //    via native cache lookup.
    for (const [nodeId, conns] of connectionsByTarget) {
        if (timeNodeIds.has(nodeId)) continue
        const node = nodeMap.get(nodeId)
        if (!node) continue
        const def = getDefinition(node.type)
        if (!def?.ports?.inputs) continue

        let nodeValues: Record<string, number> | undefined
        for (const conn of conns) {
            const portDef = def.ports.inputs.find((p) =>
                conn.toPortId === p.id || conn.toPortId === `${nodeId}-${p.id}`,
            )
            if (!portDef?.alignWithParam && !portDef?.alignWithParams?.length) continue
            // The graph Seed adds to the row's value instead of replacing
            // it, so the Seed control stays the node's own and editable.
            if (portDef.id === SEED_INPUT_PORT_ID) continue

            const native = readNativeOutput(conn.fromNodeId, conn.fromPortId)
            if (!native) continue
            const sourceNode = nodeMap.get(conn.fromNodeId)
            if (!sourceNode) continue
            const sourceDef = getDefinition(sourceNode.type)
            const sourcePortDef = sourceDef?.ports.outputs.find((p) =>
                conn.fromPortId === p.id || conn.fromPortId === `${conn.fromNodeId}-${p.id}`,
            )
            if (!sourcePortDef) continue
            const output = translateNativeOutputToNodeOutput(native, sourcePortDef.type, renderer2dStash)
            if (portDef.alignWithParams?.length) {
                // Multi-component mapping: coerce to the port's type first
                // (same as execution does), then spread x/y/z/w onto the
                // listed param keys.
                const coerced = coerceOutput(output, portDef.type)
                const comps =
                    coerced?.type === "number" ? [coerced.value]
                    : coerced?.type === "vector2" ? [coerced.x, coerced.y]
                    : coerced?.type === "vector3" ? [coerced.x, coerced.y, coerced.z]
                    : coerced?.type === "vector4" ? [coerced.x, coerced.y, coerced.z, coerced.w]
                    : coerced?.type === "color" ? [coerced.r, coerced.g, coerced.b, coerced.a]
                    : null
                if (comps) {
                    if (!nodeValues) nodeValues = {}
                    portDef.alignWithParams.forEach((key, i) => {
                        if (i < comps.length) nodeValues![key] = comps[i]
                    })
                }
            } else if (portDef.alignWithParam && output.type === "number") {
                if (!nodeValues) nodeValues = {}
                nodeValues[portDef.alignWithParam] = output.value
            }
        }
        if (nodeValues) result.set(nodeId, nodeValues)
    }

    return result
}

/** Build the executor input map for one dispatch: req.inputs (native
 *  shape) → NodeOutput tagged unions keyed by SHORT destination portId.
 *  Production connections store prefixed port ids (`<nodeId>-<shortId>`)
 *  while node defs use short ids; both forms match. Each input decodes
 *  with the SOURCE port's declared type, then coerces to the destination
 *  type (docs/port-types.md numeric-family rules; subgraph interiors run
 *  this same path, so they coerce alike). Decoding with the destination
 *  type — the old behavior — silently zeroed every numeric-family cross
 *  wire (#287 item 10). Second pass: directive-driven ports (`//@input`
 *  on javascript nodes) exist only in params.portManifest,
 *  never in the static definition — without it, every WIRED directive
 *  input silently reads its declared default. Pinned by the "pipeline
 *  e2e: wired script directive inputs" suite. */
/** ExecutionContext.getInputName: the label of the node wired into `portId`
 *  (short or prefixed), where it is not its type's own name; null when
 *  unwired or unnamed. The request carries the sources only for a label
 *  reader (`readsInputLabels`). */
export function inputName(req: NativeExecuteRequest, portId: string, displayName: (type: string) => string | undefined): string | null {
    const prefixed = `${req.nodeId}-${portId}`
    const source = req.inputSources?.find(s => s.toPortId === portId || s.toPortId === prefixed)
    const label = source?.label.trim() ?? ""
    if (!source || label === "" || label === (displayName(source.type) ?? source.type)) return null
    return label
}

/** Declared type of the output port feeding `toPortId` on the node
 *  being executed, or undefined when unresolvable (no connection,
 *  unknown source node/definition, dynamic ports) - callers fall back
 *  to decoding with the destination type, the pre-coercion behavior.
 *  Uses the engine's JS-side mirrors, so no native round-trip per input.
 *  (#287 item 10) */
export function resolveSourcePortType(
    conns: Connection[] | undefined,
    shortPortId: string,
    prefixedPortId: string,
    nodeMap: ReadonlyMap<string, { type: string }>,
    getDefinition: (type: string) => PipelineNodeDefinition | undefined,
): PortType | undefined {
    const conn = conns?.find(
        (c) => c.toPortId === shortPortId || c.toPortId === prefixedPortId,
    )
    if (!conn) return undefined
    const srcNode = nodeMap.get(conn.fromNodeId)
    if (!srcNode) return undefined
    const srcDef = getDefinition(srcNode.type)
    if (!srcDef) return undefined
    const srcPrefix = `${conn.fromNodeId}-`
    const out = srcDef.ports.outputs.find(
        (p) => p.id === conn.fromPortId || srcPrefix + p.id === conn.fromPortId,
    )
    return out?.type
}

/** A follower's inputs in order and its image outputs, as short ids: its
 *  definition's, or its own when the type declares none (a Subgraph's slots,
 *  #1060 P2e). */
export interface FollowerPorts {
    inputs: string[]
    imageOutputs: string[]
}

type PortList = ReadonlyArray<{ id: string; type: PortType }>

export function followerPorts(def: PipelineNodeDefinition, node: { id: string; inputs: PortList; outputs: PortList } | undefined): FollowerPorts {
    const own = node !== undefined && def.ports.inputs.length === 0 && def.ports.outputs.length === 0
    const inputs: PortList = own ? node.inputs : def.ports.inputs
    const outputs: PortList = own ? node.outputs : def.ports.outputs
    const local = (id: string) => (node ? toLocalPortId(node.id, id) : id)
    return {
        inputs: inputs.map((p) => local(p.id)),
        imageOutputs: outputs.filter((p) => p.type === "image").map((p) => local(p.id)),
    }
}

/** A filter fed a video (#1060, NativeExecuteRequest.videoFed): its image
 *  outputs carry the video plus one region step (video/videoFilters.ts), and
 *  its executor never runs. The first input in port order sets the video. A
 *  Timeline's composite is an error until P3. Rendered (P2c), the rendered
 *  output plays its asset, but only while the render matches what feeds it
 *  (fedFeedHash). `fedLive` (the engine's, by node) gets the live outputs
 *  from the sources, each input read from it where a render above plays
 *  instead: a render serves playback only, never a preview or the next Render. */
export function lowerFedFilterRequest(
    req: NativeExecuteRequest,
    ports: FollowerPorts,
    readAsset: (ref: string) => ArrayBuffer | null,
    fedLive: FedLiveTable,
): NativeExecutorResult {
    const inputs: FedVideoInput[] = []
    for (const v of req.videoInputs ?? []) {
        const slot = req.inputs.find((i) => i.portId === v.toPortId)
        if (!slot?.valueJson) continue
        try {
            inputs.push({ ...v, descriptor: JSON.parse(slot.valueJson) })
        } catch { /* not a descriptor: no video here */ }
    }
    const order = (portId: string) => ports.inputs.indexOf(toLocalPortId(req.nodeId, portId))
    inputs.sort((a, b) => order(a.toPortId) - order(b.toPortId))
    const graphId = req.graphId ?? ""
    const lowered = lowerFedFilter(req.nodeId, graphId, inputs, ports.imageOutputs)
    if ("error" in lowered) return { outputs: [], errorMessage: lowered.error }
    const liveInputs = inputs.map((i) => {
        const live = fedLive.get(i.fromNodeId)?.played ? fedLiveDescriptor(fedLive, i.fromNodeId, toLocalPortId(i.fromNodeId, i.fromPortId)) : undefined
        return live ? { ...i, descriptor: live } : i
    })
    const fromRender = liveInputs.some((i, k) => i !== inputs[k])
    const live = fromRender ? lowerFedFilter(req.nodeId, graphId, liveInputs, ports.imageOutputs) : lowered
    const kept = readFedRender(req.paramsJson)
    const render = kept && (kept.feedHash ?? kept.graphHash) === fedFeedHash(graphId, req.nodeId, signingPortId) ? kept : undefined
    const path = render ? ensureAssetExtracted(readAsset, render.assetRef, ".mp4") : undefined
    const mattePath = render?.matteRef ? ensureAssetExtracted(readAsset, render.matteRef, ".mp4") : undefined
    const outputs = lowered.outputs.flatMap((o) => {
        const descriptor = render && path && o.portId === render.portId
            ? renderedFedVideo(o.descriptor, render, path, mattePath) : o.descriptor
        return encodeNodeOutputToNative({ portId: o.portId, output: { type: "video", descriptor } }, req.nodeId)
    })
    fedLive.set(req.nodeId, { outputs: "error" in live ? lowered.outputs : live.outputs, played: fromRender || !!render }, outputs)
    return { outputs }
}

/** How many of a fed filter's recent outputs keep the live video they came
 *  with: an undo or a revert this many steps back still finds its own. No
 *  native twin: the native cache is one LRU across all nodes. */
const FED_LIVE_RECALL = 8

/** The engine's fed filters' live video, by node (#1060). Only dirty nodes
 *  settle, so a cache hit (an undo, a revert) still changes what the node
 *  shows: it recalls the live video its output was lowered with, as the
 *  cache keeps that output. Not found (further back, or not fed now), the
 *  node is forgotten and its preview reads its output, which is its live
 *  video unless a render plays. */
export class FedLiveTable {
    private live = new Map<string, FedLiveVideo>()
    private recent = new Map<string, Map<string, FedLiveVideo>>()

    get(nodeId: string): FedLiveVideo | undefined { return this.live.get(nodeId) }
    has(nodeId: string): boolean { return this.live.has(nodeId) }

    delete(nodeId: string): void {
        this.live.delete(nodeId)
        this.recent.delete(nodeId)
    }

    /** A run lowered `nodeId` to `outputs`, playing `entry` live. */
    set(nodeId: string, entry: FedLiveVideo, outputs: readonly NativeNodePortOutput[]): void {
        this.live.set(nodeId, entry)
        let recent = this.recent.get(nodeId)
        if (!recent) this.recent.set(nodeId, recent = new Map())
        remember(recent, fedOutputsKey(nodeId, outputs), entry)
    }

    /** A cache hit settled `nodeId` on `outputs`. */
    recall(nodeId: string, outputs: readonly NativeNodePortOutput[]): void {
        const recent = this.recent.get(nodeId)
        if (!recent) return
        const key = fedOutputsKey(nodeId, outputs)
        const entry = recent.get(key)
        if (!entry) {
            this.live.delete(nodeId)
            return
        }
        this.live.set(nodeId, entry)
        remember(recent, key, entry)
    }
}

/** Newest last; the oldest goes past FED_LIVE_RECALL. */
function remember(recent: Map<string, FedLiveVideo>, key: string, entry: FedLiveVideo): void {
    recent.delete(key)
    recent.set(key, entry)
    if (recent.size > FED_LIVE_RECALL) recent.delete(recent.keys().next().value as string)
}

function fedOutputsKey(nodeId: string, outputs: readonly NativeNodePortOutput[]): string {
    return outputs.map((o) => `${toLocalPortId(nodeId, o.portId)}\u0000${o.textureId}\u0000${o.valueJson}`).join("\u0001")
}

/** What a fed filter's image output plays live from its sources (short port
 *  id; absent, its first). */
export function fedLiveDescriptor(fedLive: FedLiveTable, nodeId: string, portId?: string): VideoCompositionDesc | undefined {
    return fedLive.get(nodeId)?.outputs.find((o, i) => portId === undefined ? i === 0 : o.portId === portId)?.descriptor
}

function readFedRender(paramsJson: string | undefined): FedVideoRender | undefined {
    try {
        const render = (paramsJson ? JSON.parse(paramsJson) : {})[RENDERED_VIDEO_PARAM] as FedVideoRender | undefined
        return render?.assetRef ? render : undefined
    } catch {
        return undefined
    }
}

/**
 * A `keepsTiles` node's image outputs tile when its image inputs do
 * (NodeDefinition.keepsTiles). Marks in place; an output whose executor set
 * `tiles` already keeps it.
 */
export function applyKeepsTiles(
    def: PipelineNodeDefinition,
    inputs: ReadonlyMap<string, NodeOutput>,
    outputs: PortOutput[],
): void {
    if (!def.keepsTiles) return
    const images: ImageHandle[] = []
    for (const v of inputs.values()) if (v.type === "image") images.push(v.handle)
    if (!mixTiles(images)) return
    for (const p of outputs) {
        if (p.output.type === "image" && p.output.handle.tiles === undefined) p.output.handle.tiles = true
    }
}

export function buildExecutorInputMap(
    req: NativeExecuteRequest,
    def: PipelineNodeDefinition,
    params: unknown,
    resolveSourceType: (shortPortId: string, prefixedPortId: string) => PortType | undefined,
    renderer2dStash: Map<string, Renderable>,
): Map<string, NodeOutput> {
    const inputMap = new Map<string, NodeOutput>()
    const prefix = `${req.nodeId}-`
    const decode = (shortId: string, destType: PortType): void => {
        if (inputMap.has(shortId)) return
        const prefixed = prefix + shortId
        const nativeInput = req.inputs.find(
            (i) => i.portId === shortId || i.portId === prefixed,
        )
        if (!nativeInput) return
        const sourceType = resolveSourceType(shortId, prefixed)
        const raw = translateNativeOutputToNodeOutput(
            nativeInput, sourceType ?? destType, renderer2dStash)
        const value = sourceType && sourceType !== destType
            ? coerceOutput(raw, destType) ?? raw
            : raw
        inputMap.set(shortId, value)
    }
    for (const portDef of def.ports.inputs) decode(portDef.id, portDef.type)
    for (const entry of directiveManifest(params, "portManifest")) {
        decode(`in-${entry.name}`, DIRECTIVE_TYPE_TO_PORT_TYPE[entry.type ?? ""] ?? "number")
    }
    // Third pass (#628): a Frame's NODE-sourced image members ride managed
    // phantom connections onto synthetic `in-image-<elementId>` ports
    // (graph-model getFrameImagePhantomConnections). vectorFrame declares
    // no inputs and publishes no manifest, so without this pass the native
    // side delivered the input (it re-keys every inbound connection under
    // the destination port) and the JS map silently dropped it - the
    // member drew nothing. Scoped to the Frame so no other node type gains
    // undeclared inputs.
    if (req.nodeType === "vectorFrame") {
        for (const input of req.inputs) {
            const shortId = input.portId.startsWith(prefix) ? input.portId.slice(prefix.length) : input.portId
            if (shortId.startsWith("in-image-")) decode(shortId, "image")
        }
    }
    return inputMap
}

/** Minimal structural view of the engine's graph indexes needed by
 *  resolveExplicitSizeFromGraph (extracted from NativePipelineEngine;
 *  narrow on purpose so this file stays import-light). */
export interface ExplicitSizeGraph {
    resolvedSizes: Map<string, { width: number; height: number }>
    getDefinition(type: string): { outputSizeMode?: string; sizeInputs?: readonly string[]; outputSize?(params: Record<string, unknown>): { width: number; height: number } | null } | undefined
    connectionsByTarget: Map<string, ReadonlyArray<{ fromNodeId: string; toPortId: string }>>
    nodeMap: Map<string, { id: string; type: string; params: unknown }>
}

/** Walk a node's params, then its upstream sources, for an explicit
 *  width/height pair. Memoizes into graph.resolvedSizes; `visited` breaks
 *  cycles. outputSizeMode "canvas" opts out of the upstream walk - the
 *  node emits at the canvas (config default / playback) resolution, so no
 *  override is set and native falls back. */
export function resolveExplicitSizeFromGraph(
    graph: ExplicitSizeGraph,
    node: { id: string; type: string; params: unknown },
    visited: Set<string> = new Set(),
): { width: number; height: number } | null {
    if (visited.has(node.id)) return null
    const memoized = graph.resolvedSizes.get(node.id)
    if (memoized) return memoized
    visited.add(node.id)

    // A node with no params (a Mesh node holds its mesh natively) has none.
    const params = (node.params ?? {}) as Record<string, unknown>
    // A node whose output pixels differ from its params (a Frame: world size
    // vs output resolution) declares the real size; downstream inherit-sized
    // nodes must follow the pixels, not the board units.
    const declared = graph.getDefinition(node.type)?.outputSize?.(params)
    if (declared && declared.width > 0 && declared.height > 0) {
        graph.resolvedSizes.set(node.id, declared)
        return declared
    }
    if (typeof params.width === "number" && typeof params.height === "number") {
        const result = { width: params.width, height: params.height }
        graph.resolvedSizes.set(node.id, result)
        return result
    }

    const def = graph.getDefinition(node.type)
    if (def?.outputSizeMode === "canvas") return null

    const targetConns = graph.connectionsByTarget.get(node.id)
    if (targetConns) {
        // Port ids arrive prefixed (`<nodeId>-in-image`) on the board, short in tests.
        const sizing = def?.sizeInputs
        for (const conn of targetConns) {
            if (sizing && !sizing.some(id => conn.toPortId === id || conn.toPortId === `${node.id}-${id}`)) continue
            const sourceNode = graph.nodeMap.get(conn.fromNodeId)
            if (!sourceNode) continue
            const result = resolveExplicitSizeFromGraph(graph, sourceNode, visited)
            if (result) {
                graph.resolvedSizes.set(node.id, result)
                return result
            }
        }
    }

    return null
}

/** Bins on a later frame, with no wait for the GPU (#1308): the engine's
 *  requestHistogram. Latest wins per key; a result for a texture released
 *  before it landed never calls back. A frame's landings are handed out
 *  together, then the onDelivered listeners run once, so a readout redraws
 *  once per frame however many land. */
export interface HistogramRequester {
    request(key: string, textureId: string, onBins: (bins: number[] | null) => void): void
    cancel(key: string): void
    /** True while a frame's landings are being handed out. */
    readonly delivering: boolean
    /** Runs after each frame's landings have all been handed out. */
    onDelivered(listener: () => void): () => void
}

/** The pipeline handle's histogram sink as a HistogramRequester (#1308):
 *  one native call per frame with everything that landed. */
export function createHistogramRequester(
    handle: Pick<PipelineHandle, "setHistogramSink" | "requestHistogram" | "cancelHistogram">,
): HistogramRequester {
    const waiting = new Map<string, (bins: number[] | null) => void>()
    const listeners = new Set<() => void>()
    let delivering = false
    handle.setHistogramSink((landed) => {
        delivering = true
        try {
            for (const { key, bins } of landed) {
                const onBins = waiting.get(key)
                if (!onBins) continue
                // Taken first: the callback may request the key again.
                waiting.delete(key)
                try {
                    onBins(bins)
                } catch (e) {
                    console.error(`[histogram] ${key}: ${String(e)}`)
                }
            }
        } finally {
            delivering = false
        }
        for (const l of [...listeners]) l()
    })
    return {
        request(key, textureId, onBins) {
            waiting.set(key, onBins)
            handle.requestHistogram(key, textureId, 0)
        },
        cancel(key) {
            waiting.delete(key)
            handle.cancelHistogram(key)
        },
        get delivering() { return delivering },
        onDelivered(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}

/** Input-histogram maintenance (#508): nodes with
 *  capabilities.inputHistogram get their first image INPUT's 256-bin luma
 *  histogram published (instance state key "histogram") after every fresh
 *  execute. The bins land a frame or so later (#1308): the synchronous read
 *  waited for all the GPU work queued ahead, once per run of the node.
 *  Lives at the ENGINE settle seam - not in the node's JS executor -
 *  because common filters (levels included) run their NATIVE executor in
 *  production (ExecutorRegistry.cpp), so an executor-side compute never
 *  fires there while every executor-level unit test stays green. Same
 *  executor-agnostic philosophy as MergeParamDrivingInputs. */
export function publishInputHistogram(
    nodeId: string,
    nodeMap: ReadonlyMap<string, { type: string }>,
    getDefinition: (type: string) => PipelineNodeDefinition | undefined,
    connectionsByTarget: ReadonlyMap<string, readonly Connection[]>,
    histograms: HistogramRequester | undefined,
    readNativeOutput: (nodeId: string, portId: string) => NativeNodePortOutput | null | undefined,
    publish: (nodeId: string, bins: number[] | null) => void,
): void {
    const node = nodeMap.get(nodeId)
    if (!node) return
    const def = getDefinition(node.type)
    // PipelineNodeDefinition deliberately omits `capabilities`; cast through
    // an indexed shape like isTimeDependentDef does.
    const caps = (def as { capabilities?: { inputHistogram?: boolean } } | undefined)?.capabilities
    if (!def || !caps?.inputHistogram) return
    if (!histograms) return
    const key = `in:${nodeId}`

    const imagePort = def.ports.inputs.find(p => p.type === "image")
    if (!imagePort) return
    // Production connections carry prefixed port ids; defs/mocks short.
    const conns = connectionsByTarget.get(nodeId)
    const conn = conns?.find(c =>
        c.toPortId === imagePort.id || c.toPortId === `${nodeId}-${imagePort.id}`)
    const native = conn ? readNativeOutput(conn.fromNodeId, conn.fromPortId) : undefined
    const texId = native?.textureId
    if (!texId || texId.length === 0) {
        histograms.cancel(key)
        publish(nodeId, null)
        return
    }
    histograms.request(key, texId, (bins) => publish(nodeId, bins))
}

/** An output port's type, by the port id as either lookup takes it: the
 *  definition's id, or the node-id-prefixed one a placed node's ports carry
 *  (the native lookups strip the same prefix). A stored Subgraph interior
 *  node keeps no ports of its own, so the prefixed form has to resolve on
 *  the definition too. A stored Subgraph has no definition ports either:
 *  its outputs come from its port slots, `<id>-out-<slot>` (#1049). */
export function outputPortType(
    def: { ports: { outputs: ReadonlyArray<{ id: string; type: PortType }> } },
    node: { outputs?: ReadonlyArray<{ id: string; type: PortType }>; params?: unknown },
    nodeId: string,
    portId: string,
): PortType | undefined {
    const bare = toLocalPortId(nodeId, portId)
    const slots = (node.params as { portSlots?: ReadonlyArray<PortSlot> } | undefined)?.portSlots
    return def.ports.outputs.find((p) => p.id === portId || p.id === bare)?.type
        ?? node.outputs?.find((p) => p.id === `${nodeId}-${portId}` || p.id === portId)?.type
        ?? slots?.find((s) => s.direction === "output" && (`${nodeId}-out-${s.nodeId}` === portId || `out-${s.nodeId}` === portId))?.type
}
