#!/usr/bin/env node
// golden-pause-step.mjs: how sharp the sound's stop is at each pause of the
// golden's loop check, with the clip's own join left out (#817).
//
// The loop clip (tone-loop-aac.mp4, 2 s) has an encoded join at its wrap that
// reads 6-7x the tone's own step. A pause's step is the sharpest one within
// 20 ms of where its sound stops, so a pause whose sound stops just past a
// wrap read the join (3.5-6.5x on a Mac run in ~15) instead of its own ramp.
// The join is found in the recording: the first play runs four wraps, and
// each join it holds says how the recorded edge stands against the clock the
// Monitor paused at (one output lead ahead). From that and each pause's
// clock, the join near an edge is placed to the sample, and only the few
// samples around it are left out, and never within RAMP_KEEP_MS of the edge,
// where the stop's own ramp is: a cut at a pause still reads tens to
// hundreds of x, wrap or not.
//
//   node scripts/golden-pause-step.mjs --self-check   (run by test.sh)

import fs from "node:fs"
import { fileURLToPath } from "node:url"

// A step this many times the tone's own, in the first play, is a join.
const JOIN_X = 3
// The join is placed within this of the predicted spot, and left out this wide.
// The first play sets the offset; a resume's own stands up to ~7 ms later
// (182.6 against 185-189 ms in one golden), so the search is wider than that.
const JOIN_FIND_MS = 10
const JOIN_LEAVE_MS = 1
// Nothing this close to the edge is left out: the stop's own ramp (5 ms) and
// a cut sit there, and a join among them is measured with them (it may read
// as a spike, never as a pass).
const RAMP_KEEP_MS = 6

/** Spans [startMs, endMs) where a tone of `hz` sounds, from 4 ms Goertzel
 *  windows every 1 ms (a window is "on" at over a quarter of the typical
 *  tone level, its 75th percentile), joined across single-window dips. Other sounds on the machine do
 *  not fill a gap in the tone. Windows quieter than `floor` do not count
 *  toward the typical level (0 for a recording taken at -160 dB). */
export function toneSpans(pcm, rate, hz, floor = 1e-6) {
    const win = Math.round(rate * 0.004), hop = Math.round(rate * 0.001)
    const coeff = 2 * Math.cos(2 * Math.PI * hz / rate)
    const mags = []
    for (let s = 0; s + win <= pcm.length; s += hop) {
        let q1 = 0, q2 = 0
        for (let i = 0; i < win; i++) { const q0 = coeff * q1 - q2 + pcm[s + i]; q2 = q1; q1 = q0 }
        mags.push(Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - coeff * q1 * q2)) / win)
    }
    const loud = mags.filter(m => m > floor).sort((a, b) => a - b)
    const level = loud.length ? loud[Math.floor(loud.length * 0.75)] : 0
    const spans = []
    let from = -1
    for (let k = 0; k <= mags.length; k++) {
        const on = k < mags.length && level > 0 && mags[k] > level / 4
        if (on && from < 0) from = k
        if (!on && from >= 0) { spans.push([from, k]); from = -1 }
    }
    const joined = []
    for (const s of spans) { const last = joined[joined.length - 1]; if (last && s[0] - last[1] <= 1) last[1] = s[1]; else joined.push([...s]) }
    // Window k covers samples [k * hop, k * hop + win): an "on" run of windows
    // spans its sound. In ms from the samples, not from k: the hop is 1 ms
    // only at a rate that is a multiple of 1000 (at 44.1 kHz it is 44 samples,
    // and counting windows as ms put a pause 21 ms late by 9 s, past the sound).
    const toMs = (sample) => Math.round(sample * 1000 / rate)
    return joined.map(([a, z]) => [toMs(a * hop), toMs((z - 1) * hop + win)])
}

const d2At = (pcm, i) => Math.abs(pcm[i] - 2 * pcm[i - 1] + pcm[i - 2])

/** The tone's own step: the 99th percentile of the second difference from
 *  sample a to z. */
export function ownStep(pcm, a, z) {
    const d2 = []
    for (let i = Math.max(2, a); i < Math.min(z, pcm.length); i++) d2.push(d2At(pcm, i))
    const sorted = Float64Array.from(d2).sort()
    return sorted[Math.floor(sorted.length * 0.99)] || 1
}

/** The sample of the sharpest step from sample a up to z, or -1. */
function sharpestIn(pcm, a, z) {
    let at = -1, w = 0
    for (let k = Math.max(2, a); k < Math.min(pcm.length, z); k++) {
        const v = d2At(pcm, k)
        if (v > w) { w = v; at = k }
    }
    return at
}

/** Where the recorded sound stands against the paused clock: the timeline
 *  at the first play's recorded end, less the clock it paused at (seconds,
 *  in (-dur/2, dur/2]), from the joins the first play holds; null with none.
 *  `first` is the first play period's [startMs, endMs]. */
export function edgeOffset(pcm, rate, first, pausedT, dur, own) {
    const ms = (x) => Math.round(x * rate / 1000)
    const margin = ms(20)
    const a = ms(first[0]) + margin, z = Math.min(ms(first[1]) - margin, pcm.length)
    const joins = []
    for (let i = a + 2; i < z; i++) {
        if (d2At(pcm, i) < JOIN_X * own) continue
        const last = joins[joins.length - 1]
        if (last !== undefined && i - last < ms(5)) { if (d2At(pcm, i) > d2At(pcm, last)) joins[joins.length - 1] = i; continue }
        joins.push(i)
    }
    if (!joins.length || typeof pausedT !== "number") return null
    const end = ms(first[1])
    const wrapOf = (x) => { const r = ((x % dur) + dur) % dur; return r > dur / 2 ? r - dur : r }
    // Each join is a wrap: the timeline at it is a whole number of passes.
    const offs = joins.map(j => wrapOf((end - j) / rate - pausedT)).sort((x, y) => x - y)
    return offs[Math.floor(offs.length / 2)]
}

/** The sharpest step within 20 ms of each pause's edge against the tone's
 *  own (`own`), the clip's join near it left out when one is there. `edges`
 *  are the recorded ends (ms), `clocks` the Monitor's paused time at each,
 *  `offset` from edgeOffset (null: nothing left out). Returns the steps and,
 *  for each, the ms from its edge back to the join it left out (null: none). */
export function pauseSteps(pcm, rate, edges, clocks, dur, own, offset) {
    const ms = (x) => Math.round(x * rate / 1000)
    const margin = ms(20)
    const steps = [], joins = []
    edges.forEach((edgeMs, k) => {
        const edge = ms(edgeMs)
        let leave = null
        if (offset !== null && typeof clocks[k] === "number") {
            // The timeline at the edge against its nearest wrap (s, signed:
            // negative, the wrap is predicted after the edge).
            let past = (((clocks[k] + offset) % dur) + dur) % dur
            if (past > dur / 2) past -= dur
            const predicted = edge - Math.round(past * rate)
            // Searched only clear of the stop's own ramp: never within
            // RAMP_KEEP_MS of the edge, so a cut there is always measured.
            const from = Math.max(edge - margin, predicted - ms(JOIN_FIND_MS))
            const to = Math.min(edge - ms(RAMP_KEEP_MS + JOIN_LEAVE_MS), predicted + ms(JOIN_FIND_MS))
            if (from < to) {
                const at = sharpestIn(pcm, from, to)
                if (at >= 0 && d2At(pcm, at) >= JOIN_X * own) leave = at
            }
        }
        let w = 0
        for (let i = Math.max(2, edge - margin); i < Math.min(pcm.length, edge + margin); i++) {
            if (leave !== null && Math.abs(i - leave) <= ms(JOIN_LEAVE_MS)) continue
            w = Math.max(w, d2At(pcm, i))
        }
        steps.push(+(w / own).toFixed(1))
        joins.push(leave === null ? null : Math.round((edge - leave) * 1000 / rate))
    })
    return { steps, joins }
}

// A synthetic recording: a 440 Hz tone on a 2 s loop with a phase jump at
// each wrap (the join), a first play from 0 to `firstEnd`, and one resume
// from `resumeFrom` that stops at `stopAt` (timeline, s), its sound running
// `lead` s ahead of the paused clock (the resume's `resumeLead`, default the same). `cut`: the resume stops dead instead of
// ramping out over 5 ms (a raised cosine).
function synth({ firstEnd, resumeFrom, stopAt, lead, resumeLead = lead, cut, rate = 48000, dur = 2 }) {
    const gapS = 0.45
    // A 0.025 rad jump reads ~7x the tone's own step, as the clip's join does.
    const toneAt = (t) => Math.sin(2 * Math.PI * 440 * t + 0.025 * Math.floor(t / dur))
    const out = []
    const play = (from, to, ramp) => {
        const n = Math.round((to - from) * rate)
        for (let i = 0; i < n; i++) {
            const left = (n - i) / rate
            const g = ramp && left < 0.005 ? 0.5 - 0.5 * Math.cos(Math.PI * left / 0.005) : 1
            out.push(toneAt(from + i / rate) * g)
        }
    }
    play(0, firstEnd + lead, true)
    for (let i = 0; i < gapS * rate; i++) out.push(0)
    play(resumeFrom + resumeLead, stopAt + resumeLead, !cut)
    for (let i = 0; i < 0.1 * rate; i++) out.push(0)
    return { pcm: Float32Array.from(out), rate, dur, clocks: [firstEnd, stopAt] }
}

/** What the golden reads off a recording: its play periods (toneSpans,
 *  split at a silence over 300 ms), the tone's own step over the first, the
 *  offset, and each pause's step. */
export function readPauses(pcm, rate, clocks, dur) {
    const periods = []
    for (const sp of toneSpans(pcm, rate, 440, 0)) {
        const p = periods[periods.length - 1]
        if (p && sp[0] - p[p.length - 1][1] <= 300) p.push(sp); else periods.push([sp])
    }
    if (!periods.length) return null
    const ms = (x) => Math.round(x * rate / 1000)
    const tone = periods[0]
    const first = [tone[0][0], tone[tone.length - 1][1]]
    const own = ownStep(pcm, ms(first[0]) + ms(20) + 2, Math.min(ms(first[1]) - ms(20), pcm.length))
    const offset = edgeOffset(pcm, rate, first, clocks[0], dur, own)
    const edges = periods.map(p => p[p.length - 1][1])
    return { periods, own, offset, ...pauseSteps(pcm, rate, edges, clocks, dur, own, offset) }
}

function selfCheck() {
    const fails = []
    const lead = 0.185
    const at = (pastMs, cut, drift = 0) => {
        const resumeLead = lead + drift / 1000
        const s = synth({ firstEnd: 8.65, resumeFrom: 8.65, stopAt: 10 + pastMs / 1000 - resumeLead, lead, resumeLead, cut })
        const r = readPauses(s.pcm, s.rate, s.clocks, s.dur)
        if (!r || r.periods.length !== 2) { fails.push(`${pastMs} ms past a wrap${cut ? ", cut" : ""}: ${r ? r.periods.length : 0} play periods, want 2`); return null }
        if (r.offset === null || Math.abs(r.offset - lead) > 0.005) fails.push(`${pastMs} ms: the offset reads ${r.offset}, want ${lead}`)
        return { step: r.steps[1], join: r.joins[1] }
    }
    // A cut is a click wherever it lands, a wrap or not.
    for (const drift of [0, 7, -3]) for (const pastMs of [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 18, 300]) {
        const r = at(pastMs, true, drift)
        if (r && r.step < 10) fails.push(`a cut ${pastMs} ms past a wrap (the resume's lead ${drift} ms off the first play's) reads ${r.step}x (join left out ${r.join} ms before the edge): the check went blind`)
    }
    // A ramped stop past a wrap reads its ramp: the join is left out from 8
    // ms on (inside RAMP_KEEP_MS it is measured with the ramp: it may read as
    // a spike, never as a pass).
    // A resume's lead stands up to ~7 ms off the first play's: the join is
    // still found.
    for (const drift of [0, 7, -3]) for (const pastMs of [8, 10, 12, 15, 18]) {
        const r = at(pastMs, false, drift)
        if (r && (r.step >= 2 || r.join === null)) fails.push(`a ramped pause ${pastMs} ms past a wrap (the resume's lead ${drift} ms off the first play's) reads ${r.step}x (join left out: ${r.join}), want under 2x with the join left out`)
    }
    // Clear of a wrap nothing is left out.
    {
        const r = at(300, false)
        if (r && (r.step >= 2 || r.join !== null)) fails.push(`a ramped pause clear of a wrap reads ${r.step}x (join left out: ${r.join}), want under 2x with nothing left out`)
    }
    // With nothing left out, the 10 ms case reads the join: the synthetic join is one.
    {
        const s = synth({ firstEnd: 8.65, resumeFrom: 8.65, stopAt: 10.01 - lead, lead })
        const r = readPauses(s.pcm, s.rate, s.clocks, s.dur)
        const plain = r && pauseSteps(s.pcm, s.rate, r.periods.map(p => p[p.length - 1][1]), s.clocks, s.dur, r.own, null).steps[1]
        if (!(plain >= 3)) fails.push(`the join reads only ${plain}x with nothing left out, so the synthetic case does not hold one`)
    }
    if (fails.length) {
        for (const f of fails) console.error(`golden-pause-step: ${f}`)
        process.exit(1)
    }
    console.log("golden-pause-step: a pause reads its own ramp past a wrap, and a cut there still fails")
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--self-check")) selfCheck()
