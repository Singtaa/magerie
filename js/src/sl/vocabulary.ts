// The words of SL for the editor (docs/archive/design/sl-node-design.md section 5): what the
// highlighter colours, what completion offers, and the file's own declared
// names. Built from the pinned package's tables and its lexer, so the editor
// offers exactly the built-ins that compile, with the parameter names and
// arities they take (onejs-sl 0.1.3's BUILTIN_PARAMS, SL_SDF_PARAM_NAMES).
//
// The types and keywords are the parser's own lists (onejs-sl 0.1.5's
// SL_TYPES and SL_KEYWORDS), and each built-in and prelude function carries
// the package's one-line doc, and so does each input (onejs-sl 0.1.8's
// INPUT_DOCS, worded for the output and the clock, which fits a board).

import { preludeFunctions, tokenize } from "onejs-sl"
import {
    ATTRIBUTE_DOCS, ATTRIBUTE_NAMES, BUILTINS, BUILTIN_DOCS, BUILTIN_PARAMS, INPUT_DOCS, SOURCE_INPUTS, NOT_YET, PRELUDE_DOCS, SL_GLSL_HINT, SL_KEYWORDS as PKG_KEYWORDS,
    SL_SDF_PARAMS, SL_SDF_PARAM_NAMES, SL_TYPES as PKG_TYPES, TEXTURE_ATTRIBUTE_DOCS, TEXTURE_ATTRIBUTE_NAMES,
} from "onejs-sl/tables"
import type { SLDeclaration, SLVocabulary } from "./types"

/** The value types, narrowest first: the parser's list. */
export const SL_TYPES: readonly string[] = PKG_TYPES

/** Statement and declaration words, the parser's list. `int` is the
 *  for-loop counter's only spelling; it is not a type anywhere else. */
export const SL_KEYWORDS: readonly string[] = PKG_KEYWORDS

const TYPE_NAME: Record<number, string> = { 1: "float", 2: "float2", 3: "float3", 4: "float4" }

/** `name(a, b, [c])`: names past `min` are optional; a name ending in
 *  "..." repeats (the package's own spelling). */
function signature(name: string, params: readonly string[], min: number): string {
    return `${name}(${params.map((p, i) => i < min || p.endsWith("...") ? p : `[${p}]`).join(", ")})`
}

let vocabulary: SLVocabulary | null = null

/** Everything the editor needs to know about the language. Built once. */
export function slVocabulary(): SLVocabulary {
    if (vocabulary) return vocabulary
    const builtins = Object.entries(BUILTINS).map(([name, b]) => {
        const params = [...(BUILTIN_PARAMS[name] ?? [])]
        return { name, min: b.min, max: b.max, special: b.kind === "special", params, signature: signature(name, params, b.min), doc: BUILTIN_DOCS[name] ?? "" }
    })
    vocabulary = {
        types: [...SL_TYPES],
        keywords: [...SL_KEYWORDS],
        // Every input a program can name: the host's, then the derived ones,
        // then `previous` (onejs-sl 0.7.0), a texture rather than a value.
        // `frame` is an int in the language; the table lists the float the
        // host hands over.
        inputs: [
            ...Object.entries(SOURCE_INPUTS).map(([name, width]) => ({
                name, type: name === "frame" ? "int" : TYPE_NAME[width], meaning: INPUT_DOCS[name as keyof typeof INPUT_DOCS],
            })),
            { name: "previous", type: "texture2D", meaning: INPUT_DOCS.previous },
        ],
        builtins,
        prelude: preludeFunctions().map(f => ({
            name: f.name,
            signature: `${f.ret} ${f.name}(${f.params.map(p => `${p.type} ${p.name}`).join(", ")})`,
            doc: PRELUDE_DOCS[f.name] ?? "",
        })),
        sdfShapes: Object.entries(SL_SDF_PARAMS).map(([name, params]) => {
            const names = [...(SL_SDF_PARAM_NAMES[name as keyof typeof SL_SDF_PARAM_NAMES] ?? [])]
            return { name, params, paramNames: names, signature: `sdf.${name}(${["p", ...names].join(", ")})` }
        }),
        notYet: { ...NOT_YET },
        glslHints: { ...SL_GLSL_HINT },
        attributes: ATTRIBUTE_NAMES.map(name => ({ name, doc: ATTRIBUTE_DOCS[name] ?? "" })),
        textureAttributes: TEXTURE_ATTRIBUTE_NAMES.map(name => ({ name, doc: TEXTURE_ATTRIBUTE_DOCS[name] ?? "" })),
    }
    return vocabulary
}

const TYPE_SET = new Set<string>(SL_TYPES)

/**
 * The names a source declares, in order: uniforms, textures, consts,
 * functions and locals, with their types. Read from the package's lexer; a
 * source the lexer refuses (an unclosed block comment, a stray character)
 * declares nothing until it is fixed, so completion falls back to built-ins.
 */
export function slDeclarations(source: string): SLDeclaration[] {
    let tokens: ReturnType<typeof tokenize>
    try {
        tokens = tokenize(source, "shader.sl")
    } catch {
        return []
    }
    const out: SLDeclaration[] = []
    const seen = new Set<string>()
    const add = (d: SLDeclaration) => {
        if (seen.has(d.name)) return
        seen.add(d.name)
        out.push(d)
    }
    for (let i = 0; i + 1 < tokens.length; i++) {
        const t = tokens[i]
        const next = tokens[i + 1]
        if (t.kind !== "ident" || next.kind !== "ident") continue
        const prev = i > 0 ? tokens[i - 1].text : ""
        if (t.text === "texture2D") {
            add({ name: next.text, kind: "texture", type: "texture2D" })
        } else if (TYPE_SET.has(t.text) || (t.text === "int" && prev === "(")) {
            const type = t.text === "int" ? "float" : t.text
            const after = tokens[i + 2]?.text
            const kind = prev === "uniform" ? "uniform"
                : prev === "const" ? "const"
                : after === "(" ? "function"
                : "local"
            if (next.text === "main" && kind === "function") continue
            add({ name: next.text, kind, type })
        }
    }
    return out
}

