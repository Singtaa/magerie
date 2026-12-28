// Transform keyframes (#448 L1b) - full snapshots at clip-relative t, lerp
// between, hold outside; keys REPLACE the static transform. THE RULE: with
// keys, the Transform sliders + Monitor gizmo write a key at the playhead.
// The pixel e2e drives the REAL custom compositor: keyed x motion slides the
// frame across playback.

import React from "react"
import { skip, describe, test, expect, mountTestHarness, click, rightClick, dragFromTo, getRect, elementExists, advanceFrames, getText, settle, wallSleep, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { isWindowsPlatform } from "../src/utils"
import {
    transformAtTime, setTransformKeyAt, removeTransformKey, clearTransformKeys,
    splitClipAt, setClipSpeed, findClip,
} from "../src/video"
import type { TimelineClip, TimelineTrack } from "../src/video"
import type { Graph } from "../src/node-graph/types"

async function pollUntil(check: () => boolean, timeoutMs = 8000): Promise<boolean> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > timeoutMs) return false
        await wallSleep(10)
    }
    return true
}
function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol

/** Vertical offset of a button's rendered INK from its box center, in px.
 *  Scans the framebuffer for bright (text-colored) pixels row by row. */
export function inkCenterOffset(testId: string): number {
    magerie.forceRender()
    const b = getRect(testId)
    let first = -1
    let last = -1
    for (let y = 1; y < Math.round(b.height) - 1; y++) {
        for (let x = 2; x < Math.round(b.width) - 2; x++) {
            const px = magerie.readPixel(Math.round(b.x) + x, Math.round(b.y) + y)
            if (px && px.r + px.g + px.b > 350) {
                if (first < 0) first = y
                last = y
                break
            }
        }
    }
    if (first < 0) return Number.POSITIVE_INFINITY   // no ink found at all
    return (first + last) / 2 - b.height / 2
}

describe("Transform keys (#448): evaluator + ops", () => {
    const base = () => [{ clips: [tclip("c1", 0, 4)] }] as TimelineTrack[]

    test("evaluator: static fallback, hold outside, lerp between", () => {
        const flat = tclip("x", 0, 4, { transform: { x: 0.3 } })
        expect(transformAtTime(flat, 2).x).toBe(0.3)
        expect(transformAtTime(flat, 2).scale).toBe(1)
        const keyed = tclip("x", 0, 4, { transformKeys: [
            { t: 1, x: -0.5, y: 0, scale: 1, rotation: 0, opacity: 1 },
            { t: 3, x: 0.5, y: 0, scale: 2, rotation: 90, opacity: 0.5 },
        ] })
        expect(transformAtTime(keyed, 0).x).toBe(-0.5)         // hold before
        expect(transformAtTime(keyed, 4).scale).toBe(2)        // hold after
        const mid = transformAtTime(keyed, 2)
        expect(near(mid.x, 0)).toBe(true)
        expect(near(mid.scale, 1.5)).toBe(true)
        expect(near(mid.rotation, 45)).toBe(true)
        expect(near(mid.opacity, 0.75)).toBe(true)
    })

    test("setTransformKeyAt snapshots + merges overrides; same-t updates; remove last clears", () => {
        let t = setTransformKeyAt(base(), "c1", 1)!                       // snapshot identity
        t = setTransformKeyAt(t, "c1", 3, { x: 0.5 })!                    // snapshot + override
        const keys = findClip(t, "c1")!.clip.transformKeys!
        expect(keys.length).toBe(2)
        expect(keys[1].x).toBe(0.5)
        expect(keys[1].scale).toBe(1)                                      // snapshot filled the rest
        t = setTransformKeyAt(t, "c1", 3.002, { x: -0.25 })!               // 5 ms update window
        expect(findClip(t, "c1")!.clip.transformKeys!.length).toBe(2)
        expect(near(findClip(t, "c1")!.clip.transformKeys![1].x, -0.25)).toBe(true)
        t = removeTransformKey(t, "c1", 1)!
        t = removeTransformKey(t, "c1", 0)!
        expect(findClip(t, "c1")!.clip.transformKeys).toBe(undefined)
        expect(clearTransformKeys(t, "c1")).toBe(null)                     // already clear
    })

    test("split preserves the motion exactly; speed rescales key times", () => {
        let t = setTransformKeyAt(base(), "c1", 1, { x: -0.5 })!
        t = setTransformKeyAt(t, "c1", 3, { x: 0.5 })!
        const orig = findClip(t, "c1")!.clip
        const split = splitClipAt(t, "c1", 2)!
        const first = findClip(split, "c1")!.clip
        const second = split[0].clips[1]
        for (const tt of [0, 1, 1.9]) {
            expect(near(transformAtTime(first, tt).x, transformAtTime(orig, tt).x, 1e-3)).toBe(true)
        }
        for (const tt of [0.1, 1, 2]) {
            expect(near(transformAtTime(second, tt).x, transformAtTime(orig, 2 + tt).x, 1e-3)).toBe(true)
        }
        const fast = setClipSpeed(t, "c1", 2)!    // duration 4 -> 2
        const keys = findClip(fast, "c1")!.clip.transformKeys!
        expect(near(keys[0].t, 0.5)).toBe(true)
        expect(near(keys[1].t, 1.5)).toBe(true)
    })
})

// UI: THE RULE + ticks

function keyGraph(): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width: 520, height: 260,
            label: "Video Timeline",
            inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: {
                width: 1280, height: 720, fps: 30,
                tracks: [{ clips: [tclip("c1", 0, 4)] }],
            } as unknown as Record<string, unknown>,
        }],
        connections: [],
    }
}
const keysDebug = () => getText("timeline-debug-tkeys-vt1")

describe("Transform keys (#448): Inspector flow + ticks", () => {
    test("arm at playhead, X slider writes a key at the playhead, tick right-click deletes, clear", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<NodeGraphWithProviders initialGraph={keyGraph()} />)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 8000 })
        expect(keysDebug()).toBe("none")

        click("timeline-clip-c1")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-tkey-vt1')", () => elementExists("timeline-inspector-tkey-vt1"), { budgetMs: 8000 })

        // Diamond-plus INK is vertically centered in its button. Pinned via
        // readPixel, not box rects: the original bug was a symbol-font
        // fallback glyph whose ink sat ~3px low inside a perfectly centered
        // text box (user-reported twice; the box assertion passed wrongly).
        expect(Math.abs(inkCenterOffset("timeline-inspector-tkey-vt1")) <= 1.5).toBe(true)

        // Arm: snapshot the identity transform at playhead 0.
        click("timeline-inspector-tkey-vt1")
        expect(keysDebug()).toBe("c1:0.00@0.00")

        // Move the playhead mid-timeline, then drag the X slider right: with
        // keys present it writes a SECOND key at the playhead (THE RULE).
        click("timeline-ruler-vt1")
        await settle("the playhead past 0.3 s", () => parseFloat(getText("timeline-debug-playhead-vt1")) > 0.3, { budgetMs: 8000 })
        const sx = getRect("timeline-inspector-tx-vt1")
        dragFromTo(sx.x + sx.width / 2, sx.y + sx.height / 2, sx.x + sx.width * 0.9, sx.y + sx.height / 2)
        const two = keysDebug()
        expect(two.includes("+")).toBe(true)                                  // two keys
        expect(parseFloat(two.split("+")[1].split("@")[1]) > 0).toBe(true)    // x moved right

        // Ticks: the mid-clip key renders on the pill; right-click deletes it.
        expect(elementExists("timeline-tkey-c1-1")).toBe(true)
        rightClick("timeline-tkey-c1-1")
        expect(keysDebug().includes("+")).toBe(false)

        // Clear from the Inspector header.
        expect(elementExists("timeline-inspector-tkeyclear-vt1")).toBe(true)
        click("timeline-inspector-tkeyclear-vt1")
        expect(keysDebug()).toBe("none")
    })
})

// Pixel e2e: keyed motion through the REAL compositor
// Solid red source, x keyed -0.25 -> +0.25 across 2 s. Early frames sit LEFT
// (right edge shows background), late frames sit RIGHT, and the midpoint is
// centered - proving the per-frame interpolation, not just endpoint state.
// Runs on both engines (Apple custom compositor + Windows BlitClipTransform);
// R_OFF handles the BGRA channel offset on the Windows readback.

const EW = 64
// Both dimensions are multiples of 16 so the H.264 decoder returns the authored
// raster exactly. A non-macroblock height (e.g. 36) decodes PADDED to 48 on the
// Windows MF decoder, which then aspect-fits to a letterboxed 48px width - the
// centered midpoint would land x=56 on the letterbox edge (a fixture artifact,
// not a compositor bug). 48 fills the frame edge-to-edge on both engines.
const EH = 48
const EFPS = 8
const R_OFF = isWindowsPlatform() ? 0 : 2
const redOf = (data: Uint8Array, width: number, x: number, y: number) => data[(y * width + x) * 4 + R_OFF]

const writeSolidRed = (path: string, seconds: number) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: seconds * EFPS })

// Sample the composited red row at a SETTLED frame: seek a paused session, wait
// for the composite THIS SEEK produced, then wait for the readback to settle on
// it. Returns red at x=8 (left) and x=56 (right) from one frame so both come
// from the same time.
//
// #671: the three samples share one session, so the texture holds the
// PREVIOUS sample's frame, and `status.time` (the player's position) reaches
// the sought time as soon as the AVPlayer seek lands, before any frame for it
// is decoded and copied in. "Time matches AND the pixels stopped changing" was
// satisfied by the stale frame (nothing changes it), so the test asserted the
// previous sample's pixels (`late.l < 60` reading the t=0.12 frame's left-red
// 183) and failed in ~300 ms with "Expected false to be true". On a quiet
// machine the margin was exactly ONE composite; under load the new frame
// lands one poll later and the gate closes on the stale one.
//
// So the wait is on `composeCount`, which the engine grows per composite for
// exactly this ("letting a pixel test wait for the composite it asked for"),
// read BEFORE the seek; the sample is trusted only once it has moved. A
// paused session makes no buffers of its own and the previous sample returned
// only once its readback settled, so a moved count means the frame for THIS
// position.
//
// BOTH gates stay, because the count means different things per engine: on
// Mac it grows when the frame reaches the texture; on Windows when the DECODE
// THREAD finishes a CPU composite, one stage before App::Update's video Tick
// uploads it, so there the count proves the frame exists and the stability
// gate proves it arrived. Each poll still pumps frames (advanceFrames ->
// App::Update -> video Tick) to drive that second stage.
async function sampleRedLRAt(sid: string, t: number): Promise<{ l: number; r: number } | null> {
    const pre = magerie.video.getStatus(sid)
    if (!pre || pre.composeCount === undefined) {
        // Liveness gate: without the count this helper silently degrades to the
        // stale-frame race above, and would go green by reading the last
        // sample's pixels. Say so instead.
        throw new Error(
            `sampleRedLRAt(${t}): engine reported no composeCount (session=${!!pre}).` +
            ` That count is what ties a sample to its own seek (#671).`,
        )
    }
    const ccBeforeSeek = pre.composeCount
    magerie.video.seek(sid, t)
    let out: { l: number; r: number } | null = null
    let prevL = -1, prevR = -1, stable = 0
    await pollUntil(() => {
        advanceFrames(2)   // pump App::Update -> video Tick (CPU frame -> texture)
        const s = magerie.video.getStatus(sid)
        if (!s || !s.textureId || Math.abs((s.time ?? -1) - t) > 0.02) return false
        // The frame for this seek has been composited, not just asked for.
        if ((s.composeCount ?? 0) <= ccBeforeSeek) return false
        const rb = magerie.gpu?.readbackTexture(s.textureId)
        if (!rb || rb.width !== EW) return false
        let any = false
        for (let px = 4; px < EW; px += 8) if (redOf(rb.data, rb.width, px, 18) > 100) { any = true; break }
        if (!any) return false
        const l = redOf(rb.data, rb.width, 8, 18)
        const r = redOf(rb.data, rb.width, 56, 18)
        if (Math.abs(l - prevL) <= 4 && Math.abs(r - prevR) <= 4) stable++
        else stable = 0
        prevL = l; prevR = r
        if (stable >= 2) { out = { l, r }; return true }
        return false
    })
    return out
}

describe("Transform keys (#448): compositor interpolation e2e (pixels)", () => {
    test("keyed x motion slides the frame: left-red first, right-red last, centered mid", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tkeys-448")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`), 2)
        expect(srcPath.length > 0).toBe(true)
        const desc = JSON.stringify({
            schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 2,
            tracks: [{ clips: [{
                sourceRef: { path: srcPath, guid: "gK" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1,
                transformKeys: [
                    { t: 0, x: -0.25, y: 0, scale: 1, rotation: 0, opacity: 1 },
                    { t: 2, x: 0.25, y: 0, scale: 1, rotation: 0, opacity: 1 },
                ],
            }] }],
        })
        const sid = magerie.video.createSession(desc)
        expect(sid.length > 0).toBe(true)
        // Assert through a verdict STRING so a failure carries the pixels it
        // measured. A bare `expect(false).toBe(true)` is what made this test's
        // flakes cost a suite run each to diagnose (#671) - the numbers are the
        // whole difference between "the compositor is wrong", "the sample came
        // from the wrong frame" and "no frame ever arrived".
        const verdict = (
            label: string,
            s: { l: number; r: number } | null,
            ok: (v: { l: number; r: number }) => boolean,
        ): string =>
            s === null ? `${label}: no settled sample - the poll expired`
                : ok(s) ? `${label}: ok`
                : `${label}: wrong pixels l=${s.l} r=${s.r}`
        try {
            // t~0: image shifted LEFT 25% -> left red, right background.
            const early = await sampleRedLRAt(sid, 0.12)
            expect(verdict("t=0.12 left-red", early, (v) => v.l > 120 && v.r < 60))
                .toBe("t=0.12 left-red: ok")
            // t~end: shifted RIGHT -> mirror image.
            const late = await sampleRedLRAt(sid, 1.88)
            expect(verdict("t=1.88 right-red", late, (v) => v.l < 60 && v.r > 120))
                .toBe("t=1.88 right-red: ok")
            // Midpoint: centered -> both red (the interpolation itself).
            const mid = await sampleRedLRAt(sid, 1.0)
            expect(verdict("t=1.0 centered", mid, (v) => v.l > 120 && v.r > 120))
                .toBe("t=1.0 centered: ok")
        } finally {
            magerie.video.destroySession(sid)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })

    // Export path (not just preview): the same keyed motion must survive an
    // encode. Export the keyed composition, then thumbnail the EXPORTED file at
    // an early + a late time and assert the red block moved LEFT -> RIGHT. This
    // exercises the export compositor loop (BlitActiveClip in the export path),
    // guaranteeing preview == export for keyed clips.
    test("keyed x motion survives EXPORT: left-red early, right-red late", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tkeys-448-export")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-src-${Date.now()}.mp4`), 2)
        expect(srcPath.length > 0).toBe(true)
        const out = magerie.fs.join(dir, `keyed-export-${Date.now()}.mp4`)
        magerie.fs.delete(out)
        const desc = JSON.stringify({
            schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 2,
            tracks: [{ clips: [{
                sourceRef: { path: srcPath, guid: "gK" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1,
                transformKeys: [
                    { t: 0, x: -0.25, y: 0, scale: 1, rotation: 0, opacity: 1 },
                    { t: 2, x: 0.25, y: 0, scale: 1, rotation: 0, opacity: 1 },
                ],
            }] }],
        })
        // Read the exported file's red value at (x,18) at time t via a thumbnail.
        // NOTE: thumbnail textures are uploaded from CPU RGBA on BOTH engines,
        // so red is at byte offset 0 here - unlike Mac video-SESSION textures
        // (BGRA, offset 2, what redOf/R_OFF handles). Debugged the hard way:
        // reading offset 2 returns the blue channel (~3 on a pure-red frame),
        // which looks exactly like a black export.
        const sampleExported = async (tSec: number, x: number): Promise<number | null> => {
            let thumb: Parameters<Parameters<typeof magerie.video.thumbnail>[3]>[0] | undefined
            magerie.video.thumbnail(out, tSec, EW, (r) => { thumb = r })
            await settle("the thumbnail", () => thumb !== undefined, { budgetMs: 8000 })
            if (!thumb) return null
            const rb = magerie.gpu!.readbackTexture(thumb.textureId)
            magerie.gpu!.releaseTexture(thumb.textureId)
            if (!rb || rb.width !== EW) return null
            return rb.data[(18 * rb.width + x) * 4]
        }
        try {
            let done = false
            let result = ""
            magerie.video.exportComposition(desc,
                JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out,
                () => {}, (p) => { result = p; done = true })
            await settle("exportComposition to finish", () => done, { budgetMs: 20000 })
            expect(result).toBe(out)

            // Early frame: image shifted LEFT -> left red, right background.
            const earlyL = await sampleExported(0.12, 8)
            const earlyR = await sampleExported(0.12, 56)
            expect(earlyL !== null && earlyL > 120).toBe(true)
            expect(earlyR !== null && earlyR < 60).toBe(true)
            // Late frame: shifted RIGHT -> mirror.
            const lateL = await sampleExported(1.88, 8)
            const lateR = await sampleExported(1.88, 56)
            expect(lateL !== null && lateL < 60).toBe(true)
            expect(lateR !== null && lateR > 120).toBe(true)
        } finally {
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
            try { magerie.fs.delete(out) } catch { /* temp sweep */ }
        }
    })
})
