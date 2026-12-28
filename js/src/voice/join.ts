// The join (docs/design/voice-notes.md section 5): pointing words to the board
// acts near them, and the note's text and Markdown. Pure: the session feeds it
// the finals' words and the acts, both on the session's clock.

import type { VoiceAct, VoiceFinal, VoiceJoinOptions, VoiceMark, VoiceNodeRef, VoiceSpot, VoiceWord } from "./types"

const POINTING = /^(this|here|these|those|that|there)$/
const FOLLOWS = /^(one|here)$/
const TOKEN = /\[(\d+)\]/g

/** A word as the join reads it: lower case, no punctuation. */
function bare(w: string): string {
    return w.toLowerCase().replace(/[^a-z']/g, "")
}

/** `m` is on `word`. Not by its time alone: the engine gives a word no length
 *  now and then, and the one after it starts at the same ms. */
function isMarked(m: VoiceMark, word: VoiceWord): boolean {
    return m.t === word.t0 && m.word === bare(word.w)
}

function distance(act: VoiceAct, t: number): number {
    if (t < act.t) return act.t - t
    if (t > act.tEnd) return t - act.tEnd
    return 0
}

function namedBy(act: VoiceAct, word: string): VoiceNodeRef | null {
    if (act.from || act.to) return (word === "here" || word === "there" ? act.to : act.from) ?? null
    return act.node ?? null
}

/** Every pointing word in `words` and the act it names. `now` is the
 *  session's clock: a mark whose window has not passed is provisional, since
 *  an act may still come (the transcriber's finals arrive about a second after
 *  the words). `firstNumber` is the first mark's number in the note. */
export function findMarks(words: readonly VoiceWord[], acts: readonly VoiceAct[], now: number, firstNumber = 1, options: VoiceJoinOptions = {}): VoiceMark[] {
    const before = options.beforeMs ?? 1500
    const after = options.afterMs ?? 3000
    const marks: VoiceMark[] = []
    for (let i = 0; i < words.length; i++) {
        const word = bare(words[i].w)
        if (!POINTING.test(word)) continue
        // "this here" is one mark, on "this".
        if (word === "here" && i > 0 && bare(words[i - 1].w) === "this") continue
        const next = i + 1 < words.length ? bare(words[i + 1].w) : ""
        const phrase = (word === "this" && FOLLOWS.test(next)) || (word === "that" && next === "one") ? `${word} ${next}` : word
        const t = words[i].t0
        let best: VoiceAct | null = null
        // A press, a laser or an edit first; a cursor only resting there
        // when nothing else came near the word.
        for (const hover of [false, true]) {
            let bestDistance = Infinity
            for (const act of acts) {
                if ((act.kind === "hover") !== hover || act.kind === "open") continue
                if (act.t > t + after || act.tEnd < t - before) continue
                const d = distance(act, t)
                // Ties go to the act after the word.
                if (d < bestDistance || (d === bestDistance && best && act.t > best.t)) {
                    best = act
                    bestDistance = d
                }
            }
            if (best) break
        }
        const dt = best ? (best.t <= t && best.tEnd >= t ? 0 : best.t > t ? best.t - t : best.tEnd - t) : null
        marks.push({
            t, n: firstNumber + marks.length, word, phrase, act: best, dt,
            names: best ? namedBy(best, word) : null,
            provisional: now < t + after,
        })
    }
    return marks
}

/** The finals' text with each mark's token after its phrase: "this one[1]". */
export function markedText(finals: readonly VoiceFinal[], marks: readonly VoiceMark[]): string {
    const left = [...marks]
    let out = ""
    for (const final of finals) {
        let text = final.text
        let cursor = 0
        const inserts: { at: number; token: string }[] = []
        final.words.forEach((word, i) => {
            const at = text.toLowerCase().indexOf(word.w.toLowerCase(), cursor)
            if (at < 0) return
            cursor = at + word.w.length
            const which = left.findIndex((m) => isMarked(m, word))
            if (which < 0) return
            const [mark] = left.splice(which, 1)
            // The token goes after the phrase's last word, or after "this" when
            // the sentence ended there and "one" began the next.
            const last = (mark.phrase.includes(" ") ? final.words[i + 1] : undefined) ?? word
            const lastAt = last === word ? at : text.toLowerCase().indexOf(last.w.toLowerCase(), cursor)
            // Before the word's trailing punctuation: "this one[1],".
            const end = (lastAt < 0 ? at : lastAt) + last.w.replace(/[^\p{L}\p{N}']+$/u, "").length
            inserts.push({ at: end, token: `[${mark.n}]` })
        })
        for (const ins of inserts.reverse()) text = text.slice(0, ins.at) + ins.token + text.slice(ins.at)
        out += (out && !/^\s/.test(text) ? " " : "") + text
    }
    return out.trim()
}

/** The mark numbers whose tokens are in `text`, in order. */
export function tokensIn(text: string): number[] {
    return [...text.matchAll(TOKEN)].map((m) => Number(m[1]))
}

export function clock(ms: number): string {
    const s = Math.max(0, ms) / 1000
    return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`
}

const share = (v: number) => v.toFixed(2)

/** A part of a picture in words: "bottom centre", "top left", "centre". */
function region(b: VoiceSpot["box"]): string {
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2
    const v = cy < 1 / 3 ? "top" : cy < 2 / 3 ? "middle" : "bottom"
    const h = cx < 1 / 3 ? "left" : cx < 2 / 3 ? "centre" : "right"
    return v === "middle" && h === "centre" ? "centre" : v === "middle" ? `middle ${h}` : `${v} ${h}`
}

/** Where on a picture: in words, as 0 to 1 of it, in its own pixels, and its
 *  file: enough for the agent to look itself. The node is named (id too)
 *  unless the line already named it. */
function spotText(s: VoiceSpot, area: boolean, named: boolean): string {
    const b = s.box
    const part = area ? `x ${share(b.x0)}-${share(b.x1)}, y ${share(b.y0)}-${share(b.y1)} of the picture` : `x ${share(b.x0)}, y ${share(b.y0)} of the picture`
    const w = s.size?.width ?? 0, h = s.size?.height ?? 0
    const px = !s.size ? "" : area
        ? `, x ${Math.round(b.x0 * w)}-${Math.round(b.x1 * w)}, y ${Math.round(b.y0 * h)}-${Math.round(b.y1 * h)} px of ${w}x${h} px`
        : `, ${Math.round(b.x0 * w)}, ${Math.round(b.y0 * h)} px of ${w}x${h} px`
    const from = s.source ? `, file ${s.source}` : ""
    const v = s.video
    const video = v === null ? " It showed its still poster, not playing."
        : v ? ` The video showed ${v.time.toFixed(2)} s, frame ${v.frame} at ${Math.round(v.fps * 100) / 100} fps, ${v.playing ? "playing" : "paused"}.` : ""
    const where = `${area ? "the loop covers" : "at"} its ${region(b)}: ${part}${px}${from}.${video}`
    if (s.off) return named ? `Off its picture${from}.${video}` : `On ${nodeName(s.node)} but off its picture${from}.${video}`
    return named ? where[0].toUpperCase() + where.slice(1) : `On ${nodeName(s.node)}, ${where}`
}

function nodeName(n: VoiceNodeRef | undefined | null): string {
    return n ? `${n.type} node "${n.label}" \`${n.id}\`` : "the empty board"
}

/** Where on a window a place is, in words: "top left", "middle left", "middle", "bottom middle". */
export function windowRegion(u: number, v: number): string {
    const col = u < 1 / 3 ? "left" : u > 2 / 3 ? "right" : ""
    const row = v < 1 / 3 ? "top" : v > 2 / 3 ? "bottom" : ""
    if (!row && !col) return "middle"
    return `${row || "middle"} ${col || "middle"}`
}

/** A box on a window, 0 to 1, as the note says it. */
export function windowBox(box: { x0: number; y0: number; x1: number; y1: number }): string {
    const r = (lo: number, hi: number) => hi - lo < 0.005 ? lo.toFixed(2) : `${lo.toFixed(2)}-${hi.toFixed(2)}`
    return `x ${r(box.x0, box.x1)}, y ${r(box.y0, box.y1)} of the window (${windowRegion((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2)})`
}

function actText(mark: VoiceMark): string {
    const a = mark.act
    if (!a) return "nothing pointed at"
    if (a.window) {
        const name = a.window.title ? `${a.window.app} "${a.window.title}"` : a.window.app
        const verb = a.kind === "circle" ? "circled" : a.kind === "underline" ? "underlined" : a.kind === "point" ? "pointed the laser at" : "traced"
        return `${verb}${a.kind === "point" ? "" : " with the laser"} in ${name}, ${windowBox(a.window.box)}`
    }
    const node = a.place !== undefined && a.kind !== "open" ? `${a.place} of ${nodeName(a.node)}` : nodeName(a.node)
    const covered = a.spots?.length ? a.spots.map((s) => nodeName(s.node)).join(" and ") : node
    switch (a.kind) {
        case "circle": return `circled with the laser on ${covered}`
        case "trace": return `traced with the laser over ${covered}`
        case "underline": return `underlined with the laser on ${covered}`
        case "point": return `pointed the laser at ${node}`
        case "hover": return `cursor on ${node}`
        case "wire":
            return `dragged a wire from ${nodeName(a.from)} to ${nodeName(a.to)}; "${mark.word}" is its ${mark.names === a.to ? "drop end" : "start"}`
        case "drag":
            return `dragged from ${nodeName(a.from)} to ${nodeName(a.to)}; "${mark.word}" is its ${mark.names === a.to ? "drop end" : "start"}`
        case "add": return `added ${node}`
        case "select": return `selected ${node}${a.more ? ` and ${a.more} more` : ""}`
        case "paint": return `painted a stroke on ${node}`
        case "move": return `moved ${node}`
        default: return `clicked ${node}`
    }
}

/** One mark's line (after "[^n]: " or "[n] "): text only, so the agent
 *  looks at what it names itself (magerie picture <node>). */
export function footnote(mark: VoiceMark): string {
    // A stroke with no word: its time alone.
    const said = mark.phrase ? `"${mark.phrase}" at ${clock(mark.t)}` : `At ${clock(mark.t)}`
    if (!mark.act) return `${said}: nothing pointed at within 1.5 s before or 3 s after.`
    const dt = mark.dt ?? 0
    const when = !mark.phrase ? "" : dt === 0 ? ", while saying it" : dt > 0 ? `, ${(dt / 1000).toFixed(1)} s after the word` : `, ${(-dt / 1000).toFixed(1)} s before the word`
    const a = mark.act
    const laser = a.kind === "circle" || a.kind === "trace" || a.kind === "underline" || a.kind === "point"
    const tool = a.tool && !laser && a.kind !== "hover" ? ` Tool: ${a.tool}.` : ""
    // One picture, the act's own node: the line named it already.
    const named = (s: VoiceSpot) => a.spots!.length === 1 && s.node.id === a.node?.id
    const spots = a.spots?.length ? a.spots.map((s) => ` ${spotText(s, a.kind === "circle" || a.kind === "trace" || a.kind === "underline", named(s))}`).join("") : ""
    // In an editor: what it was on there; its points are on no board.
    if (a.place !== undefined) return `${said}: ${actText(mark)}${when}.${tool}${a.detail ? ` ${a.detail}` : ""}`
    if (a.window) return `${said}: ${actText(mark)}${when}.`
    const near = !a.node && a.near ? ` Nothing under it; the nearest node is ${nodeName(a.near.node)}, ${a.near.side}.` : ""
    // On no picture: a laser's loop or line by its board points, else the press's.
    const onBoard = !spots && a.path && a.path.length > 1 ? a.path : null
    const bounds = onBoard ? {
        x0: Math.round(Math.min(...onBoard.map((p) => p.x))), x1: Math.round(Math.max(...onBoard.map((p) => p.x))),
        y0: Math.round(Math.min(...onBoard.map((p) => p.y))), y1: Math.round(Math.max(...onBoard.map((p) => p.y))),
    } : null
    const at = bounds ? ` The ${a.kind === "circle" ? "loop" : "line"} on the board: x ${bounds.x0}-${bounds.x1}, y ${bounds.y0}-${bounds.y1} (board points).`
        : a.point && !spots ? ` Board point (${Math.round(a.point.x)}, ${Math.round(a.point.y)}).` : ""
    return `${said}: ${actText(mark)}${when}.${tool}${spots}${near}${at}`
}
