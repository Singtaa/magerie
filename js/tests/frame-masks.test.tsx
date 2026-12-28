// Frame layer masks (#637 P6a): the GPU compositor path.
//
// A mask clips a GROUP of members, not a member: the group renders to its own
// texture, the combined mask coverage modulates its alpha, and the result
// composites into the frame. These pins hold the pieces that are easy to get
// silently wrong - coverage semantics (the mask texture's LUMINANCE is the
// coverage, which is what `gpu.applyMask` reads), the combine modes, and the
// fact that a mask is animated geometry like any member (it morphs with the
// `anchors` channel and rides the layer's transform).
//
// Every "this is masked away" assertion is preceded by the same frame WITHOUT
// the mask, so a pin can never pass because nothing painted at all.

import { describeIf, test, expect, readTexture } from "./framework"
import type { Pixels } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import type { FrameMember, FrameMemberMask } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"

const W = 100, H = 100

/** An axis-aligned rectangle as frame member anchors (straight segments). */
function rectAnchors(x: number, y: number, w: number, h: number) {
    return [
        { x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: x + w, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: x + w, y: y + h, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x, y: y + h, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    ]
}

function member(id: string, x: number, y: number, w: number, h: number, fill: string, extra: Partial<FrameMember> = {}): FrameMember {
    return {
        id,
        anchors: rectAnchors(x, y, w, h),
        closed: true,
        style: { fill, stroke: "none", strokeWidth: 0 },
        pivot: { x: x + w / 2, y: y + h / 2 },
        ...extra,
    }
}

function mask(id: string, x: number, y: number, w: number, h: number, extra: Partial<FrameMemberMask> = {}): FrameMemberMask {
    return { id, anchors: rectAnchors(x, y, w, h), closed: true, mode: "add", ...extra }
}

const BASE = {
    width: W, height: H, backgroundColor: "transparent",
    clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [],
}

/** Raster a frame and read it back. Caller releases nothing: the helper does. */
async function raster(gpu: ReturnType<typeof createGPUContext>, params: Record<string, unknown>) {
    const res = await vectorFrameNode.execute(params as never, createMockContext({ gpu: gpu! }))
    const out = res[0].output
    const tex = out.type === "image" && out.handle.isGPU ? out.handle.textureId : null
    expect(tex !== null).toBe(true)
    const px = readTexture(tex!)!
    gpu!.releaseTexture(tex!)
    return px
}

describeIf(isGPUAvailable(), "frame layer masks (#637 P6a)", () => {
    test("a mask clips its group: inside stays, outside goes (with the unmasked control)", async () => {
        const gpu = createGPUContext()!
        // One member covering the whole frame; the mask covers the top-left quarter.
        const unmasked = await raster(gpu, { ...BASE, _members: [member("m1", 0, 0, W, H, "#ff0000")] })
        // Liveness: without a mask BOTH probes are painted, so the masked run
        // below cannot pass by painting nothing.
        expect(unmasked.at(20, 20).a).toBeGreaterThan(250)
        expect(unmasked.at(80, 80).a).toBeGreaterThan(250)

        const masked = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#ff0000", { masks: [mask("k1", 0, 0, 50, 50)], maskGroupId: "g1" })],
        })
        const inside = masked.at(20, 20)
        const outside = masked.at(80, 80)
        expect(inside.a).toBeGreaterThan(250)
        expect(inside.r).toBeGreaterThan(250)
        expect(outside.a).toBeLessThan(5)
    })

    test("an inverted mask keeps what a plain one drops", async () => {
        const gpu = createGPUContext()!
        const plain = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#00ff00", { masks: [mask("k1", 0, 0, 50, 50)], maskGroupId: "g1" })],
        })
        expect(plain.at(20, 20).a).toBeGreaterThan(250)
        expect(plain.at(80, 80).a).toBeLessThan(5)

        const inv = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#00ff00", { masks: [mask("k1", 0, 0, 50, 50, { inverted: true })], maskGroupId: "g1" })],
        })
        expect(inv.at(20, 20).a).toBeLessThan(5)
        expect(inv.at(80, 80).a).toBeGreaterThan(250)
    })

    test("mask opacity scales the coverage, it does not gate it", async () => {
        const gpu = createGPUContext()!
        const half = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#ffffff", { masks: [mask("k1", 0, 0, 50, 50, { opacity: 0.5 })], maskGroupId: "g1" })],
        })
        const inside = half.at(20, 20)
        // Coverage 0.5 -> the member comes through at half alpha, not all or nothing.
        expect(inside.a).toBeGreaterThan(100)
        expect(inside.a).toBeLessThan(160)
        expect(half.at(80, 80).a).toBeLessThan(5)
    })

    test("subtract cuts a hole in the accumulated coverage", async () => {
        const gpu = createGPUContext()!
        const add = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#ff00ff", { masks: [mask("k1", 0, 0, 80, 80)], maskGroupId: "g1" })],
        })
        // Liveness: the add-only mask paints the spot the subtract will remove.
        expect(add.at(30, 30).a).toBeGreaterThan(250)

        const holed = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#ff00ff", {
                masks: [mask("k1", 0, 0, 80, 80), mask("k2", 20, 20, 30, 30, { mode: "subtract" })],
                maskGroupId: "g1",
            })],
        })
        expect(holed.at(30, 30).a).toBeLessThan(5)   // inside the hole
        expect(holed.at(65, 65).a).toBeGreaterThan(250) // still inside the add mask
        expect(holed.at(90, 90).a).toBeLessThan(5)   // outside both
    })

    test("intersect keeps only the overlap", async () => {
        const gpu = createGPUContext()!
        const px = await raster(gpu, {
            ...BASE,
            _members: [member("m1", 0, 0, W, H, "#00ffff", {
                masks: [mask("k1", 0, 0, 60, 60), mask("k2", 40, 40, 60, 60, { mode: "intersect" })],
                maskGroupId: "g1",
            })],
        })
        expect(px.at(50, 50).a).toBeGreaterThan(250) // in both
        expect(px.at(20, 20).a).toBeLessThan(5)      // only in the first
        expect(px.at(80, 80).a).toBeLessThan(5)      // only in the second
    })

    test("the mask clips the whole GROUP, and members outside it are untouched", async () => {
        const gpu = createGPUContext()!
        const px = await raster(gpu, {
            ...BASE,
            _members: [
                // Two members share one mask group: both are clipped by it.
                member("a", 0, 0, 50, H, "#ff0000", { masks: [mask("k1", 0, 0, W, 50)], maskGroupId: "g1" }),
                member("b", 50, 0, 50, H, "#00ff00", { masks: [mask("k1", 0, 0, W, 50)], maskGroupId: "g1" }),
                // A third member is in no group and must survive intact.
                member("c", 0, 80, W, 20, "#0000ff"),
            ],
        })
        expect(px.at(25, 25).a).toBeGreaterThan(250)  // member a, above the mask edge
        expect(px.at(75, 25).a).toBeGreaterThan(250)  // member b, above the mask edge
        expect(px.at(25, 65).a).toBeLessThan(5)       // member a, below it: clipped
        const unmaskedMember = px.at(25, 90)
        expect(unmaskedMember.a).toBeGreaterThan(250)           // member c: never masked
        expect(unmaskedMember.b).toBeGreaterThan(250)
    })

    test("a mask is animated geometry: the morph channel moves its coverage", async () => {
        const gpu = createGPUContext()!
        // The mask starts as the top-left quarter and morphs to the full frame.
        // Delta layout must match the base anchor count (the #636 layout guard).
        const grow = [
            { x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 50, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 50, y: 50, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 0, y: 50, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ]
        const params = (playhead: number) => ({
            ...BASE,
            keyframes: {
                fps: 30, duration: 1, playhead,
                tracks: { k1: { anchors: [{ t: 0, v: [] }, { t: 1, v: grow }] } },
            },
            _members: [member("m1", 0, 0, W, H, "#ffffff", { masks: [mask("k1", 0, 0, 50, 50)], maskGroupId: "g1" })],
        })
        const atStart = await raster(gpu, params(0))
        const atEnd = await raster(gpu, params(1))
        // Liveness: at t=0 the far corner is outside the mask.
        expect(atStart.at(80, 80).a).toBeLessThan(5)
        expect(atStart.at(20, 20).a).toBeGreaterThan(250)
        // Grown: the same corner is now covered.
        expect(atEnd.at(80, 80).a).toBeGreaterThan(250)
    })

    test("a mask rides the layer transform, so an animated layer keeps its own mask", async () => {
        const gpu = createGPUContext()!
        // Mask over the top-left quarter, translated right by 50 at t=1. The
        // member fills the frame, so only the mask decides what shows.
        const params = (playhead: number) => ({
            ...BASE,
            keyframes: {
                fps: 30, duration: 1, playhead,
                tracks: {
                    k1: {
                        pivot: { x: 25, y: 25 },
                        translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 50, y: 0 } }],
                    },
                },
            },
            _members: [member("m1", 0, 0, W, H, "#ffffff", { masks: [mask("k1", 0, 0, 50, 50)], maskGroupId: "g1" })],
        })
        const atStart = await raster(gpu, params(0))
        const atEnd = await raster(gpu, params(1))
        expect(atStart.at(20, 20).a).toBeGreaterThan(250)
        expect(atStart.at(70, 20).a).toBeLessThan(5)
        // Moved: coverage swapped sides.
        expect(atEnd.at(20, 20).a).toBeLessThan(5)
        expect(atEnd.at(70, 20).a).toBeGreaterThan(250)
    })
})

// Model: importer, inheritance, scaling

import { describe } from "./framework"
import { importLottie } from "../src/lottie"
import type { LottieAnimation } from "../src/lottie"
import { computeFrameMembers, planFrameScale } from "../src/node-graph"
import type { Graph, VectorGroup, VectorPath } from "../src/graph-model"

let seq = 0
const newId = () => `x${++seq}`

/** A 100x100 comp with one shape layer carrying one mask. */
function maskedComp(maskProps: Record<string, unknown>[]): LottieAnimation {
    return {
        fr: 30, ip: 0, op: 30, w: 100, h: 100,
        layers: [{
            ty: 4, ind: 1, nm: "Masked", ip: 0, op: 30, ks: {},
            masksProperties: maskProps,
            shapes: [
                { ty: "rc", p: { a: 0, k: [50, 50] }, s: { a: 0, k: [80, 80] }, r: 0 },
                { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
            ],
        }],
    } as LottieAnimation
}

const SQUARE = { v: [[0, 0], [40, 0], [40, 40], [0, 40]], i: [[0, 0], [0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0], [0, 0]], c: true }
const WIDE = { v: [[0, 0], [90, 0], [90, 40], [0, 40]], i: [[0, 0], [0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0], [0, 0]], c: true }

describe("frame masks - Lottie import (#637 P6a)", () => {
    test("a layer's masksProperties land on the layer's GROUP, not on each member", () => {
        const res = importLottie(maskedComp([{ mode: "a", inv: false, pt: { a: 0, k: SQUARE }, o: { a: 0, k: 100 }, x: { a: 0, k: 0 } }]), { newId, frameId: "vf" })
        const masked = res.groups.filter(g => g.masks)
        expect(masked.length).toBe(1)
        expect(masked[0].masks!.length).toBe(1)
        expect(masked[0].masks![0].mode).toBe("add")
        expect(res.stats.masks).toBe(1)
        // A mask is no longer counted as a loss.
        expect(res.stats.skipped.mask ?? 0).toBe(0)
        // Liveness: the layer's art imported too, so the mask is not the only thing here.
        expect(res.paths.length).toBe(1)
    })

    test("mode letters, inversion and opacity carry across", () => {
        const res = importLottie(maskedComp([
            { mode: "a", pt: { a: 0, k: SQUARE }, o: { a: 0, k: 100 }, x: { a: 0, k: 0 } },
            { mode: "s", inv: true, pt: { a: 0, k: SQUARE }, o: { a: 0, k: 50 }, x: { a: 0, k: 0 } },
        ]), { newId, frameId: "vf" })
        const masks = res.groups.find(g => g.masks)!.masks!
        expect(masks.length).toBe(2)
        expect(masks[0].mode).toBe("add")
        expect(masks[1].mode).toBe("subtract")
        expect(masks[1].inverted).toBe(true)
        expect(masks[1].opacity).toBe(0.5)
    })

    test("an animated mask path becomes a morph track under the mask's own id", () => {
        const res = importLottie(maskedComp([{
            mode: "a",
            pt: { k: [{ t: 0, s: [SQUARE], e: [WIDE] }, { t: 15 }] },
            o: { a: 0, k: 100 }, x: { a: 0, k: 0 },
        }]), { newId, frameId: "vf" })
        const mask = res.groups.find(g => g.masks)!.masks![0]
        const track = res.tracks[mask.id]
        expect(track !== undefined).toBe(true)
        expect((track.anchors?.length ?? 0) >= 2).toBe(true)
        // The terminator key (a `t` with no usable `s`) takes the PREVIOUS key's
        // `e`, so the mask actually reaches the wide shape instead of snapping
        // back to its start (the #636 f77 lesson).
        const last = track.anchors![track.anchors!.length - 1]
        const widest = Math.max(...last.v.map(d => Math.abs(d.x)))
        expect(widest > 10).toBe(true)
    })

    test("a non-zero expansion is counted, not silently ignored", () => {
        const res = importLottie(maskedComp([{ mode: "a", pt: { a: 0, k: SQUARE }, o: { a: 0, k: 100 }, x: { a: 0, k: 4 } }]), { newId, frameId: "vf" })
        expect(res.stats.skipped.maskExpansion).toBe(1)
    })
})

describe("frame masks - member inheritance (#637 P6a)", () => {
    const frame = { id: "f1", x: 10, y: 20 }
    const mk = (id: string) => ({
        id, closed: true, mode: "add" as const,
        anchors: [{ x: 10, y: 20, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 30, y: 20, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
    })
    const path = (id: string, parentId?: string): VectorPath => ({
        id, anchors: [{ x: 10, y: 20, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 50, y: 60, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
        closed: true, style: { fill: "#fff", stroke: "none", strokeWidth: 0 }, frameId: "f1", order: 0, ...(parentId ? { parentId } : {}),
    })

    test("a member inherits its ancestor group's masks, in frame-local coords", () => {
        const groups: VectorGroup[] = [{ id: "g1", frameId: "f1", order: 0, masks: [mk("k1")] }]
        const members = computeFrameMembers(frame, [path("p1", "g1")], groups)
        expect(members.length).toBe(1)
        expect(members[0].maskGroupId).toBe("g1")
        // World (10,20) minus the frame origin (10,20) is the frame's own origin.
        expect(members[0].masks![0].anchors[0].x).toBe(0)
        expect(members[0].masks![0].anchors[0].y).toBe(0)
    })

    test("a member with no masked ancestor carries none (the liveness twin of the pin above)", () => {
        const groups: VectorGroup[] = [{ id: "g1", frameId: "f1", order: 0 }]
        const members = computeFrameMembers(frame, [path("p1", "g1")], groups)
        expect(members[0].masks).toBe(undefined)
        expect(members[0].maskGroupId).toBe(undefined)
    })

    test("nested groups compose: the outer mask applies first, the inner names the run", () => {
        const groups: VectorGroup[] = [
            { id: "outer", frameId: "f1", order: 0, masks: [mk("outerMask")] },
            { id: "inner", frameId: "f1", parentId: "outer", order: 0, masks: [mk("innerMask")] },
        ]
        const members = computeFrameMembers(frame, [path("p1", "inner")], groups)
        expect(members[0].masks!.map(m => m.id)).toEqual(["outerMask", "innerMask"])
        expect(members[0].maskGroupId).toBe("inner")
    })
})

describe("frame masks - frame scale (#637 P6a)", () => {
    test("scaling a frame scales its masks with the art they clip", () => {
        const graph: Graph = {
            nodes: [{ id: "f1", type: "vectorFrame", x: 0, y: 0, label: "Frame", inputs: [], outputs: [], width: 100, height: 100, params: { width: 100, height: 100 } }],
            connections: [],
            annotations: {
                strokes: [],
                paths: [{ id: "p1", anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 40, y: 40, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: true, style: { fill: "#fff", stroke: "none", strokeWidth: 0 }, frameId: "f1", parentId: "g1", order: 0 }],
                groups: [{ id: "g1", frameId: "f1", order: 0, masks: [{ id: "k1", closed: true, mode: "add", anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 40, y: 40, inDx: 2, inDy: 2, outDx: 0, outDy: 0 }] }] }],
            },
        } as unknown as Graph
        const plan = planFrameScale(graph, "f1", 2, "topLeft")
        expect(plan !== null).toBe(true)
        // Liveness: the art scaled, so the mask assertion below is a comparison,
        // not a check that nothing happened.
        expect(plan!.paths[0].anchors[1].x).toBe(80)
        const scaled = plan!.groups.find(g => g.id === "g1")!.masks![0]
        expect(scaled.anchors[1].x).toBe(80)
        expect(scaled.anchors[1].y).toBe(80)
        expect(scaled.anchors[1].inDx).toBe(4)
    })
})

// The raster only covers what a run actually paints (#637 perf)

describeIf(isGPUAvailable(), "frame raster bounding (#637)", () => {
    test("a small member in a big frame lands where it belongs", async () => {
        // The raster used to allocate and upload the WHOLE frame for every run,
        // no matter how little of it the run touched. Splitting the member list
        // at masked groups turned one such raster into seven, and a masked
        // group whose mask covered 82x84 of a 1920x1080 Frame still paid for
        // 1920x1080 - together ~86 ms per tick on demo-happy2016, which starved
        // board panning during playback.
        //
        // Runs are now bounded by their own content and masked groups by their
        // mask. This pin is the correctness half: an off-by-origin in that
        // shift puts the art in the wrong place, which timing can never catch.
        const gpu = createGPUContext()!
        const BIG = 800
        const px = (map: Pixels, x: number, y: number) => map!.at(x, y)
        const res = (members: FrameMember[]) => ({ ...BASE, width: BIG, height: BIG, _members: members })

        const far = member("far", 700, 700, 60, 60, "#ff0000")
        const near = member("near", 20, 20, 60, 60, "#0000ff")
        {
            const out = await raster(gpu, res([near, far]))
            // Each square is where it was asked to be, and the space between
            // them is empty - a run rastered at the wrong origin would smear
            // one of them across the frame.
            expect(px(out, 50, 50).b).toBeGreaterThan(200)
            expect(px(out, 730, 730).r).toBeGreaterThan(200)
            expect(px(out, 50, 50).r).toBeLessThan(60)
            expect(px(out, 730, 730).b).toBeLessThan(60)
            expect(px(out, 400, 400).a).toBeLessThan(5)

            // Same, with the far square masked to its own left half: the mask
            // path drives the sub-rect, so its origin has to shift too.
            const masked = member("far", 700, 700, 60, 60, "#ff0000", {
                masks: [mask("mk", 700, 700, 30, 60)], maskGroupId: "mg",
            })
            const out2 = await raster(gpu, res([near, masked]))
            expect(px(out2, 710, 730).r).toBeGreaterThan(200)   // inside the mask
            expect(px(out2, 750, 730).a).toBeLessThan(5)        // outside it
            expect(px(out2, 50, 50).b).toBeGreaterThan(200)     // the other run is intact
        }
    })
})
