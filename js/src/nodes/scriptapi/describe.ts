// Derives signatures, summaries and param docs from the spec table and the
// node schemas. One source for the editor completions and the generated
// docs, so neither drifts from runtime behaviour.

import { nodeRegistry } from "../registry"
import { SCRIPT_OP_SPECS } from "./specs"
import { SCRIPT_LIMITS } from "./limits"
import type { ParameterSchema } from "../types"
import type { OpSpec, ScriptLimit, ScriptOpDoc, ScriptOpParamDoc } from "./types"

function imageArgNames(spec: OpSpec): string[] {
    if (spec.imageArgNames) return spec.imageArgNames
    if (spec.imageArity === 1) return ["img"]
    if (spec.imageArity === 2) return ["a", "b"]
    return Array.from({ length: spec.imageArity }, (_v, i) => `img${i + 1}`)
}

function buildSignature(spec: OpSpec, hasOpts: boolean): string {
    const parts: string[] = [...imageArgNames(spec), ...(spec.restImages ? ["...more"] : [])]
    if (spec.kindParam) parts.push(`${spec.kindParam}?`)
    if (spec.primaryScalar) parts.push(`${spec.primaryScalar}?`)
    if (hasOpts) parts.push("opts?")
    // e.g. -> { r, g, b, a }
    const ret = spec.outputs
        ? spec.imageWithMembers ? ` -> image with .${spec.outputs.join(", .")}` : ` -> { ${spec.outputs.join(", ")} }`
        : spec.returnsMaterial ? " -> material" : ""
    return `${spec.name}(${parts.join(", ")})${ret}`
}

/** "above 0 (why); at most 8192 (why)": what params.ts refuses, each
 *  bound with its own reason. */
function describeLimit(limit: ScriptLimit | undefined, entryMax: number | undefined): string | undefined {
    const parts: string[] = []
    const own: string[] = []
    if (limit?.min !== undefined) own.push(`at least ${limit.min}`)
    if (limit?.above !== undefined) own.push(`above ${limit.above}`)
    if (limit?.max !== undefined) own.push(`at most ${limit.max}`)
    if (limit?.not !== undefined) own.push(`not ${limit.not}`)
    if (limit && own.length > 0) parts.push(`${own.join(", ")} (${limit.why})`)
    if (entryMax !== undefined && !(limit?.max !== undefined && limit.max <= entryMax)) {
        parts.push(`at most ${entryMax} (the node's cap for a typed value)`)
    }
    return parts.length > 0 ? parts.join("; ") : undefined
}

function describeParam(name: string, schema: ParameterSchema, def: unknown, limit: ScriptLimit | undefined): ScriptOpParamDoc {
    const doc: ScriptOpParamDoc = {
        name,
        type: schema.type,
        default: def,
        description: schema.description,
    }
    if (schema.type === "number" || schema.type === "slider" || schema.type === "stepped") {
        const min = schema.min
        const max = schema.max
        if (min !== undefined || max !== undefined) {
            let range = `${min ?? ""}..${max ?? ""}`
            if (schema.type !== "stepped") {
                const ub = schema.allowUnbounded
                if (ub === true) range += " (unbounded)"
                else if (ub === "above") range += " (unbounded above)"
                else if (ub === "below") range += " (unbounded below)"
            }
            doc.range = range
        }
        doc.limit = describeLimit(limit, schema.type === "slider" ? schema.entryMax : undefined)
    }
    if (schema.type === "select") {
        doc.options = schema.options.map(o => o.value)
    }
    return doc
}

/** Needs the node definitions registered (importing `nodes` does it);
 *  unregistered types degrade to a signature-only entry. */
export function describeScriptAPI(): ScriptOpDoc[] {
    return SCRIPT_OP_SPECS.map(spec => {
        const def = nodeRegistry.get(spec.nodeType)
        if (!def) {
            return {
                namespace: spec.namespace,
                name: spec.name,
                signature: buildSignature(spec, true),
                summary: spec.summary ?? `(node type "${spec.nodeType}" not registered)`,
                params: [],
                pinned: spec.pinned,
                nodeType: spec.nodeType,
            }
        }
        const defaults = def.getDefaultParams() as Record<string, unknown>
        const pinnedKeys = new Set(Object.keys(spec.pinned ?? {}))
        const imageKeys = (spec.imageOptions ?? []).filter(key => !(key in def.parameters))
        const params = [
            ...imageKeys.map((key): ScriptOpParamDoc => ({ name: key, type: "image", default: undefined, description: def.ports.inputs.find(p => p.id === `in-${key}`)?.name })),
            ...Object.entries(def.parameters)
                // A retired control still validates, but is not offered.
                .filter(([key, schema]) => !pinnedKeys.has(key) && !schema.deprecated)
                .map(([key, schema]) => {
                    const doc = describeParam(key, schema, defaults[key], SCRIPT_LIMITS[spec.nodeType]?.[key])
                    // A channel that takes a map or a number.
                    if (spec.imageOptions?.includes(key)) doc.type = `image or ${doc.type}`
                    return doc
                }),
        ]
        return {
            namespace: spec.namespace,
            name: spec.name,
            signature: buildSignature(spec, params.length > 0),
            summary: spec.summary ?? def.description,
            params,
            pinned: spec.pinned,
            nodeType: spec.nodeType,
        }
    })
}
