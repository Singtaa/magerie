// SL completion provider for the Shader node's editor.
//
// Offers, from `slVocabulary()` (the onejs-sl package's tables) and
// `slDeclarations()` (the package's lexer over the file):
// - the file's own uniforms, textures, consts, functions and locals (top)
// - the inputs (uv, time, ...), with their type and Magerie's meaning
// - the built-ins and the prelude, each with its signature and the package's
//   one-line doc (shown under the list for the highlighted item)
// - `sdf.<shape>` after `sdf.`, with each shape's parameters
// - the four types and the keywords
// - after a declaration's `[`, only the attributes a uniform or a texture
//   can carry ([Range], [Toggle], ...; onejs-sl 0.1.10; [Wrap], [Filter],
//   0.9.0), each with the package's doc. The type comes after the brackets,
//   so both lists are offered.
// Names that are not spellable yet are never offered.

import type { CursorContext } from "../types"
import type { CompletionProvider, CompletionItem } from "./types"
import { slVocabulary, slDeclarations } from "../../sl"

const PRIORITY_DECLARED = -1
const PRIORITY_INPUT = 0
const PRIORITY_BUILTIN = 1
const PRIORITY_PRELUDE = 2
const PRIORITY_TYPE = 3
const PRIORITY_KEYWORD = 4

let staticItems: CompletionItem[] | null = null
let shapeItems: CompletionItem[] | null = null
let attributeItems: CompletionItem[] | null = null

/** A uniform's and a texture's attributes, for after a declaration's `[`. */
function attributes(): CompletionItem[] {
    if (!attributeItems) {
        const v = slVocabulary()
        attributeItems = [...v.attributes, ...v.textureAttributes].map(a => ({ label: a.name, kind: "macro" as const, ...(a.doc ? { documentation: a.doc } : {}) }))
    }
    return attributeItems
}

/** An attribute's name is being typed: the line so far is attributes, then
 *  a `[`. SL has no arrays, so a `[` there can only open an attribute. */
const ATTRIBUTE_START = /^\s*(?:\[[^\]]*\]\s*)*\[\s*$/

function buildStatic(): CompletionItem[] {
    const v = slVocabulary()
    const items: CompletionItem[] = []
    for (const input of v.inputs) {
        items.push({ label: input.name, kind: "variable", detail: `${input.type} input`, documentation: input.meaning, sortPriority: PRIORITY_INPUT })
    }
    for (const b of v.builtins) {
        if (b.name === "sdf") {
            items.push({ label: "sdf", kind: "function", detail: "sdf.<shape>(p, ...)", insertText: "sdf.", ...(b.doc ? { documentation: b.doc } : {}), sortPriority: PRIORITY_BUILTIN })
            continue
        }
        items.push({
            label: b.name,
            kind: "function",
            detail: b.signature,
            ...(b.doc ? { documentation: b.doc } : {}),
            insertText: `${b.name}(`,
            moveCursorInsideParens: true,
            sortPriority: PRIORITY_BUILTIN,
        })
    }
    for (const p of v.prelude) {
        items.push({ label: p.name, kind: "function", detail: p.signature, ...(p.doc ? { documentation: p.doc } : {}), insertText: `${p.name}(`, moveCursorInsideParens: true, sortPriority: PRIORITY_PRELUDE })
    }
    for (const t of v.types) items.push({ label: t, kind: "type", sortPriority: PRIORITY_TYPE })
    for (const k of v.keywords) items.push({ label: k, kind: "keyword", sortPriority: PRIORITY_KEYWORD })
    return items
}

function shapes(): CompletionItem[] {
    if (!shapeItems) {
        shapeItems = slVocabulary().sdfShapes.map(s => ({
            label: s.name,
            kind: "function" as const,
            detail: s.signature,
            insertText: `${s.name}(`,
            moveCursorInsideParens: true,
            sortPriority: PRIORITY_BUILTIN,
        }))
    }
    return shapeItems
}

function declared(fullText: string, skip: Set<string>): CompletionItem[] {
    return slDeclarations(fullText)
        .filter(d => !skip.has(d.name))
        .map(d => ({
            label: d.name,
            kind: d.kind === "function" ? "function" as const : "variable" as const,
            detail: d.kind === "texture" ? "texture2D" : d.kind === "local" ? d.type : `${d.kind} ${d.type}`,
            ...(d.kind === "function" ? { insertText: `${d.name}(`, moveCursorInsideParens: true } : {}),
            sortPriority: PRIORITY_DECLARED,
        }))
}

/** True inside a // comment on this line or an unclosed block comment. */
function inComment(context: CursorContext, fullText: string): boolean {
    if (context.lineText.slice(0, context.col).includes("//")) return true
    const before = fullText.slice(0, context.offset)
    return before.lastIndexOf("/*") > before.lastIndexOf("*/")
}

function rank(items: CompletionItem[], prefix: string): CompletionItem[] {
    const lower = prefix.toLowerCase()
    const filtered = items.filter(item => {
        const l = item.label.toLowerCase()
        return l.startsWith(lower) && l !== lower
    })
    filtered.sort((a, b) => {
        const pa = a.sortPriority ?? 0
        const pb = b.sortPriority ?? 0
        if (pa !== pb) return pa - pb
        return a.label.localeCompare(b.label)
    })
    return filtered
}

export const slCompletionProvider: CompletionProvider = {
    id: "sl",

    getCompletions(context: CursorContext, fullText: string): CompletionItem[] {
        if (inComment(context, fullText)) return []
        const prefix = context.wordAtCursor
        const beforeWord = context.lineText.slice(0, context.col - prefix.length)
        // After `sdf.`: the shapes, even before a letter is typed.
        if (/\bsdf\.$/.test(beforeWord)) return prefix.length === 0 ? [...shapes()] : rank(shapes(), prefix)
        // After a declaration's `[`: the attributes, even before a letter.
        if (ATTRIBUTE_START.test(beforeWord)) return prefix.length === 0 ? [...attributes()] : rank(attributes(), prefix)
        // After any other `.`: a swizzle, which completion does not guess at.
        if (beforeWord.endsWith(".") || prefix.length === 0) return []
        if (!staticItems) staticItems = buildStatic()
        const skip = new Set(staticItems.map(i => i.label))
        return rank([...declared(fullText, skip), ...staticItems], prefix)
    },
}
