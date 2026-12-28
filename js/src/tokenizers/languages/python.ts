/** Python language definition */

import type { LanguageDefinition } from "../types"

export const python: LanguageDefinition = {
    name: "python",
    rules: [
        // Single-line comments
        { pattern: /#.*/, tokenType: "comment" },
        // Decorators
        { pattern: /@\w+/, tokenType: "decorator" },
        // Triple-quoted strings (single line only — multi-line handled by multilineRules)
        { pattern: /"""(?:[^"\\]|\\.)*"""/, tokenType: "string" },
        { pattern: /'''(?:[^'\\]|\\.)*'''/, tokenType: "string" },
        // Strings
        { pattern: /f"(?:[^"\\]|\\.)*"/, tokenType: "string" },
        { pattern: /f'(?:[^'\\]|\\.)*'/, tokenType: "string" },
        { pattern: /"(?:[^"\\]|\\.)*"/, tokenType: "string" },
        { pattern: /'(?:[^'\\]|\\.)*'/, tokenType: "string" },
        // Numbers
        { pattern: /\b0[xX][0-9a-fA-F]+\b/, tokenType: "number" },
        { pattern: /\b0[bB][01]+\b/, tokenType: "number" },
        { pattern: /\b0[oO][0-7]+\b/, tokenType: "number" },
        { pattern: /\b\d+\.?\d*(?:[eE][+-]?\d+)?j?\b/, tokenType: "number" },
        // Keywords
        { pattern: /\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b/, tokenType: "keyword" },
        // Built-in constants
        { pattern: /\b(?:True|False|None)\b/, tokenType: "constant" },
        // Built-in functions
        { pattern: /\b(?:print|len|range|type|int|float|str|list|dict|set|tuple|bool|input|open|map|filter|zip|enumerate|sorted|reversed|sum|min|max|abs|round|isinstance|issubclass|hasattr|getattr|setattr|super|property|classmethod|staticmethod)\b/, tokenType: "builtin" },
        // Function definitions
        { pattern: /\b[a-zA-Z_]\w*(?=\s*\()/, tokenType: "function" },
        // Operators
        { pattern: /[+\-*/%=!<>&|^~@:]+/, tokenType: "operator" },
        // Punctuation
        { pattern: /[{}()\[\];,.]/, tokenType: "punctuation" },
    ],
    multilineRules: [
        // Triple-quoted strings
        { open: /"""/, close: /"""/, tokenType: "string" },
        { open: /'''/, close: /'''/, tokenType: "string" },
    ],
}
