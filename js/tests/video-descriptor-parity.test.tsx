// Descriptor parity across the two engines (#819, the shared-core arc).
//
// The shared core (src/core/video/Descriptor.h: ReadDescriptor +
// LowerDescriptor) reads a composition descriptor and lowers it to what the
// engine composites and mixes, in the model of
// src/core/video/LoweredComposition.h, by the rules decided on #819 (the JS
// model is the source of truth). Every fixture below is a baseline of it,
// recorded on the Mac; _lowerDescriptorCoreForTests must match it exactly on
// both platforms.
//
// magerie.video._lowerDescriptorForTests returns what this ENGINE would
// composite and mix, after its own adapter and composition rules. Both
// engines read the descriptor through the core (#819 steps 2 and 3), so each
// must match the core exactly: the baselines pin the core, and the core pins
// each engine's adapter.
//
// Out of scope: anything that depends on the media itself (a source with no
// video or audio track, a file that does not open). Apart from the two
// missing-source fixtures, the fixtures use files that exist and carry both.
//
// Record (Mac only): touch js/tests/fixtures/video-descriptor-parity/.record,
// run `./test.sh --filter video-descriptor-parity`, remove the sentinel.

import { describe, test, expect, skip, repoPath, missing } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const FIXTURES_REL = "js/tests/fixtures/video-descriptor-parity"

function media(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}

type Lowered = NonNullable<ReturnType<typeof magerie.video._lowerDescriptorForTests>>

// Paths reduce to their file name, so a baseline does not carry a checkout's
// location; the error text is the JSON API's own wording on each platform.
function canonical(l: Lowered): unknown {
    const base = (p: string) => p ? (p.split(/[\\/]/).pop() ?? p) : ""
    return {
        ...l,
        error: l.ok ? "" : "(failed)",
        video: l.video.map(v => ({ ...v, path: base(v.path), mattePath: base(v.mattePath) })),
        audio: l.audio.map(a => ({ ...a, path: base(a.path) })),
    }
}

/** Every leaf where `got` differs from `want`, as "path: want -> got". */
function diff(want: unknown, got: unknown, at = "", out: string[] = []): string[] {
    if (typeof want === "number" && typeof got === "number") {
        if (Math.abs(want - got) > 1e-5) out.push(`${at}: ${want} -> ${got}`)
    } else if (Array.isArray(want) && Array.isArray(got)) {
        if (want.length !== got.length) out.push(`${at}.length: ${want.length} -> ${got.length}`)
        for (let i = 0; i < Math.min(want.length, got.length); i++) diff(want[i], got[i], `${at}[${i}]`, out)
    } else if (want && got && typeof want === "object" && typeof got === "object") {
        const w = want as Record<string, unknown>, g = got as Record<string, unknown>
        for (const k of new Set([...Object.keys(w), ...Object.keys(g)])) diff(w[k], g[k], at ? `${at}.${k}` : k, out)
    } else if (want !== got) {
        out.push(`${at}: ${JSON.stringify(want)} -> ${JSON.stringify(got)}`)
    }
    return out
}

const RASTER = { width: 64, height: 48, fps: 30 }
const src = (name: string, extra: Record<string, unknown> = {}) => ({ path: media(name), guid: `g-${name}`, ...extra })

interface Fixture {
    name: string
    what: string
    useProxies: boolean
    desc: () => unknown
}

const FIXTURES: Fixture[] = [
    {
        name: "two-lanes",
        what: "two video lanes, fit, transform, opacity and fades",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 3, tracks: [
            { clips: [
                { sourceRef: src("tiny.mp4"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 },
                { sourceRef: src("tone-loop-aac.mp4"), timelineStart: 1, duration: 2, sourceIn: 0.25, speed: 2, fadeInSec: 0.2, fadeOutSec: 0.3 },
            ] },
            { clips: [
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 0.5, duration: 1.5, sourceIn: 0, speed: 0.5, fit: "fill",
                  transform: { x: 0.1, y: -0.2, scale: 0.5, rotation: 30, opacity: 0.6 } },
            ] },
        ] }),
    },
    {
        name: "dissolve",
        what: "a junction dissolve: the tail below the lane, the incoming fade, the audio crossfade",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 4, tracks: [
            { clips: [
                { sourceRef: src("tone-loop-aac.mp4"), timelineStart: 0, duration: 2, sourceIn: 0.1, speed: 1, volume: 0.8,
                  transitionOut: { type: "dissolve", durationSec: 0.5 } },
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 2, duration: 2, sourceIn: 0, speed: 1,
                  volumeRamps: [{ t: 0, v: 1 }, { t: 1, v: 0.5 }] },
            ] },
            { clips: [{ sourceRef: src("tiny.mp4"), timelineStart: 0, duration: 4, sourceIn: 0, speed: 1, audioEnabled: false }] },
        ] }),
    },
    {
        name: "custom-transition",
        what: "a custom transition: the dissolve lowering plus the served pair",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 3, tracks: [
            { clips: [
                { sourceRef: src("tiny.mp4"), timelineStart: 0, duration: 1.5, sourceIn: 0, speed: 1,
                  transitionOut: { type: "custom", durationSec: 0.75, graphRef: "node-7" } },
                { sourceRef: src("tone-loop-aac.mp4"), timelineStart: 1.5, duration: 0.5, sourceIn: 0, speed: 1 },
            ] },
        ] }),
    },
    {
        name: "audio-gain",
        what: "muted, volume, envelope (unsorted, clamped) and a video clip with its audio off",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 4, tracks: [
            { kind: "audio", clips: [
                { kind: "audio", sourceRef: src("tiny-tone.m4a"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, muted: true },
                { kind: "audio", sourceRef: src("tiny-tone.m4a"), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1, volume: 1.5, fadeInSec: 0.1 },
                { kind: "audio", sourceRef: src("sweep-44k.wav"), timelineStart: 2, duration: 2, sourceIn: 0.5, speed: 1, volume: 0,
                  volumeRamps: [{ t: 1.5, v: 3 }, { t: 0, v: 0.25 }, { t: 0.5, v: -1 }] },
            ] },
            { clips: [
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false },
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 2, duration: 1, sourceIn: 0, speed: 1, muted: true,
                  volumeRamps: [{ t: 0, v: 1 }] },
            ] },
        ] }),
    },
    {
        name: "keys-filters-mattes",
        what: "transform keys (unsorted, opacity clamped), filter refs, a matte that exists and one that does not",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 2, __previewTransparent: true, tracks: [
            { clips: [
                { sourceRef: src("tiny.mp4", { mattePath: media("tiny-frag.mp4") }), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1,
                  transformKeys: [{ t: 0.5, x: 0.1, y: 0, scale: 2, rotation: 90, opacity: 1.5 }, { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 0.5 }],
                  filters: [{ ref: "f-a", enabled: true }, { ref: "f-b", enabled: false }, { ref: "f-c" }] },
                { sourceRef: src("tiny.mp4", { mattePath: media("no-such-matte.mp4") }), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1,
                  liveFilter: "raw-token" },
            ] },
        ] }),
    },
    {
        name: "proxy-session",
        what: "a session prefers an existing proxy",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 1, tracks: [
            { clips: [{ sourceRef: src("tone-loop-aac.mp4", { proxyPath: media("tiny.mp4") }), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] },
        ] }),
    },
    {
        name: "proxy-export",
        what: "an export never reads the proxy",
        useProxies: false,
        desc: () => ({ ...RASTER, duration: 1, tracks: [
            { clips: [{ sourceRef: src("tone-loop-aac.mp4", { proxyPath: media("tiny.mp4") }), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] },
        ] }),
    },
    {
        name: "missing-source",
        what: "a video clip whose source file is gone is left out and flagged (an export says so)",
        useProxies: false,
        desc: () => ({ ...RASTER, duration: 2, tracks: [
            { clips: [
                { sourceRef: src("no-such-source.mp4"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 },
                { sourceRef: src("tiny.mp4"), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
            ] },
        ] }),
    },
    {
        name: "missing-sound-only",
        what: "an audio clip whose file is gone is left out, but is no missing video",
        useProxies: false,
        desc: () => ({ ...RASTER, duration: 2, tracks: [
            { clips: [
                { kind: "audio", sourceRef: src("no-such-sound.m4a"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 },
                { kind: "audio", sourceRef: src("tiny-tone.m4a"), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
            ] },
        ] }),
    },
    {
        name: "no-raster",
        what: "a descriptor with no raster size fails",
        useProxies: true,
        desc: () => ({ width: 0, height: 0, fps: 30, duration: 1, tracks: [] }),
    },
    // Each of these isolates one rule the two engines' own parsers disagreed
    // on before the core (the six decided on #819).
    {
        name: "drift-volume-over-2",
        what: "a volume above 2",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 1, tracks: [
            { kind: "audio", clips: [{ kind: "audio", sourceRef: src("tiny-tone.m4a"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, volume: 3 }] },
        ] }),
    },
    {
        name: "drift-audio-clip-audio-disabled",
        what: "an audio clip with audioEnabled false",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 1, tracks: [
            { kind: "audio", clips: [{ kind: "audio", sourceRef: src("tiny-tone.m4a"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1, audioEnabled: false }] },
        ] }),
    },
    {
        name: "drift-video-clip-on-audio-track",
        what: "a clip of kind video on a track of kind audio",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 1, tracks: [
            { kind: "audio", clips: [{ kind: "video", sourceRef: src("tiny-audio.mp4"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] },
        ] }),
    },
    {
        name: "drift-missing-proxy",
        what: "a proxy path whose file is gone",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 1, tracks: [
            { clips: [{ sourceRef: src("tiny.mp4", { proxyPath: media("no-such-proxy.mp4") }), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] },
        ] }),
    },
    {
        name: "drift-overlap",
        what: "clips overlapping within a track, one of them audio",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 3, tracks: [
            { clips: [
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 },
                { sourceRef: src("tiny.mp4"), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
                { kind: "audio", sourceRef: src("tiny-tone.m4a"), timelineStart: 1.5, duration: 1, sourceIn: 0, speed: 1 },
            ] },
        ] }),
    },
    {
        name: "drift-overlap-inside",
        what: "a clip landing inside a longer one on the same track",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 3, tracks: [
            { clips: [
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 0, duration: 3, sourceIn: 0.5, speed: 1, fadeInSec: 0.25, fadeOutSec: 0.5 },
                { sourceRef: src("tiny.mp4"), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
            ] },
        ] }),
    },
    {
        name: "drift-unsorted-track",
        what: "a track whose clips are not in time order",
        useProxies: true,
        desc: () => ({ ...RASTER, duration: 2, tracks: [
            { clips: [
                { sourceRef: src("tiny.mp4"), timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
                { sourceRef: src("tiny-audio.mp4"), timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 },
            ] },
        ] }),
    },
]

function baselinePath(name: string): string {
    return repoPath(`${FIXTURES_REL}/${name}.json`)
}

function isRecordMode(): boolean {
    return !isWindowsPlatform() && (magerie.fs?.exists(repoPath(`${FIXTURES_REL}/.record`)) ?? false)
}

describe("video descriptor parity: both engines lower a descriptor the same way (#819)", () => {
    // Pinned outright, not only through a recorded baseline: the export error
    // taxonomy (#449 leg 3) reads this flag on both engines.
    test("a missing video source is flagged; a missing sound is not", () => {
        const lower = (name: string) => {
            const fx = FIXTURES.find(x => x.name === name)!
            return magerie.video._lowerDescriptorCoreForTests(JSON.stringify(fx.desc()), fx.useProxies)
        }
        const names = (paths: string[]) => paths.map(p => p.split(/[\\/]/).pop()).join(",")
        const video = lower("missing-source"), sound = lower("missing-sound-only")
        expect(`${video.ok} ${video.droppedMissingSource} ${names(video.video.map(v => v.path))}`).toBe("true true tiny.mp4")
        expect(`${sound.ok} ${sound.droppedMissingSource} ${names(sound.audio.map(a => a.path))}`).toBe("true false tiny-tone.m4a")
    })

    for (const fx of FIXTURES) {
        test(`${fx.name}, shared core: ${fx.what}`, () => {
            const got = canonical(magerie.video._lowerDescriptorCoreForTests(JSON.stringify(fx.desc()), fx.useProxies))
            const path = baselinePath(fx.name)
            if (isRecordMode()) {
                expect(magerie.fs.writeFile(path, JSON.stringify(got, null, 2) + "\n").ok).toBe(true)
            } else {
                const read = magerie.fs.readFile(path)
                if (!read.ok) throw new Error(`no baseline at ${path}: record it on the Mac (see the header)`)
                expect(diff(JSON.parse(read.value), got).join("\n")).toBe("")
            }
        })
    }

    for (const fx of FIXTURES) {
        test(`${fx.name}, engine matches the core: ${fx.what}`, () => {
            const json = JSON.stringify(fx.desc())
            const lowered = magerie.video._lowerDescriptorForTests(json, fx.useProxies)
            if (!lowered) return skip(missing("descriptor-lowering"))
            const core = magerie.video._lowerDescriptorCoreForTests(json, fx.useProxies)
            expect(diff(canonical(core), canonical(lowered)).join("\n")).toBe("")
        })
    }
})
