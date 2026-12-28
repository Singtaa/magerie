/** Language registry — maps language names to definitions */

import type { LanguageDefinition } from "../types"
import { javascript } from "./javascript"
import { json } from "./json"
import { python } from "./python"
import { slLanguage } from "./sl"

const languages: Record<string, LanguageDefinition> = {
    javascript,
    js: javascript,
    typescript: javascript,
    ts: javascript,
    jsx: javascript,
    tsx: javascript,
    json,
    python,
    py: python,
}

/** Languages built on first use (SL's word lists come from the onejs-sl
 *  package's tables and parse its prelude once). */
const lazyLanguages: Record<string, () => LanguageDefinition> = {
    sl: slLanguage,
    // Other shader fences in markdown read with SL's tokenizer, which is
    // HLSL-shaped (docs/archive/design/sl-node-design.md section 6.1).
    hlsl: slLanguage,
    glsl: slLanguage,
    metal: slLanguage,
}

/** Get a language definition by name (case-insensitive) */
export function getLanguage(name: string): LanguageDefinition | undefined {
    const key = name.toLowerCase()
    return languages[key] ?? lazyLanguages[key]?.()
}

export { javascript, json, python, slLanguage }
