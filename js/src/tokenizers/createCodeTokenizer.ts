/** createCodeTokenizer — generic regex-based tokenizer factory.
 *  Takes a LanguageDefinition and produces a Tokenizer with multi-line support. */

import type { Tokenizer, TokenizerState, TokenizedLine, StyledToken, LanguageDefinition } from "./types"

/** Theme-aware token type → color mapping */
const TOKEN_COLORS: Record<string, string> = {
    keyword: "#c678dd",
    string: "#98c379",
    number: "#d19a66",
    comment: "#6a9955",
    operator: "#56b6c2",
    function: "#61afef",
    type: "#e5c07b",
    punctuation: "#abb2bf",
    builtin: "#e06c75",
    constant: "#d19a66",
    decorator: "#c678dd",
    regex: "#98c379",
}

interface CodeTokenizerState {
    /** Active multi-line rule index, or -1 if none */
    multilineRule: number
}

/** Tokenize a snippet with the language's single-line rules only (no multiline
 *  or template handling). Used for the expression inside a template-literal
 *  interpolation, so `${ i * 60 }` highlights numbers / operators / identifiers
 *  instead of rendering as one flat string. */
function tokenizeSnippet(text: string, lang: LanguageDefinition): StyledToken[] {
    const out: StyledToken[] = []
    let pos = 0
    while (pos < text.length) {
        const remaining = text.slice(pos)
        let best: { length: number; tokenType: string } | null = null
        for (const rule of lang.rules) {
            const match = remaining.match(rule.pattern)
            if (match && match.index === 0 && match[0].length > 0) {
                if (!best || match[0].length > best.length) {
                    best = { length: match[0].length, tokenType: rule.tokenType }
                }
            }
        }
        if (best) {
            out.push({ text: remaining.slice(0, best.length), color: TOKEN_COLORS[best.tokenType] ?? "#abb2bf" })
            pos += best.length
        } else {
            const wordMatch = remaining.match(/^\w+/)
            if (wordMatch) {
                out.push({ text: wordMatch[0] })
                pos += wordMatch[0].length
            } else {
                out.push({ text: text[pos] })
                pos++
            }
        }
    }
    return out
}

export function createCodeTokenizer(lang: LanguageDefinition): Tokenizer {
    return {
        name: `code-${lang.name}`,

        initialState(): TokenizerState {
            return { multilineRule: -1 } as CodeTokenizerState
        },

        statesEqual(a: TokenizerState, b: TokenizerState): boolean {
            return (a as CodeTokenizerState).multilineRule === (b as CodeTokenizerState).multilineRule
        },

        tokenizeLine(line: string, state: TokenizerState | null, _lineIndex: number) {
            const s = (state as CodeTokenizerState | null) ?? { multilineRule: -1 }
            const tokens: StyledToken[] = []
            let pos = 0
            let currentMultiline = s.multilineRule

            // If inside a multi-line block, scan for close
            if (currentMultiline >= 0 && lang.multilineRules) {
                const rule = lang.multilineRules[currentMultiline]
                const closeMatch = line.match(rule.close)
                if (closeMatch) {
                    const closeEnd = closeMatch.index! + closeMatch[0].length
                    tokens.push({
                        text: line.slice(0, closeEnd),
                        color: TOKEN_COLORS[rule.tokenType] ?? TOKEN_COLORS.comment,
                    })
                    pos = closeEnd
                    currentMultiline = -1
                } else {
                    // Entire line is inside multi-line block
                    tokens.push({
                        text: line,
                        color: TOKEN_COLORS[rule.tokenType] ?? TOKEN_COLORS.comment,
                    })
                    return {
                        result: { tokens },
                        state: { multilineRule: currentMultiline } as CodeTokenizerState,
                    }
                }
            }

            // Tokenize remaining line
            while (pos < line.length) {
                // Try multi-line rule opens
                let matched = false
                if (lang.multilineRules) {
                    for (let ri = 0; ri < lang.multilineRules.length; ri++) {
                        const rule = lang.multilineRules[ri]
                        const remaining = line.slice(pos)
                        const openMatch = remaining.match(rule.open)
                        if (openMatch && openMatch.index === 0) {
                            // Check if close is on same line
                            const afterOpen = line.slice(pos + openMatch[0].length)
                            const closeMatch = afterOpen.match(rule.close)
                            if (closeMatch) {
                                const fullEnd = pos + openMatch[0].length + closeMatch.index! + closeMatch[0].length
                                tokens.push({
                                    text: line.slice(pos, fullEnd),
                                    color: TOKEN_COLORS[rule.tokenType] ?? TOKEN_COLORS.comment,
                                })
                                pos = fullEnd
                            } else {
                                // Multi-line block starts
                                tokens.push({
                                    text: line.slice(pos),
                                    color: TOKEN_COLORS[rule.tokenType] ?? TOKEN_COLORS.comment,
                                })
                                return {
                                    result: { tokens },
                                    state: { multilineRule: ri } as CodeTokenizerState,
                                }
                            }
                            matched = true
                            break
                        }
                    }
                }
                if (matched) continue

                // Template literals: emit the literal text as a string but
                // re-tokenize each ${...} interpolation as code. Single-line;
                // an unterminated literal colors to end of line.
                const tl = lang.templateLiteral
                if (tl && line.startsWith(tl.open, pos)) {
                    const stringColor = TOKEN_COLORS.string
                    let i = pos + tl.open.length
                    let litStart = pos
                    const flushLiteral = (end: number) => {
                        if (end > litStart) tokens.push({ text: line.slice(litStart, end), color: stringColor })
                    }
                    let closed = false
                    while (i < line.length) {
                        if (line[i] === "\\") { i += 2; continue }
                        if (line.startsWith(tl.close, i)) {
                            i += tl.close.length
                            flushLiteral(i)
                            closed = true
                            break
                        }
                        if (line.startsWith(tl.interpOpen, i)) {
                            flushLiteral(i)
                            tokens.push({ text: tl.interpOpen, color: TOKEN_COLORS.punctuation })
                            const exprStart = i + tl.interpOpen.length
                            // Find the matching interpClose by brace depth.
                            let depth = 1
                            let j = exprStart
                            while (j < line.length) {
                                const ch = line[j]
                                if (ch === "{") depth++
                                else if (ch === "}") { depth--; if (depth === 0) break }
                                j++
                            }
                            for (const t of tokenizeSnippet(line.slice(exprStart, j), lang)) tokens.push(t)
                            if (j < line.length) {
                                tokens.push({ text: tl.interpClose, color: TOKEN_COLORS.punctuation })
                                j += tl.interpClose.length
                            }
                            i = j
                            litStart = i
                            continue
                        }
                        i++
                    }
                    if (!closed) {
                        flushLiteral(line.length)
                        i = line.length
                    }
                    pos = i
                    continue
                }

                // Try single-line rules
                let bestMatch: { index: number; length: number; tokenType: string } | null = null
                const remaining = line.slice(pos)

                for (const rule of lang.rules) {
                    const match = remaining.match(rule.pattern)
                    if (match && match.index === 0 && match[0].length > 0) {
                        if (!bestMatch || match[0].length > bestMatch.length) {
                            bestMatch = { index: 0, length: match[0].length, tokenType: rule.tokenType }
                        }
                    }
                }

                if (bestMatch) {
                    tokens.push({
                        text: remaining.slice(0, bestMatch.length),
                        color: TOKEN_COLORS[bestMatch.tokenType] ?? "#abb2bf",
                    })
                    pos += bestMatch.length
                } else {
                    // No rule matched — consume a full word (or single non-word char)
                    // to prevent partial keyword matches within identifiers
                    // (e.g., "main" being split into "ma" + "in" keyword)
                    const wordMatch = remaining.match(/^\w+/)
                    if (wordMatch) {
                        tokens.push({ text: wordMatch[0] })
                        pos += wordMatch[0].length
                    } else {
                        tokens.push({ text: line[pos] })
                        pos++
                    }
                }
            }

            // Empty line — push empty token to avoid zero-length array
            if (tokens.length === 0) {
                tokens.push({ text: "" })
            }

            return {
                result: { tokens },
                state: { multilineRule: currentMultiline } as CodeTokenizerState,
            }
        },
    }
}

/** Get the color for a token type */
export function getTokenColor(tokenType: string): string {
    return TOKEN_COLORS[tokenType] ?? "#abb2bf"
}
