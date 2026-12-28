// Schema-driven parameter normalization for script ops: defaults from
// getDefaultParams(), numbers as given (the slider's range is the panel's;
// limits.ts and entryMax refuse what the executor cannot draw), selects
// validated against their options, unknown keys rejected with the valid set
// listed.

import type { NodeDefinition, ParameterSchema } from "../types"
import type { OpSpec, NormalizedParams, ScriptLimit } from "./types"
import { SCRIPT_LIMITS } from "./limits"

export function normalizeOpParams(
    def: NodeDefinition,
    spec: OpSpec,
    label: string,
    kind: string | undefined,
    scalar: number | undefined,
    opts: Record<string, unknown> | undefined,
    /** Image option keys (OpSpec.imageOptions), named in an unknown-key error. */
    imageKeys: readonly string[] = [],
): NormalizedParams {
    const params = { ...(def.getDefaultParams() as Record<string, unknown>) }
    const explicit = new Set<string>()

    const setParam = (key: string, value: unknown): void => {
        const schema = def.parameters[key]
        if (!schema) {
            throw new Error(
                `${label}: unknown option "${key}" (valid: ${[...new Set([...imageKeys, ...Object.keys(def.parameters)])].join(", ")})`,
            )
        }
        params[key] = coerceParam(label, key, schema, value, SCRIPT_LIMITS[spec.nodeType]?.[key])
        explicit.add(key)
    }

    if (opts) {
        for (const key of Object.keys(opts)) {
            if (spec.pinned && key in spec.pinned) {
                throw new Error(
                    `${label}: "${key}" is fixed to ${JSON.stringify(spec.pinned[key])} ` +
                    `by ${spec.name}(); use the generic op to choose it`,
                )
            }
            setParam(key, opts[key])
        }
    }
    if (kind !== undefined) {
        if (!spec.kindParam) throw new Error(`${label}: unexpected string argument "${kind}"`)
        setParam(spec.kindParam, kind)
    }
    if (scalar !== undefined) {
        if (!spec.primaryScalar) throw new Error(`${label}: unexpected number argument ${scalar}`)
        setParam(spec.primaryScalar, scalar)
    }
    if (spec.pinned) {
        for (const key of Object.keys(spec.pinned)) {
            params[key] = spec.pinned[key]
            explicit.add(key)
        }
    }
    return { params, explicit }
}

function coerceParam(label: string, key: string, schema: ParameterSchema, value: unknown, limit: ScriptLimit | undefined): unknown {
    switch (schema.type) {
        case "number":
        case "slider": {
            const n = typeof value === "number" ? value : Number(value)
            if (!isFinite(n)) throw new Error(`${label}: option "${key}" must be a number`)
            const entryMax = schema.type === "slider" ? schema.entryMax : undefined
            checkLimit(label, key, n, limit)
            if (entryMax !== undefined) checkLimit(label, key, n, { max: entryMax, why: "the node's cap for a typed value" })
            return n
        }
        case "stepped": {
            if (value === null) return null
            const n = typeof value === "number" ? value : Number(value)
            if (!isFinite(n)) throw new Error(`${label}: option "${key}" must be a number or null`)
            checkLimit(label, key, n, limit)
            return n
        }
        case "select": {
            const v = String(value)
            if (!schema.options.some(o => o.value === v)) {
                throw new Error(
                    `${label}: "${v}" is not a valid "${key}" ` +
                    `(one of: ${schema.options.map(o => o.value).join(", ")})`,
                )
            }
            return v
        }
        case "checkbox":
        case "toggle":
            return Boolean(value)
        default:
            // color (hex string), text, gradient, image - passed through as-is
            return value
    }
}

/** Throws where the executor cannot draw the value; any other passes. */
function checkLimit(label: string, key: string, n: number, limit: ScriptLimit | undefined): void {
    if (!limit) return
    const bad = limit.min !== undefined && n < limit.min ? `be at least ${limit.min}`
        : limit.above !== undefined && n <= limit.above ? `be above ${limit.above}`
        : limit.max !== undefined && n > limit.max ? `be at most ${limit.max}`
        : limit.not !== undefined && n === limit.not ? `not be ${limit.not}`
        : null
    if (bad) throw new Error(`${label}: option "${key}" must ${bad} (${limit.why}), got ${n}`)
}
