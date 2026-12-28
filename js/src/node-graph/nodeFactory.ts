import { generateNodeId } from "../document"
import type { GraphNode, Port, NodeCreationOptions } from "./types"
import { getNodeRegistry, getCodeSource, followsInput, wireRules } from "../nodes"
import type { CodeInputControl } from "../nodes"
import { computePortLocalPosition } from "./portPosition"
import { splitQuietPorts } from "./repeatedInputs"
import { getUserDefaultPreviewStroke } from "./brushAutoPreview"
import { getLastUsedFrameSnap } from "./frame"
import { isPortVisibleForParams, arePortTypesCompatible, portTakesType, portTakerOf, resolvedPortType, videoFedNodeIds } from "../graph-model"
import { calculateNodeMinSize, drawnAtContentHeight } from "./nodeSizing"

// Re-exported for nodeFactory importers.
export { calculateNodeMinSize, getControlRowHeight, isParamRowRendered, rangeSliderRowHeight } from "./nodeSizing"

/** Empty ports for an unknown type. */
function getPortsForType(type: string): { inputs: Port[]; outputs: Port[] } {
    const definition = getNodeRegistry().get(type)
    if (!definition) {
        console.warn(`nodeFactory: No definition found for type "${type}"`)
        return { inputs: [], outputs: [] }
    }
    return {
        inputs: definition.ports.inputs.map(p => ({
            id: p.id,
            name: p.name,
            type: p.type,
            ...(p.alignWithParam ? { alignWithParam: p.alignWithParam } : {}),
            ...(p.alignWithParams ? { alignWithParams: p.alignWithParams } : {}),
            ...(p.side ? { side: p.side } : {}),
            ...(p.visibleWhen ? { visibleWhen: p.visibleWhen } : {}),
        })),
        outputs: definition.ports.outputs.map(p => ({
            id: p.id,
            name: p.name,
            type: p.type,
            ...(p.alignWithParam ? { alignWithParam: p.alignWithParam } : {}),
            ...(p.side ? { side: p.side } : {}),
            ...(p.visibleWhen ? { visibleWhen: p.visibleWhen } : {}),
        })),
    }
}

function getDisplayName(type: string): string {
    const definition = getNodeRegistry().get(type)
    return definition?.displayName ?? type
}

/**
 * `restoring`: the params layered on top are a SAVED node's, so a missing key
 * takes the neutral fill (`getMigrationDefaults`), not the fresh-node recipe:
 * the Brush's fresh defaults are the whole Pencil chip, and would make every
 * reopened brush claim `simpleCategory: "pencil"`.
 */
function getDefaultParams(type: string, restoring = false): Record<string, unknown> | undefined {
    const definition = getNodeRegistry().get(type)
    if (!definition) return undefined
    // Even with no UI parameters (subgraph's portManifest).
    const defaults = (restoring && definition.getMigrationDefaults
        ? definition.getMigrationDefaults()
        : definition.getDefaultParams()) as Record<string, unknown>
    // A new Brush gets the user's saved default preview stroke as a real param,
    // so "Reset Stroke" can still mean the FACTORY stroke.
    if (type === "brush" && defaults.previewStroke === undefined) {
        const userDefault = getUserDefaultPreviewStroke()
        if (userDefault) defaults.previewStroke = userDefault
    }
    // A new Frame snaps the way the last one was set.
    if (type === "vectorFrame" && !restoring && defaults.snap === undefined) {
        const snap = getLastUsedFrameSnap()
        if (snap) defaults.snap = { ...snap }
    }
    if (Object.keys(definition.parameters).length === 0 && Object.keys(defaults).length === 0) {
        return undefined
    }
    return defaults
}

export function createGraphNode(options: NodeCreationOptions): GraphNode {
    const { type, x, y } = options
    const id = options.id ?? generateNodeId()
    const label = options.label ?? getDisplayName(type)
    const ports = getPortsForType(type)

    let inputs: Port[] = ports.inputs.map((p) => ({
        ...p,
        id: `${id}-${p.id}`,
    }))
    let outputs: Port[] = ports.outputs.map((p) => ({
        ...p,
        id: `${id}-${p.id}`,
    }))

    const params = options.params
        ? { ...getDefaultParams(type, options.restoring), ...options.params }
        : getDefaultParams(type)

    if (type === "subgraph" && params?.portSlots) {
        const slots = params.portSlots as PortSlotLike[]
        const built = portSlotsToPorts(id, slots)
        inputs = built.inputs
        outputs = built.outputs
    }

    // Directive inputs only, in rebuildCodeNodePorts' order.
    const codeSource = getCodeSource(type)
    if (codeSource && params?.portManifest) {
        const manifest = params.portManifest as ShaderManifestEntry[]
        inputs = shaderManifestToInputs(id, manifest)
    }

    // Other code nodes keep a static output port.
    if (codeSource?.dynamicOutputs && params?.outputManifest) {
        outputs = shaderManifestToOutputs(id, params.outputManifest as ShaderOutputManifestEntry[])
    }

    // Merged params, so a multi-mode node sizes for its initial mode.
    const minimal = options.minimal === true
    const minSize = calculateNodeMinSize(type, params, minimal)
    // Created at definition.width/height (Image: 240x240) above a smaller
    // floor (Image: 64x64); in minimal mode the floor IS the rect.
    const definition = getNodeRegistry().get(type)
    const defaultWidth = minimal
        ? minSize.width
        : Math.max(definition?.width ?? minSize.width, minSize.width)
    // A generic node is drawn at its content: a definition height would
    // store more than it draws.
    const defaultHeight = minimal || (definition && drawnAtContentHeight(definition))
        ? minSize.height
        : Math.max(definition?.height ?? minSize.height, minSize.height)
    const width = options.width !== undefined
        ? Math.max(options.width, minSize.width)
        : defaultWidth
    // heightFromParams: never the stored height, which a document saved
    // before a layout change carries stale.
    const height = definition?.capabilities?.heightFromParams
        ? minSize.height
        : options.height !== undefined
            ? Math.max(options.height, minSize.height)
            : defaultHeight

    const node: GraphNode = {
        id,
        type,
        x,
        y,
        label,
        inputs,
        outputs,
        width,
        height,
    }

    if (params !== undefined) node.params = params
    if (minimal) node.minimal = true

    return node
}

let committedHeightCalls = 0

/** Calls of committedNodeHeight so far: the pin that an interim write does not size (#1321). */
export function getCommittedHeightCount(): number { return committedHeightCalls }

/**
 * Content-sized and heightFromParams nodes are recomputed; a user-sized node
 * keeps its height. The one rule for every param commit, so the board, the
 * managed graph and the saved document agree. An interim write (a drag's
 * move) does not call this: its node keeps the height on screen until the
 * gesture's final write sizes it (#1321).
 */
export function committedNodeHeight(node: Pick<GraphNode, "type" | "height" | "minimal">, params: Record<string, unknown>): number | undefined {
    ++committedHeightCalls
    const caps = getNodeRegistry().get(node.type)?.capabilities
    if (caps?.userSized && !caps.heightFromParams) return node.height
    return calculateNodeMinSize(node.type, params, node.minimal).height
}

/**
 * A port's offset on a freshly created node, so a drag-out lands the new
 * node's input under the cursor. No rows are measured yet, so an
 * alignWithParam port returns null.
 */
export function getPortLocalOffset(
    node: GraphNode,
    portId: string,
    isOutput: boolean,
): { x: number; y: number } | null {
    const primaryPorts = isOutput ? node.outputs : node.inputs
    const port = primaryPorts.find(p => p.id === portId)
    if (!port) return null

    const params = node.params as Record<string, unknown> | undefined
    if (!isPortVisibleForParams(port, params)) return null

    const definition = getNodeRegistry().get(node.type)
    const visiblePrimary = primaryPorts.filter(
        p => !p.alignWithParam && isPortVisibleForParams(p, params),
    )

    // Fresh: nothing is wired yet.
    const { placed, quiet } = splitQuietPorts(node, visiblePrimary, [])
    return computePortLocalPosition({
        port,
        node,
        definition,
        isOutput,
        primaryPorts: placed,
        portsBelow: quiet,
    })
}

export function rebuildSubgraphPorts(node: GraphNode): void {
    const slots = (node.params as Record<string, unknown>)?.portSlots as
        PortSlotLike[] | undefined
    if (!slots) return
    const { inputs, outputs } = portSlotsToPorts(node.id, slots)
    node.inputs = inputs
    node.outputs = outputs
}

/** Inputs in manifest order; outputs too with `codeSource.dynamicOutputs`,
 *  otherwise the static output port stays. */
export function rebuildCodeNodePorts(node: GraphNode): void {
    const manifest = (node.params as Record<string, unknown>)?.portManifest as
        ShaderManifestEntry[] | undefined
    node.inputs = manifest && manifest.length > 0
        ? shaderManifestToInputs(node.id, manifest)
        : []
    if (getCodeSource(node.type)?.dynamicOutputs) {
        const outManifest = (node.params as Record<string, unknown>)?.outputManifest as
            ShaderOutputManifestEntry[] | undefined
        node.outputs = outManifest && outManifest.length > 0
            ? shaderManifestToOutputs(node.id, outManifest)
            : []
    }
}

/**
 * Pure. Callers dispatch the result as one atomic graph update so manifest,
 * inputs and connections stay consistent.
 */
export function syncCodeNodeManifest(
    nodes: readonly GraphNode[],
    connections: readonly { id: string; fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string; managed?: boolean }[],
    nodeId: string,
    parseFn: (source: string) => {
        inputs: ReadonlyArray<{ name: string; type: ShaderManifestEntry["type"]; default?: number[]; min?: number; max?: number; control?: CodeInputControl }>
        outputs?: ReadonlyArray<{ name: string; type: ShaderOutputManifestEntry["type"] }>
        errors: ReadonlyArray<{ line: number; message: string }>
        /** Keep the current ports and wires; report only the error
         *  (CodeSourceParse.keepPorts). */
        keepPorts?: boolean
    },
    /** Runs only when the directive block parses (those errors carry a
     *  line). `inputNames` are the parsed inputs the executor binds. */
    probeFn?: (source: string, inputNames: readonly string[]) => { error: string },
): {
    nodes: GraphNode[]
    connections: { id: string; fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string; managed?: boolean }[]
    changed: boolean
} {
    const node = nodes.find(n => n.id === nodeId)
    const codeSource = node ? getCodeSource(node.type) : undefined
    if (!node || !codeSource) {
        return { nodes: [...nodes], connections: [...connections], changed: false }
    }

    const codeParams = (node.params as Record<string, unknown> | undefined) ?? {}
    const code = (codeParams.code as string | undefined) ?? ""

    const parsed = parseFn(code)
    const currentManifest = (node.params as Record<string, unknown>)?.portManifest as
        ShaderManifestEntry[] | undefined
    const currentOutputManifest = (node.params as Record<string, unknown>)?.outputManifest as
        ShaderOutputManifestEntry[] | undefined
    const newManifest: ShaderManifestEntry[] = parsed.keepPorts ? (currentManifest ?? []) : parsed.inputs.map(i => ({
        name: i.name,
        type: i.type,
        ...(i.default !== undefined ? { default: i.default } : {}),
        ...(i.min !== undefined ? { min: i.min } : {}),
        ...(i.max !== undefined ? { max: i.max } : {}),
        ...(i.control !== undefined ? { control: i.control } : {}),
    } as ShaderManifestEntry))
    const newOutputManifest: ShaderOutputManifestEntry[] = !codeSource.dynamicOutputs
        ? []
        : parsed.keepPorts
            ? (currentOutputManifest ?? [])
            : (parsed.outputs ?? []).map(o => ({ name: o.name, type: o.type }))

    // Directive errors win: they carry a line. An error at line 0 (a
    // whole-program rule) shows its words alone.
    const firstError = parsed.errors[0]
    const directiveError = !firstError
        ? ""
        : firstError.line > 0 ? `Line ${firstError.line}: ${firstError.message}` : firstError.message
    const compileError = directiveError || !probeFn
        ? ""
        : probeFn(code, parsed.inputs.map(i => i.name)).error
    const newError = directiveError || compileError

    const currentError = ((node.params as Record<string, unknown>)?._error as string | undefined) ?? ""
    if (
        manifestsEqual(currentManifest, newManifest) &&
        outputManifestsEqual(currentOutputManifest, newOutputManifest) &&
        currentError === newError
    ) {
        return { nodes: [...nodes], connections: [...connections], changed: false }
    }

    const updatedNodes = nodes.map(n => {
        if (n.id !== nodeId) return n
        const updatedParams = {
            ...(n.params as Record<string, unknown>),
            portManifest: newManifest,
            ...(codeSource.dynamicOutputs ? { outputManifest: newOutputManifest } : {}),
            ...(newError ? { _error: newError } : { _error: "" }),
            ...keptInputValues(codeParams.inputValues, currentManifest, newManifest),
        }
        const updated: GraphNode = { ...n, params: updatedParams }
        rebuildCodeNodePorts(updated)
        const minSize = calculateNodeMinSize(n.type, updatedParams)
        updated.width = Math.max(updated.width ?? 0, minSize.width)
        updated.height = Math.max(updated.height ?? 0, minSize.height)
        return updated
    })

    const updatedNode = updatedNodes.find(n => n.id === nodeId)
    const inputTypes = new Map((updatedNode?.inputs ?? []).map(p => [p.id, p.type]))
    const outputTypes = new Map((updatedNode?.outputs ?? []).map(p => [p.id, p.type]))
    // Port ids derive from names, so retyping a directive keeps the id: prune
    // wires the new type cannot take.
    const nodesById = new Map(updatedNodes.map(n => [n.id, n]))
    // A peer follower fed a video sends video (#1060).
    const fed = videoFedNodeIds(updatedNodes, connections, followsInput)
    const peerPortType = (peerNodeId: string, portId: string, direction: "in" | "out") => {
        const peer = nodesById.get(peerNodeId)
        if (!peer) return undefined
        return direction === "in" ? peer.inputs.find(p => p.id === portId)?.type : resolvedPortType(peer, portId, true, fed)
    }
    const prunedConnections = connections.filter(c => {
        if (c.toNodeId === nodeId) {
            const myType = inputTypes.get(c.toPortId)
            if (!myType) return false                       // port renamed or removed
            const theirType = peerPortType(c.fromNodeId, c.fromPortId, "out")
            if (theirType && !portTakesType(theirType, myType, portTakerOf(wireRules, updatedNode!.type))) return false
        }
        if (c.fromNodeId === nodeId) {
            const myType = outputTypes.get(c.fromPortId)
            if (!myType) return false
            const theirType = peerPortType(c.toNodeId, c.toPortId, "in")
            const peer = nodesById.get(c.toNodeId)
            if (theirType && (!peer || !portTakesType(myType, theirType, portTakerOf(wireRules, peer.type)))) return false
        }
        return true
    })

    return { nodes: updatedNodes, connections: [...prunedConnections], changed: true }
}

/** syncCodeNodeManifest with the node's own codeSource parse and probe. */
export function syncCodeSourceNode(
    nodes: readonly GraphNode[],
    connections: Parameters<typeof syncCodeNodeManifest>[1],
    nodeId: string,
): ReturnType<typeof syncCodeNodeManifest> {
    const node = nodes.find(n => n.id === nodeId)
    const codeSource = node ? getCodeSource(node.type) : undefined
    if (!codeSource) return { nodes: [...nodes], connections: [...connections], changed: false }
    return syncCodeNodeManifest(nodes, connections, nodeId, codeSource.parse, codeSource.probe)
}

/** `params.inputValues` an input keeps (a texture's is its Data toggle):
 *  one renamed away or retyped drops its value and restarts from its
 *  declared default. */
function keptInputValues(
    values: unknown,
    before: readonly ShaderManifestEntry[] | undefined,
    after: readonly ShaderManifestEntry[],
): { inputValues?: Record<string, number[]> } {
    if (!values || typeof values !== "object") return {}
    const typeBefore = new Map((before ?? []).map(e => [e.name, e.type]))
    const kept: Record<string, number[]> = {}
    for (const entry of after) {
        const value = (values as Record<string, number[]>)[entry.name]
        if (value === undefined) continue
        if (typeBefore.has(entry.name) && typeBefore.get(entry.name) !== entry.type) continue
        kept[entry.name] = value
    }
    return { inputValues: kept }
}

function outputManifestsEqual(
    a: ShaderOutputManifestEntry[] | undefined,
    b: ShaderOutputManifestEntry[] | undefined,
): boolean {
    if (a === b) return true
    if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0)
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
        if (a[i].name !== b[i].name || a[i].type !== b[i].type) return false
    }
    return true
}

function manifestsEqual(
    a: ShaderManifestEntry[] | undefined,
    b: ShaderManifestEntry[] | undefined,
): boolean {
    if (a === b) return true
    if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0)
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
        const x = a[i]
        const y = b[i]
        if (x.name !== y.name || x.type !== y.type) return false
        // A changed default, range or attribute alone is still a change.
        if (JSON.stringify([x.default, x.min, x.max, x.control]) !== JSON.stringify([y.default, y.min, y.max, y.control])) return false
    }
    return true
}

interface PortSlotLike {
    nodeId: string
    label: string
    type: string
    direction: string
}

interface ShaderManifestEntry {
    name: string
    type: "image" | "frames" | "float" | "vec2" | "vec3" | "vec4" | "color"
    default?: number[]
    min?: number
    max?: number
    control?: CodeInputControl
}

const SHADER_TYPE_TO_PORT_TYPE: Record<ShaderManifestEntry["type"], import("../graph-model").PortType> = {
    image: "image",
    frames: "imageArray",
    float: "number",
    vec2: "vector2",
    vec3: "vector3",
    vec4: "vector4",
    color: "color",
}

function shaderManifestToInputs(
    nodeId: string,
    manifest: readonly ShaderManifestEntry[],
): Port[] {
    return manifest.map(entry => ({
        id: `${nodeId}-in-${entry.name}`,
        name: entry.name,
        type: SHADER_TYPE_TO_PORT_TYPE[entry.type],
    }))
}

// JavaScript node only. Inputs' types plus `renderer2d` (a deferred paint
// Renderable) and `text`.
interface ShaderOutputManifestEntry {
    name: string
    type: "renderer2d" | "image" | "float" | "vec2" | "vec3" | "vec4" | "color" | "text"
}

const SHADER_OUTPUT_TYPE_TO_PORT_TYPE: Record<ShaderOutputManifestEntry["type"], import("../graph-model").PortType> = {
    renderer2d: "renderer2d",
    image: "image",
    float: "number",
    vec2: "vector2",
    vec3: "vector3",
    vec4: "vector4",
    color: "color",
    text: "text",
}

function shaderManifestToOutputs(
    nodeId: string,
    manifest: readonly ShaderOutputManifestEntry[],
): Port[] {
    return manifest.map(entry => ({
        id: `${nodeId}-out-${entry.name}`,
        name: entry.name,
        type: SHADER_OUTPUT_TYPE_TO_PORT_TYPE[entry.type],
    }))
}

function portSlotsToPorts(
    nodeId: string,
    slots: readonly PortSlotLike[],
): { inputs: Port[]; outputs: Port[] } {
    const inputs: Port[] = []
    const outputs: Port[] = []
    for (const slot of slots) {
        const port: Port = {
            id: `${nodeId}-${slot.direction === "input" ? "in" : "out"}-${slot.nodeId}`,
            name: slot.label,
            type: slot.type as import("../graph-model").PortType,
        }
        if (slot.direction === "input") inputs.push(port)
        else if (slot.direction === "output") outputs.push(port)
    }
    return { inputs, outputs }
}

