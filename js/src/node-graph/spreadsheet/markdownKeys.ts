// Cmd+B / I / U in the cell editor: the editor shows a cell's
// rich text as markdown, so these wrap the selection in the mark, or take
// it off when the selection already has it. U writes <u>...</u> (markdown
// has no underline; GitHub, Obsidian and Typora read the tag).

export type MarkKey = "b" | "i" | "u"

export interface MarkEdit {
    text: string
    start: number
    end: number
}

/** The run of `ch` ending at `at` (before) or starting at `at` (after). */
function runOf(text: string, at: number, ch: string, before: boolean): number {
    let n = 0
    if (before) while (at - n - 1 >= 0 && text[at - n - 1] === ch) n++
    else while (at + n < text.length && text[at + n] === ch) n++
    return n
}

/** The text and selection after the key, the selection on the same words.
 *  The selection's edge spaces stay outside a new mark ("**bold **" is no
 *  mark); with nothing selected the pair goes in with the cursor between. */
export function toggleMark(text: string, selStart: number, selEnd: number, key: MarkKey): MarkEdit {
    let start = Math.min(selStart, selEnd)
    let end = Math.max(selStart, selEnd)
    while (start < end && /\s/.test(text[start])) start++
    while (end > start && /\s/.test(text[end - 1])) end--
    const splice = (from: number, to: number, put: string, s: number, e: number): MarkEdit =>
        ({ text: text.slice(0, from) + put + text.slice(to), start: s, end: e })

    if (key === "u") {
        const open = "<u>", close = "</u>"
        // Already inside the tags, or the tags selected with it.
        if (text.slice(start - open.length, start).toLowerCase() === open && text.slice(end, end + close.length).toLowerCase() === close) {
            return splice(start - open.length, end + close.length, text.slice(start, end), start - open.length, end - open.length)
        }
        const sel = text.slice(start, end)
        if (sel.length >= open.length + close.length && sel.toLowerCase().startsWith(open) && sel.toLowerCase().endsWith(close)) {
            const inner = sel.slice(open.length, sel.length - close.length)
            return splice(start, end, inner, start, start + inner.length)
        }
        return splice(start, end, open + sel + close, start + open.length, end + open.length)
    }

    // Bold is "**", italic "*": the stars around the selection say which it
    // has (1 italic, 2 bold, 3 both).
    const want = key === "b" ? 2 : 1
    const before = runOf(text, start, "*", true)
    const after = runOf(text, end, "*", false)
    const has = (n: number) => key === "b" ? n >= 2 : n % 2 === 1
    if (start < end && has(before) && has(after)) {
        const inner = text.slice(start, end)
        return splice(start - want, end + want, inner, start - want, end - want)
    }
    // The stars selected with the words.
    const sel = text.slice(start, end)
    const lead = runOf(sel, 0, "*", false)
    const trail = runOf(sel, sel.length, "*", true)
    if (lead < sel.length && has(lead) && has(trail)) {
        const inner = sel.slice(want, sel.length - want)
        return splice(start, end, inner, start, start + inner.length)
    }
    const stars = "*".repeat(want)
    return splice(start, end, stars + sel + stars, start + want, end + want)
}
