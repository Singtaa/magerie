// Who each word and stroke of a recording was for (docs/design/voice-notes.md
// section 10.2n): what was said and drawn while the talk key was down is for
// the agent, or for nobody after Esc; the rest is for whoever watches the
// recording. Pure.

import type { VoiceFinal, VoiceHold, VoiceStrokeSpan, VoiceWho, VoiceWord } from "./types"

/** Where the engine could end no sentence at the key (speech ran on through
 *  it), a word this much outside its down and up still belongs to it, ms: word
 *  times are rough inside a sentence (measured: README.md). */
export const BEFORE = 150
const AFTER = 150
/** A stroke still shows this long after its release, ms (LaserPointerOverlay's fade). */
export const SHOWN = 800

/** Any part of the word falls to the hold, so a word the key cuts goes whole.
 *  At a cut the engine's own sentences end: a word is on one side or the other. */
export function wordIn(h: VoiceHold, w: VoiceWord): boolean {
    return (h.cutFrom === undefined ? w.t1 > h.from - BEFORE : w.t1 > h.cutFrom + 5) && w.t0 < endOf(h)
}

/** No word from here on is the hold's. */
export function endOf(h: VoiceHold): number {
    return h.cutTo === undefined ? h.to + AFTER : h.cutTo - 5
}

export function wordFor(holds: readonly VoiceHold[], w: VoiceWord): VoiceWho {
    const h = holds.find((x) => wordIn(x, w))
    return !h ? "viewers" : h.cancelled ? "cancelled" : "agent"
}

/** Drawn while the key was down, or still on the screen when it went down. */
export function strokeIn(h: VoiceHold, s: VoiceStrokeSpan): boolean {
    return s.t <= h.to && (s.shownTo ?? s.tEnd + SHOWN) >= h.from
}

/** A final in two before its word `k`. The text is cut where that word stands
 *  in it, or made from the words when it does not match them. */
function partFinal(f: VoiceFinal, k: number): [VoiceFinal, VoiceFinal] {
    const said = (words: readonly VoiceWord[]) => ` ${words.map((w) => w.w.trim()).join(" ")}`
    const text = f.text.toLowerCase()
    let at = 0
    for (const [j, w] of f.words.slice(0, k + 1).entries()) {
        const word = w.w.trim()
        at = text.indexOf(word.toLowerCase(), at)
        if (at < 0) break
        if (j < k) at += word.length
    }
    const [a, b] = [f.words.slice(0, k), f.words.slice(k)]
    return at < 0 ? [{ text: said(a), words: a }, { text: said(b), words: b }]
        : [{ text: f.text.slice(0, at).trimEnd(), words: a }, { text: ` ${f.text.slice(at)}`, words: b }]
}

/** The finals, each in parts where a word belongs to the hold and its neighbour does not. */
export function partAtHold(finals: readonly VoiceFinal[], h: VoiceHold): VoiceFinal[] {
    const out: VoiceFinal[] = []
    for (const whole of finals) {
        let f = whole
        for (;;) {
            const mine = f.words.length > 0 && wordIn(h, f.words[0])
            const k = f.words.findIndex((w) => wordIn(h, w) !== mine)
            if (k <= 0) break
            const [a, b] = partFinal(f, k)
            out.push(a)
            f = b
        }
        out.push(f)
    }
    return out
}

/** The words being said, without those said before the key went down: the
 *  engine gives them no times until they are final. `skip`: how many there were. */
export function liveSince(live: string, skip: number): string {
    return skip === 0 ? live : live.split(/\s+/).filter(Boolean).slice(skip).join(" ")
}

/** "him": how the Mac writes a "hmm" on its own. */
const FILLERS = new Set("um uh uhm umm uhh hmm hm mm mmm er erm ah eh".split(" "))
const HMM_ALONE = "him"

/** Nothing but fillers ("Um. Hmm."), or nothing. */
export function onlyFillers(finals: readonly Pick<VoiceFinal, "words">[]): boolean {
    const said = finals.flatMap((f) => f.words).flatMap((w) => w.w.split(/\s+/))
        .map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "")).filter((w) => w !== "" && !FILLERS.has(w))
    return said.length === 0 || (said.length === 1 && said[0] === HMM_ALONE)
}

export function countWords(text: string): number {
    return text.split(/\s+/).filter(Boolean).length
}
