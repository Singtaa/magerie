// A command's declared args: checked once at load, and a caller's values
// checked against them at each run.

import type { ExtensionArgSpec } from "./types"
import { ARG_KINDS } from "./names"

type Kind = keyof typeof ARG_KINDS

function isKind(v: unknown): v is Kind {
    return typeof v === "string" && Object.prototype.hasOwnProperty.call(ARG_KINDS, v)
}

const KIND_LIST = Object.keys(ARG_KINDS).join(", ")

function valueFits(kind: Kind, v: unknown): boolean {
    if (kind === "number") return typeof v === "number" && Number.isFinite(v)
    if (kind === "text") return typeof v === "string"
    return typeof v === "boolean"
}

const KIND_WORD: Record<Kind, string> = { number: "a number", text: "text", switch: "true or false" }

/** The command's args as declared, or why they are not right. `command` is
 *  its id, for the message. */
export function checkArgSpecs(command: string, raw: unknown): { ok: true; args: Record<string, ExtensionArgSpec> } | { ok: false; error: string } {
    if (raw === undefined || raw === null) return { ok: true, args: {} }
    if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: `Command "${command}": args is an object of names, such as { columns: { type: "number", default: 4 } }.` }
    const args: Record<string, ExtensionArgSpec> = {}
    for (const [name, spec] of Object.entries(raw as Record<string, unknown>)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return { ok: false, error: `Command "${command}": the arg name "${name}" is not a word (letters, digits and _).` }
        if (!spec || typeof spec !== "object" || Array.isArray(spec)) return { ok: false, error: `Command "${command}": arg "${name}" is { type, ... }, its type one of ${KIND_LIST}.` }
        const s = spec as Record<string, unknown>
        if (!isKind(s.type)) return { ok: false, error: `Command "${command}": arg "${name}" has the type ${JSON.stringify(s.type)}; the types are ${KIND_LIST}.` }
        const allowed: readonly string[] = ARG_KINDS[s.type]
        const strange = Object.keys(s).filter(k => k !== "type" && !allowed.includes(k))
        if (strange.length > 0) return { ok: false, error: `Command "${command}": a ${s.type} arg takes ${allowed.join(", ")}; "${name}" has ${strange.join(", ")}.` }
        if (s.default !== undefined && !valueFits(s.type, s.default)) return { ok: false, error: `Command "${command}": the default of "${name}" is not ${KIND_WORD[s.type]}.` }
        if (s.label !== undefined && typeof s.label !== "string") return { ok: false, error: `Command "${command}": the label of "${name}" is text.` }
        if (s.type === "number") {
            for (const bound of ["min", "max"] as const) {
                if (s[bound] !== undefined && !valueFits("number", s[bound])) return { ok: false, error: `Command "${command}": ${bound} of "${name}" is a number.` }
            }
            if (typeof s.min === "number" && typeof s.max === "number" && s.min > s.max) return { ok: false, error: `Command "${command}": "${name}" has min ${s.min} over max ${s.max}.` }
            if (typeof s.default === "number" && ((typeof s.min === "number" && s.default < s.min) || (typeof s.max === "number" && s.default > s.max))) {
                return { ok: false, error: `Command "${command}": the default of "${name}", ${s.default}, is outside its min and max.` }
            }
        }
        args[name] = s as unknown as ExtensionArgSpec
    }
    return { ok: true, args }
}

/** What `run` receives as `args`: each declared arg, from the caller or its
 *  default (an arg with neither is absent), or why the caller's are wrong. */
export function resolveArgs(specs: Record<string, ExtensionArgSpec>, given: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
    const unknown = Object.keys(given).filter(k => !(k in specs))
    if (unknown.length > 0) {
        const known = Object.keys(specs)
        return { ok: false, error: `No arg ${unknown.map(k => `"${k}"`).join(", ")}. ${known.length > 0 ? `Its args: ${known.join(", ")}.` : "It takes no args."}` }
    }
    const out: Record<string, unknown> = {}
    for (const [name, spec] of Object.entries(specs)) {
        const v = name in given ? given[name] : spec.default
        if (v === undefined) continue
        if (!valueFits(spec.type, v)) return { ok: false, error: `The arg "${name}" is ${KIND_WORD[spec.type]}; it was given ${JSON.stringify(v)}.` }
        if (spec.type === "number") {
            const n = v as number
            if (spec.min !== undefined && n < spec.min) return { ok: false, error: `The arg "${name}" is at least ${spec.min}; it was given ${n}.` }
            if (spec.max !== undefined && n > spec.max) return { ok: false, error: `The arg "${name}" is at most ${spec.max}; it was given ${n}.` }
        }
        out[name] = v
    }
    return { ok: true, args: out }
}
