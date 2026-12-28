// Controls for a code node's declared inputs (codeSource.inputControls): each
// non-image manifest entry becomes a parameter row that NodeParameters draws
// with the widgets every other node uses, while its port is unwired.
//
//   float        a slider (0..1 when the default is in range, typed values
//                may go past it), or a number field for a default outside it
//   vec2/3/4     one number field per component, paired two to a row, as the
//                Number node's vector mode does
//   color        a colour swatch
//   image        a Data switch: on, read as stored (a Bake map's numbers);
//                off, a colour decoded to linear. Shown wired or not.
//
// An input's `control` (an SL uniform's attributes) says
// otherwise, for a float: [Range(min, max, step)] a slider held to those
// bounds, [Toggle] a switch (0 or 1), [Enum(a, b)] a dropdown whose value is
// the index. [Label] is the name the row shows, [Hide] makes no row (the port
// stays), and [Header] starts a group that runs to the next header, drawn as
// a heading above its rows. A group's key is its first input's (`in:group:<name>`),
// not the heading's text, so a heading can never merge into the node's own
// groups (the Shader's folded Output) or into another heading of the same words.

// The values live in `params.inputValues` by input name (the code sync prunes
// a renamed or retyped one). A row's key is `in:<name>` (`in:<name>.x` for a
// component), which never collides with a definition parameter.

import type { CodeInputControl, ParameterSchema } from "../nodes"
import { hexToRgba } from "../utils"

interface ManifestEntry {
    name: string
    type: string
    default?: number[]
    min?: number
    max?: number
    control?: CodeInputControl
}

const KEY_PREFIX = "in:"
const COMPONENTS = ["x", "y", "z", "w"]
const WIDTH: Record<string, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4, color: 4, image: 1 }

export interface CodeInputControls {
    /** In manifest order. */
    schemas: Record<string, ParameterSchema>
    values: Record<string, unknown>
    /** For the wired state. */
    keysByInput: Map<string, string[]>
}

function toHexByte(v: number): string {
    return Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")
}

function toHex(rgba: readonly number[]): string {
    const alpha = rgba[3] ?? 1
    return `#${toHexByte(rgba[0] ?? 0)}${toHexByte(rgba[1] ?? 0)}${toHexByte(rgba[2] ?? 0)}${alpha < 1 ? toHexByte(alpha) : ""}`
}

function floatSchema(entry: ManifestEntry, label: string): ParameterSchema {
    const description = `The \`${entry.name}\` uniform, while nothing is wired into its port.`
    const fallback = entry.default?.[0] ?? 0
    const control = entry.control
    if (control?.range) {
        const { min, max, step } = control.range
        // A whole number moves by a whole step, 1 at least.
        const by = control.whole ? Math.max(1, Math.round(step ?? 1)) : (step ?? 0.01)
        return { type: "slider", label, description, default: fallback, min, max, step: by }
    }
    if (control?.toggle) {
        return { type: "toggle", label, description, default: fallback !== 0 }
    }
    if (control?.options) {
        // A select shows no label, so its hover says what the program gets.
        const mapping = control.options.map((o, i) => `${i} ${o}`).join(", ")
        return {
            type: "select", label, default: String(fallback),
            description: `${description} It gets the index: ${mapping}.`,
            options: control.options.map((o, i) => ({ label: o, value: String(i) })),
        }
    }
    // A whole number (an SL int uniform) with no [Range]: a field moving by
    // 1, never the 0..1 float slider, whose fractions the program never sees.
    if (control?.whole) {
        return { type: "number", label, description, default: fallback, step: 1 }
    }
    if (entry.min !== undefined && entry.max !== undefined) {
        return { type: "slider", label, description, default: fallback, min: entry.min, max: entry.max, step: 0.01, allowUnbounded: true }
    }
    if (fallback >= 0 && fallback <= 1) {
        return { type: "slider", label, description, default: fallback, min: 0, max: 1, step: 0.01, allowUnbounded: true }
    }
    return { type: "number", label, description, default: fallback, step: 0.01 }
}

/** A float row's value as its widget holds it: a switch a boolean, a
 *  dropdown the index as a string, anything else the number. */
function floatValue(entry: ManifestEntry, v: number): unknown {
    if (entry.control?.toggle) return v !== 0
    if (entry.control?.options) return String(v)
    return v
}

export function codeInputControls(
    manifest: readonly ManifestEntry[] | undefined,
    inputValues: Record<string, number[]> | undefined,
): CodeInputControls {
    const schemas: Record<string, ParameterSchema> = {}
    const values: Record<string, unknown> = {}
    const keysByInput = new Map<string, string[]>()
    // The open [Header] group: every row from a header to the next is in it.
    let group: { key: string; label: string } | undefined
    for (const entry of manifest ?? []) {
        const width = WIDTH[entry.type]
        if (!width) continue
        const control = entry.control
        if (control?.header !== undefined) group = { key: `${KEY_PREFIX}group:${entry.name}`, label: control.header }
        if (control?.hide) continue
        const label = control?.label ?? entry.name
        const inGroup = group ? { group: group.key, groupLabel: group.label } : {}
        const own = inputValues?.[entry.name]
        const current = own && own.length === width ? own : (entry.default ?? [])
        const key = `${KEY_PREFIX}${entry.name}`
        if (entry.type === "image") {
            schemas[key] = {
                type: "toggle", label: `${label} as Data`, default: false, ...inGroup,
                description: `On: the \`${entry.name}\` picture reaches the shader as stored, numbers and all (a Bake Position map's metres, negatives kept). Off: a colour picture, decoded to linear light.`,
            }
            values[key] = (current[0] ?? 0) !== 0
            // Not in keysByInput: a wire does not hide it.
        } else if (entry.type === "color") {
            schemas[key] = { type: "color", label, description: `The \`${entry.name}\` colour, while nothing is wired into its port.`, default: toHex(entry.default ?? [0, 0, 0, 1]), ...inGroup }
            values[key] = toHex(current)
            keysByInput.set(entry.name, [key])
        } else if (width === 1) {
            schemas[key] = { ...floatSchema(entry, label), ...inGroup } as ParameterSchema
            values[key] = floatValue(entry, current[0] ?? 0)
            keysByInput.set(entry.name, [key])
        } else {
            const keys = COMPONENTS.slice(0, width).map(c => `${key}.${c}`)
            keys.forEach((k, i) => {
                const pair = i % 2 === 0 ? keys[i + 1] : keys[i - 1]
                schemas[k] = {
                    type: "number",
                    label: `${label}.${COMPONENTS[i]}`,
                    description: `Component ${COMPONENTS[i]} of the \`${entry.name}\` uniform, while nothing is wired into its port.`,
                    default: entry.default?.[i] ?? 0,
                    step: 0.01,
                    ...(pair ? { rowWith: pair } : {}),
                    ...inGroup,
                }
                values[k] = current[i] ?? 0
            })
            keysByInput.set(entry.name, keys)
        }
    }
    return { schemas, values, keysByInput }
}

export function isCodeInputKey(key: string): boolean {
    return key.startsWith(KEY_PREFIX)
}

/** `params.inputValues` with this row's part replaced; undefined when the
 *  key names no declared input. */
export function withCodeInputValue(
    manifest: readonly ManifestEntry[] | undefined,
    inputValues: Record<string, number[]> | undefined,
    key: string,
    value: unknown,
): Record<string, number[]> | undefined {
    const [name, component] = key.slice(KEY_PREFIX.length).split(".")
    const entry = manifest?.find(e => e.name === name)
    const width = entry ? WIDTH[entry.type] : undefined
    if (!entry || !width) return undefined
    const own = inputValues?.[name]
    const next = [...(own && own.length === width ? own : (entry.default ?? new Array<number>(width).fill(0)))]
    if (entry.type === "color") {
        const c = hexToRgba(String(value))
        next.splice(0, 4, c.r, c.g, c.b, c.a)
    } else {
        // A whole-number row (an SL int uniform) keeps a typed value whole.
        const n = Number(value)
        next[component ? COMPONENTS.indexOf(component) : 0] = entry.control?.whole ? Math.round(n) : n
    }
    return { ...inputValues, [name]: next }
}
