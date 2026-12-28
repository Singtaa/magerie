/** Synchronous, during render. Re-tokenizes from the first changed line and
 *  stops once the line state matches the cache. */

import { useRef } from "react"
import type { Tokenizer, TokenizedLine, TokenizerState } from "./types"

export interface TokenCache {
    tokenizedLines: TokenizedLine[]
}

interface CacheData {
    results: TokenizedLine[]
    states: (TokenizerState | null)[]
    inputLines: string[]
    /** By reference: an object literal tokenizer has no name. */
    tokenizerRef: Tokenizer | null
}

const EMPTY_CACHE: CacheData = { results: [], states: [], inputLines: [], tokenizerRef: null }

export function useTokenCache(
    lines: string[],
    tokenizer: Tokenizer | null | undefined,
): TokenCache {
    const cacheRef = useRef<CacheData>(EMPTY_CACHE)
    const cache = cacheRef.current

    if (!tokenizer) {
        if (cache.tokenizerRef === null && cache.inputLines.length === lines.length) {
            let same = true
            for (let i = 0; i < lines.length; i++) {
                if (lines[i] !== cache.inputLines[i]) { same = false; break }
            }
            if (same) return { tokenizedLines: cache.results }
        }
        const plain: TokenizedLine[] = lines.map(line => ({
            tokens: [{ text: line }],
        }))
        cacheRef.current = { results: plain, states: [], inputLines: [...lines], tokenizerRef: null }
        return { tokenizedLines: plain }
    }

    const statesEqual = tokenizer.statesEqual ?? ((a: TokenizerState, b: TokenizerState) => a === b)

    const fullRetokenize = cache.tokenizerRef !== tokenizer

    let firstChanged = 0
    if (!fullRetokenize) {
        while (firstChanged < lines.length && firstChanged < cache.inputLines.length) {
            if (lines[firstChanged] !== cache.inputLines[firstChanged]) break
            firstChanged++
        }
        if (firstChanged === lines.length && firstChanged === cache.inputLines.length) {
            return { tokenizedLines: cache.results }
        }
    }

    const newResults: TokenizedLine[] = fullRetokenize ? [] : cache.results.slice(0, firstChanged)
    const newStates: (TokenizerState | null)[] = fullRetokenize ? [] : cache.states.slice(0, firstChanged)

    let state: TokenizerState | null = firstChanged > 0 && newStates.length > 0
        ? newStates[firstChanged - 1]
        : tokenizer.initialState()

    const startLine = fullRetokenize ? 0 : firstChanged

    for (let i = startLine; i < lines.length; i++) {
        const { result, state: nextState } = tokenizer.tokenizeLine(lines[i], state, i)
        newResults[i] = result
        newStates[i] = nextState

        // Same state and text as cached: the rest is unchanged.
        if (!fullRetokenize && i >= firstChanged && i < cache.states.length && i < cache.inputLines.length) {
            if (lines[i] === cache.inputLines[i] && statesEqual(nextState, cache.states[i])) {
                for (let j = i + 1; j < lines.length && j < cache.results.length; j++) {
                    newResults[j] = cache.results[j]
                    newStates[j] = cache.states[j]
                }
                const lastCopied = Math.min(lines.length, cache.results.length)
                if (lastCopied < lines.length) {
                    let trailState: TokenizerState | null = newStates[lastCopied - 1] ?? tokenizer.initialState()
                    for (let j = lastCopied; j < lines.length; j++) {
                        const r = tokenizer.tokenizeLine(lines[j], trailState, j)
                        newResults[j] = r.result
                        newStates[j] = r.state
                        trailState = r.state
                    }
                }
                break
            }
        }

        state = nextState
    }

    newResults.length = lines.length
    newStates.length = lines.length

    cacheRef.current = { results: newResults, states: newStates, inputLines: [...lines], tokenizerRef: tokenizer }
    return { tokenizedLines: newResults }
}
