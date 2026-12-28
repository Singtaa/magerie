// The mesh pass gives its kept targets back (#1279).
//
// The pass keeps its depth and supersample targets for the next pass at the
// same size, since the editor's viewport renders every camera move. Before
// this they stayed at the last pass's size until a pass of another size: one
// 2048 x 2048 scene.render at its default supersample 2 kept 128 MiB after its
// texture was released, and a 4096 one 512 MiB. A session with nothing on
// screen renders no frames at all, so the keep stayed for good.
//
// Now a kept target no pass drew into for 60 frames (MetalBufferPool's rule)
// is freed at the next frame, and one a pass larger than the window drew into
// (a script's or an export's render) a second after the last such pass, on the
// renderer's own deadline, with no frame. Renders back to back keep their pair
// (option 3). Read with the live-allocation probe (#1276); each bound is half
// the smallest target the step makes.
//
// D3D: each render here is read back, as a script's is, since a queued pass's
// targets neither show nor free. The driver keeps what D3D11 destroys counted
// to the process until a Trim: the large pass's trim gives it back
// (D2DRenderer::TrimReleased), and the 60-frame rule leaves it to the driver.
// So the two 60-frame lines read what the renderer holds, and judge the GPU
// reading on the Mac only. The last test checks the board and a mesh pass
// pixel for pixel after a trim, whose ClearState is on the context D2D shares.

import React from "react"
import { View, Text, Image } from "magerie-react"
import { describeIf, test, expect, skip, missing, settle, wallSleep, readTexture, readRegion, diffPixels, mountTestHarness } from "./framework"
import type { Pixels } from "./framework"
import type { SceneImportResult } from "../src/magerie"
import { Path } from "../src/components"
import { isWindowsPlatform } from "../src/utils"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const WINDOWS = isWindowsPlatform()

const HAS_SCENE = magerie.scene !== undefined && typeof magerie.scene.importGlbAsync === "function" && !!magerie.gpu
const MB = 1048576

const frames = (n: number) => {
    for (let i = 0; i < n; i++) magerie.forceRender()
}
/** `read` run inside a timer `ms` from now: it reads in the service pass the
 *  timer fires in, before that pass serves the renderer's deadline, so what it
 *  sees was freed by an earlier pass. */
const readAt = <T,>(ms: number, read: () => T) => new Promise<T>(done => setTimeout(() => done(read()), ms))
const framesRendered = () => magerie.getActivityCounters()!.framesRendered
/** A 2048 x 2048 render at supersample 2, its output released: its pair, two
 *  4096 x 4096 targets (128 MiB), stays. 2048 x 2048 is more pixels than the
 *  1280 x 800 test window even at 2x (4.19 M against 4.10 M). */
function renderLarge(id: string) {
    const out = magerie.scene!.render(id, { width: 2048, height: 2048 })
    expect(out?.width).toBe(2048)
    thumb(out!.textureId)
    magerie.gpu!.releaseTexture(out!.textureId)
}
/** A 64 x 64 bilinear copy of a render's pixels, read back. */
function thumb(texture: string): Pixels {
    const small = magerie.gpu!.resizeTexture(texture, 64, 64)
    const px = readTexture(small)
    magerie.gpu!.releaseTexture(small)
    return px
}

/** What the window's drawables hold, which the GPU reading leaves out. */
const drawableBytes = (): number => magerie._liveAllocationsForTests?.().drawableBytes ?? 0

/** What the renderer holds of the pass's targets, in bytes. */
const meshBytes = (): number => magerie._meshTargetBytesForTests?.() ?? -1

/** The Metal / VRAM reading after the collector, or -1 with no probe. */
function gpuNow(): number {
    const live = magerie._liveAllocationsForTests
    if (!live) return -1
    magerie.runGC()
    return live().gpuBytes
}

/** The probe once it holds still: three frames and 100 ms, until two
 *  readings in a row are within 0.5 MB (up to 2 s). A Windows run read 125 MB
 *  less 70 frames after a base taken 200 ms after 70 frames. */
async function settledGpu(): Promise<number> {
    let last = gpuNow()
    for (let i = 0; i < 20; i++) {
        frames(3)
        await wallSleep(100)
        const now = gpuNow()
        if (Math.abs(now - last) < MB / 2) return now
        last = now
    }
    return last
}

/** A live scene holding the small made tile, so every pass draws something,
 *  and the renderer cleared of an earlier test's targets: a 16 x 16 pass at
 *  each supersample replaces whatever was kept (a first use of either path
 *  lands before the base), then 70 frames, and the probe held still. */
async function freshScene(): Promise<string> {
    const id = magerie.scene!.create()!
    let result: SceneImportResult | null = null
    magerie.scene!.importGlbAsync(id, madeTileGlb({ full: false, pictureSize: 64 }).bytes, r => { result = r })
    await settle("the small tile's import", () => {
        magerie.forceRender()
        return result !== null
    }, { budgetMs: 30000 })
    const r = result as SceneImportResult | null
    if (r === null || !("facts" in r)) throw new Error(`no facts: ${JSON.stringify(r)}`)
    for (const supersample of [2, 1]) {
        const tiny = magerie.scene!.render(id, { width: 16, height: 16, supersample })
        if (tiny) magerie.gpu!.releaseTexture(tiny.textureId)
    }
    frames(70)
    await settledGpu()
    return id
}

describeIf(HAS_SCENE, "The mesh pass gives its kept targets back (#1279)", () => {
    test("one 2048 x 2048 render frees its targets with no frame after it", async () => {
        if (gpuNow() < 0) return skip(missing("live-allocations"))
        frames(3)
        const id = await freshScene()
        const base = gpuNow()

        // Liveness: the probe sees what the pass makes. Its own output, held,
        // is 16 MiB.
        const held = magerie.scene!.render(id, { width: 2048, height: 2048 })
        expect(held?.width).toBe(2048)
        thumb(held!.textureId)
        const holding = gpuNow()
        magerie.gpu!.releaseTexture(held!.textureId)
        const heldMB = (holding - base) / MB
        expect(heldMB >= 12 ? "the probe sees the render" : `the render moved ${heldMB.toFixed(1)} MB`).toBe("the probe sees the render")

        // No frame from here: the pair (two 4096 x 4096 targets, 128 MiB) goes
        // a second after the pass, and the released output with its work.
        // 2048 x 2048 is more pixels than the 1280 x 800 test window even at
        // 2x (4.19 M against 4.10 M).
        let kept = Infinity
        for (let i = 0; i < 50 && kept >= 8; i++) {
            await wallSleep(100)
            kept = (gpuNow() - base) / MB
        }
        console.log(`[mesh-pass-targets] 2048 render, no frame after: +${kept.toFixed(1)} MB kept (a held output moved ${heldMB.toFixed(1)} MB)`)
        expect(kept < 8 ? "kept under 8 MB" : `kept ${kept.toFixed(0)} MB`).toBe("kept under 8 MB")
        magerie.scene!.release(id)
    })

    test("a window-sized pass's targets free 60 frames after it", async () => {
        if (gpuNow() < 0 || meshBytes() < 0) return skip(missing("live-allocations"))
        frames(3)
        const id = await freshScene()
        const base = gpuNow()
        // A view-sized pass, as the editor's viewport draws: 640 x 400 at
        // supersample 2 keeps two 1280 x 800 targets, 3.9 MiB each. Through
        // scene.render, not a mounted view: a view's first mount also builds
        // the scene's sources on the GPU, which the scene keeps while it lives
        // (4.1 MB for the small tile, freed with the scene), and that would be
        // read as a keep.
        const out = magerie.scene!.render(id, { width: 640, height: 400, supersample: 2 })
        expect(out?.width).toBe(640)
        // Liveness: the renderer holds the pass's two targets.
        const held = meshBytes()
        const passMB = (gpuNow() - base) / MB
        magerie.gpu!.releaseTexture(out!.textureId)
        expect(held).toBe(2 * 1280 * 800 * 4)
        // The window's pool grows here, as it can at any frame (#1426): two
        // drawables held leave the next frame none free. The probe leaves the
        // pool out; when it counted it, a nightly read one drawable (15.6 MiB)
        // as this pass's kept targets. The pool grows only while it has room,
        // so this logs the growth and does not judge it.
        const pool = drawableBytes()
        magerie._holdDrawablesForTests?.(2)
        frames(1)
        magerie._holdDrawablesForTests?.(0)
        const poolMB = (drawableBytes() - pool) / MB
        frames(70)
        const left = meshBytes()
        const kept = (await settledGpu() - base) / MB
        console.log(`[mesh-pass-targets] 640 x 400 pass at supersample 2: held ${(held / MB).toFixed(1)} MB, then 70 frames with no pass: holds ${(left / MB).toFixed(1)} MB; GPU +${kept.toFixed(1)} MB (the pass moved it ${passMB.toFixed(1)} MB; the window's pool grew ${poolMB.toFixed(1)} MB)`)
        expect(left).toBe(0)
        // Metal frees what the renderer lets go, so its reading agrees. D3D's
        // driver keeps it for the process: logged above, not judged.
        if (!WINDOWS) {
            expect(passMB >= 6 ? "the probe sees the pass" : `the pass moved ${passMB.toFixed(1)} MB`).toBe("the probe sees the pass")
            expect(kept < 2 ? "kept under 2 MB" : `kept ${kept.toFixed(1)} MB`).toBe("kept under 2 MB")
        }
        magerie.scene!.release(id)
    })

    test("large renders back to back keep their pair, and one trim follows the last", async () => {
        if (gpuNow() < 0) return skip(missing("live-allocations"))
        frames(3)
        const id = await freshScene()
        const base = gpuNow()
        const kept = () => (gpuNow() - base) / MB
        const before = framesRendered()
        // Four renders 300 ms apart, with no frame: each finds the pair the one
        // before kept (it never went between them), and each moves the one trim
        // on, so the pair is still there after the first render's second is up.
        const between: number[] = []
        renderLarge(id)
        for (let i = 0; i < 3; i++) {
            between.push(await readAt(300, kept))
            renderLarge(id)
        }
        const [afterFirstSecond, gone] = await Promise.all([readAt(600, kept), readAt(1300, kept)])
        const drawn = framesRendered() - before
        console.log(`[mesh-pass-targets] 4 large renders 300 ms apart: kept ${between.map(v => v.toFixed(0)).join(", ")} MB between, ${afterFirstSecond.toFixed(0)} MB 600 ms after the last, +${gone.toFixed(1)} MB 1300 ms after it; ${drawn} frames drawn`)
        expect(between.every(v => v >= 100) ? "kept between renders" : `kept ${between.map(v => v.toFixed(0)).join(", ")} MB`).toBe("kept between renders")
        expect(afterFirstSecond >= 100 ? "the trim moved on" : `kept ${afterFirstSecond.toFixed(0)} MB`).toBe("the trim moved on")
        expect(gone < 8 ? "gone within 1.5 s of the last" : `kept ${gone.toFixed(0)} MB`).toBe("gone within 1.5 s of the last")
        expect(drawn).toBe(0)
        magerie.scene!.release(id)
    })

    test("a large pass at its trim's moment keeps what it draws", async () => {
        if (gpuNow() < 0) return skip(missing("live-allocations"))
        frames(3)
        const id = await freshScene()
        const base = gpuNow()
        const kept = () => (gpuNow() - base) / MB
        // The same render three times: the first; one in a timer set just before
        // it, due a few ms before the first's trim (the loop wakes for it, and
        // in a pass timers run before the renderer's deadline); and one 1100 ms
        // after that, once its trim has run. Each must draw the same pixels and
        // keep its pair for its own second. A pass and a trim never overlap: both
        // run on the main thread, and the trim only between passes.
        const draw = () => {
            const out = magerie.scene!.render(id, { width: 2048, height: 2048 })
            expect(out?.width).toBe(2048)
            const px = thumb(out!.textureId)
            magerie.gpu!.releaseTexture(out!.textureId)
            return px
        }
        const atTrimRead = readAt(1000, () => ({ before: kept(), px: draw(), after: kept() }))
        const reference = draw()
        const atTrim = await atTrimRead
        const afterTrim = await readAt(1100, () => ({ before: kept(), px: draw(), after: kept() }))
        const gone = await readAt(1300, kept)
        const diff = (px: Pixels) => diffPixels(px, reference).maxDelta
        console.log(`[mesh-pass-targets] a pass just before its trim: found ${atTrim.before.toFixed(0)} MB, held ${atTrim.after.toFixed(0)} MB, diff ${diff(atTrim.px)}; after its trim: found ${afterTrim.before.toFixed(0)} MB, held ${afterTrim.after.toFixed(0)} MB, diff ${diff(afterTrim.px)}; +${gone.toFixed(1)} MB 1300 ms later`)
        expect(diff(atTrim.px)).toBeLessThanOrEqual(1)
        expect(diff(afterTrim.px)).toBeLessThanOrEqual(1)
        expect(atTrim.before >= 100 ? "found its pair" : `found ${atTrim.before.toFixed(0)} MB`).toBe("found its pair")
        expect(atTrim.after >= 100 ? "held" : `held ${atTrim.after.toFixed(0)} MB`).toBe("held")
        expect(afterTrim.before < 8 ? "its trim ran" : `found ${afterTrim.before.toFixed(0)} MB`).toBe("its trim ran")
        expect(afterTrim.after >= 100 ? "held" : `held ${afterTrim.after.toFixed(0)} MB`).toBe("held")
        expect(gone < 8 ? "gone" : `kept ${gone.toFixed(0)} MB`).toBe("gone")
        magerie.scene!.release(id)
    })

    test("a supersample-1 pass after a supersample-2 one keeps its depth only", async () => {
        if (gpuNow() < 0 || meshBytes() < 0) return skip(missing("live-allocations"))
        frames(3)
        const id = await freshScene()
        const base = gpuNow()
        // 640 x 400 at supersample 2: a 1280 x 800 depth and supersample
        // target, 3.9 MiB each. Then 1280 x 800 at supersample 1 every frame:
        // the same depth, and no supersample target.
        const first = magerie.scene!.render(id, { width: 640, height: 400, supersample: 2 })
        expect(first?.width).toBe(640)
        magerie.gpu!.releaseTexture(first!.textureId)
        // Liveness: both targets, before the supersample-1 passes.
        const both = meshBytes()
        for (let i = 0; i < 70; i++) {
            const out = magerie.scene!.render(id, { width: 1280, height: 800, supersample: 1 })
            magerie.gpu!.releaseTexture(out!.textureId)
            magerie.forceRender()
        }
        const left = meshBytes()
        const kept = (await settledGpu() - base) / MB
        console.log(`[mesh-pass-targets] supersample 2 then 70 frames of supersample 1: held ${(both / MB).toFixed(1)} MB, then ${(left / MB).toFixed(1)} MB; GPU +${kept.toFixed(1)} MB`)
        expect(both).toBe(2 * 1280 * 800 * 4)
        expect(left === 1280 * 800 * 4 ? "the depth target only" : `holds ${(left / MB).toFixed(1)} MB`).toBe("the depth target only")
        if (!WINDOWS) expect(kept >= 2 && kept < 6 ? "the depth target only" : `kept ${kept.toFixed(1)} MB`).toBe("the depth target only")
        magerie.scene!.release(id)
    })

    test("after a large pass's trim, the board and a mesh pass draw as before", { timeout: 60000 }, async () => {
        if (meshBytes() < 0) return skip(missing("live-allocations"))
        frames(3)
        const id = await freshScene()
        // A mesh render on the board (D2D draws the bitmap), and D2D's own
        // paths beside it: a fill, a rounded border, text, a glow (raw D3D11)
        // and a filled path (the tessellated mesh, raw D3D11).
        const shown = magerie.scene!.render(id, { width: 96, height: 96 })!
        mountTestHarness(
            <View testID="trim-board" style={{ position: "absolute", left: 0, top: 0, width: 400, height: 140, backgroundColor: "#20242c" }}>
                <Image textureId={shown.textureId} resizeMode="stretch" style={{ position: "absolute", left: 10, top: 10, width: 96, height: 96 }} />
                <View style={{ position: "absolute", left: 120, top: 14, width: 80, height: 50, borderRadius: 10, borderWidth: 3, borderColor: "#e0b040", backgroundColor: "#3060c0" }} />
                <View style={{ position: "absolute", left: 220, top: 20, width: 40, height: 40, borderRadius: 8, backgroundColor: "#c04060", glow: { radius: 10, color: "#ff8040" } }} />
                <Path d="M 290 20 L 380 40 L 330 110 Z" style={{ position: "absolute", left: 0, top: 0, fill: "#60d090" }} />
                <Text style={{ position: "absolute", left: 120, top: 80, fontSize: 17, color: "#ffffff" }}>Trim 1279</Text>
            </View>,
        )
        frames(5)
        const small = () => {
            const out = magerie.scene!.render(id, { width: 256, height: 256 })
            expect(out?.width).toBe(256)
            const px = readTexture(out!.textureId)
            magerie.gpu!.releaseTexture(out!.textureId)
            return px
        }
        const boardRef = readRegion("trim-board")
        const meshRef = small()
        const changed = (a: Pixels, b: Pixels) => diffPixels(a, b, 1).count
        // Liveness: both references show something, or every comparison
        // below passes on two blank reads. The share unlike the corner pixel.
        const inked = (px: Pixels) => {
            const c = px.at(0, 0)
            let n = 0
            for (let y = 0; y < px.height; y++) {
                for (let x = 0; x < px.width; x++) {
                    const q = px.at(x, y)
                    if (Math.abs(q.r - c.r) + Math.abs(q.g - c.g) + Math.abs(q.b - c.b) + Math.abs((q.a ?? 255) - (c.a ?? 255)) > 24) n++
                }
            }
            return n / (px.width * px.height)
        }
        const boardInk = inked(boardRef)
        const meshInk = inked(meshRef)
        expect(boardInk >= 0.15 ? "the board drew" : `the board is ${(boardInk * 100).toFixed(1)}% ink`).toBe("the board drew")
        expect(meshInk >= 0.05 ? "the mesh pass drew" : `the mesh pass is ${(meshInk * 100).toFixed(1)}% ink`).toBe("the mesh pass drew")
        // A large pass, then its trim with no frame: only the deadline frees
        // the pair with no frame drawn (the 60-frame rule needs frames).
        const trimmed = async (label: string) => {
            const before = framesRendered()
            renderLarge(id)
            const pair = meshBytes()
            let waited = 0
            while (meshBytes() > 0 && waited < 3000) {
                await wallSleep(50)
                waited += 50
            }
            const drawn = framesRendered() - before
            expect(pair >= 128 * MB ? `${label}: the pair held` : `${label}: held ${(pair / MB).toFixed(0)} MB`).toBe(`${label}: the pair held`)
            expect(meshBytes() === 0 ? `${label}: trimmed` : `${label}: holds ${(meshBytes() / MB).toFixed(0)} MB after 3 s`).toBe(`${label}: trimmed`)
            expect(drawn === 0 ? `${label}: no frame` : `${label}: ${drawn} frames`).toBe(`${label}: no frame`)
        }
        // The mesh pass first after the trim, then the board.
        await trimmed("mesh first")
        const meshA = changed(small(), meshRef)
        const boardA = changed(readRegion("trim-board"), boardRef)
        // The board first, then the mesh pass.
        await trimmed("board first")
        const boardB = changed(readRegion("trim-board"), boardRef)
        const meshB = changed(small(), meshRef)
        console.log(`[mesh-pass-targets] after a trim, pixels off by more than 1: mesh first: mesh ${meshA}, board ${boardA}; board first: board ${boardB}, mesh ${meshB} (of ${meshRef.width * meshRef.height} and ${boardRef.width * boardRef.height}, ${(meshInk * 100).toFixed(0)}% and ${(boardInk * 100).toFixed(0)}% ink)`)
        expect([meshA, boardA, boardB, meshB]).toEqual([0, 0, 0, 0])
        magerie.gpu!.releaseTexture(shown.textureId)
        magerie.scene!.release(id)
    })
})
