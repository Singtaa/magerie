// magerie.ops / magerie.generators in a build script: the JavaScript node's
// calls, spelled the same (js/src/nodes/scriptapi), each making the node
// it names on the board, wired, and answering with it. The arguments parse
// as the JS node's do (leading images, a kind string, a primary number, an
// options object; normalizeOpParams checks them); the node gets only the
// params the call named, so it keeps its own defaults like a node a person
// drops.

import { SCRIPT_OP_SPECS, getNodeRegistry, normalizeOpParams } from "../nodes"
import type { OpSpec } from "../nodes"

/** A node argument as the prelude sends it: its output port resolved. */
interface Ref { $node: string; $port: string }

/** What the prelude builds its functions from. */
export interface ScriptOpEntry {
    name: string
    namespace: "ops" | "generators"
    /** Multi-output: each output's name and port. */
    outputs?: Array<[string, string]>
    /** sdfShape: the node itself, with its outputs as members too. */
    withMembers?: boolean
}

export function scriptOpTable(): ScriptOpEntry[] {
    const registry = getNodeRegistry()
    return SCRIPT_OP_SPECS.filter(s => registry.has(s.nodeType)).map(s => ({
        name: s.name,
        namespace: s.namespace,
        ...(s.outputs ? { outputs: s.outputs.map(o => [o, s.outputPorts?.[o] ?? `out-${o}`] as [string, string]) } : {}),
        ...(s.imageWithMembers ? { withMembers: true } : {}),
    }))
}

function isRef(a: unknown): a is Ref {
    return !!a && typeof a === "object" && typeof (a as Ref).$node === "string" && typeof (a as Ref).$port === "string"
}

function describe(a: unknown): string {
    if (a === null) return "null"
    if (Array.isArray(a)) return "an array"
    return typeof a === "object" ? "an object" : `${typeof a} ${JSON.stringify(a)}`
}

/** The input ports the leading arguments fill, in order: a material op's
 *  material port first, then the image ports (`count` of them for rest
 *  images). */
function leadingPorts(spec: OpSpec, count: number): string[] {
    const inputs = getNodeRegistry().get(spec.nodeType)?.ports.inputs ?? []
    const images = inputs.filter(p => p.type === "image").map(p => p.id)
    const material = spec.takesMaterial ? inputs.filter(p => p.type === "material").map(p => p.id).slice(0, 1) : []
    return [...material, ...images].slice(0, Math.max(count, material.length + spec.imageArity))
}

export interface OpCallDeps {
    /** board.add's own: adds the node, returns its id. */
    addNode(type: string, params: Record<string, unknown>): string
    connect(from: Ref, toNode: string, toPort: string): void
}

/** One call: the node made and wired. Answers its id and type. */
export function scriptOpCall(payload: unknown, deps: OpCallDeps): { id: string; type: string } {
    const { name, namespace, args: raw } = (payload ?? {}) as { name?: unknown; namespace?: unknown; args?: unknown }
    const label = `magerie.${String(namespace)}.${String(name)}`
    const spec = SCRIPT_OP_SPECS.find(s => s.name === name && s.namespace === namespace)
    const def = spec ? getNodeRegistry().get(spec.nodeType) : undefined
    if (!spec || !def) throw new Error(`${label} is not a function.`)
    const args = Array.isArray(raw) ? raw : []

    const lead: Ref[] = []
    let i = 0
    const takes = (spec.takesMaterial ? 1 : 0) + spec.imageArity
    for (; i < takes; i++) {
        if (!isRef(args[i])) throw new Error(`${label}: argument ${i + 1} is a node (what board.add or an op returns), or [node, port]; got ${describe(args[i])}.`)
        lead.push(args[i] as Ref)
    }
    for (; spec.restImages && i < args.length && isRef(args[i]); i++) lead.push(args[i] as Ref)

    let kind: string | undefined
    let scalar: number | undefined
    let opts: Record<string, unknown> | undefined
    for (; i < args.length; i++) {
        const a = args[i]
        if (a === undefined || a === null) continue
        if (isRef(a)) throw new Error(`${label}: too many node arguments (takes ${spec.imageArity}).`)
        if (typeof a === "string" && kind === undefined) kind = a
        else if (typeof a === "number" && scalar === undefined) scalar = a
        else if (typeof a === "object" && !Array.isArray(a) && opts === undefined) opts = a as Record<string, unknown>
        else throw new Error(`${label}: unexpected argument ${describe(a)}.`)
    }

    // Image options (Material's channels) are wires, not params.
    const named: Array<[string, Ref]> = []
    if (opts) {
        const rest: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(opts)) {
            if (isRef(value)) {
                if (!spec.imageOptions?.includes(key)) throw new Error(`${label}: option "${key}" takes no node.`)
                named.push([key, value])
            } else rest[key] = value
        }
        opts = rest
    }

    const { params, explicit } = normalizeOpParams(def, spec, label, kind, scalar, opts, spec.imageOptions)
    let given: Record<string, unknown> = {}
    for (const key of explicit) given[key] = params[key]
    if (spec.nodeParams) given = spec.nodeParams(given, explicit)

    const id = deps.addNode(spec.nodeType, given)
    const ports = leadingPorts(spec, lead.length)
    lead.forEach((from, k) => deps.connect(from, id, ports[k]))
    for (const [key, from] of named) deps.connect(from, id, `in-${key}`)
    return { id, type: spec.nodeType }
}
