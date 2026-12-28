// sl - compile a `.sl` source into a program, and list every error in one,
// the one place Magerie calls the `onejs-sl` parser.

import { diagnose, parse, SLError, SLParseError } from "onejs-sl"
import type { SLCompileResult, SLDiagnostic, SLSourceError } from "./types"

/** The file name errors are reported against; the node has one source. */
const SOURCE_NAME = "shader.sl"

/** The package tags every error it raises; the node shows the words alone.
 *  A placed error carries them as `.text`; a whole-program one only as its
 *  message. */
const TAG = "[onejs sl] "

function untagged(message: string): string {
    return message.startsWith(TAG) ? message.slice(TAG.length) : message
}

function placed(e: SLParseError): SLSourceError {
    return { message: e.text, line: e.line, column: e.column, offset: e.offset, length: e.length, ...(e.fix ? { fix: e.fix } : {}) }
}

/** Recent results by source. The node, its ports and its time dependence
 *  all ask about the same text; compiling costs milliseconds, so it
 *  runs once per edit, not once per question. */
const MAX_CACHED = 32
const cache = new Map<string, SLCompileResult>()

/**
 * Parse, check and lower `source`.
 * Never throws for a bad program: a language error comes back as `ok: false`.
 * Results are shared and must not be mutated.
 */
export function compileSL(source: string): SLCompileResult {
    const hit = cache.get(source)
    if (hit) {
        cache.delete(source)
        cache.set(source, hit)
        return hit
    }
    const result = compileUncached(source)
    cache.set(source, result)
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string)
    return result
}

function compileUncached(source: string): SLCompileResult {
    try {
        return { ok: true, program: parse(source, { file: SOURCE_NAME }) }
    } catch (e) {
        if (e instanceof SLParseError) return { ok: false, error: placed(e) }
        if (e instanceof SLError) {
            return { ok: false, error: { message: untagged(e.message), line: 0, column: 0, offset: 0, length: 0 } }
        }
        throw e
    }
}

/** The span an error marks, clamped to the source and never empty, or
 *  undefined for one with no place in the text. The package marks something
 *  missing at the end of a line or the file on the token before it, so the
 *  offset is used as given. */
export function slErrorRange(source: string, error: { line: number; offset: number; length: number }): { start: number; end: number } | undefined {
    if (error.line <= 0 || source.length === 0) return undefined
    const start = Math.max(0, Math.min(error.offset, source.length - 1))
    const end = Math.min(source.length, start + Math.max(1, error.length))
    return { start, end }
}

const diagnosed = new Map<string, SLDiagnostic[]>()

/**
 * Every error in `source`, in source order, for the editor: each marked
 * range, its line and message, and the package's fix where it has a certain
 * one. Empty when the source compiles. The package reports one kind of error
 * at a time (syntax, then names, then types), so a fixed syntax error can
 * reveal type errors behind it. Never throws for a bad program.
 */
export function slDiagnose(source: string): SLDiagnostic[] {
    const hit = diagnosed.get(source)
    if (hit) return hit
    const out: SLDiagnostic[] = []
    if (!compileSL(source).ok) {
        for (const e of diagnose(source, { file: SOURCE_NAME })) {
            const range = slErrorRange(source, e)
            if (!range) continue
            out.push({ ...range, line: e.line, message: e.text, ...(e.fix ? { fix: e.fix } : {}) })
        }
        // A whole-program error (no place in the text) has no range to mark.
    }
    diagnosed.set(source, out)
    if (diagnosed.size > MAX_CACHED) diagnosed.delete(diagnosed.keys().next().value as string)
    return out
}
