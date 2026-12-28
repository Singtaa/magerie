// What the panel's text box holds (docs/design/voice-notes.md section 10.2j):
// a talk's rows, oldest first, each as high as its text wraps, so the box
// knows where every row is and mounts only those in view. Pure but for the
// text measuring, which the caller gives.

import type { VoiceFlowRow, VoiceFlowSpan, VoiceMark, VoicePiece, VoiceState } from "./types"

/** Between two notes, points. */
const ROW_GAP = 6

/** The text with what each "this" pointed at named in it, "this one (Well,
 *  left)", for the "[1]" an agent reads. */
export function flowSpans(text: string, marks: readonly VoiceMark[]): VoiceFlowSpan[] {
    const names = new Map(marks.map((m) => [m.n, m.names?.label ?? ""]))
    const out: VoiceFlowSpan[] = []
    let from = 0
    for (const m of text.matchAll(/\[(\d+)\]/g)) {
        const n = Number(m[1])
        // A "[3]" the engine wrote itself is a word.
        if (!names.has(n)) continue
        const before = text.slice(from, m.index)
        if (before) out.push({ text: before, as: "words" })
        if (names.get(n)) out.push({ text: ` (${names.get(n)})`, as: "name" })
        from = m.index + m[0].length
    }
    if (from < text.length) out.push({ text: text.slice(from), as: "words" })
    return out
}

/** After a note's words: who has it, or whom it waits for. */
function pieceSays(p: VoicePiece): string {
    const to = p.to || "an agent"
    return p.state === "waiting" ? `  waits for ${to}` : p.state === "sent" ? `  sent to ${to}` : `  read by ${to}`
}

/** A note's row, its words dimmer now that they are gone. Its height is that
 *  of the longest line it will say, so it stays when the agent reads it. */
function pieceRow(p: VoicePiece): VoiceFlowRow {
    const said: VoiceFlowSpan[] = p.spans.map((s) => (s.as === "words" ? { ...s, as: "gone" } : s))
    const words = p.spans.map((s) => s.text).join("")
    return { key: `note-${p.n}`, spans: [...said, { text: pieceSays(p), as: "to" }], measure: words + pieceSays({ ...p, state: "waiting" }) }
}

const rowOf = new WeakMap<VoicePiece, VoiceFlowRow>()

/** The rows of what was said: the notes, then the words not gone yet. */
export function flowRows(s: Pick<VoiceState, "pieces" | "text" | "live" | "marks">): VoiceFlowRow[] {
    const rows = s.pieces.map((p) => {
        const row = rowOf.get(p) ?? pieceRow(p)
        rowOf.set(p, row)
        return row
    })
    const now = flowSpans(s.text, s.marks)
    if (s.live) now.push({ text: `${s.text ? " " : ""}${s.live}`, as: "live" })
    if (now.length > 0) rows.push({ key: "now", spans: now, measure: now.map((x) => x.text).join("") })
    return rows
}

/** Where each row starts, and after the last one where they all end. */
export function flowTops(heights: readonly number[]): number[] {
    const tops = [0]
    for (const [i, h] of heights.entries()) tops.push(tops[i] + h + (i < heights.length - 1 ? ROW_GAP : 0))
    return tops
}

/** The rows a view from `y`, `height` high, shows, with as much again above and below. */
export function rowsInView(tops: readonly number[], y: number, height: number): { from: number; to: number } {
    const count = tops.length - 1
    let lo = 0
    let hi = count
    // The last row that starts at or above the view's top.
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (tops[mid + 1] <= y - height) lo = mid + 1
        else hi = mid
    }
    let to = lo
    while (to < count && tops[to] < y + 2 * height) to++
    return { from: lo, to }
}
