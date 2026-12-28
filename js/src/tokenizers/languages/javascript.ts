/** JavaScript/TypeScript language definition */

import type { LanguageDefinition } from "../types"

export const javascript: LanguageDefinition = {
    name: "javascript",
    rules: [
        // Single-line comments
        { pattern: /\/\/.*/, tokenType: "comment" },
        // Template literals are handled specially (see `templateLiteral` below)
        // so the ${...} interpolations get tokenized as code.
        // Strings
        { pattern: /"(?:[^"\\]|\\.)*"/, tokenType: "string" },
        { pattern: /'(?:[^'\\]|\\.)*'/, tokenType: "string" },
        // Numbers
        { pattern: /\b0[xX][0-9a-fA-F]+\b/, tokenType: "number" },
        { pattern: /\b0[bB][01]+\b/, tokenType: "number" },
        { pattern: /\b\d+\.?\d*(?:[eE][+-]?\d+)?\b/, tokenType: "number" },
        // Keywords
        { pattern: /\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|delete|typeof|instanceof|in|of|class|extends|super|import|export|from|default|async|await|yield|try|catch|finally|throw|this|void|null|undefined|true|false)\b/, tokenType: "keyword" },
        // Type keywords (TypeScript)
        { pattern: /\b(?:interface|type|enum|namespace|declare|abstract|implements|readonly|as|is|keyof|infer|never|unknown|any)\b/, tokenType: "type" },
        // Function calls
        { pattern: /\b[a-zA-Z_$]\w*(?=\s*\()/, tokenType: "function" },
        // Operators
        { pattern: /[+\-*/%=!<>&|^~?:]+/, tokenType: "operator" },
        // Punctuation
        { pattern: /[{}()\[\];,.]/, tokenType: "punctuation" },
    ],
    multilineRules: [
        // Block comments
        { open: /\/\*/, close: /\*\//, tokenType: "comment" },
    ],
    templateLiteral: {
        open: "`",
        close: "`",
        interpOpen: "${",
        interpClose: "}",
    },
}
