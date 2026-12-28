# Language Definitions

Regex-based language definitions for the code tokenizer factory.

## Available Languages

| Language | File | Aliases |
|----------|------|---------|
| JavaScript | `javascript.ts` | `js`, `typescript`, `ts`, `jsx`, `tsx` |
| JSON | `json.ts` | - |
| Python | `python.ts` | `py` |
| SL | `sl.ts` (`slLanguage()`, built on first use from `../../sl`) | `hlsl`, `glsl`, `metal` (shader fences in markdown) |

## Adding a New Language

1. Create `<language>.ts` implementing `LanguageDefinition`
2. Add it (and any aliases) to the `languages` record in `index.ts`; `getLanguage()` is case-insensitive
3. Add tests in `js/tests/tokenizer.test.tsx`

```typescript
import type { LanguageDefinition } from "../types"

export const myLang: LanguageDefinition = {
    name: "mylang",
    rules: [
        { pattern: /\/\/.*/, tokenType: "comment" },
        { pattern: /"(?:[^"\\]|\\.)*"/, tokenType: "string" },
        { pattern: /\b(?:if|else|for|while|return)\b/, tokenType: "keyword" },
        // ...
    ],
    multilineRules: [
        { open: /\/\*/, close: /\*\//, tokenType: "comment" },
    ],
}
```

## Token Types

`keyword`, `string`, `number`, `comment`, `operator`, `function`, `type`, `punctuation`, `builtin`, `constant`, `decorator`, `regex`: each maps to a fixed color in `TOKEN_COLORS` (`../createCodeTokenizer.ts`, read via `getTokenColor()`); unknown types fall back to `#abb2bf`.
