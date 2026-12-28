import type { DirectiveInput, DirectiveInputType, DirectiveParseError } from "./types"
// Directives in JavaScript and Plot node source.
//
// Syntax:
//   //@input image <name>
//   //@input frames <name>              (a Flipbook's frames, JavaScript only)
//   //@input float <name> [<min>..<max>] [= <number>]
//   //@input vec2  <name> [= (x, y)]
//   //@input vec3  <name> [= (x, y, z)]
//   //@input vec4  <name> [= (x, y, z, w)]
//   //@input color <name> [= #rrggbb | #rrggbbaa]
//   //@resolution <width>x<height>
//   //@duration <seconds>
//
// Rules:
//   • One directive per line. Leading whitespace is ignored.
//   • <name> must be a valid C identifier and not reserved.
//   • A duplicate input name is an error on the second occurrence.
//   • The first //@resolution wins; later ones are errors.

/** Input types plus `renderer2d` (a deferred paint, for a Renderer2D node) and
 *  `text`. JavaScript only: Plot keeps a static output. */
export type DirectiveOutputType =
    "renderer2d" | "image" | "float" | "vec2" | "vec3" | "vec4" | "color" | "text"

export interface DirectiveOutput {
    /** The port id and the variable name in the source. */
    name: string
    type: DirectiveOutputType
    /** renderer2d only: `//@output renderer2d <name> <W>x<H>`. */
    resolution?: DirectiveResolution
}

export interface DirectiveResolution {
    width: number
    height: number
}

export interface DirectiveParseResult {
    inputs: DirectiveInput[]
    /** Empty for Plot. */
    outputs: DirectiveOutput[]
    resolution?: DirectiveResolution
    /** Seconds: offered to a downstream Image to Video node as its bake
     *  duration. Capped at MAX_DURATION. */
    duration?: number
    errors: DirectiveParseError[]
}

export const DEFAULT_RESOLUTION: DirectiveResolution = { width: 480, height: 360 }

/** On the DECLARED size; Renderer2D caps the backing (declared x pixel
 *  ratio) separately. */
const MAX_RESOLUTION = 8192

/** Seconds. */
const MAX_DURATION = 600

const RESERVED_NAMES = new Set<string>([
    // The JavaScript node's injected identifiers: directive names become
    // top-level identifiers beside them.
    "onFrame", "magerie",
])

const VALID_TYPES: ReadonlySet<DirectiveInputType> = new Set([
    "image", "frames", "float", "vec2", "vec3", "vec4", "color",
])

const VALID_OUTPUT_TYPES: ReadonlySet<DirectiveOutputType> = new Set([
    "renderer2d", "image", "float", "vec2", "vec3", "vec4", "color", "text",
])

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Blanks `/* ... *\/` spans, keeping newlines so error line numbers match. A
 * `/*` inside a line comment must not open a block.
 */
function stripBlockComments(source: string): string {
    let out = ""
    let state: "code" | "line" | "block" = "code"
    let i = 0
    while (i < source.length) {
        const c = source[i]
        const n = source[i + 1]
        if (state === "code") {
            if (c === "/" && n === "/") {
                state = "line"
                out += "//"
                i += 2
            } else if (c === "/" && n === "*") {
                state = "block"
                out += "  "
                i += 2
            } else {
                out += c
                i++
            }
        } else if (state === "line") {
            if (c === "\n") state = "code"
            out += c
            i++
        } else {
            if (c === "*" && n === "/") {
                state = "code"
                out += "  "
                i += 2
            } else {
                out += c === "\n" ? "\n" : " "
                i++
            }
        }
    }
    return out
}

const INPUT_DIRECTIVE_RE = /^\s*\/\/\s*@input\b\s*(.*)$/
const OUTPUT_DIRECTIVE_RE = /^\s*\/\/\s*@output\b\s*(.*)$/
const RESOLUTION_DIRECTIVE_RE = /^\s*\/\/\s*@resolution\b\s*(.*)$/
const DURATION_DIRECTIVE_RE = /^\s*\/\/\s*@duration\b\s*(.*)$/
const RESOLUTION_VALUE_RE = /^(\d+)x(\d+)$/

export function parseDirectives(source: string): DirectiveParseResult {
    const inputs: DirectiveInput[] = []
    const outputs: DirectiveOutput[] = []
    const errors: DirectiveParseError[] = []
    const seenNames = new Set<string>()
    let resolution: DirectiveResolution | undefined
    let duration: number | undefined

    const lines = stripBlockComments(source).split("\n")
    for (let i = 0; i < lines.length; i++) {
        const inputMatch = lines[i].match(INPUT_DIRECTIVE_RE)
        if (inputMatch) {
            const parsed = parseOne(inputMatch[1], i + 1)
            if ("error" in parsed) {
                errors.push(parsed.error)
                continue
            }
            if (seenNames.has(parsed.input.name)) {
                errors.push({
                    line: i + 1,
                    message: `Duplicate input name "${parsed.input.name}"`,
                })
                continue
            }
            seenNames.add(parsed.input.name)
            inputs.push(parsed.input)
            continue
        }

        const outputMatch = lines[i].match(OUTPUT_DIRECTIVE_RE)
        if (outputMatch) {
            const parsed = parseOutputOne(outputMatch[1], i + 1)
            if ("error" in parsed) {
                errors.push(parsed.error)
                continue
            }
            if (seenNames.has(parsed.output.name)) {
                errors.push({
                    line: i + 1,
                    message: `Duplicate name "${parsed.output.name}"`,
                })
                continue
            }
            seenNames.add(parsed.output.name)
            outputs.push(parsed.output)
            continue
        }

        const resMatch = lines[i].match(RESOLUTION_DIRECTIVE_RE)
        if (resMatch) {
            const parsed = parseResolutionOne(resMatch[1], i + 1)
            if ("error" in parsed) {
                errors.push(parsed.error)
                continue
            }
            if (resolution) {
                errors.push({ line: i + 1, message: "Duplicate //@resolution directive (first declaration wins)" })
                continue
            }
            resolution = parsed.resolution
            continue
        }

        const durMatch = lines[i].match(DURATION_DIRECTIVE_RE)
        if (durMatch) {
            const parsed = parseDurationOne(durMatch[1], i + 1)
            if ("error" in parsed) {
                errors.push(parsed.error)
                continue
            }
            if (duration !== undefined) {
                errors.push({ line: i + 1, message: "Duplicate //@duration directive (first declaration wins)" })
                continue
            }
            duration = parsed.duration
            continue
        }
    }

    return { inputs, outputs, resolution, duration, errors }
}

type ParseDurationResult = { duration: number } | { error: DirectiveParseError }

function parseDurationOne(body: string, lineNumber: number): ParseDurationResult {
    const trimmed = body.trim()
    if (!trimmed) {
        return { error: { line: lineNumber, message: "Empty //@duration directive" } }
    }
    const n = Number(trimmed)
    if (!isFinite(n)) {
        return { error: { line: lineNumber, message: `Expected "//@duration <seconds>", got "${trimmed}"` } }
    }
    if (n <= 0) {
        return { error: { line: lineNumber, message: "Duration must be positive" } }
    }
    if (n > MAX_DURATION) {
        return { error: { line: lineNumber, message: `Duration must not exceed ${MAX_DURATION} seconds` } }
    }
    return { duration: n }
}

type ParseResolutionResult = { resolution: DirectiveResolution } | { error: DirectiveParseError }

function parseResolutionOne(body: string, lineNumber: number): ParseResolutionResult {
    const trimmed = body.trim()
    if (!trimmed) {
        return { error: { line: lineNumber, message: "Empty //@resolution directive" } }
    }
    const m = trimmed.match(RESOLUTION_VALUE_RE)
    if (!m) {
        return { error: { line: lineNumber, message: `Expected "//@resolution <width>x<height>", got "${trimmed}"` } }
    }
    const width = parseInt(m[1], 10)
    const height = parseInt(m[2], 10)
    if (width <= 0 || height <= 0) {
        return { error: { line: lineNumber, message: "Resolution width and height must be positive" } }
    }
    if (width > MAX_RESOLUTION || height > MAX_RESOLUTION) {
        return { error: { line: lineNumber, message: `Resolution must not exceed ${MAX_RESOLUTION} in either dimension` } }
    }
    return { resolution: { width, height } }
}

type ParseOne = { input: DirectiveInput } | { error: DirectiveParseError }

function parseOne(body: string, lineNumber: number): ParseOne {
    body = body.trim()
    if (!body) {
        return { error: { line: lineNumber, message: "Empty //@input directive" } }
    }

    const eqIdx = body.indexOf("=")
    const head = (eqIdx >= 0 ? body.slice(0, eqIdx) : body).trim()
    const defaultText = eqIdx >= 0 ? body.slice(eqIdx + 1).trim() : ""

    const tokens = head.split(/\s+/).filter(t => t.length > 0)
    if (tokens.length < 2) {
        return { error: { line: lineNumber, message: "Expected '//@input <type> <name>'" } }
    }

    const typeTok = tokens[0]
    if (!VALID_TYPES.has(typeTok as DirectiveInputType)) {
        return { error: { line: lineNumber, message: `Unknown type "${typeTok}" (expected image | frames | float | vec2 | vec3 | vec4 | color)` } }
    }
    const type = typeTok as DirectiveInputType

    const name = tokens[1]
    if (!IDENT_RE.test(name)) {
        return { error: { line: lineNumber, message: `Invalid input name "${name}" (must be a valid identifier)` } }
    }
    if (RESERVED_NAMES.has(name)) {
        return { error: { line: lineNumber, message: `"${name}" is reserved and cannot be used as an input name` } }
    }
    if (name.startsWith("_")) {
        return { error: { line: lineNumber, message: `Input names starting with "_" are reserved` } }
    }

    const input: DirectiveInput = { name, type }

    if (type === "float" && tokens.length >= 3) {
        const rangeTok = tokens[2]
        const rangeMatch = rangeTok.match(/^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/)
        if (!rangeMatch) {
            return { error: { line: lineNumber, message: `Expected float range "min..max", got "${rangeTok}"` } }
        }
        const min = parseFloat(rangeMatch[1])
        const max = parseFloat(rangeMatch[2])
        if (!(max > min)) {
            return { error: { line: lineNumber, message: `Float range must have max > min` } }
        }
        input.min = min
        input.max = max
    } else if (type !== "float" && tokens.length >= 3) {
        return { error: { line: lineNumber, message: `Unexpected token "${tokens[2]}" for type ${type}` } }
    }

    if ((type === "image" || type === "frames") && defaultText) {
        return { error: { line: lineNumber, message: `${type} inputs cannot have a default value` } }
    }

    if (defaultText) {
        const def = parseDefault(type, defaultText)
        if ("error" in def) {
            return { error: { line: lineNumber, message: def.error } }
        }
        input.default = def.value
    }

    return { input }
}

type ParseOutput = { output: DirectiveOutput } | { error: DirectiveParseError }

/** `//@output <type> <name> [<W>x<H>]`. Outputs are written, not configured,
 *  so `=` is an error. */
function parseOutputOne(body: string, lineNumber: number): ParseOutput {
    body = body.trim()
    if (!body) {
        return { error: { line: lineNumber, message: "Empty //@output directive" } }
    }
    if (body.includes("=")) {
        return { error: { line: lineNumber, message: "//@output cannot declare a default value" } }
    }
    const tokens = body.split(/\s+/).filter(t => t.length > 0)
    if (tokens.length < 2) {
        return { error: { line: lineNumber, message: "Expected '//@output <type> <name>'" } }
    }
    const typeTok = tokens[0]
    if (!VALID_OUTPUT_TYPES.has(typeTok as DirectiveOutputType)) {
        return { error: { line: lineNumber, message: `Unknown output type "${typeTok}" (expected renderer2d | image | float | vec2 | vec3 | vec4 | color | text)` } }
    }
    const type = typeTok as DirectiveOutputType
    const name = tokens[1]
    if (!IDENT_RE.test(name)) {
        return { error: { line: lineNumber, message: `Invalid output name "${name}" (must be a valid identifier)` } }
    }
    if (RESERVED_NAMES.has(name)) {
        return { error: { line: lineNumber, message: `"${name}" is reserved and cannot be used as an output name` } }
    }
    if (name.startsWith("_")) {
        return { error: { line: lineNumber, message: `Output names starting with "_" are reserved` } }
    }

    const output: DirectiveOutput = { name, type }

    // Optional inline render size: //@output renderer2d <name> <W>x<H>
    if (tokens.length >= 3) {
        if (type !== "renderer2d") {
            return { error: { line: lineNumber, message: `Only renderer2d outputs take a resolution; unexpected "${tokens[2]}"` } }
        }
        if (tokens.length > 3) {
            return { error: { line: lineNumber, message: `Unexpected token "${tokens[3]}"` } }
        }
        const m = tokens[2].match(RESOLUTION_VALUE_RE)
        if (!m) {
            return { error: { line: lineNumber, message: `Expected a resolution like "800x600", got "${tokens[2]}"` } }
        }
        const width = parseInt(m[1], 10)
        const height = parseInt(m[2], 10)
        if (width <= 0 || height <= 0) {
            return { error: { line: lineNumber, message: "Resolution width and height must be positive" } }
        }
        if (width > MAX_RESOLUTION || height > MAX_RESOLUTION) {
            return { error: { line: lineNumber, message: `Resolution must not exceed ${MAX_RESOLUTION} in either dimension` } }
        }
        output.resolution = { width, height }
    }

    return { output }
}

type DefaultResult = { value: number[] } | { error: string }

function parseDefault(type: DirectiveInputType, text: string): DefaultResult {
    if (type === "image") return { error: "image inputs cannot have a default value" }

    if (type === "float") {
        const n = parseFloat(text)
        if (!isFinite(n)) return { error: `Expected a float default, got "${text}"` }
        return { value: [n] }
    }

    if (type === "color") {
        const hex = text.trim()
        if (!hex.startsWith("#")) return { error: `Expected color default like "#ff8040" or "#ff8040ff"` }
        const digits = hex.slice(1)
        if (digits.length !== 6 && digits.length !== 8) {
            return { error: `Color hex must be 6 or 8 digits (got ${digits.length})` }
        }
        if (!/^[0-9a-fA-F]+$/.test(digits)) {
            return { error: `Color hex contains non-hex characters` }
        }
        const r = parseInt(digits.slice(0, 2), 16) / 255
        const g = parseInt(digits.slice(2, 4), 16) / 255
        const b = parseInt(digits.slice(4, 6), 16) / 255
        const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
        return { value: [r, g, b, a] }
    }

    // vec2 / vec3 / vec4 — expect "(x, y, ...)"
    const parenMatch = text.match(/^\(\s*(.*)\s*\)$/)
    if (!parenMatch) return { error: `Expected vector default like "(0.5, 0.25)"` }
    const parts = parenMatch[1].split(",").map(s => s.trim()).filter(s => s.length > 0)
    const expected = type === "vec2" ? 2 : type === "vec3" ? 3 : 4
    if (parts.length !== expected) {
        return { error: `Expected ${expected} components for ${type}, got ${parts.length}` }
    }
    const nums: number[] = []
    for (const p of parts) {
        const n = parseFloat(p)
        if (!isFinite(n)) return { error: `Expected number, got "${p}"` }
        nums.push(n)
    }
    return { value: nums }
}
