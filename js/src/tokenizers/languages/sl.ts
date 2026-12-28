/** SL (the OneJS shader language, the Shader node's code). Every word list
 *  comes from `slVocabulary()`, which reads the pinned onejs-sl package's
 *  tables, so the highlighter colours exactly the built-ins that compile. */

import type { LanguageDefinition } from "../types"
import { slVocabulary } from "../../sl"

const words = (names: string[]): RegExp => new RegExp(`\\b(?:${[...names].sort((a, b) => b.length - a.length).join("|")})\\b`)

function build(): LanguageDefinition {
    const v = slVocabulary()
    const calls = [...v.builtins.map(b => b.name), ...v.prelude.map(p => p.name)]
    return {
        name: "sl",
        rules: [
            { pattern: /\/\/.*/, tokenType: "comment" },
            // A string is only ever an attribute's argument: [Header("Look")].
            { pattern: /"[^"\n]*"?/, tokenType: "string" },
            // A hex literal is a colour: #rgb, #rgba, #rrggbb, #rrggbbaa.
            { pattern: /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/, tokenType: "constant" },
            { pattern: /\b\d+\.?\d*(?:[eE][+-]?\d+)?\b|\.\d+(?:[eE][+-]?\d+)?\b/, tokenType: "number" },
            { pattern: words(v.types), tokenType: "type" },
            { pattern: words(v.keywords), tokenType: "keyword" },
            // sdf.<shape>: the family name and the shape both read as a call.
            { pattern: new RegExp(`\\bsdf\\.(?:${v.sdfShapes.map(s => s.name).sort((a, b) => b.length - a.length).join("|")})\\b`), tokenType: "function" },
            { pattern: words(calls), tokenType: "function" },
            { pattern: words(v.inputs.map(i => i.name)), tokenType: "builtin" },
            // A uniform's attributes: [Range(0, 2)] [Toggle] (onejs-sl 0.1.10);
            // a texture's: [Wrap(Repeat)] [Filter(Point)] (0.9.0).
            { pattern: words([...v.attributes, ...v.textureAttributes].map(a => a.name)), tokenType: "decorator" },
            { pattern: /[+\-*/%=!<>&|?:]+/, tokenType: "operator" },
            { pattern: /[{}()\[\];,.]/, tokenType: "punctuation" },
        ],
        multilineRules: [
            { open: /\/\*/, close: /\*\//, tokenType: "comment" },
        ],
    }
}

let built: LanguageDefinition | null = null

/** Built on first use: the prelude is parsed once, not at bundle start. */
export function slLanguage(): LanguageDefinition {
    if (!built) built = build()
    return built
}
