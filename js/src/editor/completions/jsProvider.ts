// JavaScript completion provider for the JS node's code editor.
//
// Provides completions for:
// - Script API ops (magerie.generators.* / magerie.ops.*), with signatures
//   and option docs generated from the same registry metadata that drives
//   the runtime (nodes/scriptapi/describe.ts) - the editor cannot drift
//   from the actual API
// - User-declared `//@input` / `//@output` directive handles (top of list,
//   with per-type usage detail)
// - The injected onFrame(cb) + the magerie namespaces
// - JS keywords and other user-defined identifiers from the current code

import type { CursorContext } from "../types"
import type { CompletionProvider, CompletionItem } from "./types"
import { parseDirectives } from "../../nodes"
import { describeScriptAPI, type ScriptOpDoc } from "../../nodes/scriptapi"

// Sort priorities - lower = higher in the list
const PRIORITY_DIRECTIVE = -1   // user-declared handles - top of list
const PRIORITY_INJECTED = 0     // onFrame, magerie
const PRIORITY_OP = 1           // script API functions
const PRIORITY_KEYWORD = 4
const PRIORITY_USER = 5

const JS_KEYWORDS: CompletionItem[] = [
    "let", "const", "function", "return", "if", "else", "for", "while",
    "break", "continue", "true", "false", "null", "undefined", "typeof", "new",
].map(label => ({ label, kind: "keyword" as const, sortPriority: PRIORITY_KEYWORD }))

const INJECTED_ITEMS: CompletionItem[] = [
    {
        label: "onFrame",
        kind: "function",
        detail: "onFrame((time, dt) => { ... })",
        insertText: "onFrame(",
        moveCursorInsideParens: true,
        sortPriority: PRIORITY_INJECTED,
        documentation: "Register a per-frame callback driven by the global playback clock. Use dt to advance state (physics, accumulation); pure-time motion can read `time` directly in a draw recipe instead.",
    },
    {
        label: "magerie",
        kind: "variable",
        detail: "engine namespace (.generators, .ops, .anim, .gpu, ...)",
        sortPriority: PRIORITY_INJECTED,
        documentation: "The engine namespace, scoped to this node: magerie.generators and magerie.ops create images owned by this node (memoized, freed on re-arm); magerie.anim holds pure motion helpers; the rest of the global surface is reachable through the same object.",
    },
]

// magerie.anim.* - pure motion helpers (#422 P3). Static (not registry-driven),
// so authored by hand rather than from describeScriptAPI().
const ANIM_ITEMS: CompletionItem[] = [
    {
        label: "envelope",
        kind: "function",
        detail: "magerie.anim.envelope(t, { fadeIn?, fadeOut?, duration }) -> 0..1",
        insertText: "envelope(",
        moveCursorInsideParens: true,
        sortPriority: PRIORITY_OP,
        documentation: "Opacity 0..1: ramp up over fadeIn, hold, ramp down ending at duration. Pure function of the clock (bake == Play).",
    },
    {
        label: "shake",
        kind: "function",
        detail: "magerie.anim.shake(t, { freq?, amp?, seed? }) -> { x, y }",
        insertText: "shake(",
        moveCursorInsideParens: true,
        sortPriority: PRIORITY_OP,
        documentation: "Deterministic 2D jitter bounded by amp; distinct seeds stay out of phase. No RNG, so bakes reproduce.",
    },
    {
        label: "typewriter",
        kind: "function",
        detail: "magerie.anim.typewriter(text, t, { cps?, delay? }) -> string",
        insertText: "typewriter(",
        moveCursorInsideParens: true,
        sortPriority: PRIORITY_OP,
        documentation: "The leading substring revealed at time t, at cps characters/second after delay seconds.",
    },
    {
        label: "ease",
        kind: "variable",
        detail: "magerie.anim.ease.{ linear, inQuad, outQuad, inOutQuad, inCubic, outCubic, inOutCubic, outBack, outElastic }",
        sortPriority: PRIORITY_OP,
        documentation: "Easing curves, each (t: 0..1 clamped) => number. e.g. magerie.anim.ease.outCubic(p).",
    },
]

function opDocumentation(doc: ScriptOpDoc): string {
    const lines: string[] = [doc.summary]
    if (doc.params.length > 0) {
        const opts = doc.params.map(p => {
            const range = p.options ? ` (${p.options.join(" | ")})` : p.range ? ` (${p.range})` : ""
            return `${p.name}: ${p.type}${range}`
        })
        lines.push(`opts: { ${opts.join(", ")} }`)
    }
    return lines.join("\n")
}

/** Script API functions, generated once from the registry metadata. Lazy so
 *  the provider never races node registration at import time. */
let opItemsCache: CompletionItem[] | null = null
function opItems(): CompletionItem[] {
    if (opItemsCache) return opItemsCache
    opItemsCache = describeScriptAPI().map(doc => ({
        label: doc.name,
        kind: "function" as const,
        detail: `magerie.${doc.namespace}.${doc.signature}`,
        insertText: `${doc.name}(`,
        moveCursorInsideParens: true,
        sortPriority: PRIORITY_OP,
        documentation: opDocumentation(doc),
    }))
    return opItemsCache
}

/** Directive-declared handles: inputs read `.value`, renderer2d outputs
 *  register `.draw(fn)`, data/image outputs assign `.value`. */
function extractDirectiveCompletions(text: string): CompletionItem[] {
    const { inputs, outputs } = parseDirectives(text)
    const items: CompletionItem[] = []
    for (const input of inputs) {
        items.push({
            label: input.name,
            kind: "variable",
            detail: `${input.type} input - read ${input.name}.value`,
            sortPriority: PRIORITY_DIRECTIVE,
            documentation: `Directive-declared input. ${input.name}.value carries the live connected value (refreshed each execute).`,
        })
    }
    for (const output of outputs) {
        if (output.type === "renderer2d") {
            items.push({
                label: output.name,
                kind: "variable",
                detail: `renderer2d output - ${output.name}.draw((ctx, time, opts) => ...)`,
                sortPriority: PRIORITY_DIRECTIVE,
                documentation: `Directive-declared renderer2d output. Register a paint recipe with ${output.name}.draw(fn); ${output.name}.width / ${output.name}.height carry the declared size.`,
            })
        } else {
            items.push({
                label: output.name,
                kind: "variable",
                detail: `${output.type} output - set ${output.name}.value`,
                sortPriority: PRIORITY_DIRECTIVE,
                documentation: `Directive-declared output. Assign ${output.name}.value to emit a ${output.type}.`,
            })
        }
    }
    return items
}

const IDENTIFIER_RE = /\b([a-zA-Z_]\w{2,})\b/g

function extractUserIdentifiers(text: string, skipLabels: Set<string>): CompletionItem[] {
    const seen = new Set<string>()
    const items: CompletionItem[] = []
    let match: RegExpExecArray | null
    IDENTIFIER_RE.lastIndex = 0
    while ((match = IDENTIFIER_RE.exec(text)) !== null) {
        const id = match[1]
        if (!seen.has(id) && !skipLabels.has(id)) {
            seen.add(id)
            items.push({ label: id, kind: "variable", sortPriority: PRIORITY_USER })
        }
    }
    return items
}

// Comment / string suppression: line and block comments, double quotes,
// plus single quotes and template literals (legal in JS node code).
function isCursorInCommentOrString(context: CursorContext, fullText: string): boolean {
    const beforeCursorOnLine = context.lineText.slice(0, context.col)
    if (beforeCursorOnLine.includes("//")) return true

    const textBeforeCursor = fullText.slice(0, context.offset)
    const lastBlockOpen = textBeforeCursor.lastIndexOf("/*")
    if (lastBlockOpen !== -1 && textBeforeCursor.lastIndexOf("*/") < lastBlockOpen) return true

    for (const quote of ["\"", "'", "`"]) {
        let count = 0
        for (let i = 0; i < context.col; i++) {
            if (beforeCursorOnLine[i] === quote && (i === 0 || beforeCursorOnLine[i - 1] !== "\\")) {
                count++
            }
        }
        if (count % 2 !== 0) return true
    }
    return false
}

export const javascriptCompletionProvider: CompletionProvider = {
    id: "javascript",

    getCompletions(context: CursorContext, fullText: string): CompletionItem[] {
        const prefix = context.wordAtCursor
        if (prefix.length === 0) return []
        if (isCursorInCommentOrString(context, fullText)) return []

        const directiveItems = extractDirectiveCompletions(fullText)
        const ops = opItems()
        const staticLabels = new Set([
            ...JS_KEYWORDS.map(i => i.label),
            ...INJECTED_ITEMS.map(i => i.label),
            ...ANIM_ITEMS.map(i => i.label),
            ...ops.map(i => i.label),
            ...directiveItems.map(i => i.label),
        ])
        const userIds = extractUserIdentifiers(fullText, staticLabels)
        const all = [...directiveItems, ...INJECTED_ITEMS, ...ANIM_ITEMS, ...ops, ...JS_KEYWORDS, ...userIds]

        const lower = prefix.toLowerCase()
        const filtered = all.filter(item => {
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
    },
}
