// A fake speech addon for the tests: the real AddonsManager on a temp folder
// with a downloader of its own, and a speech engine that says what it is told.

import { AddonsManager, mkdirp, parseAddonManifest } from "../src/addons"
import type { AddonDescriptor, AddonPlatform, Downloader } from "../src/addons"
import { getFS } from "../src/fs"
import { stubNative } from "./framework"

export const SPEECH_ID = "test-speech"

function bytes(seed: string, n: number): ArrayBuffer {
    const u = new Uint8Array(n)
    for (let i = 0; i < n; i++) u[i] = (seed.charCodeAt(i % seed.length) + i * 7) & 0xff
    return u.buffer
}

/** The registry's entry for a version of the fake speech model. */
export function speechDescriptor(version = "1.0.0"): AddonDescriptor {
    const size = 400
    return {
        id: SPEECH_ID, name: "Speech (English)", kind: "feature", feature: "voice-notes", platforms: ["windows"], version, license: "Apache-2.0",
        builds: [{
            platform: "windows", runtime: "onnx", totalBytes: size,
            files: [{ path: "model.onnx", url: `test://speech/${version}`, sha256: magerie.crypto.sha256(bytes(version, size)), bytes: size }],
        }],
    }
}

/** What the fake download does next. `gate` holds it until resolved. */
export interface FakeNet { corrupt: boolean; gate: Promise<void> | null; fetches: number }

let counter = 0

/** A wav of a 200 Hz tone: `[ms, loudness]` parts, 16 kHz mono 16-bit unless told. */
export function toneWav(parts: [ms: number, loud: number][], opts: { rate?: number; channels?: number; float?: boolean } = {}): ArrayBuffer {
    const rate = opts.rate ?? 16000, channels = opts.channels ?? 1, wide = opts.float ? 4 : 2
    const frames = parts.reduce((n, [ms]) => n + Math.round(ms * rate / 1000), 0)
    const size = frames * channels * wide
    const view = new DataView(new ArrayBuffer(44 + size))
    const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + size, true); ascii(8, "WAVEfmt "); view.setUint32(16, 16, true)
    view.setUint16(20, opts.float ? 3 : 1, true); view.setUint16(22, channels, true); view.setUint32(24, rate, true)
    view.setUint32(28, rate * channels * wide, true); view.setUint16(32, channels * wide, true); view.setUint16(34, wide * 8, true)
    ascii(36, "data"); view.setUint32(40, size, true)
    let at = 0
    for (const [ms, loud] of parts) {
        for (let i = Math.round(ms * rate / 1000); i > 0; i--, at++) {
            const v = loud === 0 ? 0 : loud * Math.sin(2 * Math.PI * 200 * at / rate)
            for (let c = 0; c < channels; c++) {
                const o = 44 + (at * channels + c) * wide
                if (opts.float) view.setFloat32(o, v, true)
                else view.setInt16(o, Math.round(v * 32767), true)
            }
        }
    }
    return view.buffer as ArrayBuffer
}

export function speechManager(opts: { platform?: AddonPlatform; letGoMs?: number; cacheDir?: string; maxCacheBytes?: number; addons?: AddonDescriptor[] } = {}) {
    const fs = getFS()
    const cacheDir = opts.cacheDir ?? fs.join(fs.tempDir, `magerie-speech-addon-${Date.now()}-${counter++}`)
    const net: FakeNet = { corrupt: false, gate: null, fetches: 0 }
    const registry = { addons: opts.addons ?? [speechDescriptor()] }
    const downloader: Downloader = {
        resumable: false,
        fetchToFile: async (url, dest, size) => {
            net.fetches++
            if (net.gate) await net.gate
            await mkdirp(fs, fs.dirname(dest))
            const w = await fs.writeFileBuffer(dest, bytes(net.corrupt ? "damaged" : url.slice(url.lastIndexOf("/") + 1), size))
            if (!w.ok) throw new Error(w.error.message)
            return {}
        },
    }
    const manager = new AddonsManager({
        registryUrl: "test://registry", cacheDir, platform: opts.platform ?? "windows", fs, downloader, letGoMs: opts.letGoMs, maxCacheBytes: opts.maxCacheBytes,
        fetchText: async () => JSON.stringify({ schema: 1, addons: registry.addons }),
        verifyRegistry: (text) => {
            const r = parseAddonManifest(text)
            if (!r.ok) throw new Error(r.error)
            return r.manifest
        },
    })
    return { manager, net, registry, cacheDir, fs, drop: () => fs.deleteRecursive(cacheDir) }
}

/** The message of what `run` threw, "" when it did not. */
export async function thrown(run: () => Promise<unknown>): Promise<string> {
    try { await run() } catch (e) { return (e as Error).message }
    return ""
}

/** A speech engine for one test, in place of the native one; `needsModel`:
 *  Windows'. `say` is a final result; `stop` and a cut only ask, as the real
 *  one does, until `finish`. */
export function stubSpeechEngine(unavailable = "", needsModel = true) {
    let onResult: ((json: string) => void) | null = null
    const calls: string[] = []
    const started: Parameters<typeof magerie.voice.start>[0][] = []
    let cuts: number[] = []
    let t = 0
    const send = (r: object) => onResult?.(JSON.stringify(r))
    stubNative(magerie, "voice", {
        ...magerie.voice,
        availability: () => unavailable,
        micPermission: () => "granted",
        start: (o: Parameters<typeof magerie.voice.start>[0], cb: (json: string) => void) => { calls.push("start"); started.push(o); onResult = cb; t = 0; return true },
        stop: () => { calls.push("stop") },
        cancel: () => { calls.push("cancel"); onResult = null },
        listen: (on: boolean) => { send({ kind: "mic", open: on, at: t }) },
        cut: (at: number) => { cuts.push(at) },
        needsModel: () => needsModel,
        holdsFiles: () => false,
        nowMs: () => (onResult ? t : -1),
    })
    return {
        calls,
        started,
        say: (text: string) => {
            const words = text.split(" ").map((w, i) => ({ w, t0: t + i * 200, t1: t + i * 200 + 150 }))
            t += words.length * 200
            send({ kind: "final", text: ` ${text}`, words })
        },
        finish: () => {
            for (const at of cuts.splice(0)) send({ kind: "said", at })
            const cb = onResult
            onResult = null
            cb?.(JSON.stringify({ kind: "done" }))
        },
    }
}
