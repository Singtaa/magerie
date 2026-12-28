# Tokenizers

Pluggable text tokenization for syntax highlighting and styled text rendering.

## Usage

```typescript
import { createCodeTokenizer, createMarkdownTokenizer, getLanguage } from "../tokenizers"

// Code highlighting
const jsDef = getLanguage("javascript")!
const tokenizer = createCodeTokenizer(jsDef)

// Markdown WYSIWYG
const mdTokenizer = createMarkdownTokenizer()

// Tokenize a line
let state = tokenizer.initialState()
const { result, state: nextState } = tokenizer.tokenizeLine("const x = 5", state, 0)
// result.tokens = [{ text: "const", color: "#c678dd" }, ...]
```

## Tokenizer Interface

```typescript
interface Tokenizer {
    name: string
    tokenizeLine(line: string, state: TokenizerState | null, lineIndex: number): {
        result: TokenizedLine
        state: TokenizerState
    }
    initialState(): TokenizerState
    statesEqual?(a: TokenizerState, b: TokenizerState): boolean
}
```

State carries multi-line context (e.g., inside a block comment or fenced code block). `statesEqual` enables incremental re-tokenization: only re-tokenize lines whose input state changed.

## Available Languages

JavaScript/TypeScript, JSON, Python, and SL (the Shader node's language: `languages/sl.ts` builds its word lists from `../sl`'s `slVocabulary`, which reads the onejs-sl package's tables, so it is built lazily on first `getLanguage("sl")`; markdown's `hlsl`, `glsl` and `metal` fences read with it too). Add new languages in `languages/` and register them in `languages/index.ts` (`getLanguage(id)`). A `LanguageDefinition` is `rules` (regex + tokenType), optional `multilineRules` (open/close), and optional template-literal handling so `${ ... }` interpolations are re-tokenized as code. `getTokenColor(tokenType)` maps token types to the shared palette.

## Markdown Tokenizer

Semi-WYSIWYG: markers (`**`, `*`, `` ` ``) are dimmed (opacity 0.3), content is styled. Fenced code blocks delegate to code tokenizers. Headers get a larger token `fontSize` plus a taller `LineDecoration.lineHeight`; fenced code blocks and blockquotes get a `LineDecoration.backgroundColor`.

## Architecture

- `types.ts`: Tokenizer interface (shape file)
- `createCodeTokenizer.ts`: Regex-based tokenizer factory
- `createMarkdownTokenizer.ts`: Markdown with inline formatting + fenced code blocks
- `languages/`: Language definitions (regex rules)

## Dependencies

`sl` (SL's vocabulary, for `languages/sl.ts` only).
