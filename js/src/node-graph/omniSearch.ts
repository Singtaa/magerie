// Pure, so the ranking is unit-tested. OmniMenu and OmniAssetsTab both rank
// through `rankOmniEntries`, so each tab can count the other's matches.
//
// Weighted so a real name hit always wins:
//   - displayName: fuzzy, full weight; its indices drive the highlight.
//   - searchAliases and the family name: fuzzy, x ALIAS_SCORE_FACTOR:
//     surface a node the user couldn't name ("flood" lists the Flood Fill
//     family, "body" every body part), never above a name match.
//   - description: WORD-PREFIX only, x DESCRIPTION_SCORE_FACTOR. Fuzzy over
//     a sentence matches almost anything, so a token must start a word
//     ("gaus" -> "Gaussian"); tokens under DESCRIPTION_MIN_TOKEN never match.
//
// Every whitespace token must match the same field, in any order. Use then
// multiplies the score by at most 1 + USE_BOOST_MAX (`usageBoost`): it orders
// near ties, and a clearly better name still wins. The whole name typed out
// leads whatever the use: "image" is Image, not a much-used Image Exporter.

import { fuzzyMatch } from "../utils"
import type { FuzzyMatch } from "../utils"

export const ALIAS_SCORE_FACTOR = 0.5
export const DESCRIPTION_SCORE_FACTOR = 0.3
export const DESCRIPTION_MIN_TOKEN = 3
export const USE_BOOST_MAX = 0.15
/** Adds at which the boost is full. */
const USE_BOOST_SATURATION = 16
// About what a run of consecutive fuzzy matches earns in a name.
const DESCRIPTION_CHAR_SCORE = 11

export interface OmniSearchFields {
    displayName: string
    searchAliases?: readonly string[]
    description?: string
    /** The family's label, matched like an alias. */
    family?: string
}

export interface OmniMatch {
    score: number
    /** Empty when matched only by alias or description. */
    nameIndices: number[]
}

export interface RankedOmniEntry<T> {
    item: T
    match: OmniMatch
}

export function queryTokens(query: string): string[] {
    return query.trim().split(/\s+/).filter(t => t.length > 0)
}

/**
 * Any order; the score sums the tokens'. One token = `fuzzyMatch`.
 */
export function fuzzyMatchWords(tokens: readonly string[], target: string): FuzzyMatch | null {
    if (tokens.length === 0) return null
    if (tokens.length === 1) return fuzzyMatch(tokens[0], target)
    let score = 0
    const indices = new Set<number>()
    for (const token of tokens) {
        const m = fuzzyMatch(token, target)
        if (m === null || m.score <= 0) return null
        score += m.score
        for (const i of m.indices) indices.add(i)
    }
    return { score, indices: [...indices].sort((a, b) => a - b) }
}

/** 0 unless every token starts a word. */
export function descriptionScore(tokens: readonly string[], description: string | undefined): number {
    if (!description || tokens.length === 0) return 0
    const words = description.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 0)
    let score = 0
    for (const token of tokens) {
        const t = token.toLowerCase()
        if (t.length < DESCRIPTION_MIN_TOKEN) return 0
        if (!words.some(w => w.startsWith(t))) return 0
        score += t.length * DESCRIPTION_CHAR_SCORE
    }
    return score
}

/** Null when nothing matches. */
export function scoreOmniEntry(query: string, fields: OmniSearchFields): OmniMatch | null {
    const tokens = queryTokens(query)
    if (tokens.length === 0) return null

    const name = fuzzyMatchWords(tokens, fields.displayName)
    const nameScore = name !== null && name.score > 0 ? name.score : 0
    let score = nameScore
    for (const alias of fields.family ? [...(fields.searchAliases ?? []), fields.family] : fields.searchAliases ?? []) {
        const m = fuzzyMatchWords(tokens, alias)
        if (m !== null && m.score > 0) score = Math.max(score, m.score * ALIAS_SCORE_FACTOR)
    }
    score = Math.max(score, descriptionScore(tokens, fields.description) * DESCRIPTION_SCORE_FACTOR)
    if (score <= 0) return null
    return { score, nameIndices: nameScore > 0 && name ? name.indices : [] }
}

/** Each word of `text` with where it starts: letters and digits. */
function wordsOf(text: string): { word: string; start: number }[] {
    const words: { word: string; start: number }[] = []
    const re = /[a-z0-9]+/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) words.push({ word: m[0].toLowerCase(), start: m.index })
    return words
}

/** Every token starts a word of `text` (any order): the score and the
 *  matched letters, else null. */
function wordPrefixMatch(tokens: readonly string[], text: string): FuzzyMatch | null {
    const words = wordsOf(text)
    let score = 0
    const indices = new Set<number>()
    for (const token of tokens) {
        const t = token.toLowerCase()
        const hit = words.find(w => w.word.startsWith(t))
        if (!hit) return null
        // A whole word, or the text's first word, reads as the better hit.
        score += t.length * DESCRIPTION_CHAR_SCORE + (hit.word === t ? 4 : 0) + (hit.start === 0 ? 2 : 0)
        for (let i = 0; i < t.length; i++) indices.add(hit.start + i)
    }
    return { score, indices: [...indices].sort((a, b) => a - b) }
}

/**
 * The app commands' rule: every token must start a word, of the label (full
 * weight), a keyword or the category (x ALIAS_SCORE_FACTOR); no fuzzy.
 * Labels are short sentences ("Invert Selection"), and fuzzy over them finds
 * "version" in it, so a stray letter run never lists a command. The score is
 * on the scale of a node's name match, so the two lists rank against each
 * other.
 */
export function scoreWordsEntry(query: string, fields: OmniSearchFields): OmniMatch | null {
    const tokens = queryTokens(query)
    if (tokens.length === 0) return null
    const name = wordPrefixMatch(tokens, fields.displayName)
    let score = name?.score ?? 0
    for (const alias of fields.family ? [...(fields.searchAliases ?? []), fields.family] : fields.searchAliases ?? []) {
        const m = wordPrefixMatch(tokens, alias)
        if (m) score = Math.max(score, m.score * ALIAS_SCORE_FACTOR)
    }
    if (score <= 0) return null
    return { score, nameIndices: name?.indices ?? [] }
}

/** Best first by `scoreWordsEntry`; ties keep input order. */
export function rankWordEntries<T>(
    query: string,
    items: readonly T[],
    fieldsOf: (item: T) => OmniSearchFields,
): RankedOmniEntry<T>[] {
    const ranked: RankedOmniEntry<T>[] = []
    for (const item of items) {
        const match = scoreWordsEntry(query, fieldsOf(item))
        if (match) ranked.push({ item, match })
    }
    ranked.sort((a, b) => b.match.score - a.match.score)
    return ranked
}

/** 1 for a node never added, up to 1 + USE_BOOST_MAX, on a log curve. */
export function usageBoost(uses: number): number {
    if (!(uses > 0)) return 1
    return 1 + USE_BOOST_MAX * Math.min(1, Math.log2(1 + uses) / Math.log2(1 + USE_BOOST_SATURATION))
}

/** Best first, a name typed out in full before the rest; ties keep input
 *  order. `usesOf` (how often each was added) scales each score by `usageBoost`. */
export function rankOmniEntries<T>(
    query: string,
    items: readonly T[],
    fieldsOf: (item: T) => OmniSearchFields,
    usesOf?: (item: T) => number,
): RankedOmniEntry<T>[] {
    const ranked: RankedOmniEntry<T>[] = []
    const named: RankedOmniEntry<T>[] = []
    const whole = queryTokens(query).join(" ").toLowerCase()
    for (const item of items) {
        const fields = fieldsOf(item)
        const match = scoreOmniEntry(query, fields)
        if (!match) continue
        if (usesOf) match.score *= usageBoost(usesOf(item))
        const list = fields.displayName.toLowerCase() === whole ? named : ranked
        list.push({ item, match })
    }
    // Stable sort: ties keep input order.
    ranked.sort((a, b) => b.match.score - a.match.score)
    return [...named, ...ranked]
}

/** Consecutive matched characters form one `matched` run. */
export interface HighlightRun {
    text: string
    matched: boolean
}

export function highlightRuns(label: string, indices: readonly number[]): HighlightRun[] {
    if (indices.length === 0) return [{ text: label, matched: false }]
    const hit = new Set(indices)
    const runs: HighlightRun[] = []
    for (let i = 0; i < label.length; i++) {
        const matched = hit.has(i)
        const last = runs[runs.length - 1]
        if (last && last.matched === matched) last.text += label[i]
        else runs.push({ text: label[i], matched })
    }
    return runs
}
