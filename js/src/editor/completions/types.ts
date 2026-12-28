// Completion system types

import type { CursorContext } from "../types"

/** A single completion item */
export interface CompletionItem {
    /** The text to insert */
    label: string
    /** Short description shown alongside the label */
    detail?: string
    /** Longer-form documentation (for a detail panel or tooltip) */
    documentation?: string
    /** Category for icon/styling: keyword, type, function, variable, snippet */
    kind: "keyword" | "type" | "function" | "variable" | "snippet" | "macro"
    /** Text to insert (defaults to label if omitted) */
    insertText?: string
    /** If true, move cursor inside parentheses after insertion (for functions) */
    moveCursorInsideParens?: boolean
    /**
     * Sort priority — lower number = higher in the list.
     * Defaults to 0 when omitted.
     */
    sortPriority?: number
}

/**
 * A completion provider generates items for a given cursor context.
 *
 * `getCompletions` may return items synchronously or as a Promise.
 * Consumers must handle both cases — e.g. via `Promise.resolve(result)`.
 */
export interface CompletionProvider {
    /** Unique id for this provider */
    id: string
    /**
     * Generate completions for the given context. May return empty array.
     * Sync providers return `CompletionItem[]`; async providers (LSP, AI)
     * may return `Promise<CompletionItem[]>`.
     */
    getCompletions(context: CursorContext, fullText: string): CompletionItem[] | Promise<CompletionItem[]>
}
