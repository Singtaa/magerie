// Generate js/tests/fixtures/video/speech-room-tone.wav and its schedule,
// speech-room-tone.json: the Speech Gate's test recording
// (js/tests/signal-auto-gate.test.tsx).
//
// Three sentences of speech-like bursts over a room tone, then a near-digital
// silence. It reproduces what the shipped Speech Gate preset could not handle
// on a real narration (docs/signal-design.md), and needs BOTH halves of the
// fix to gate correctly:
//   - in the pauses the room's RMS is low but its PEAK is not, because the room
//     crackles (a short click every ~20 ms over a soft hiss), so a PEAK level
//     with the absolute 0.15 / 0.05 gate never closes on an ordinary pause;
//   - the speech is quiet (RMS never reaches 0.15), so an RMS level with that
//     same absolute threshold never opens. Only the derived threshold works.
//
// The shape the test leans on, all measured in 1/30 s windows:
//   - room tone: RMS ~0.012, peak ~0.10-0.15
//   - speech: RMS ~0.03-0.12, syllables ~150-240 ms with word gaps of
//     50-110 ms, so the gate's 200 ms hold bridges every gap inside a sentence
//     and a sentence is one open edge and one close edge
//   - pauses of 1.2 s, longer than hold + release (~0.45 s)
//   - the last 0.8 s is near-silence, where even the peak gate closes
//
// 16 kHz mono 16-bit PCM keeps it small (288 KB). Windows decodes envelopes at
// 44.1 kHz, so it resamples this file and reads a slightly different peak per
// window than the Mac; the test's bounds leave room for that.
//
// Deterministic (seeded PRNG), so re-running reproduces the checked-in files.
// Usage: node scripts/make-speech-gate-fixture.mjs [outDir]

import { writeFileSync, mkdirSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT_DIR = process.argv[2] ?? join(ROOT, "js/tests/fixtures/video")
const NAME = "speech-room-tone"

const RATE = 16000
const SECONDS = 9.0
// Where the speech goes; everything else is room tone, except the tail.
const SPEECH = [[0.6, 2.6], [3.8, 5.6], [6.8, 8.2]]
const DEEP_SILENCE = [8.2, 9.0]

const HISS = 0.008          // room tone hiss, standard deviation
const CLICK_MIN = 0.12      // room crackle amplitude range
const CLICK_MAX = 0.135
const CLICK_EVERY = 0.020   // seconds, +- CLICK_JITTER
const CLICK_JITTER = 0.005
const SILENCE_HISS = 0.002  // the near-silence tail

// Seeded PRNG
let seed = 0x5bee7c01
function rand() {
    // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const between = (a, b) => a + (b - a) * rand()
let spare = null
function gauss() {
    if (spare !== null) { const s = spare; spare = null; return s }
    const u = Math.max(rand(), 1e-12), v = rand()
    const r = Math.sqrt(-2 * Math.log(u))
    spare = r * Math.sin(2 * Math.PI * v)
    return r * Math.cos(2 * Math.PI * v)
}

const n = Math.round(SECONDS * RATE)
const out = new Float64Array(n)
const idx = (t) => Math.round(t * RATE)

// Room tone: hiss everywhere, crackle everywhere but the silent tail
const silentFrom = idx(DEEP_SILENCE[0])
for (let i = 0; i < n; i++) out[i] = gauss() * (i < silentFrom ? HISS : SILENCE_HISS)
const CLICK = [1, -0.7, 0.4, -0.2]
for (let t = between(0, CLICK_EVERY); idx(t) + CLICK.length < silentFrom;
    t += CLICK_EVERY + between(-CLICK_JITTER, CLICK_JITTER)) {
    const a = between(CLICK_MIN, CLICK_MAX) * (rand() < 0.5 ? -1 : 1)
    for (let k = 0; k < CLICK.length; k++) out[idx(t) + k] += a * CLICK[k]
}

// Speech: voiced syllables, grouped into words, filling each sentence
const HARMONICS = [1, 0.8, 0.6, 0.45, 0.3, 0.2, 0.12, 0.08]
const HARMONIC_PEAK = HARMONICS.reduce((s, h) => s + h, 0)
function syllable(start, dur, amp) {
    const f0 = between(105, 165), glide = between(-0.15, 0.15)
    const attack = 0.015, decay = 0.04
    let phase = 0
    const i0 = idx(start), i1 = idx(start + dur)
    for (let i = i0; i < i1 && i < n; i++) {
        const u = (i - i0) / RATE
        const f = f0 * (1 + glide * (u / dur))
        phase += (2 * Math.PI * f) / RATE
        let s = 0
        for (let k = 0; k < HARMONICS.length; k++) s += HARMONICS[k] * Math.sin((k + 1) * phase)
        const env = u < attack ? 0.5 - 0.5 * Math.cos((Math.PI * u) / attack)
            : u > dur - decay ? 0.5 - 0.5 * Math.cos((Math.PI * (dur - u)) / decay)
            : 1
        out[i] += amp * env * (s / HARMONIC_PEAK)
    }
}
for (const [a, b] of SPEECH) {
    let t = a
    while (t < b) {
        const syllables = 1 + Math.floor(rand() * 3)
        for (let s = 0; s < syllables && t < b; s++) {
            let dur = between(0.15, 0.24)
            // Too little left for another gap and syllable: this one runs to
            // the sentence's end, so every sentence ends exactly at `b`.
            if (b - (t + dur) < 0.35) dur = b - t
            syllable(t, dur, between(0.25, 0.38))
            t += dur
        }
        if (t < b) t += between(0.05, 0.11)
    }
}

// 16-bit PCM WAV
const bytes = Buffer.alloc(44 + n * 2)
bytes.write("RIFF", 0, "ascii"); bytes.writeUInt32LE(36 + n * 2, 4); bytes.write("WAVE", 8, "ascii")
bytes.write("fmt ", 12, "ascii"); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20)
bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(RATE, 24); bytes.writeUInt32LE(RATE * 2, 28)
bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
bytes.write("data", 36, "ascii"); bytes.writeUInt32LE(n * 2, 40)
for (let i = 0; i < n; i++) {
    bytes.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out[i] * 32767))), 44 + i * 2)
}

const pauses = []
let quietFrom = 0
for (const [a, b] of SPEECH) { if (a > quietFrom) pauses.push([quietFrom, a]); quietFrom = b }
const schedule = { rate: RATE, seconds: SECONDS, speech: SPEECH, pauses, deepSilence: DEEP_SILENCE }

mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(join(OUT_DIR, `${NAME}.wav`), bytes)
writeFileSync(join(OUT_DIR, `${NAME}.json`), JSON.stringify(schedule, null, 4) + "\n")
console.log(`${NAME}.wav ${bytes.length} bytes sha256 ${createHash("sha256").update(bytes).digest("hex")}`)
