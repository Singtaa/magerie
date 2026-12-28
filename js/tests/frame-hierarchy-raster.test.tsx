// Frame groups as real parents (#993, docs/frame-hierarchy-design.md): the
// RASTER draws every member through its parent groups' chain, and the feed
// carries what the chain needs. Real GPU; pinned by pixels.
//
// A Frame whose groups are all folders keeps today's feed and today's
// pixels, byte for byte.

import React from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, beforeEach, expect, mountTestHarness, advanceFrames, pixelAt } from "./framework"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { computeFrameMembers, buildFrameRenderLists, type FrameRenderItem } from "../src/node-graph"
import { imageMemberPlacement, textMemberPlacement, type MemberPlacement } from "../src/node-graph/frame/frameMemberPlacement"
import { affineMultiply, affineApply, trsAffine, groupIndex, parentChainAffine, type Affine } from "../src/pipeline-core"
import type { FrameImageElement, TextObject, VectorGroup, VectorPath, VectorGroupTransform } from "../src/graph-model"
import { createMockContext, createGPUImageInput } from "./test-helpers"
import { assertGPUPixel } from "./framework"
import type { FrameKeyframes } from "../src/node-types"

const ORANGE = { r: 255, g: 136, b: 0, a: 255 }
const CLEAR = { r: 0, g: 0, b: 0, a: 0 }
const STYLE = { fill: "#ff8800", stroke: "none", strokeWidth: 0 }

const corner = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const rect = (x0: number, y0: number, x1: number, y1: number) => [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)]

function xf(o: Partial<VectorGroupTransform>): VectorGroupTransform {
    return { pivot: { x: 32, y: 32 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o }
}

const QUARTER = xf({ rotation: Math.PI / 2 })

/** A 16x16 square at frame-local (8,8), member m1. */
function square(extra: Record<string, unknown> = {}) {
    return { id: "m1", anchors: rect(8, 8, 24, 24), closed: true, pivot: { x: 16, y: 16 }, style: STYLE, ...extra }
}

function params(members: unknown[], extra: Record<string, unknown> = {}) {
    return { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: members, ...extra }
}

function texOf(result: Awaited<ReturnType<typeof vectorFrameNode.execute>>): string {
    const out = result[0].output
    if (out.type !== "image" || !out.handle.isGPU) throw new Error("the frame produced no GPU image")
    return out.handle.textureId
}

describeIf(isGPUAvailable(), "frame hierarchy raster: members draw through their groups", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    const render = async (members: unknown[], extra: Record<string, unknown> = {}, ctxExtra: Record<string, unknown> = {}) =>
        texOf(await vectorFrameNode.execute(params(members, extra) as never, createMockContext({ gpu, ...ctxExtra })))

    const bytes = (tex: string) => {
        const px = gpu.readbackTexture(tex)
        if (!px) throw new Error("no readback")
        return Array.from(px.data)
    }

    const alphaAt = (tex: string, x: number, y: number) => {
        const px = gpu.readbackTexture(tex)
        if (!px) throw new Error("no readback")
        return px.data[(y * 64 + x) * 4 + 3]
    }

    test("a quarter-turned group turns its member about the group's pivot", async () => {
        // (8..24, 8..24) turned 90 degrees about (32,32): (40..56, 8..24).
        const tex = await render([square({ groups: [{ id: "g", transform: QUARTER }] })])
        assertGPUPixel(tex, 48, 16, ORANGE, 16)
        assertGPUPixel(tex, 16, 16, CLEAR, 16)
        gpu.releaseTexture(tex)
    })

    test("nested groups compose outermost first", async () => {
        // A 32x8 bar (8..40, 8..16). The inner group turns it about its own
        // centre (24,12) to (20..28, -4..28); the outer then moves it by
        // (24,8) to (44..52, 4..36). The other order lands near (12..20, 20..52).
        const bar = { id: "m1", anchors: rect(8, 8, 40, 16), closed: true, pivot: { x: 24, y: 12 }, style: STYLE }
        const tex = await render([{
            ...bar,
            groups: [
                { id: "outer", transform: xf({ pivot: { x: 0, y: 0 }, translate: { x: 24, y: 8 } }) },
                { id: "inner", transform: xf({ pivot: { x: 24, y: 12 }, rotation: Math.PI / 2 }) },
            ],
        }])
        assertGPUPixel(tex, 48, 30, ORANGE, 16)
        assertGPUPixel(tex, 24, 12, CLEAR, 16)
        assertGPUPixel(tex, 16, 40, CLEAR, 16)
        gpu.releaseTexture(tex)
    })

    test("opacity multiplies down the chain", async () => {
        const half = xf({ opacity: 0.5 })
        const tex = await render([square({ groups: [{ id: "outer", transform: half }, { id: "inner", transform: half }] })])
        const a = alphaAt(tex, 16, 16)
        expect(a > 52 && a < 76).toBe(true)
        gpu.releaseTexture(tex)
    })

    test("a keyed member in a turning group: its own key acts under the group", async () => {
        // The key moves m1 16 right in the group's space (24..40, 8..24); the
        // group then turns it to (40..56, 24..40).
        const keyframes: FrameKeyframes = {
            playhead: 1,
            tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 16, y: 0 } }] } },
        }
        const tex = await render([square({ groups: [{ id: "g", transform: QUARTER }] })], { keyframes })
        assertGPUPixel(tex, 48, 32, ORANGE, 16)
        assertGPUPixel(tex, 48, 16, CLEAR, 16)
        gpu.releaseTexture(tex)
    })

    test("a keyed group turns its members, at the playhead and on the clock", async () => {
        const keyframes: FrameKeyframes = {
            tracks: { g: { pivot: { x: 32, y: 32 }, rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: Math.PI / 2 }] } },
        }
        const members = [square({ groups: [{ id: "g" }] })]
        const at1 = await render(members, { keyframes: { ...keyframes, playhead: 1 } })
        assertGPUPixel(at1, 48, 16, ORANGE, 16)
        assertGPUPixel(at1, 16, 16, CLEAR, 16)
        gpu.releaseTexture(at1)

        const at0 = await render(members, { keyframes: { ...keyframes, playhead: 0 } })
        assertGPUPixel(at0, 16, 16, ORANGE, 16)
        assertGPUPixel(at0, 48, 16, CLEAR, 16)
        gpu.releaseTexture(at0)

        // Playing: the clock, not the playhead (0). No loop, so t = 1 holds the last key.
        const playing = await render(members, { keyframes: { ...keyframes, playhead: 0, loop: false } }, { time: 1, isPlaying: true })
        assertGPUPixel(playing, 48, 16, ORANGE, 16)
        gpu.releaseTexture(playing)
    })

    test("a keyed group with no stored pivot turns about its members' centre", async () => {
        // Orange (8..24) and blue (40..56) on one row: the group's centre is
        // (32,16). A half turn about it swaps them; about (0,0) both leave.
        const blue = { id: "m2", anchors: rect(40, 8, 56, 24), closed: true, pivot: { x: 48, y: 16 }, bounds: { x: 40, y: 8, width: 16, height: 16 }, style: { ...STYLE, fill: "#0000ff" } }
        const keyframes: FrameKeyframes = { playhead: 1, tracks: { g: { rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: Math.PI }] } } }
        const tex = await render([
            square({ bounds: { x: 8, y: 8, width: 16, height: 16 }, groups: [{ id: "g" }] }),
            { ...blue, groups: [{ id: "g" }] },
        ], { keyframes })
        assertGPUPixel(tex, 48, 16, ORANGE, 16)
        assertGPUPixel(tex, 16, 16, { r: 0, g: 0, b: 255, a: 255 }, 16)
        gpu.releaseTexture(tex)
    })

    test("a mask moves with its turning group", async () => {
        // The mask keeps m1's left half (x 8..16). Turned with the group, the
        // kept part is (40..56, 8..16). A mask left behind clips everything.
        const tex = await render([square({
            masks: [{ id: "mk", anchors: rect(8, 8, 16, 24), closed: true, mode: "add" }],
            maskGroupId: "g",
            groups: [{ id: "g", transform: QUARTER, masks: ["mk"] }],
        })])
        assertGPUPixel(tex, 48, 12, ORANGE, 16)
        assertGPUPixel(tex, 48, 20, CLEAR, 16)
        gpu.releaseTexture(tex)
    })

    test("an image member draws through its group", async () => {
        // A tall 16x56 strip (24..40, 4..60), turned a quarter about the
        // Frame's centre: a wide strip (4..60, 24..40).
        const srcTex = gpu.createBlankTexture(16, 16, 1, 0, 0, 1)
        const image = {
            id: "i1", anchors: [], closed: false, style: { fill: "none", stroke: "none", strokeWidth: 0 },
            image: { rect: { x: 24, y: 4, width: 16, height: 56 }, sourceNodeId: "src1" },
            groups: [{ id: "g", transform: QUARTER }],
        }
        const tex = await render([image], {}, { getInput: (portId: string) => portId === "in-image-i1" ? createGPUImageInput(srcTex, 16, 16) : null })
        assertGPUPixel(tex, 8, 32, { r: 255, g: 0, b: 0, a: 255 }, 16)
        assertGPUPixel(tex, 32, 8, CLEAR, 16)
        gpu.releaseTexture(tex)
        gpu.releaseTexture(srcTex)
    })

    test("a text member draws through its group", async () => {
        // The text sits in the left half; the group moves it 32 right.
        const text = {
            id: "t1", anchors: [], closed: false, style: { fill: "none", stroke: "none", strokeWidth: 0 },
            text: { x: 2, y: 8, content: "MM", fontFamily: "", fontSize: 24, color: "#ffffff" },
            groups: [{ id: "g", transform: xf({ translate: { x: 32, y: 0 } }) }],
        }
        const tex = await render([text])
        const px = gpu.readbackTexture(tex)
        if (!px) throw new Error("no readback")
        let left = 0, right = 0
        for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
            if (px.data[(y * 64 + x) * 4 + 3] > 64) { if (x < 32) left++; else right++ }
        }
        expect(right > 20).toBe(true)
        expect(left).toBe(0)
        gpu.releaseTexture(tex)
    })

    test("a Frame whose groups are folders renders today's pixels", async () => {
        // Folders, a mask and a key: the chain is the identity, so the raster
        // takes today's path and paints the same bytes.
        const keyframes: FrameKeyframes = {
            playhead: 0.5,
            tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 16, y: 0 } }] } },
        }
        const masks = [{ id: "mk", anchors: rect(8, 8, 30, 24), closed: true, mode: "add" }]
        const today = await render([square({ masks, maskGroupId: "g" })], { keyframes })
        const folders = await render([square({ masks, maskGroupId: "g", groups: [{ id: "outer" }, { id: "g", masks: ["mk"] }] })], { keyframes })
        expect(JSON.stringify(bytes(folders)) === JSON.stringify(bytes(today))).toBe(true)
        gpu.releaseTexture(today)
        gpu.releaseTexture(folders)
    })
})

// The feed: what computeFrameMembers hands the raster.

const FRAME = { id: "f", x: 100, y: 200 }

function path(id: string, parentId: string | undefined, x0: number, y0: number, x1: number, y1: number): VectorPath {
    // World anchors: the Frame sits at (100,200).
    return { id, frameId: "f", ...(parentId ? { parentId } : {}), anchors: rect(100 + x0, 200 + y0, 100 + x1, 200 + y1), closed: true, style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 } }
}

function group(id: string, parentId: string | undefined, extra: Partial<VectorGroup> = {}): VectorGroup {
    return { id, frameId: "f", ...(parentId ? { parentId } : {}), order: 0, ...extra }
}

describe("frame hierarchy feed: members carry their groups", () => {
    test("a folder-only Frame's members are today's: no groups on any member", () => {
        const members = computeFrameMembers(
            FRAME,
            [path("p1", "inner", 8, 8, 24, 24), path("p2", undefined, 30, 30, 40, 40)],
            [group("outer", undefined), group("inner", "outer", { masks: [{ id: "mk", anchors: rect(108, 208, 116, 224), closed: true, mode: "add" }] })],
        )
        expect(members.map(m => "groups" in m)).toEqual([false, false])
        expect(members.find(m => m.id === "p1")!.maskGroupId).toBe("inner")
    })

    test("a group with a rest transform puts every member's ancestors on it, outermost first", () => {
        const turn = xf({ pivot: { x: 16, y: 16 }, translate: { x: 4, y: 0 }, rotation: 0.5 })
        const members = computeFrameMembers(
            FRAME,
            [path("p1", "inner", 8, 8, 24, 24), path("p2", undefined, 30, 30, 40, 40)],
            [group("outer", undefined, { transform: turn }), group("inner", "outer", { masks: [{ id: "mk", anchors: rect(108, 208, 116, 224), closed: true, mode: "add" }] })],
        )
        const p1 = members.find(m => m.id === "p1")!
        const p2 = members.find(m => m.id === "p2")!
        expect(p1.groups?.map(g => g.id)).toEqual(["outer", "inner"])
        // Frame-local already, so not shifted by the Frame's origin.
        expect(p1.groups?.[0].transform).toEqual(turn)
        expect(p1.groups?.[1].masks).toEqual(["mk"])
        expect(p1.groups?.[1].transform).toBe(undefined)
        expect(p2.groups).toEqual([])
    })

    test("a group keyed by a track, with no rest transform, is fed too", () => {
        const f = { ...FRAME, params: { keyframes: { tracks: { g: { rotation: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } } } } }
        const members = computeFrameMembers(f, [path("p1", "g", 8, 8, 24, 24)], [group("g", undefined)])
        expect(members[0].groups?.map(g => g.id)).toEqual(["g"])
    })

    test("a group keyed by a state is fed too", () => {
        const f = { ...FRAME, params: { states: [{ id: "s0", holdSec: 1, overrides: {} }, { id: "s1", holdSec: 1, overrides: { g: { opacity: 0 } } }] } }
        const members = computeFrameMembers(f, [path("p1", "g", 8, 8, 24, 24)], [group("g", undefined)])
        expect(members[0].groups?.map(g => g.id)).toEqual(["g"])
    })
})

// Board placement under a skewing chain: a group's non-uniform scale over a
// turned child is no TRS. Native views draw T * R * skewX * S about their
// origin, which holds any 2x3 affine, so an image or a text draws it exactly.

/** x2 wide about (120,120), over a 45 degree turn: a rhombus. */
const SKEW: Affine = affineMultiply(
    trsAffine({ pivot: { x: 120, y: 120 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 1 }, rotation: 0 }),
    trsAffine({ pivot: { x: 120, y: 120 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 4 }),
)

function angle(v: string): number {
    return v.endsWith("rad") ? parseFloat(v) : parseFloat(v) * Math.PI / 180
}

/** The matrix a native view draws a placement with (styleApply folds the ops
 *  into one Transform2D; ToMatrix is T(o) R K S T(-o)). */
function drawnMatrix(p: MemberPlacement, w: number, h: number): Affine {
    let sx = 1, sy = 1, rot = 0, skX = 0
    for (const op of p.transform ?? []) {
        if ("scale" in op) { sx *= op.scale; sy *= op.scale }
        else if ("scaleX" in op) sx *= op.scaleX
        else if ("scaleY" in op) sy *= op.scaleY
        else if ("rotate" in op) rot += angle(op.rotate)
        else if ("skewX" in op) skX += angle(op.skewX)
        else throw new Error(`op not modelled: ${JSON.stringify(op)}`)
    }
    const [ox, oy] = p.transformOrigin ?? [0.5, 0.5]
    const o = { x: p.left + ox * w, y: p.top + oy * h }
    const c = Math.cos(rot), s = Math.sin(rot), k = Math.tan(skX)
    // R * K * S: columns (sx c, sx s) and (sy (k c - s), sy (k s + c)).
    const lin: Affine = [sx * c, sx * s, sy * (k * c - s), sy * (k * s + c), 0, 0]
    return affineMultiply([1, 0, 0, 1, o.x, o.y], affineMultiply(lin, [1, 0, 0, 1, -o.x, -o.y]))
}

function expectClose(a: { x: number; y: number }, b: { x: number; y: number }) {
    expect(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6).toBe(true)
}

describe("frame hierarchy placement: a skewing chain draws exactly", () => {
    const image = { id: "i1", frameId: "f", x: 0, y: 0, width: 40, height: 40, rotation: 0.3, source: { kind: "node", nodeId: "n" } } as FrameImageElement

    test("an image's four corners land where the chain puts them, own rotation under it", () => {
        const p = imageMemberPlacement(image, 100, 100, 7, 5, { affine: SKEW })
        expect(p.innerRotation).toBe(0)
        expect(p.width).toBe(40)
        expect(p.height).toBe(40)
        const drawn = drawnMatrix(p, 40, 40)
        const own = trsAffine({ pivot: { x: 120, y: 120 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.3 })
        const want = affineMultiply([1, 0, 0, 1, 7, 5], affineMultiply(SKEW, own))
        for (const [u, v] of [[0, 0], [40, 0], [40, 40], [0, 40]]) {
            expectClose(affineApply(drawn, p.left + u, p.top + v), affineApply(want, 100 + u, 100 + v))
        }
    })

    test("a text's origin and axes land where the chain puts them", () => {
        const t = { id: "t1", x: 0, y: 0, text: "Hi", fontFamily: "", fontSize: 20, color: "#fff", rotation: 15 } as TextObject
        const p = textMemberPlacement(t, 100, 100, 7, 5, { affine: SKEW })
        const drawn = drawnMatrix(p, 0, 0)
        const own = trsAffine({ pivot: { x: 100, y: 100 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 15 * Math.PI / 180 })
        const want = affineMultiply([1, 0, 0, 1, 7, 5], affineMultiply(SKEW, own))
        for (const [u, v] of [[0, 0], [30, 0], [0, 20], [30, 20]]) {
            expectClose(affineApply(drawn, p.left + u, p.top + v), affineApply(want, 100 + u, 100 + v))
        }
    })

    test("without an affine, a TRS override keeps today's path: own rotation on the inner view", () => {
        const o = { transform: { pivot: { x: 120, y: 120 }, translate: { x: 3, y: 0 }, scale: { x: 2, y: 1 }, rotation: 0.4 } }
        const p = imageMemberPlacement(image, 100, 100, 7, 5, o)
        expect(p.innerRotation).toBe(0.3)
        expect(p.transform).toEqual([{ rotate: "0.4rad" }, { scaleX: 2 }, { scaleY: 1 }])
    })

    test("native draws the skew: the rhombus a path under the same chain fills", () => {
        // The square (100..140) under SKEW is the rhombus |dx|/56.6 + |dy|/28.3 <= 1
        // about (120,120). (170,120) is inside it and outside the nearest TRS
        // (rotation, x scale, area); (120,155) is outside both.
        const flat = { ...image, rotation: 0 } as FrameImageElement
        const p = imageMemberPlacement(flat, 100, 100, 0, 0, { affine: SKEW })
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 300, height: 300, backgroundColor: "#000000" }}>
                <View style={{ position: "absolute", left: p.left, top: p.top, width: p.width, height: p.height, backgroundColor: "#ffffff", transform: p.transform, transformOrigin: p.transformOrigin }} />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()
        const lum = (x: number, y: number) => {
            const px = pixelAt(x, y)
            return (px.r + px.g + px.b) / 3
        }
        expect(lum(170, 120) > 200).toBe(true)
        expect(lum(120, 100) > 200).toBe(true)
        expect(lum(70, 120) > 200).toBe(true)
        expect(lum(120, 155) < 50).toBe(true)
        expect(lum(150, 140) < 50).toBe(true)
    })
})

type FrameImageRender = Extract<FrameRenderItem, { image: unknown }>["image"]
type FrameTextRender = Extract<FrameRenderItem, { text: unknown }>["text"]

describe("frame hierarchy render items: images and text carry a skewing chain", () => {
    const rect = new Map([["vf1", { x: 100, y: 100, width: 400, height: 300 }]])
    const XFv = (o: Partial<VectorGroupTransform>) => xf({ pivot: { x: 150, y: 105 }, ...o })
    // World (130,80) in the Frame at (100,100): Frame-local (30,-20) .. (70,20).
    const img = { id: "i1", frameId: "vf1", parentId: "inner", x: 130, y: 80, width: 40, height: 40, source: { kind: "node", nodeId: "n" } } as FrameImageElement
    const txt = { id: "t1", frameId: "vf1", parentId: "inner", x: 140, y: 90, text: "Hi", fontFamily: "", fontSize: 20, color: "#fff" } as TextObject
    const items = (groups: VectorGroup[]) => {
        const lists = buildFrameRenderLists({ paths: [], groups, frameImages: [img], frameTexts: [txt], frameClips: rect })
        let image: FrameImageRender | undefined, text: FrameTextRender | undefined
        for (const i of lists.clipGroups[0].items) {
            if ("image" in i) image = i.image
            if ("text" in i) text = i.text
        }
        if (!image || !text) throw new Error("no image or text item")
        return { image, text }
    }

    test("a skewing chain: the items carry it, and their placements draw it", () => {
        const groups: VectorGroup[] = [
            { id: "outer", frameId: "vf1", order: 0, transform: XFv({ scale: { x: 1, y: 0.5 } }) },
            { id: "inner", frameId: "vf1", order: 0, parentId: "outer", transform: XFv({ rotation: Math.PI / 4 }) },
        ]
        const chain = parentChainAffine(groupIndex(groups), "inner")
        const { image, text } = items(groups)
        expect(image.override?.affine !== undefined).toBe(true)
        expect(text.override?.affine !== undefined).toBe(true)
        const ip = imageMemberPlacement(image.el, image.localX, image.localY, image.offsetX, image.offsetY, image.override)
        const drawnI = drawnMatrix(ip, 40, 40)
        for (const [u, v] of [[0, 0], [40, 0], [40, 40], [0, 40]]) {
            const q = affineApply(chain, image.localX + u, image.localY + v)
            expectClose(affineApply(drawnI, ip.left + u, ip.top + v), { x: q.x + image.offsetX, y: q.y + image.offsetY })
        }
        const tp = textMemberPlacement(text.el, text.localX, text.localY, text.offsetX, text.offsetY, text.override)
        const drawnT = drawnMatrix(tp, 0, 0)
        for (const [u, v] of [[0, 0], [30, 0], [0, 20]]) {
            const q = affineApply(chain, text.localX + u, text.localY + v)
            expectClose(affineApply(drawnT, tp.left + u, tp.top + v), { x: q.x + text.offsetX, y: q.y + text.offsetY })
        }
    })

    test("a chain a TRS holds carries no affine", () => {
        const { image, text } = items([
            { id: "outer", frameId: "vf1", order: 0, transform: XFv({ rotation: 0.4, scale: { x: 2, y: 2 } }) },
            { id: "inner", frameId: "vf1", order: 0, parentId: "outer" },
        ])
        expect(image.override?.affine).toBe(undefined)
        expect(text.override?.affine).toBe(undefined)
    })
})
