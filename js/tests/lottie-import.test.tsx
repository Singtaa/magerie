// Lottie import (K-P2, #633): the importer pins. Three fixtures per the
// issue - transform-only (the bouncy ball), shapes with holds + rect /
// ellipse / star + fill-after-shape, and a file with unsupported features -
// plus the dotLottie ZIP path (STORED and DEFLATE), split positions, a
// parent chain and a precomp.

import { describe, test, expect } from "./framework"
import { importLottie, parseLottieSource, isLottieJson, describeLottieImportLoss, inflate, listZipEntries } from "../src/lottie"
import type { LottieAnimation } from "../src/lottie"
import { evaluateTracks, groupIndex, parentChainOpacity, parentChainVisible } from "../src/pipeline-core"
import { transformAnchors, vectorPathBounds } from "../src/vector"
import { isGradientPaint, paintToSolid } from "../src/graph-model"
import type { VectorGradientPaint } from "../src/graph-model"

let n = 0
const newId = () => `id${++n}`
const opts = () => ({ newId, frameId: "vf1" })

function near(a: number, b: number, eps = 1e-3) {
    expect(Math.abs(a - b) < eps).toBe(true)
}

/** A ball sliding 20 -> 80 over 30 frames at 30 fps, ease-in-out. */
const BALL: LottieAnimation = {
    fr: 30, ip: 0, op: 30, w: 100, h: 100,
    layers: [{
        ty: 4, ind: 1, nm: "Ball", ip: 0, op: 30,
        ks: {
            a: { a: 0, k: [0, 0] },
            p: { a: 1, k: [{ t: 0, s: [20, 50], i: { x: [0.58], y: [1] }, o: { x: [0.42], y: [0] } }, { t: 30, s: [80, 50] }] },
            s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 },
        },
        shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } }, { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } }],
    }],
}

describe("lottie import - colour scale", () => {
    test("Bodymovin v4 colours in 0..255 import like v5 colours in 0..1 (the lottie-web demos, field 2026-09-10)", () => {
        const layer = (c: number[]): LottieAnimation => ({
            fr: 30, ip: 0, op: 30, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, nm: "L", ip: 0, op: 30, ks: {},
                shapes: [{ ty: "rc", p: { a: 0, k: [50, 50] }, s: { a: 0, k: [40, 40] }, r: 0 }, { ty: "fl", c: { k: c } as never, o: { k: 100 } as never }] }],
        })
        let n = 0
        const v4 = importLottie(layer([118, 196, 181, 255]), { newId: () => `a${++n}`, frameId: "vf" })
        const v5 = importLottie(layer([118 / 255, 196 / 255, 181 / 255, 1]), { newId: () => `b${++n}`, frameId: "vf" })
        expect(v4.paths[0].style.fill).toBe("#76c4b5")
        expect(v5.paths[0].style.fill).toBe("#76c4b5")
    })
})

describe("lottie import - transform-only (bouncy ball)", () => {
    test("one path, one group, translate keys with the bezier ease, fps + duration", () => {
        const r = importLottie(BALL, opts())
        expect(r.width).toBe(100)
        expect(r.fps).toBe(30)
        near(r.duration, 1)
        expect(r.paths.length).toBe(1)
        expect(r.groups.length).toBe(1)
        expect(r.groups[0].name).toBe("Ball")
        expect(r.paths[0].parentId).toBe(r.groups[0].id)
        expect(r.paths[0].style.fill).toBe("#ff0000")
        // Base geometry: the ellipse at the FIRST frame (centre 20,50).
        const b = vectorPathBounds(r.paths[0])!
        near((b.minX + b.maxX) / 2, 20)
        near((b.minY + b.maxY) / 2, 50)
        // Tracks: translate 0 -> +60 over 1 s with ease-in-out on the segment.
        const tr = r.tracks[r.paths[0].id]
        expect(tr.translate!.length).toBe(2)
        near(tr.translate![0].v.x, 0)
        near(tr.translate![1].v.x, 60)
        near(tr.translate![1].t, 1)
        expect(tr.translate![0].ease).toEqual({ kind: "bezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 })
        expect(tr.pivot).toBeTruthy()
        near(tr.pivot!.x, 20)
        // The shared evaluator plays it: mid-way sits at the ease's midpoint.
        const mid = evaluateTracks({ keyframes: { tracks: r.tracks }, t: 0.5, elementIds: [r.paths[0].id] }).get(r.paths[0].id)!
        near(mid.transform.translate.x, 30, 0.5)
        expect(r.lossy).toBe(false)
        expect(r.stats.keyedChannels).toBe(3)
    })
})

describe("lottie import - layer start time + stretch", () => {
    test("a layer's OWN keys are in the PARENT COMP's frames: st cancels, sr does not apply", () => {
        // Verified against lottie-web on this exact fixture (2026-09-11): with
        // st 10, sr 2 and position keys at t 0 -> 10, the player puts the layer
        // at x=20 on frame 5 and x=40 on frame 10. So a key at `t` happens at
        // COMP frame `t`, full stop.
        //
        // This test previously pinned `root = local * sr + st` and expected the
        // keys at frames 10 and 30. That was wrong: lottie-web evaluates a
        // layer's properties at `comp - st` AND compares key times as `t - st`,
        // so st cancels, and sr only ever retimes a PRECOMP's children. The
        // wrong model put demo-happy2016's "0" ball 40 frames out of its own key
        // range, collapsing its grow-into-the-blob morph onto a single key so
        // the ball sat frozen in mid-air (#637 field 2026-09-11).
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 40, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, ip: 5, op: 40, st: 10, sr: 2,
                ks: { p: { a: 1, k: [{ t: 0, s: [0, 0], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [40, 0] }] }, o: { a: 1, k: [{ t: 0, s: [100] }, { t: 10, s: [0] }] } },
                shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [4, 4] } }, { ty: "fl", c: { a: 0, k: [1, 1, 1, 1] } }] }],
        }
        const r = importLottie(anim, opts())
        const tr = r.tracks[r.paths[0].id]
        // Comp frames 0 and 10 at 10 fps = 0 s and 1 s.
        expect(tr.translate!.map(k => k.t)).toEqual([0, 1])
        near(tr.translate![1].v.x, 40)
        expect(tr.opacity!.map(k => k.t)).toEqual([0, 1])
        near(tr.opacity![1].v, 0)
        // Visibility follows ip (comp frame 5 = 0.5 s), untouched by st.
        expect(tr.visible!.map(k => [k.t, k.v])).toEqual([[0, false], [0.5, true]])
        // Halfway through the segment, the reference's x=20. The PLAYHEAD
        // clock, because the playback clock wraps at the last key and t=1 is
        // exactly there.
        const at = (t: number) => evaluateTracks({ keyframes: { tracks: r.tracks }, t, elementIds: [r.paths[0].id], clock: "playhead" }).get(r.paths[0].id)!
        near(at(0.5).transform.translate.x, 20)
        near(at(1).transform.translate.x, 40)
    })
})

describe("lottie import - parenting, hand-computed", () => {
    test("a child of a layer rotating 90 deg about its anchor lands where Lottie's matrix chain puts it", () => {
        // Parent: anchor (100,100) placed at (300,300), rotates 0 -> 90 over 10
        // frames. Child (parent 1): at (50,0) in the parent's space, a 20 px
        // circle at its origin. World centre: (250,200) at frame 0,
        // (400,250) at frame 10 (T(300,300) . R(90) . T(-100,-100) . (50,0)).
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 500, h: 500,
            layers: [
                { ty: 3, ind: 1, ip: 0, op: 10, ks: { a: { a: 0, k: [100, 100] }, p: { a: 0, k: [300, 300] }, r: { a: 1, k: [{ t: 0, s: [0], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [90] }] } } },
                { ty: 4, ind: 2, parent: 1, ip: 0, op: 10, ks: { p: { a: 0, k: [50, 0] } },
                    shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } }, { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] } }] },
            ],
        }
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        const b0 = vectorPathBounds(r.paths[0])!
        near((b0.minX + b0.maxX) / 2, 250); near((b0.minY + b0.maxY) / 2, 200)
        const id = r.paths[0].id
        const at = (t: number) => {
            const st = evaluateTracks({ keyframes: { tracks: r.tracks }, t, elementIds: [id], clock: "playhead" }).get(id)!
            const moved = transformAnchors(r.paths[0].anchors, st.transform)
            const b = vectorPathBounds({ ...r.paths[0], anchors: moved })!
            return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, w: b.maxX - b.minX }
        }
        near(at(1).x, 400, 0.5); near(at(1).y, 250, 0.5); near(at(1).w, 20, 0.5)
        // Half-way: 45 deg on the ORBIT, T(300,300) R(45) (-50,-100) =
        // (335.36, 193.93). The child gets sampled sub-keys (its parent
        // animates), so the chord error stays within a few px; the plain
        // chord midpoint would be (325, 225).
        near(at(0.5).x, 335.36, 3); near(at(0.5).y, 193.93, 3)
        expect(r.tracks[id].translate!.length > 2).toBe(true)
    })
})

describe("lottie import - precomp time remap", () => {
    test("a precomp's tm drives its children's clock: keys and in / out points land on the remapped root frames", () => {
        // Field 2026-09-11 (demo-happy2016): the whole comp plays through one
        // eased remap. Here: root fr 10, tm 0 s -> 1 s over root frames 0..20
        // (linear), so child local frame c sits at root frame 2c.
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 20, w: 100, h: 100,
            assets: [{ id: "comp_0", layers: [{ ty: 4, ind: 1, ip: 2, op: 20, ks: { p: { a: 1, k: [{ t: 0, s: [0, 0], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [40, 0] }] } },
                shapes: [{ ty: "rc", p: { a: 0, k: [5, 5] }, s: { a: 0, k: [10, 10] } }, { ty: "fl", c: { a: 0, k: [0, 0, 0, 1] } }] }] }],
            layers: [{ ty: 0, ind: 1, refId: "comp_0", nm: "Pre", ip: 0, op: 20, w: 100, h: 100, ks: {},
                tm: { a: 1, k: [{ t: 0, s: [0], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 20, s: [1] }] } }],
        }
        const r = importLottie(anim, opts())
        const tr = r.tracks[r.paths[0].id]
        expect("timeRemap" in r.stats.skipped).toBe(false)
        // Child key at local frame 10 -> root frame 20 -> 2 s.
        expect(tr.translate!.map(k => k.t)).toEqual([0, 2])
        near(tr.translate![1].v.x, 40)
        // Child ip 2 -> root frame 4 -> 0.4 s.
        expect(tr.visible!.map(k => [k.t, k.v])).toEqual([[0, false], [0.4, true]])
    })
})

describe("lottie import - shapes, holds, paint resolution", () => {
    const SHAPES: LottieAnimation = {
        fr: 24, ip: 0, op: 48, w: 200, h: 100,
        layers: [{
            ty: 4, ind: 1, nm: "Shapes", ip: 0, op: 48,
            ks: {
                a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] },
                r: { a: 1, k: [{ t: 0, s: [0], h: 1 }, { t: 24, s: [90], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 48, s: [90] }] },
                o: { a: 1, k: [{ t: 0, s: [100] }, { t: 48, s: [0] }] },
            },
            shapes: [
                { ty: "rc", p: { a: 0, k: [50, 50] }, s: { a: 0, k: [40, 20] }, r: 0 },
                { ty: "st", c: { a: 0, k: [0, 0, 1, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 4 }, lc: 2, lj: 2 },
                { ty: "fl", c: { a: 0, k: [0, 1, 0, 1] }, o: { a: 0, k: 50 } },
                { ty: "gr", nm: "Inner", it: [
                    { ty: "el", p: { a: 0, k: [150, 50] }, s: { a: 0, k: [30, 30] } },
                    { ty: "sr", sy: 1, p: { a: 0, k: [150, 80] }, pt: { a: 0, k: 5 }, or: { a: 0, k: 10 }, ir: { a: 0, k: 5 }, r: { a: 0, k: 0 } },
                    { ty: "fl", c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 } },
                    { ty: "tr", a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
                ] },
            ],
        }],
    }

    test("rect + ellipse + star become paths; styles apply to the shapes before them; holds + linear map", () => {
        const r = importLottie(SHAPES, opts())
        // TWO paths, not three: "Inner" holds an ellipse AND a star under ONE
        // fill, and a style paints all the geometry attached to it as a single
        // compound path - which is what makes a hole a hole. This expected 3
        // until #637 (field 2026-09-11: demo-happy2016's "A" and "P" had their
        // holes filled in by the second contour emitted as its own path).
        expect(r.paths.length).toBe(2)
        expect(r.stats.compoundPaths).toBe(1)
        expect(r.groups.length).toBe(2)
        const rect = r.paths.find(p => p.anchors.length === 4 && p.style.stroke !== "none")!
        expect(rect.style.stroke).toBe("#0000ff")
        expect(rect.style.strokeWidth).toBe(4)
        expect(rect.style.strokeCap).toBe("round")
        expect(rect.style.fill).toBe("#00ff0080")
        const inner = r.groups.find(g => g.name === "Inner")!
        expect(inner.parentId).toBe(r.groups.find(g => g.name === "Shapes")!.id)
        // The ellipse (4 anchors) and the star (10) are one path of 14, in two
        // contours, under the group's black fill.
        const compound = r.paths.find(p => p.parentId === inner.id)!
        expect(compound.anchors.length).toBe(14)
        expect(compound.anchors.filter((a, i) => i > 0 && a.newSubpath).length).toBe(1)
        expect(compound.style.fill).toBe("#000000")
        // Rotation track: hold from 0, linear 1 s -> 2 s to 90 deg.
        const tr = r.tracks[rect.id]
        expect(tr.rotation!.map(k => k.t)).toEqual([0, 1, 2])
        expect(tr.rotation![0].ease).toEqual({ kind: "hold" })
        expect(tr.rotation![1].ease).toEqual({ kind: "linear" })
        near(tr.rotation![2].v, Math.PI / 2)
        // Opacity 1 -> 0 over 2 s.
        near(tr.opacity![0].v, 1)
        near(tr.opacity![1].v, 0)
        near(tr.opacity![1].t, 2)
        // Paint order bottom-up: the array's LAST geometry paints first, so the
        // nested group's compound path lands before the rect.
        expect(r.paths[0].parentId).toBe(inner.id)
        expect(r.paths[0].order! < r.paths[1].order!).toBe(true)
        expect(r.lossy).toBe(false)
    })

    test("in / out points become visibility keys; a parent chain composes", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 20, w: 100, h: 100,
            layers: [
                { ty: 3, ind: 1, nm: "Null", ip: 0, op: 20, ks: { p: { a: 1, k: [{ t: 0, s: [0, 0] }, { t: 10, s: [10, 0] }] } } },
                { ty: 4, ind: 2, parent: 1, nm: "Child", ip: 5, op: 15, ks: { p: { a: 0, k: [5, 5] } },
                    shapes: [{ ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [10, 10] } }, { ty: "fl", c: { a: 0, k: [1, 1, 1, 1] } }] },
            ],
        }
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        const tr = r.tracks[r.paths[0].id]
        expect(tr.visible).toEqual([{ t: 0, v: false }, { t: 0.5, v: true }, { t: 1.5, v: false }])
        // The parent's motion reaches the child: +10 by 1 s.
        near(tr.translate![tr.translate!.length - 1].v.x, 10)
        near(tr.translate![tr.translate!.length - 1].t, 1)
    })

    test("split positions and spatial tangents are sampled into sub-keys", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, ip: 0, op: 10,
                ks: { p: { a: 1, k: [{ t: 0, s: [0, 0], to: [10, -10], ti: [-10, -10] }, { t: 10, s: [40, 0] }] } },
                shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [4, 4] } }, { ty: "fl", c: { a: 0, k: [1, 1, 1, 1] } }] }],
        }
        const r = importLottie(anim, opts())
        const tr = r.tracks[r.paths[0].id]
        // 2 keys + adaptively sampled whole frames until the chord is within tolerance.
        expect(tr.translate!.length >= 3).toBe(true)
        expect(tr.translate!.every(k => Math.abs(k.t * 10 - Math.round(k.t * 10)) < 1e-6)).toBe(true)
        expect(r.stats.sampledSpatial).toBe(1)
        expect(r.lossy).toBe(true)
        expect(describeLottieImportLoss(r.stats)).toBe("1 curved motion path sampled")
    })

    test("a precomp nests its layers as a group, which keeps the precomp's transform as its own track (#995)", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 100, h: 100,
            assets: [{ id: "comp_0", layers: [{ ty: 4, ind: 1, ip: 0, op: 10, ks: { p: { a: 0, k: [0, 0] } },
                shapes: [{ ty: "rc", p: { a: 0, k: [5, 5] }, s: { a: 0, k: [10, 10] } }, { ty: "fl", c: { a: 0, k: [0, 0, 0, 1] } }] }] }],
            layers: [{ ty: 0, ind: 1, refId: "comp_0", nm: "Pre", ip: 0, op: 10, w: 50, h: 50,
                ks: { p: { a: 1, k: [{ t: 0, s: [0, 0] }, { t: 10, s: [30, 0] }] } } }],
        }
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        expect(r.groups.map(g => g.name)).toEqual(["Pre", undefined])
        const keys = r.tracks[r.groups[0].id].translate!
        expect(keys.length).toBe(2)
        near(keys[keys.length - 1].v.x, 30)
        // The path is not moved by it: the group moves it.
        expect(r.tracks[r.paths[0].id] === undefined).toBe(true)
    })
})

describe("lottie import - unsupported features are counted, never silent", () => {
    test("masks, mattes, text, image, gradient are counted; trim and shape are channels", () => {
        const anim: LottieAnimation = {
            fr: 30, ip: 0, op: 30, w: 100, h: 100,
            layers: [
                { ty: 5, ind: 1, ip: 0, op: 30, ks: {} },
                { ty: 2, ind: 2, ip: 0, op: 30, ks: {}, refId: "img" },
                { ty: 4, ind: 3, ip: 0, op: 30, ks: {}, tt: 1, masksProperties: [{}],
                    shapes: [
                        { ty: "sh", ks: { a: 1, k: [{ t: 0, s: [{ c: true, v: [[0, 0], [10, 0], [10, 10]], i: [[0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0]] }] }, { t: 30 }] } },
                        { ty: "tm", s: { a: 0, k: 0 }, e: { a: 0, k: 50 } },
                        { ty: "gf", t: 1, g: { p: 2, k: { a: 0, k: [0, 1, 0, 0, 1, 0, 0, 1] } }, o: { a: 0, k: 100 } },
                    ] },
            ],
        }
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        // The ramp is PRESERVED (#639 A1) - it still counts as flattened
        // because the board and the raster draw it as its first stop until
        // A2/A4 land.
        const fill = r.paths[0].style.fill
        expect(isGradientPaint(fill)).toBe(true)
        expect(paintToSolid(fill)).toBe("#ff0000")
        expect((fill as VectorGradientPaint).kind).toBe("linear")
        expect((fill as VectorGradientPaint).stops.map(st => st.color)).toEqual(["#ff0000", "#0000ff"])
        // trim (#635) and shape (#636) are channels now: the tm lands as a
        // trim key, the animated sh as morph keys (identity here, so no track).
        expect(Object.keys(r.stats.skipped).sort()).toEqual(["image", "mask", "matte", "text"])
        expect(r.tracks[r.paths[0].id].anchors).toBe(undefined)
        expect(r.tracks[r.paths[0].id].trim![0].v.end).toBe(0.5)
        expect(Object.values(r.stats.skipped).every(v => v === 1)).toBe(true)
        expect(r.stats.flattenedPaints).toBe(1)
        expect(r.lossy).toBe(true)
        expect(describeLottieImportLoss(r.stats).startsWith("1 gradient flattened; skipped ")).toBe(true)
    })

    test("the size cap scales geometry and tracks together", () => {
        const big: LottieAnimation = { ...BALL, w: 8000, h: 4000 }
        const r = importLottie(big, { ...opts(), maxSide: 4000 })
        expect(r.width).toBe(4000)
        const b = vectorPathBounds(r.paths[0])!
        near((b.minX + b.maxX) / 2, 10)
        near(r.tracks[r.paths[0].id].translate![1].v.x, 30)
        near(r.tracks[r.paths[0].id].pivot!.x, 10)
    })
})

describe("lottie import - source detection + dotLottie", () => {
    // manifest.json + a/dot.json, DEFLATE, built with node zlib (fixture
    // generated 2026-09-10; the animation is the bouncy ball at 100x100).
    const DOT_B64 = "UEsDBBQAAAAIAAAAAABH/0ZsLwAAAC0AAAANAAAAbWFuaWZlc3QuanNvbqtWSszLzE0syczPK1ayiq5WykxRslJKyS9Rqo3VUSpLLSrOzM9TslIy1DNQqgUAUEsDBBQAAAAIAAAAAAB6IryUyQAAAL8BAAAKAAAAYS9kb3QuanNvbm2PzQ6CQAyE32XODekiRNKjr2H2QBQjEWEDRCVk390UVg3IZX+mna+dEQ8I0mgfJSBcWsiOCaWDMKFx8/cJMcyEa7jrOwTnpgehyoei7SDHEf0ASQhlfYaY0HTIqwp/vFsHGZGHQwXIkYmtJ7igmlkd0U8dOiJmStkSSm15qSVKYksY9Kne5ldIs1Aw1nuaKLuAySaMV0O3XEHDGZ5Q7aLCH/hXMcxeAdfcFb/4KDSt2wy2mhUzxRx2U+dFnafVPsTEZOz2dI3wBlBLAQIUABQAAAAIAAAAAABH/0ZsLwAAAC0AAAANAAAAAAAAAAAAAAAAAAAAAABtYW5pZmVzdC5qc29uUEsBAhQAFAAAAAgAAAAAAHoivJTJAAAAvwEAAAoAAAAAAAAAAAAAAAAAWgAAAGEvZG90Lmpzb25QSwUGAAAAAAIAAgBzAAAASwEAAAAA"
    const bytesOf = (b64: string): Uint8Array => {
        // QuickJS has no atob: a tiny base64 decoder.
        const T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        const clean = b64.replace(/=+$/, "")
        const out: number[] = []
        let bits = 0, acc = 0
        for (const ch of clean) {
            acc = (acc << 6) | T.indexOf(ch)
            bits += 6
            if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255) }
        }
        return new Uint8Array(out)
    }

    test("isLottieJson + a bare JSON parses; junk is refused", () => {
        expect(isLottieJson(JSON.stringify(BALL))).toBe(true)
        expect(isLottieJson('{"nodes":[]}')).toBe(false)
        expect(parseLottieSource(JSON.stringify(BALL)).layers.length).toBe(1)
        let threw = false
        try { parseLottieSource('{"nodes":[]}') } catch { threw = true }
        expect(threw).toBe(true)
    })

    test("a DEFLATE dotLottie lists its entries and inflates the manifest's animation", () => {
        const bytes = bytesOf(DOT_B64)
        const entries = listZipEntries(bytes)
        expect(entries.map(e => e.name)).toEqual(["manifest.json", "a/dot.json"])
        expect(entries[1].method).toBe(8)
        const anim = parseLottieSource(bytes)
        expect(anim.nm).toBe("dot")
        expect(anim.layers[0].nm).toBe("Ball")
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        near(r.tracks[r.paths[0].id].translate![1].v.x, 60)
    })

    test("a STORED dotLottie (no compression) reads too", () => {
        // Build a stored ZIP in-test: local header + central directory + EOCD.
        const enc = (s: string) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u }
        const files = [["manifest.json", enc('{"animations":[{"id":"x"}]}')], ["animations/x.json", enc(JSON.stringify(BALL))]] as const
        const parts: Uint8Array[] = []
        const cds: Uint8Array[] = []
        let off = 0
        const le16 = (v: number) => [v & 255, (v >> 8) & 255]
        const le32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]
        for (const [name, data] of files) {
            const nm = enc(name)
            const lh = new Uint8Array([...le32(0x04034b50), ...le16(20), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(data.length), ...le32(data.length), ...le16(nm.length), ...le16(0)])
            const local = new Uint8Array(lh.length + nm.length + data.length)
            local.set(lh); local.set(nm, lh.length); local.set(data, lh.length + nm.length)
            parts.push(local)
            const cd = new Uint8Array([...le32(0x02014b50), ...le16(20), ...le16(20), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(data.length), ...le32(data.length), ...le16(nm.length), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(off)])
            const cdFull = new Uint8Array(cd.length + nm.length)
            cdFull.set(cd); cdFull.set(nm, cd.length)
            cds.push(cdFull)
            off += local.length
        }
        const cdLen = cds.reduce((a, c) => a + c.length, 0)
        const eocd = new Uint8Array([...le32(0x06054b50), ...le16(0), ...le16(0), ...le16(files.length), ...le16(files.length), ...le32(cdLen), ...le32(off), ...le16(0)])
        const total = parts.reduce((a, p) => a + p.length, 0) + cdLen + eocd.length
        const zip = new Uint8Array(total)
        let p = 0
        for (const part of [...parts, ...cds, eocd]) { zip.set(part, p); p += part.length }
        const anim = parseLottieSource(zip)
        expect(anim.layers[0].nm).toBe("Ball")
        // inflate on a stored block round-trips too.
        expect(inflate(new Uint8Array([1, 3, 0, 252, 255, 0x61, 0x62, 0x63]))[2]).toBe(0x63)
    })
})

// Three field bugs from demo-happy2016 (2026-09-11, #637). Each is a rule
// lottie-web follows that the importer did not, and each was invisible in the
// stats: the file imported "successfully" and rendered wrong.
describe("lottie import - happy2016 field regressions (#637)", () => {
    /** A comp whose single precomp layer is time-remapped: root frames 0..15
     *  hold the child comp at time 0, then it plays. */
    function remappedComp(childLayers: unknown[]): LottieAnimation {
        return {
            fr: 30, ip: 0, op: 90, w: 200, h: 200,
            assets: [{ id: "c0", layers: childLayers }],
            layers: [{
                ty: 0, ind: 1, nm: "Pre", refId: "c0", w: 200, h: 200, ip: 0, op: 90,
                ks: { a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
                tm: { k: [{ t: 15, s: [0], e: [2], i: { x: [0.833], y: [0.833] }, o: { x: [0.167], y: [0.167] } }, { t: 75, s: [2] }] },
            }],
        } as unknown as LottieAnimation
    }

    test("a layer inside a time-remapped precomp holds still until the remap starts", () => {
        // The remap pins the child comp at time 0 through root frame 15, so
        // nothing may move before then. The importer mapped the layer's own key
        // times to root frames and lerped STRAIGHT between them, which started
        // the rotation at frame 0 and smeared it - demo-happy2016's "H" spun
        // through the hold. The adaptive refinement that fixes it existed but
        // was gated off for a layer whose channels are all plain.
        const anim = remappedComp([{
            ty: 4, ind: 1, nm: "Spin", ip: 0, op: 60,
            ks: {
                a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, o: { a: 0, k: 100 },
                r: { a: 1, k: [{ t: 0, s: [0] }, { t: 2, s: [90] }, { t: 30, s: [90] }] },
            },
            shapes: [
                { ty: "rc", p: { a: 0, k: [100, 100] }, s: { a: 0, k: [40, 40] }, r: 0 },
                { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
            ],
        }])
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        const track = r.tracks[r.paths[0].id]
        const rotAt = (t: number) => {
            const m = evaluateTracks({ keyframes: { fps: r.fps, duration: r.duration, tracks: r.tracks }, t, elementIds: [r.paths[0].id], pivots: new Map(), clock: "playhead" })
            return m.get(r.paths[0].id)!.transform.rotation
        }
        // Liveness: it really does rotate later, so "still" below is a hold and
        // not a track that failed to import.
        expect(Math.abs(rotAt(25 / 30)) > 0.5).toBe(true)
        expect(track.rotation!.length > 2).toBe(true)   // sub-keys were inserted
        for (const f of [0, 5, 10, 14]) near(rotAt(f / 30), 0, 0.02)
    })

    test("a style beside a group paints the geometry INSIDE it", () => {
        // lottie-web keeps one style list per layer and closes a level's styles
        // only when that level finishes, so a layer-level stroke reaches a
        // nested group's paths. We resolved paint from the current level only,
        // so demo-happy2016's "A" lost its outline entirely.
        const anim: LottieAnimation = {
            fr: 30, ip: 0, op: 30, w: 200, h: 200,
            layers: [{
                ty: 4, ind: 1, nm: "Outlined", ip: 0, op: 30, ks: {},
                shapes: [
                    { ty: "gr", nm: "G", it: [
                        { ty: "rc", p: { a: 0, k: [100, 100] }, s: { a: 0, k: [40, 40] }, r: 0 },
                        { ty: "tr", a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
                    ] },
                    { ty: "st", c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 3 }, lc: 2, lj: 2 },
                ],
            }],
        } as unknown as LottieAnimation
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        expect(r.paths[0].style.stroke).toBe("#000000")
        expect(r.paths[0].style.strokeWidth).toBe(3)
    })

    test("a layer's SHAPE keys are comp frames too, so st does not strand a morph", () => {
        // demo-happy2016's "0" ball: st -40, with the shape keys that grow it
        // into the big blob spanning local frames 7..17. Treating those as the
        // layer's own clock pushed them to comp -33..-23, outside the comp
        // entirely, so every key collapsed onto root 0 and the ball sat frozen
        // in mid-air until it vanished. The morph has to land on COMP frames.
        const ball = (v: number[][]) => ({ i: v.map(() => [0, 0]), o: v.map(() => [0, 0]), v, c: true })
        const anim: LottieAnimation = {
            fr: 30, ip: 0, op: 60, w: 200, h: 200,
            layers: [{
                ty: 4, ind: 1, nm: "Ball", ip: 0, op: 60, st: -40, ks: {},
                shapes: [{ ty: "gr", nm: "G", it: [
                    { ty: "sh", ks: { k: [
                        { t: 10, s: [ball([[0, 0], [10, 0], [10, 10], [0, 10]])], e: [ball([[0, 0], [80, 0], [80, 80], [0, 80]])], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } },
                        { t: 20 },
                    ] } },
                    { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
                    { ty: "tr", a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
                ] }],
            }],
        } as unknown as LottieAnimation
        const r = importLottie(anim, opts())
        const track = r.tracks[r.paths[0].id]
        expect(track.anchors !== undefined).toBe(true)
        // Comp frames 10 and 20 at 30 fps: the morph spans a THIRD of a second,
        // it does not collapse onto one key.
        expect(track.anchors!.length).toBe(2)
        near(track.anchors![0].t, 10 / 30)
        near(track.anchors![1].t, 20 / 30)
        // The terminator key (a `t` with no `s`) takes the previous key's `e`,
        // which is where the big shape lives.
        const grown = Math.max(...track.anchors![1].v.map(d => Math.abs(d.x)))
        expect(grown > 50).toBe(true)
    })

    test("two shapes under one fill are ONE compound path, so a hole is a hole", () => {
        // A letter's counter is a second contour under the same fill. Emitted
        // as its own path it fills the hole in; emitted as a second contour the
        // fill rule cuts it out. demo-happy2016's "A" and "P" were both solid.
        const anim: LottieAnimation = {
            fr: 30, ip: 0, op: 30, w: 200, h: 200,
            layers: [{
                ty: 4, ind: 1, nm: "Letter", ip: 0, op: 30, ks: {},
                shapes: [
                    { ty: "gr", nm: "G", it: [
                        { ty: "rc", nm: "outer", p: { a: 0, k: [100, 100] }, s: { a: 0, k: [80, 80] }, r: 0 },
                        { ty: "rc", nm: "hole", p: { a: 0, k: [100, 100] }, s: { a: 0, k: [30, 30] }, r: 0 },
                        { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
                        { ty: "tr", a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
                    ] },
                ],
            }],
        } as unknown as LottieAnimation
        const r = importLottie(anim, opts())
        expect(r.paths.length).toBe(1)
        expect(r.stats.compoundPaths).toBe(1)
        const p = r.paths[0]
        expect(p.anchors.length).toBe(8)
        expect(p.anchors.filter((a, i) => i > 0 && a.newSubpath).length).toBe(1)
        // The contour start flag is what the raster and the board split on; a
        // compound path without it renders as one contour and fills the hole.
        expect(p.anchors[4].newSubpath).toBe(true)
    })
})

// Field 2026-09-12 (demo-adrock): "adrock is missing the smoke puff circles at
// frame 105 to 121". Two separate faults, both on the same 30 circles.

describe("lottie import - a layer that starts at scale 0", () => {
    test("geometry is baked through an INVERTIBLE frame, not through the collapse", () => {
        // Our tracks are O(t) = M(t) * M(base)^-1, so a layer whose scale is 0
        // at the first frame bakes every anchor onto one point and no later
        // scale key can grow it back. A puff that swells from nothing is
        // exactly that shape: adrock's 30 smoke circles imported as 30 points.
        const puff: LottieAnimation = {
            fr: 30, ip: 0, op: 30, w: 200, h: 200,
            layers: [{
                ty: 4, ind: 1, nm: "Puff", ip: 0, op: 30,
                ks: {
                    a: { a: 0, k: [0, 0] }, p: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 },
                    s: { a: 1, k: [{ t: 10, s: [0, 0], i: { x: [0.5], y: [1] }, o: { x: [0.5], y: [0] } }, { t: 20, s: [100, 100] }] },
                },
                shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [40, 40] } }, { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } }],
            }],
        }
        const r = importLottie(puff, opts())
        expect(r.paths.length).toBe(1)
        const b = vectorPathBounds(r.paths[0])!
        // The circle is 40 across at full scale; a point would be 0.
        near(b.maxX - b.minX, 40, 0.5)
        near(b.maxY - b.minY, 40, 0.5)
        // ...and the scale track still collapses it before the key: base is
        // frame 20, so t = 10/30 reads 0 and t = 20/30 reads 1.
        const id = r.paths[0].id
        const at = (t: number) => evaluateTracks({ keyframes: { tracks: r.tracks }, t, elementIds: [id], clock: "playhead" }).get(id)!
        near(at(10 / 30).transform.scale.x, 0, 1e-6)
        near(at(20 / 30).transform.scale.x, 1, 1e-6)
    })
})

describe("lottie import - a precomp's in/out and opacity reach its ANIMATED children", () => {
    // adrock's "Humo" precomp is in for frames 95..133 and every circle inside
    // it is animated, so the window reached none of them: the smoke hung on
    // screen for the whole animation. `st` is the precomp's start offset.
    const humo = (st: number): LottieAnimation => ({
            fr: 10, ip: 0, op: 40, w: 200, h: 200,
            assets: [{
                id: "comp_0",
                layers: [{
                    ty: 4, ind: 1, nm: "Inner", ip: 0, op: 40,
                    ks: {
                        a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 },
                        o: { a: 0, k: 50 },
                        p: { a: 1, k: [{ t: 0, s: [10, 10] }, { t: 40, s: [90, 10] }] },
                    },
                    shapes: [{ ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] }, r: 0 }, { ty: "fl", c: { a: 0, k: [0, 1, 0, 1] }, o: { a: 0, k: 100 } }],
                }],
            }],
            layers: [{
                ty: 0, ind: 1, nm: "Pre", refId: "comp_0", w: 200, h: 200, ip: 10, op: 20, st,
                ks: { a: { a: 0, k: [0, 0] }, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 40 } },
            }],
    })

    test("a precomp kept as a group (#995) carries its window and opacity down its chain", () => {
        const r = importLottie(humo(0), opts())
        expect(r.paths.length).toBe(1)
        // The child's own layer is a group too, inside the precomp's.
        const child = r.paths[0], pre = r.groups.find(g => g.name === "Pre")!, gid = pre.id
        expect(r.groups.find(g => g.id === child.parentId)!.parentId).toBe(gid)
        expect(pre.transform!.opacity).toBe(0.4)
        const index = groupIndex(r.groups)
        const at = (t: number) => evaluateTracks({ keyframes: { tracks: r.tracks }, t, elementIds: [child.id, gid], clock: "playhead" })
        const shown = (t: number) => at(t).get(child.id)!.visible && parentChainVisible(index, child.parentId, at(t))
        expect(shown(0.5)).toBe(false)    // before the precomp's in point
        expect(shown(1.5)).toBe(true)     // inside 10..20 (fps 10)
        expect(shown(2.5)).toBe(false)    // past the out point
        // Opacity MULTIPLIES down the chain: 0.4 group x 0.5 child.
        near(at(1.5).get(child.id)!.opacity * parentChainOpacity(index, child.parentId, at(1.5)), 0.2, 1e-6)
    })

    test("a tracked child of a composed precomp gets its visibility window, ANDed with its own", () => {
        // A start offset keeps the precomp composed: its transform is in every
        // child's world matrix, so it is applied only to children with no
        // tracks of their own - but its in/out and opacity are presentation
        // and apply to the whole subtree.
        const r = importLottie(humo(5), opts())
        expect(r.paths.length).toBe(1)
        const id = r.paths[0].id
        // The child moves, so it HAS tracks of its own - the case that broke.
        expect(!!r.tracks[id].translate).toBe(true)
        const at = (t: number) => evaluateTracks({ keyframes: { tracks: r.tracks }, t, elementIds: [id], clock: "playhead" }).get(id)!
        expect(at(0.5).visible).toBe(false)    // before the precomp's in point
        expect(at(1.5).visible).toBe(true)     // inside 10..20 (fps 10)
        expect(at(2.5).visible).toBe(false)    // past the out point
        // Opacity MULTIPLIES down the chain: 0.4 precomp x 0.5 child.
        near(at(1.5).opacity, 0.2, 1e-6)
    })
})
