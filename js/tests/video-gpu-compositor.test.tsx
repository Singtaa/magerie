// #1052: the Windows GPU compositor draws what the CPU compositor draws. One
// board, two sessions (the second with __cpuCompositor), the same frame read
// from both: fit, fill and stretch, a matte, a scaled and rotated lane, a fade
// and a keyed opacity, over opaque black and over transparent. Then a live
// filter and a custom transition (#1052 c), whose frames stay on the GPU.

import { skip, describe, test, expect, settle, missing, platform, readTexture, diffPixels } from "./framework"
import type { Pixels } from "./framework"
import { writeTestVideoFrames } from "./test-helpers"

const SRC_W = 96
const SRC_H = 64
const FPS = 8
const RASTER = { width: 160, height: 120, fps: FPS, duration: 1 }
// GPU bilinear weights are 8-bit: a level or two off the CPU's doubles.
const TOLERANCE = 3

function noise(seed: number, i: number): string {
    return magerie.gpu!.createNoiseTexture(SRC_W, SRC_H, 0, 6, seed, 3, 0.5, i * 0.05, i * 0.03)
}

function clip(path: string, guid: string, extra: Record<string, unknown> = {}, mattePath?: string) {
    return {
        sourceRef: { path, guid, hasAudio: false, ...(mattePath ? { mattePath } : {}) },
        timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false, ...extra,
    }
}

describe("Windows GPU compositor (#1052)", () => {
    test("draws the CPU compositor's frame, opaque and transparent", { timeout: 60000 }, async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const fs = magerie.fs
        const dir = fs.join(fs.tempDir, `magerie-gpu-compositor-${Date.now()}`)
        fs.mkdir(dir, true)
        const o = { width: SRC_W, height: SRC_H, fps: FPS, frames: FPS }
        const a = await writeTestVideoFrames(fs.join(dir, "a.mp4"), o, i => noise(3, i))
        const b = await writeTestVideoFrames(fs.join(dir, "b.mp4"), o, i => noise(5, i))
        const matte = await writeTestVideoFrames(fs.join(dir, "b-matte.mp4"), o, i => noise(7, i))
        const tracks = [
            [clip(a, "a", { fit: "fill" })],
            [clip(b, "b", { fit: "fit", transform: { x: 0.1, y: -0.05, scale: 0.7, rotation: 20, opacity: 0.8 } }, matte)],
            [clip(a, "a2", { fit: "stretch", transform: { x: -0.3, y: 0.25, scale: 0.3 }, fadeInSec: 1 })],
            [clip(b, "b2", { fit: "source", transformKeys: [{ t: 0, x: 0.3, y: 0.3, scale: 0.25, rotation: -30, opacity: 0.2 }, { t: 1, x: 0.3, y: 0.3, scale: 0.25, rotation: 30, opacity: 1 }] })],
        ]
        const sessions: string[] = []
        try {
            for (const transparent of [false, true]) {
                const desc = (cpu: boolean) => JSON.stringify({
                    ...RASTER, tracks: tracks.map(clips => ({ clips })),
                    ...(transparent ? { __previewTransparent: true } : {}), ...(cpu ? { __cpuCompositor: true } : {}),
                })
                const gpu = magerie.video.createSession(desc(false))
                const cpu = magerie.video.createSession(desc(true))
                sessions.push(gpu, cpu)
                if (!magerie.video._laneCostForTests(gpu)) return skip(platform("windows", "counts the Windows compositor's lanes"))
                for (const sid of [gpu, cpu]) magerie.video.seek(sid, 0.6)
                const drew = (sid: string) => (magerie.video._laneCostForTests(sid)?.composites ?? 0) > 0 &&
                    (magerie.video.getStatus(sid)?.composeCount ?? 0) > 0
                await settle("both sessions composited 0.6 s", () => drew(gpu) && drew(cpu), { budgetMs: 15000 })
                expect({ gpu: magerie.video._laneCostForTests(gpu)!.gpuComposites > 0, cpu: magerie.video._laneCostForTests(cpu)!.gpuComposites })
                    .toEqual({ gpu: true, cpu: 0 })
                const g = readTexture(magerie.video.getStatus(gpu)?.textureId)
                const c = readTexture(magerie.video.getStatus(cpu)?.textureId)
                const diff = diffPixels(g, c, TOLERANCE)
                expect({ transparent, off: diff.count }).toEqual({ transparent, off: 0 })
            }
        } finally {
            for (const sid of sessions) magerie.video.destroySession(sid)
            fs.deleteRecursive(dir)
        }
    })

    // A filter inverts its clip's frame (a matte still applies after it), or
    // answers a premultiplied alpha ramp, whose alpha both keep (#1060); a
    // transition answers the incoming side inverted. Refs carry the session
    // so each is seen served; "plain" refs fail, as an unwired board does.
    test("draws live filters and transitions as the CPU does, with no frame through CPU memory", { timeout: 60000 }, async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const gpuApi = magerie.gpu
        const fs = magerie.fs
        const dir = fs.join(fs.tempDir, `magerie-gpu-live-${Date.now()}`)
        fs.mkdir(dir, true)
        const o = { width: SRC_W, height: SRC_H, fps: FPS, frames: 2 * FPS }
        const a = await writeTestVideoFrames(fs.join(dir, "a.mp4"), o, i => noise(3, i))
        const b = await writeTestVideoFrames(fs.join(dir, "b.mp4"), o, i => noise(5, i))
        const matte = await writeTestVideoFrames(fs.join(dir, "b-matte.mp4"), o, i => noise(7, i))

        // Transparent at the left edge, opaque at the right.
        const rampBytes = new Uint8Array(SRC_W * SRC_H * 4)
        for (let i = 0; i < SRC_W * SRC_H; i++) {
            const a = Math.round(255 * (i % SRC_W) / (SRC_W - 1))
            rampBytes.set([a, a >> 1, 0, a], i * 4)
        }
        const ramp = gpuApi.createTextureFromRGBA(rampBytes, SRC_W, SRC_H)

        const served = new Map<string, number>()
        const answer = (requestId: number, ref: string, src: string) => {
            if (ref.startsWith("plain")) return magerie.video.completeLiveFrame(requestId, "")
            served.set(ref, (served.get(ref) ?? 0) + 1)
            if (ref.endsWith("alpha")) return magerie.video.completeLiveFrame(requestId, ramp)
            const out = gpuApi.applyInvert(src, 0)
            magerie.video.completeLiveFrame(requestId, out)
            gpuApi.releaseTexture(out)
        }
        magerie.video.setLiveFrameProvider((requestId, ref, src) => answer(requestId, ref, src))
        magerie.video.setLiveTransitionProvider?.((requestId, ref, _outgoing, incoming) => answer(requestId, ref, incoming))
        magerie.video.setLivePreviewBudgetMs(5000)

        const filtered = (ref: string) => [
            [clip(a, "a", { fit: "fill" })],
            [clip(b, "b", { fit: "fit", liveFilter: ref, transform: { x: 0.1, y: -0.05, scale: 0.7, rotation: 20 } }, matte)],
        ]
        const transition = (ref: string) => [[
            clip(a, "a", { fit: "fill", transitionOut: { type: "custom", durationSec: 0.5, graphRef: ref } }),
            clip(b, "b", { fit: "fill", timelineStart: 1 }),
        ]]
        const alone = (ref: string) => [[clip(b, "b", { fit: "stretch", liveFilter: ref })]]
        const cases = [
            { name: "filter", tracks: filtered, at: 0.6, duration: 1, transparent: false },
            { name: "filter alpha", tracks: alone, at: 0.6, duration: 1, transparent: true },
            { name: "transition", tracks: transition, at: 1.25, duration: 2, transparent: false },
        ]
        const sessions: string[] = []
        try {
            for (const c of cases) {
                const open = (who: "gpu" | "cpu" | "plain") => {
                    const sid = magerie.video.createSession(JSON.stringify({
                        ...RASTER, duration: c.duration, tracks: c.tracks(`${who}-${c.name}`).map(clips => ({ clips })),
                        ...(who === "cpu" ? { __cpuCompositor: true } : {}), ...(c.transparent ? { __previewTransparent: true } : {}),
                    }))
                    sessions.push(sid)
                    return sid
                }
                const gpu = open("gpu"), cpu = open("cpu"), plain = open("plain")
                if (!magerie.video._laneCostForTests(gpu)) return skip(platform("windows", "counts the Windows compositor's lanes"))
                const composed = (sid: string) => magerie.video.getStatus(sid)?.composeCount ?? 0
                // The opening composite lands first, so the next one is the seek's.
                await settle(`${c.name}: opening composites`, () => [gpu, cpu, plain].every(sid => composed(sid) > 0), { budgetMs: 15000 })
                const opened = new Map([gpu, cpu, plain].map(sid => [sid, composed(sid)]))
                for (const sid of [gpu, cpu, plain]) magerie.video.seek(sid, c.at)
                const frame = (sid: string): Pixels | null => {
                    const id = magerie.video.getStatus(sid)?.textureId
                    return id && composed(sid) > opened.get(sid)! ? readTexture(id) : null
                }
                // Served frames on screen: both differ from the plain session's.
                const shown = () => {
                    const p = frame(plain), g = frame(gpu), k = frame(cpu)
                    return !!p && !!g && !!k && (served.get(`gpu-${c.name}`) ?? 0) > 0 && (served.get(`cpu-${c.name}`) ?? 0) > 0 &&
                        diffPixels(g, p, TOLERANCE).count > 500 && diffPixels(k, p, TOLERANCE).count > 500
                }
                await settle(`${c.name}: served frames from both compositors`, shown, { budgetMs: 15000 })
                const g = magerie.video._laneCostForTests(gpu)!, k = magerie.video._laneCostForTests(cpu)!
                expect({ case: c.name, gpu: g.gpuComposites > 0, gpuHops: g.liveCpuHops, cpuHops: k.liveCpuHops > 0 })
                    .toEqual({ case: c.name, gpu: true, gpuHops: 0, cpuHops: true })
                expect({ case: c.name, off: diffPixels(frame(gpu)!, frame(cpu)!, TOLERANCE).count })
                    .toEqual({ case: c.name, off: 0 })
                if (c.transparent) {
                    // Before #1060 a filtered frame drew opaque.
                    const edges = (p: Pixels) => {
                        const y = p.height >> 1
                        return `left ${p.at(0, y).a < 10 ? "clear" : p.at(0, y).a}, right ${p.at(p.width - 1, y).a > 245 ? "opaque" : p.at(p.width - 1, y).a}`
                    }
                    expect({ gpu: edges(frame(gpu)!), cpu: edges(frame(cpu)!) })
                        .toEqual({ gpu: "left clear, right opaque", cpu: "left clear, right opaque" })
                }
            }
        } finally {
            for (const sid of sessions) magerie.video.destroySession(sid)
            magerie.video.setLivePreviewBudgetMs(null)
            // Answer any late request with no output (the sessions are gone).
            magerie.video.setLiveFrameProvider((requestId) => magerie.video.completeLiveFrame(requestId, ""))
            magerie.video.setLiveTransitionProvider?.((requestId) => magerie.video.completeLiveFrame(requestId, ""))
            gpuApi.releaseTexture(ramp)
            fs.deleteRecursive(dir)
        }
    })
})
