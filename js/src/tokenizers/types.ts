/** Tokenizer interface for line-by-line text tokenization with carried state */

/** A styled text segment produced by tokenization */
export interface StyledToken {
    text: string
    color?: string
    opacity?: number           // 0-1, for dimming syntax markers
    fontWeight?: "normal" | "bold" | "semibold"
    fontSize?: number
    fontStyle?: "normal" | "italic"
    // Future (not rendered yet, but stable API):
    backgroundColor?: string
    underline?: boolean
    strikethrough?: boolean
}

/** Per-line decoration applied by tokenizers (e.g. code block backgrounds, header heights) */
export interface LineDecoration {
    backgroundColor?: string   // code block backgrounds, blockquote backgrounds
    lineHeight?: number        // header lines get taller
    paddingTop?: number
    paddingBottom?: number
}

/** Result of tokenizing a single line */
export interface TokenizedLine {
    tokens: StyledToken[]
    decoration?: LineDecoration
}

/** Opaque state carried between lines for multi-line constructs */
export type TokenizerState = unknown

/** Line-by-line tokenizer with state propagation */
export interface Tokenizer {
    name: string
    tokenizeLine(line: string, state: TokenizerState | null, lineIndex: number): {
        result: TokenizedLine
        state: TokenizerState
    }
    initialState(): TokenizerState
    statesEqual?(a: TokenizerState, b: TokenizerState): boolean
}

/** Language definition for the regex-based code tokenizer factory */
export interface LanguageDefinition {
    name: string
    rules: Array<{ pattern: RegExp; tokenType: string }>
    multilineRules?: Array<{
        open: RegExp
        close: RegExp
        tokenType: string
    }>
    /**
     * Template-literal handling (e.g. JS backtick strings). When set, the
     * tokenizer renders the literal text as a string but re-tokenizes the
     * expression inside each interpolation (`interpOpen … interpClose`) as
     * code, so `${ ... }` is highlighted rather than swallowed into the string.
     * Single-line only; an unterminated literal colors to end of line.
     */
    templateLiteral?: {
        open: string
        close: string
        interpOpen: string
        interpClose: string
    }
}
