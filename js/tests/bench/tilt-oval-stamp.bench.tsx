// Textured stamp batch cost with and without the tilt oval (per-dab
// roundness). Same dabs every arm: a batch of DABS textured, grained dabs,
// then a readback that waits for the GPU. "round" passes no per-dab
// roundness, the path every brush without Tilt Roundness takes, so it must
// cost the same as before the oval; "oval" gives every dab its own roundness
// (Pencil tilted). The readback alone is timed and subtracted.
//
// Output: `[info]` per arm, ms per batch mean / median / p90 over REPS (Date.now
// is 1 ms, so the mean carries the resolution). Run on a
// build without the oval too ("oval" then stamps round): before and after.

import { bench, benchSuite } from "./runner"

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu
const W = 512
const DABS = 3000
const RADIUS = 48
const REPS = 30

function texture(size: number, f: (x: number, y: number) => number): string {
    const bytes = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const v = Math.max(0, Math.min(255, Math.round(f(x, y) * 255)))
            const i = (y * size + x) * 4
            bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
        }
    }
    return magerie.gpu!.createTextureFromRGBA(bytes, size, size)
}

function median(xs: number[]): number {
    const s = [...xs].sort((a, b) => a - b)
    return s[Math.floor(s.length / 2)]
}

function mean(xs: number[]): number {
    return xs.reduce((a, b) => a + b, 0) / xs.length
}

function p90(xs: number[]): number {
    const s = [...xs].sort((a, b) => a - b)
    return s[Math.floor(s.length * 0.9)]
}

benchSuite("tilt-oval-stamp", () => {
    bench("textured batch, round vs per-dab oval (info)", () => {
        if (!native) { console.log("  [info] native canvas unavailable - skipped"); return }
        const shape = texture(128, (x, y) => Math.max(0, 1 - Math.hypot(x - 63.5, y - 63.5) / 63.5))
        const grain = texture(256, (x, y) => 0.5 + 0.5 * Math.sin(x * 0.7) * Math.cos(y * 0.9))
        const handle = magerie.canvas!.create(W, W)!
        const layer = handle.addLayer()
        const opts = {
            size: RADIUS * 2, opacity: 1, flow: 1, spacing: 0.1, hardness: 0.5, blendMode: "normal" as const,
            color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
            brushShapeTextureId: shape, grainTextureId: grain, grainDepth: 0.8, grainScale: 0.5,
        }
        const dabs: Array<[number, number, number]> = []
        for (let i = 0; i < DABS; i++) {
            const t = i / DABS
            dabs.push([20 + (t * 7 % 1) * (W - 40), 20 + t * (W - 40), i * 0.37])
        }
        const sync = () => magerie.gpu!.readbackTexture(handle.layerTextureId(layer))
        const run = (oval: boolean | null): number => {
            const t0 = Date.now()
            if (oval !== null) {
                handle.beginStroke(layer, opts)
                handle.beginDabBatch()
                dabs.forEach(([x, y, rot], i) => {
                    if (oval) handle.dab(x, y, RADIUS, 0.8, rot, true, undefined, undefined, undefined, 0.4 + 0.5 * ((i * 13) % 10) / 10)
                    else handle.dab(x, y, RADIUS, 0.8, rot)
                })
                handle.endDabBatch()
                handle.commitStroke()
            }
            sync()
            return Date.now() - t0
        }
        const arms: Array<[string, boolean | null]> = [["readback", null], ["round", false], ["oval", true]]
        const times: Record<string, number[]> = { readback: [], round: [], oval: [] }
        for (let r = 0; r < 3; r++) for (const [, a] of arms) run(a)   // warm
        for (let r = 0; r < REPS; r++) for (const [name, a] of arms) times[name].push(run(a))
        const base = median(times.readback)
        for (const [name] of arms.slice(1)) {
            console.log(`  [info] ${name.padEnd(5)} ${DABS} dabs r=${RADIUS}: ms/batch mean ${(mean(times[name]) - mean(times.readback)).toFixed(2)} median ${median(times[name]) - base} p90 ${p90(times[name]) - base} (readback ${mean(times.readback).toFixed(2)} subtracted)`)
        }
        handle.release()
        magerie.gpu!.releaseTexture(shape)
        magerie.gpu!.releaseTexture(grain)
    }, { warmup: 0, iterations: 1 })
})
