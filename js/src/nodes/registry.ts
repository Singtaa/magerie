import type { NodeType } from "../node-types"
import type { CodeSourceSpec, FormerNodeType, GrowingInputsSpec, NodeDefinition, NodeCategory, PortDefinition, ParameterSchema, SliderParameterSchema, TimeQueryNode } from "./types"
import { NODE_CATEGORIES, NODE_FAMILIES, PARAM_DRIVING_PORT_PREFIX, SEED_INPUT_PORT_ID } from "./types"
import { currentPortId, firstPortId, growingInputsChange, growingInputIds, growingInputSpecs } from "../graph-model"
import type { WireRules } from "../graph-model"
import { registerSuiteGlobal } from "../utils"

/** Short form: runtime ids get the `<nodeId>-` prefix like every port. */
function paramDrivingPortId(paramKey: string): string {
    return `${PARAM_DRIVING_PORT_PREFIX}${paramKey}`
}

class NodeRegistry {
    private definitions = new Map<NodeType, NodeDefinition>()
    /** Removed type -> the type it was folded into (`formerTypes`). */
    private formerTypes = new Map<string, NodeType>()
    private listeners = new Set<(type: string) => void>()

    /** Fires after each register/unregister, so the board can upgrade or
     *  downgrade live addon-node instances. */
    subscribe(listener: (type: string) => void): () => void {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    private notify(type: string): void {
        for (const l of this.listeners) l(type)
    }

    /** Throws on a category outside `NODE_CATEGORIES`: such a node would
     *  silently vanish from the Omni menu. */
    register<T extends NodeType>(definition: NodeDefinition<T>): void {
        if (!(NODE_CATEGORIES as readonly string[]).includes(definition.category)) {
            throw new Error(
                `NodeRegistry: cannot register "${definition.type}" - ` +
                `category "${definition.category}" is not one of ` +
                `${NODE_CATEGORIES.join(", ")}. Add it to NODE_CATEGORIES in ` +
                `js/src/nodes/types.ts if this is a new category.`
            )
        }
        if (definition.family !== undefined) {
            const family = NODE_FAMILIES.find(f => f.id === definition.family)
            if (!family || family.category !== definition.category) {
                throw new Error(
                    `NodeRegistry: cannot register "${definition.type}" - family "${definition.family}" ` +
                    (family
                        ? `is in category ${family.category}, not ${definition.category}. Give the node the family's category.`
                        : `is not in NODE_FAMILIES (js/src/node-types/constants.ts). Add it there.`)
                )
            }
        }
        if (this.definitions.has(definition.type)) {
            console.warn(`NodeRegistry: Overwriting existing definition for "${definition.type}"`)
        }
        assertFormerIds(definition as NodeDefinition)
        assertGrowingInputs(definition as NodeDefinition)
        assertRepeatedInputs(definition as NodeDefinition)
        this.assertFormerTypes(definition as NodeDefinition)
        for (const former of Object.keys(definition.formerTypes ?? {})) this.formerTypes.set(former, definition.type)
        const withPorts = withSeedInput(withAnimatableParamPorts(definition as NodeDefinition))
        if (__DEV__) validateParameterGroups(withPorts)
        this.definitions.set(definition.type, withPorts)
        if (withPorts.ownState) this.tellOwnStateTypes()
        if (withPorts.sideEffect) this.tellSideEffectTypes()
        if (withPorts.readsInputLabels) this.tellLabelReaderTypes()
        this.notify(definition.type)
    }

    /** The raw-string overload is for load boundaries, where the type is not
     *  validated yet. */
    get<T extends NodeType>(type: T): NodeDefinition<T> | undefined
    get(type: string): NodeDefinition | undefined
    get(type: string): NodeDefinition | undefined {
        return this.definitions.get(type as NodeType)
    }

    /** The node a removed type was folded into, and how (`formerTypes`). */
    formerType(type: string): { type: NodeType; fold: FormerNodeType } | undefined {
        const survivor = this.formerTypes.get(type)
        const fold = survivor ? this.definitions.get(survivor)?.formerTypes?.[type] : undefined
        return survivor && fold ? { type: survivor, fold } : undefined
    }

    /** A former type names one removed node, forever: never a type again,
     *  never claimed by two survivors. */
    private assertFormerTypes(definition: NodeDefinition): void {
        const claimant = this.formerTypes.get(definition.type)
        if (claimant !== undefined && claimant !== definition.type) {
            throw new Error(`NodeRegistry: cannot register "${definition.type}" - it is a former type, folded into "${claimant}".`)
        }
        for (const former of Object.keys(definition.formerTypes ?? {})) {
            const other = this.formerTypes.get(former)
            if (this.definitions.has(former as NodeType) || (other !== undefined && other !== definition.type)) {
                throw new Error(
                    `NodeRegistry: cannot register "${definition.type}" - former type "${former}" ` +
                    (other !== undefined && other !== definition.type ? `is folded into "${other}" already.` : "is a registered type."),
                )
            }
        }
    }

    has(type: string): boolean {
        return this.definitions.has(type as NodeType)
    }

    /** Retracts an uninstalled addon's nodes. */
    unregister(type: string): void {
        const { ownState, sideEffect, readsInputLabels } = this.definitions.get(type as NodeType) ?? {}
        if (!this.definitions.delete(type as NodeType)) return
        for (const [former, survivor] of this.formerTypes) if (survivor === type) this.formerTypes.delete(former)
        if (ownState) this.tellOwnStateTypes()
        if (sideEffect) this.tellSideEffectTypes()
        if (readsInputLabels) this.tellLabelReaderTypes()
        this.notify(type)
    }

    /** The pipeline keys a node of an `ownState` type by its id. */
    private tellOwnStateTypes(): void {
        magerie.pipeline?.setOwnStateTypes(this.getAll().filter(def => def.ownState).map(def => def.type))
    }

    /** The pipeline answers these types from the cache only on their own
     *  last run's key. */
    private tellSideEffectTypes(): void {
        magerie.pipeline?.setSideEffectTypes(this.getAll().filter(def => def.sideEffect).map(def => def.type))
    }

    /** The pipeline hands these types their inputs' source labels. */
    private tellLabelReaderTypes(): void {
        magerie.pipeline?.setLabelReaderTypes(this.getAll().filter(def => def.readsInputLabels).map(def => def.type))
    }

    getAll(): NodeDefinition[] {
        return Array.from(this.definitions.values())
    }

    getByCategory(category: NodeCategory): NodeDefinition[] {
        return this.getAll().filter(def => def.category === category)
    }

    getTypes(): NodeType[] {
        return Array.from(this.definitions.keys())
    }

    /** The test runner restores this before every suite (the "node registry"
     *  suite global below), so no suite changes the registry a later one sees. */
    __snapshotForTests(): ReadonlyMap<NodeType, NodeDefinition> {
        return new Map(this.definitions)
    }

    /** Restores the very definitions (not re-registered: no port synthesis)
     *  in the snapshot's order, which is the Omni menu's.
     *  Listeners hear every changed type; returns them. A type taken out and
     *  put back unchanged sits at the end: no listener hears it, but the
     *  order still goes back (#922 M14). */
    __restoreForTests(snapshot: ReadonlyMap<NodeType, NodeDefinition>): string[] {
        const changed: string[] = []
        for (const type of this.definitions.keys()) {
            if (!snapshot.has(type)) changed.push(type)
        }
        for (const [type, definition] of snapshot) {
            if (this.definitions.get(type) !== definition) changed.push(type)
        }
        const order = [...snapshot.keys()]
        const sameOrder = changed.length === 0 && [...this.definitions.keys()].every((type, i) => type === order[i])
        if (sameOrder) return changed
        this.definitions = new Map(snapshot)
        for (const type of changed) this.notify(type)
        return changed
    }

}

/**
 * An `in-param-<key>` input on the row of each `animatable` param. The value
 * override is native (MergeParamDrivingInputs in PipelineDrivenParams.cpp, keyed on that
 * id), so the port is ALL a definition needs. A param with a hand-declared
 * aligned port (or an explicit `in-param-<key>`) keeps it.
 */
function withAnimatableParamPorts(definition: NodeDefinition): NodeDefinition {
    const params = definition.parameters ?? {}
    const alreadyAligned = new Set<string>()
    const existingIds = new Set<string>()
    for (const p of definition.ports.inputs) {
        existingIds.add(p.id)
        if (p.alignWithParam) alreadyAligned.add(p.alignWithParam)
    }

    let synthesized: PortDefinition[] | null = null
    for (const [key, schema] of Object.entries(params)) {
        if (schema.type !== "slider" && schema.type !== "number") continue
        if (!(schema as SliderParameterSchema).animatable) continue
        const portId = paramDrivingPortId(key)
        if (alreadyAligned.has(key) || existingIds.has(portId)) continue
        ;(synthesized ??= []).push({
            id: portId,
            name: schema.label || key,
            type: "number",
            alignWithParam: key,
            // Follows the row, so a hidden param leaves no dangling port. Port
            // visibleWhen takes one condition: an AND array gives its first.
            ...(schema.visibleWhen
                ? { visibleWhen: Array.isArray(schema.visibleWhen) ? schema.visibleWhen[0] : schema.visibleWhen }
                : {}),
        })
    }
    if (!synthesized) return definition
    return {
        ...definition,
        ports: {
            ...definition.ports,
            inputs: [...definition.ports.inputs, ...synthesized],
        },
    }
}

/**
 * The graph Seed input (`SEED_INPUT_PORT_ID`) on the Seed row of every node
 * with a top-level `seed` param: the wired number adds to the node's own
 * Seed, natively. A definition that declares the port itself keeps its own.
 */
function withSeedInput(definition: NodeDefinition): NodeDefinition {
    const seed = definition.parameters?.seed
    if (!seed || (seed.type !== "number" && seed.type !== "slider")) return definition
    if (definition.ports.inputs.some(p => p.id === SEED_INPUT_PORT_ID)) return definition
    const port: PortDefinition = { id: SEED_INPUT_PORT_ID, name: seed.label || "Seed", type: "number", alignWithParam: "seed" }
    return { ...definition, ports: { ...definition.ports, inputs: [...definition.ports.inputs, port] } }
}

/**
 * Violations render wrong but don't crash, so warn instead of throwing: a bad
 * addon definition should degrade, not brick the registry. Exported for tests
 * (the test bundle has __DEV__ false).
 */
export function validateParameterGroups(definition: NodeDefinition): void {
    const groups = definition.parameterGroups
    if (!groups) return
    const paramEntries = Object.entries(definition.parameters)
    const warn = (msg: string) =>
        console.warn(`NodeRegistry: "${definition.type}" parameterGroups - ${msg}`)

    // The header renders once, at the group's first param.
    for (const name of Object.keys(groups)) {
        const indices: number[] = []
        paramEntries.forEach(([, schema], i) => {
            if (schema.group === name) indices.push(i)
        })
        if (indices.length === 0) {
            warn(`group "${name}" has no parameters (typo?)`)
            continue
        }
        if (indices[indices.length - 1] - indices[0] !== indices.length - 1) {
            warn(`group "${name}" is not contiguous in parameters order - rows outside the run won't fold with it`)
        }
    }
}

export const nodeRegistry = new NodeRegistry()

// A suite that unregisters a type and never puts it back loses it for the
// rest of its shard (a later suite found no Shader node).
registerSuiteGlobal("node registry", {
    capture: () => nodeRegistry.__snapshotForTests(),
    restore: startup => { nodeRegistry.__restoreForTests(startup) },
    describe: definitions => [...definitions.keys()],
})

export function getNodeRegistry(): NodeRegistry {
    return nodeRegistry
}

/** Only for `timeDependent: true`; a per-node function needs
 *  isTimeDependentNode. Never test type names instead: that missed nodes
 *  inside filter interiors. */
export function isTimeDependentType(type: string): boolean {
    return nodeRegistry.get(type)?.capabilities?.timeDependent === true
}

/** Whether a node of `type` may carry a rotation (`capabilities.rotates`).
 *  An unregistered type keeps what it has: its definition decides once it
 *  loads. */
export function keepsRotation(type: string): boolean {
    const def = nodeRegistry.get(type)
    return !def || def.capabilities?.rotates === true
}

export function isTimeDependentNode(node: { type: string; params?: unknown }): boolean {
    const td = nodeRegistry.get(node.type)?.capabilities?.timeDependent
    if (typeof td === "function") return td((node.params ?? {}) as Record<string, unknown>)
    return td === true
}

/** THE test for "is this a code node". */
export function getCodeSource(type: string): CodeSourceSpec | undefined {
    return nodeRegistry.get(type)?.capabilities?.codeSource
}

/** An interior list: per-tick invalidation and the play-time sub-cache key.
 *  A nested Subgraph counts when anything inside it does. */
export function subgraphHasTimeDependentNodes(
    nodes?: ReadonlyArray<{ type: string; params?: unknown }>,
): boolean {
    return nodes?.some(n => isTimeDependentNode(n) || interiorTimeSeedIds(n as TimeQueryNode).length > 0) ?? false
}

/** An Image node whose layer filter interior holds a time-dependent node
 *  (the engine's filterTimeDependentNodeIds). */
export function imageHasTimeDependentFilter(
    node: TimeQueryNode,
    nodeById: (id: string) => TimeQueryNode | undefined,
): boolean {
    if (node.type !== "image") return false
    const layers = (node.params as { layers?: Array<{ filterNodeId?: string }> } | undefined)?.layers
    for (const layer of layers ?? []) {
        if (!layer.filterNodeId) continue
        const sg = nodeById(layer.filterNodeId)?.subgraph as { nodes?: Array<{ type: string; params?: unknown }> } | undefined
        if (subgraphHasTimeDependentNodes(sg?.nodes)) return true
    }
    return false
}

/** THE answer to "does Play re-run this node on every tick": the seeds of the
 *  engine's invalidateTimeNodes. The engine's sets and a Timeline drop (#863)
 *  both ask here, so what renders is what animates on the board. A Subgraph
 *  wrapper is one when anything inside it is, at any depth. */
export function isTimeSeedNode(
    node: TimeQueryNode,
    nodeById: (id: string) => TimeQueryNode | undefined,
): boolean {
    return isTimeDependentNode(node) || imageHasTimeDependentFilter(node, nodeById)
        || interiorTimeSeedIds(node).length > 0
}

const NO_IDS: readonly string[] = []

/** What a playback tick evicts so a Subgraph wrapper re-runs what moves inside
 *  it: each time seed in its interior at any depth, and each nested wrapper on
 *  the way to one (an interior runs only when its wrapper misses the cache).
 *  Interior entries are cached under their bare ids. Empty for a static
 *  interior or a node with no interior. */
export function interiorTimeSeedIds(node: TimeQueryNode): readonly string[] {
    const inner = (node.subgraph as { nodes?: TimeQueryNode[] } | undefined)?.nodes
    if (!Array.isArray(inner) || inner.length === 0) return NO_IDS
    const byId = new Map(inner.map(n => [n.id, n]))
    const lookup = (id: string) => byId.get(id)
    const ids: string[] = []
    for (const n of inner) {
        const nested = interiorTimeSeedIds(n)
        if (nested.length > 0) ids.push(n.id, ...nested)
        else if (isTimeDependentNode(n) || imageHasTimeDependentFilter(n, lookup)) ids.push(n.id)
    }
    return ids.length > 0 ? ids : NO_IDS
}

/** `capabilities.naturalDurationSec`, or null. */
export function naturalDurationOfNode(node: { type: string; params?: unknown }): number | null {
    const fn = nodeRegistry.get(node.type)?.capabilities?.naturalDurationSec
    const sec = fn ? fn((node.params ?? {}) as Record<string, unknown>) : null
    return typeof sec === "number" && isFinite(sec) && sec > 0 ? sec : null
}

/** A former id that is a port's id now, or that two ports claim, would
 *  send an old wire to the wrong port: refuse the definition. */
function assertFormerIds(definition: NodeDefinition): void {
    const ports = [...definition.ports.inputs, ...definition.ports.outputs]
    const current = new Set(ports.map(p => p.id))
    const claimed = new Set<string>()
    for (const p of ports) {
        for (const former of p.formerIds ?? []) {
            if (current.has(former) || claimed.has(former)) {
                throw new Error(
                    `NodeRegistry: cannot register "${definition.type}" - former port id "${former}" (on "${p.id}") ` +
                    `is ${current.has(former) ? "a port's id now" : "claimed by two ports"}. A former id names one port, forever.`
                )
            }
            claimed.add(former)
        }
    }
}

/** Repeated inputs name real inputs, on a node that hides its ports. */
function assertRepeatedInputs(definition: NodeDefinition): void {
    const caps = definition.capabilities
    const family = caps?.repeatedInputs
    if (!family) return
    const fail = (why: string): never => {
        throw new Error(`NodeRegistry: cannot register "${definition.type}" - repeatedInputs ${why}`)
    }
    if (!caps.autoHidePorts || !caps.sideFloatingPorts) fail("needs autoHidePorts and sideFloatingPorts.")
    if (family.shown < 1 || family.shown > family.ids.length) fail(`shows ${family.shown} of ${family.ids.length}.`)
    const missing = family.ids.find(id => !definition.ports.inputs.some(p => p.id === id))
    if (missing !== undefined) fail(`names "${missing}", which is not an input.`)
}

/** Growing inputs are the spec's ids in order (`ids`, or `<prefix>1` to
 *  `<prefix><max>`), the first `always` shown and each later input n shown
 *  from a count of n: the rule the count's code assumes. */
function assertGrowingInputs(definition: NodeDefinition): void {
    const specs = growingInputSpecs(definition.capabilities?.growingInputs)
    if (new Set(specs.map(s => s.param)).size !== specs.length) {
        throw new Error(`NodeRegistry: cannot register "${definition.type}" - growingInputs counts two families in one param.`)
    }
    // A maxShownInputs slider tops out at one family's inputs
    // (shownGrowingInputs): with two it could not say which.
    const picker = Object.keys(definition.parameters).find(k => {
        const p = definition.parameters[k]
        return p?.type === "slider" && p.maxShownInputs === true
    })
    if (picker !== undefined && specs.length !== 1) {
        throw new Error(`NodeRegistry: cannot register "${definition.type}" - slider "${picker}" picks among the inputs shown (maxShownInputs), ` +
            `which needs exactly one growingInputs family, not ${specs.length}.`)
    }
    for (const spec of specs) assertGrowingSpec(definition, spec)
}

function assertGrowingSpec(definition: NodeDefinition, spec: GrowingInputsSpec): void {
    const fail = (why: string): never => {
        throw new Error(`NodeRegistry: cannot register "${definition.type}" - growingInputs ${why}`)
    }
    if ((spec.prefix === undefined) === (spec.ids === undefined)) fail("names its inputs by a prefix or by ids, one of the two.")
    if (spec.ids && spec.ids.length !== spec.max) fail(`lists ${spec.ids.length} ids for a max of ${spec.max}.`)
    const always = spec.always ?? 1
    if (always < 1 || always > spec.max) fail(`shows ${always} always, out of 1 to ${spec.max}.`)
    if (definition.parameters[spec.param]) fail(`count "${spec.param}" is a parameter: it is hidden, set from the wires.`)
    growingInputIds(spec).forEach((id, i) => {
        const n = i + 1
        const port = definition.ports.inputs.find(p => p.id === id)
        const shows = n <= always
            ? !port?.visibleWhen
            : port?.visibleWhen?.param === spec.param && port.visibleWhen.min === n && port.visibleWhen.values === undefined
        if (!port || !shows) {
            fail(`wants input "${id}"` +
                (n <= always ? ", always shown." : ` shown from ${spec.param} >= ${n} (visibleWhen: { param: "${spec.param}", min: ${n} }).`))
        }
    })
}

/** The id a port of this node has now, for an id a saved wire, a script or
 *  an MCP call names (`PortDefinition.formerIds`). Bare in, bare out;
 *  node-prefixed in, node-prefixed out; an unknown type passes through. */
export function nodePortId(node: { id: string; type: string }, portId: string): string {
    const def = nodeRegistry.get(node.type)
    if (!def) return portId
    return currentPortId(node.id, portId, [...def.ports.inputs, ...def.ports.outputs])
}

/** The id a stored hash signs this node's port by (firstPortId): the
 *  production PortSigner for video/graphHash. A port renamed since signs by
 *  its first id; an unknown type passes through. */
export function signingPortId(node: { id: string; type?: string }, portId: string): string {
    const def = node.type ? nodeRegistry.get(node.type) : undefined
    if (!def) return portId
    const viaInput = firstPortId(node.id, portId, def.ports.inputs)
    return viaInput !== portId ? viaInput : firstPortId(node.id, portId, def.ports.outputs)
}

/** `capabilities.growingInputs`: each count param this node's wires change
 *  (one spare past the highest wired, at most `max`), one entry a family;
 *  empty when every param already says so or the node has no growing
 *  inputs. */
export function growingInputsChangeOf(
    node: { id: string; type: string; params?: unknown },
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
): Array<{ param: string; value: number | undefined }> {
    const out: Array<{ param: string; value: number | undefined }> = []
    for (const spec of growingInputSpecs(nodeRegistry.get(node.type)?.capabilities?.growingInputs)) {
        const stored = (node.params as Record<string, unknown> | undefined)?.[spec.param]
        const change = growingInputsChange(stored, connections, node.id, spec)
        if (change) out.push({ param: spec.param, value: change.value })
    }
    return out
}

/** `capabilities.growingInputs`: how many inputs the card shows for these
 *  params (its one family's: the registry refuses a `maxShownInputs`
 *  slider on a type with two), or undefined for a type without growing
 *  inputs. */
function shownGrowingInputs(type: string, params: Record<string, unknown> | undefined): number | undefined {
    const spec = growingInputSpecs(nodeRegistry.get(type)?.capabilities?.growingInputs)[0]
    if (!spec) return undefined
    const stored = Number(params?.[spec.param])
    return Math.min(Number.isFinite(stored) ? Math.max(stored, spec.always ?? 1) : spec.always ?? 1, spec.max)
}

/** The schema a row shows for these params: a `maxShownInputs` slider tops
 *  out at the inputs on the card, and a node's `shownParam` has its say. */
export function shownParamSchema(type: string, key: string, schema: ParameterSchema, params: Record<string, unknown> | undefined): ParameterSchema {
    const own = nodeRegistry.get(type)?.shownParam
    const shownByNode = own ? own(key, schema, params) : schema
    if (shownByNode.type !== "slider" || !shownByNode.maxShownInputs) return shownByNode
    const shown = shownGrowingInputs(type, params)
    return shown === undefined || shown >= shownByNode.max ? shownByNode : { ...shownByNode, max: Math.max(shown, shownByNode.min) }
}

/** `capabilities.growingInputs`: whether `key` is one of this type's hidden
 *  count params. */
export function isGrowingCountParam(type: string, key: string): boolean {
    return growingInputSpecs(nodeRegistry.get(type)?.capabilities?.growingInputs).some(s => s.param === key)
}

/** `capabilities.followsInput` (#1060): whether nodes of this type take a
 *  video on their image ports and carry it on. */
export function followsInput(type: string): boolean {
    return nodeRegistry.get(type)?.capabilities?.followsInput === true
}

/** `capabilities.takesCharacter`: a Skeleton's Character wires into this
 *  node's mesh inputs (Scene). */
function takesCharacter(type: string): boolean {
    return nodeRegistry.get(type)?.capabilities?.takesCharacter === true
}

/** The wire rule's node capabilities, for graph-model's wireTypeCheck and
 *  portTakesType callers. */
export const wireRules: WireRules = {
    follows: followsInput,
    takesCharacter,
    characterRefusal: type => nodeRegistry.get(type)?.capabilities?.characterRefusal ?? null,
}

/** `capabilities.lengthFromInputs`: the node's length is its feed's. */
export function lengthFromInputs(node: { type: string }): boolean {
    return nodeRegistry.get(node.type)?.capabilities?.lengthFromInputs === true
}

/** A node that bakes its own picture into a video: a video output and a
 *  Render (`renderButton` on its agent surface). Never a list of types. */
export function canBakeVideoType(type: string): boolean {
    const def = nodeRegistry.get(type)
    if (!def) return false
    return def.ports.outputs.some(p => p.type === "video")
        && !!def.agentSurface?.buttons?.some(b => b.key === "renderButton")
}
