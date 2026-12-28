// The native audio reads as bounded promises. An answer is the samples, [] for
// a file with no audio track, or null for a failed decode (#901).

import { settle } from "../framework"
import type { SettleOptions } from "../framework"
import type { AudioLevelMode } from "../../src/signal"

type Answer = number[] | null

async function answerOf(what: string, ask: (done: (answer: Answer) => void) => void,
                        options?: SettleOptions): Promise<Answer> {
    let answer: Answer | undefined
    ask(a => { answer = a })
    await settle(`${what}'s answer`, () => answer !== undefined, options)
    return answer!
}

/** `magerie.video.audioEnvelope`'s answer. */
export function nativeEnvelope(path: string, startSec: number, durationSec: number, hz: number,
                               mode: AudioLevelMode, options?: SettleOptions): Promise<Answer> {
    return answerOf(`the envelope of ${path}`,
        done => magerie.video.audioEnvelope(path, startSec, durationSec, hz, mode, done), options)
}

/** An envelope the test needs decoded: a failed decode throws, naming the file. */
export async function envelopeSamples(path: string, startSec: number, durationSec: number, hz: number,
                                      mode: AudioLevelMode, options?: SettleOptions): Promise<number[]> {
    const answer = await nativeEnvelope(path, startSec, durationSec, hz, mode, options)
    if (answer === null) throw new Error(`the envelope of ${path} failed to decode`)
    return answer
}

/** `magerie.video.audioPeaks`'s answer. */
export function nativePeaks(path: string, bins: number, options?: SettleOptions): Promise<Answer> {
    return answerOf(`the peaks of ${path}`, done => magerie.video.audioPeaks(path, bins, done), options)
}

export interface TestWavOptions {
    /** Samples per second (default 44100). */
    rate?: number
    /** Level 0..1 at second `t`, read every 50 ms (default 1): a "narration" is
     *  bursts with silence between, a silent file is a constant 0. */
    amplitudeAt?: (t: number) => number
}

/** Writes a mono PCM16 WAV of a 300 Hz tone and returns its path; throws naming
 *  the path when the write is refused. Built from precomputed 50 ms blocks, one
 *  per level step: a per-sample loop over minutes of audio costs QuickJS seconds. */
export function writeTestWav(path: string, seconds: number, options: TestWavOptions = {}): string {
    const rate = options.rate ?? 44100
    const amplitudeAt = options.amplitudeAt ?? (() => 1)
    const n = Math.round(seconds * rate)
    const bytes = new Uint8Array(44 + n * 2)
    const view = new DataView(bytes.buffer)
    const ascii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE")
    ascii(12, "fmt "); view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)                 // PCM
    view.setUint16(22, 1, true)                 // mono
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * 2, true)          // byte rate
    view.setUint16(32, 2, true)                 // block align
    view.setUint16(34, 16, true)                // bits
    ascii(36, "data"); view.setUint32(40, n * 2, true)

    // A whole number of cycles per block keeps the tone's phase across blocks.
    const cycle = Math.round(rate / 300)
    const block = cycle * Math.max(1, Math.round((rate * 0.05) / cycle))
    const STEPS = 16
    const blocks = new Map<number, Int16Array>()
    const blockAt = (step: number): Int16Array => {
        let b = blocks.get(step)
        if (!b) {
            b = new Int16Array(block)
            for (let i = 0; i < block; i++) b[i] = Math.round(Math.sin((2 * Math.PI * (i % cycle)) / cycle) * 32000 * step / STEPS)
            blocks.set(step, b)
        }
        return b
    }
    // WAV is little-endian, as both platforms are.
    const samples = new Int16Array(bytes.buffer, 44, n)
    for (let start = 0; start < n; start += block) {
        const step = Math.round(Math.max(0, Math.min(1, amplitudeAt(start / rate))) * STEPS)
        if (step === 0) continue
        const len = Math.min(block, n - start)
        const b = blockAt(step)
        samples.set(len === block ? b : b.subarray(0, len), start)
    }
    if (magerie.fs.writeFileBuffer(path, bytes.buffer as ArrayBuffer).ok !== true) {
        throw new Error(`writeTestWav: the write of ${path} was refused`)
    }
    return path
}
