/** createMarkdownTokenizer — semi-WYSIWYG markdown tokenizer.
 *  Renders markers dimmed, content styled (bold, italic, code, headers).
 *  Composes with code tokenizers for fenced code blocks. */

import type { Tokenizer, TokenizerState, TokenizedLine, StyledToken, LineDecoration } from "./types"
import { createCodeTokenizer } from "./createCodeTokenizer"
import { getLanguage } from "./languages"

const MARKER_OPACITY = 0.3
const CODE_COLOR = "#e06c75"
const HEADING_SIZES: Record<number, number> = { 1: 24, 2: 20, 3: 17 }
const HEADING_LINE_HEIGHTS: Record<number, number> = { 1: 36, 2: 30, 3: 26 }
const CODE_BLOCK_BG = "rgba(40, 44, 52, 0.6)"

interface MarkdownState {
    /** Language of current fenced code block, or null if not in one */
    codeBlockLanguage: string | null
    /** The code tokenizer state for the current block */
    codeTokenizerState: TokenizerState | null
}

export function createMarkdownTokenizer(): Tokenizer {
    // Cache code tokenizers by language
    const codeTokenizerCache: Record<string, Tokenizer> = {}

    function getCodeTokenizer(lang: string): Tokenizer | null {
        if (codeTokenizerCache[lang]) return codeTokenizerCache[lang]
        const def = getLanguage(lang)
        if (!def) return null
        const tok = createCodeTokenizer(def)
        codeTokenizerCache[lang] = tok
        return tok
    }

    return {
        name: "markdown",

        initialState(): TokenizerState {
            return { codeBlockLanguage: null, codeTokenizerState: null } as MarkdownState
        },

        statesEqual(a: TokenizerState, b: TokenizerState): boolean {
            const sa = a as MarkdownState
            const sb = b as MarkdownState
            if (sa.codeBlockLanguage !== sb.codeBlockLanguage) return false
            // Inside a code block, delegate state comparison to the code tokenizer
            if (sa.codeBlockLanguage && sa.codeTokenizerState !== null && sb.codeTokenizerState !== null) {
                const codeTok = getCodeTokenizer(sa.codeBlockLanguage)
                if (codeTok?.statesEqual) {
                    return codeTok.statesEqual(sa.codeTokenizerState, sb.codeTokenizerState)
                }
            }
            return sa.codeTokenizerState === sb.codeTokenizerState
        },

        tokenizeLine(line: string, state: TokenizerState | null, lineIndex: number) {
            const s = (state as MarkdownState | null) ?? { codeBlockLanguage: null, codeTokenizerState: null }
            const tokens: StyledToken[] = []

            // Inside a fenced code block
            if (s.codeBlockLanguage !== null) {
                // Check for closing fence
                if (/^```\s*$/.test(line)) {
                    tokens.push({ text: line, opacity: MARKER_OPACITY })
                    return {
                        result: {
                            tokens,
                            decoration: { backgroundColor: CODE_BLOCK_BG },
                        },
                        state: { codeBlockLanguage: null, codeTokenizerState: null } as MarkdownState,
                    }
                }

                // Delegate to code tokenizer
                const codeTok = getCodeTokenizer(s.codeBlockLanguage)
                if (codeTok) {
                    const { result, state: nextCodeState } = codeTok.tokenizeLine(line, s.codeTokenizerState, lineIndex)
                    return {
                        result: {
                            tokens: result.tokens,
                            decoration: { backgroundColor: CODE_BLOCK_BG },
                        },
                        state: { codeBlockLanguage: s.codeBlockLanguage, codeTokenizerState: nextCodeState } as MarkdownState,
                    }
                }

                // Unknown language — plain text in code block
                tokens.push({ text: line, color: CODE_COLOR })
                return {
                    result: {
                        tokens,
                        decoration: { backgroundColor: CODE_BLOCK_BG },
                    },
                    state: { codeBlockLanguage: s.codeBlockLanguage, codeTokenizerState: null } as MarkdownState,
                }
            }

            // Check for fenced code block start
            const fenceMatch = line.match(/^```(\w*)\s*$/)
            if (fenceMatch) {
                const lang = fenceMatch[1] || ""
                tokens.push({ text: line, opacity: MARKER_OPACITY })
                const codeTok = lang ? getCodeTokenizer(lang) : null
                return {
                    result: {
                        tokens,
                        decoration: { backgroundColor: CODE_BLOCK_BG },
                    },
                    state: {
                        codeBlockLanguage: lang || "plain",
                        codeTokenizerState: codeTok ? codeTok.initialState() : null,
                    } as MarkdownState,
                }
            }

            // Heading
            const headingMatch = line.match(/^(#{1,3})\s+(.*)$/)
            if (headingMatch) {
                const level = headingMatch[1].length as 1 | 2 | 3
                const marker = headingMatch[1] + " "
                const content = headingMatch[2]
                tokens.push({ text: marker, opacity: MARKER_OPACITY })
                tokens.push({
                    text: content,
                    fontWeight: "bold",
                    fontSize: HEADING_SIZES[level],
                })
                const decoration: LineDecoration = {
                    lineHeight: HEADING_LINE_HEIGHTS[level],
                }
                return {
                    result: { tokens, decoration },
                    state: { codeBlockLanguage: null, codeTokenizerState: null } as MarkdownState,
                }
            }

            // Blockquote
            const quoteMatch = line.match(/^(>\s?)(.*)$/)
            if (quoteMatch) {
                tokens.push({ text: quoteMatch[1], opacity: MARKER_OPACITY })
                // Tokenize inline content of blockquote
                const inlineTokens = tokenizeInline(quoteMatch[2])
                for (const t of inlineTokens) {
                    tokens.push({ ...t, fontStyle: t.fontStyle ?? "italic" })
                }
                return {
                    result: {
                        tokens,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- blockquote tint baked into token decoration data (pure tokenizer, no theme-hook context)
                        decoration: { backgroundColor: "rgba(100, 100, 120, 0.15)" },
                    },
                    state: { codeBlockLanguage: null, codeTokenizerState: null } as MarkdownState,
                }
            }

            // Regular line — tokenize inline formatting
            const inlineTokens = tokenizeInline(line)
            if (inlineTokens.length === 0) {
                tokens.push({ text: "" })
            } else {
                tokens.push(...inlineTokens)
            }

            return {
                result: { tokens },
                state: { codeBlockLanguage: null, codeTokenizerState: null } as MarkdownState,
            }
        },
    }
}

/** Tokenize inline markdown: **bold**, *italic*, `code`, ~~strikethrough~~ */
function tokenizeInline(text: string): StyledToken[] {
    const tokens: StyledToken[] = []
    let pos = 0

    while (pos < text.length) {
        // Bold: **text**
        if (text[pos] === "*" && text[pos + 1] === "*") {
            const end = text.indexOf("**", pos + 2)
            if (end !== -1) {
                tokens.push({ text: "**", opacity: MARKER_OPACITY })
                tokens.push({ text: text.slice(pos + 2, end), fontWeight: "bold" })
                tokens.push({ text: "**", opacity: MARKER_OPACITY })
                pos = end + 2
                continue
            }
        }

        // Italic: *text*
        if (text[pos] === "*" && text[pos + 1] !== "*") {
            const end = text.indexOf("*", pos + 1)
            if (end !== -1 && end > pos + 1) {
                tokens.push({ text: "*", opacity: MARKER_OPACITY })
                tokens.push({ text: text.slice(pos + 1, end), fontStyle: "italic" })
                tokens.push({ text: "*", opacity: MARKER_OPACITY })
                pos = end + 1
                continue
            }
        }

        // Inline code: `text`
        if (text[pos] === "`") {
            const end = text.indexOf("`", pos + 1)
            if (end !== -1) {
                tokens.push({ text: "`", opacity: MARKER_OPACITY })
                tokens.push({ text: text.slice(pos + 1, end), color: CODE_COLOR })
                tokens.push({ text: "`", opacity: MARKER_OPACITY })
                pos = end + 1
                continue
            }
        }

        // Strikethrough: ~~text~~
        if (text[pos] === "~" && text[pos + 1] === "~") {
            const end = text.indexOf("~~", pos + 2)
            if (end !== -1) {
                tokens.push({ text: "~~", opacity: MARKER_OPACITY })
                tokens.push({ text: text.slice(pos + 2, end), strikethrough: true })
                tokens.push({ text: "~~", opacity: MARKER_OPACITY })
                pos = end + 2
                continue
            }
        }

        // Plain character — accumulate into a run
        const start = pos
        while (pos < text.length && text[pos] !== "*" && text[pos] !== "`" && text[pos] !== "~") {
            pos++
        }
        if (pos > start) {
            tokens.push({ text: text.slice(start, pos) })
        }

        // If we're stuck on a marker that didn't match, consume it
        if (pos < text.length && pos === start) {
            tokens.push({ text: text[pos] })
            pos++
        }
    }

    return tokens
}
