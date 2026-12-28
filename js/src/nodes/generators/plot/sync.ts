// Plot node - the code-source parse `syncCodeNodeManifest` runs on a code
// change (NodeCapabilities.codeSource).

import { parsePlotSource } from "./parser"
import { classify } from "./classifier"

/**
 * Surfaces parse + classification errors as inline `_error` strings. No
 * directive-driven inputs, so `inputs` is always empty. Same
 * `(source) => { inputs, errors }` contract as JavaScript's
 * `parseDirectives`, so the sync helper stays generic.
 */
export function parsePlotForSync(source: string): {
    inputs: never[]
    errors: Array<{ line: number; message: string }>
} {
    const { statements, errors } = parsePlotSource(source)
    const allErrors: Array<{ line: number; message: string }> = errors.map(e => ({
        line: e.line,
        message: e.message,
    }))
    for (const stmt of statements) {
        const cls = classify(stmt)
        if (cls.kind === "unsupported") {
            allErrors.push({ line: cls.line, message: cls.reason })
        }
    }
    return { inputs: [], errors: allErrors }
}
