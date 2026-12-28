/** JSON language definition */

import type { LanguageDefinition } from "../types"

export const json: LanguageDefinition = {
    name: "json",
    rules: [
        // Strings (keys and values)
        { pattern: /"(?:[^"\\]|\\.)*"(?=\s*:)/, tokenType: "type" },  // keys
        { pattern: /"(?:[^"\\]|\\.)*"/, tokenType: "string" },          // values
        // Numbers
        { pattern: /-?\b\d+\.?\d*(?:[eE][+-]?\d+)?\b/, tokenType: "number" },
        // Booleans and null
        { pattern: /\b(?:true|false|null)\b/, tokenType: "keyword" },
        // Punctuation
        { pattern: /[{}()\[\],:]/, tokenType: "punctuation" },
    ],
}
