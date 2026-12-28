// Frame groups as real parents (#993): the composition chain (pipeline-core)
// and the bounds API smart alignment reads (frame-hierarchy). A group with
// no rest transform and no animation is a folder, exactly as before #993.

import { describe, test, expect } from "./framework"
import {
    trsAffine, affineApply, affineInvert, isIdentityAffine, groupIndex, ancestorIds,
    elementAffine, parentChainAffine, parentChainOpacity, chainIsIdentity, frameHasGroupTransforms, evaluateStates, DEFAULT_STATE_TRANSITION, affineToPivotTRS, groupAnimationPivots, affineMultiply,
} from "../src/pipeline-core"
import {
    frameElementsFrameBounds, frameElementsWorldBounds, elementWorldBounds, elementFrameBounds,
    frameToParentMatrix, worldToParentMatrix, frameDeltaToLocal, worldDeltaToLocal, parentOf, frameToWorldMatrix,
} from "../src/frame-hierarchy"
import type { FrameScene } from "../src/frame-hierarchy"
import { applySetVectorGroupProps } from "../src/node-graph"
import type { GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform } from "../src/graph-model"
import type { FrameState, VectorFrameParams } from "../src/node-types"

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b) < eps).toBe(true)
const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const STYLE = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})

function frame(params: Partial<VectorFrameParams> = {}, x = 100, y = 50): GraphNode {
    return { id: "f", type: "vectorFrame", x, y, width: 200, height: 200, label: "Frame", inputs: [], outputs: [], params: params as Record<string, unknown> }
}
/** A world-space square, `size` wide, top-left at (x, y). */
function square(id: string, x: number, y: number, size: number, parentId?: string): VectorPath {
    return { id, anchors: [A(x, y), A(x + size, y), A(x + size, y + size), A(x, y + size)], closed: true, style: STYLE, frameId: "f", parentId }
}
function scene(paths: VectorPath[], groups: VectorGroup[], params: Partial<VectorFrameParams> = {}): FrameScene {
    return { frame: frame(params), paths, groups, images: [], texts: [] }
}

describe("frame hierarchy: the chain", () => {
    test("trsAffine turns about the pivot and translates after", () => {
        const m = trsAffine({ pivot: { x: 10, y: 10 }, translate: { x: 5, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2 })
        const p = affineApply(m, 20, 10)   // a quarter turn about (10, 10) puts (20, 10) at (10, 20)
        near(p.x, 15); near(p.y, 20)
        const back = affineApply(affineInvert(m), p.x, p.y)
        near(back.x, 20); near(back.y, 10)
    })

    test("nested groups compose outermost first, opacity multiplies down", () => {
        const groups = [
            { id: "outer", frameId: "f", order: 0, transform: XF({ translate: { x: 100, y: 0 }, opacity: 0.5 }) },
            { id: "inner", frameId: "f", order: 0, parentId: "outer", transform: XF({ pivot: { x: 0, y: 0 }, rotation: Math.PI, opacity: 0.5 }) },
        ]
        const idx = groupIndex(groups)
        expect(ancestorIds(idx, "inner")).toEqual(["outer", "inner"])
        // inner turns (10, 0) to (-10, 0) about the origin, outer then shifts it by +100.
        const p = affineApply(parentChainAffine(idx, "inner"), 10, 0)
        near(p.x, 90); near(p.y, 0)
        near(parentChainOpacity(idx, "inner"), 0.25)
    })

    test("a group's animation acts after its rest transform, and a member's own override innermost", () => {
        const groups = [{ id: "g", frameId: "f", order: 0, transform: XF({ translate: { x: 10, y: 0 } }) }]
        const idx = groupIndex(groups)
        const resolved = new Map([
            ["g", { transform: { pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0 } }],
            ["m", { transform: { pivot: { x: 0, y: 0 }, translate: { x: 1, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } }],
        ])
        // m: (0,0) -> own +1 -> (1,0) -> rest +10 -> (11,0) -> anim x2 -> (22,0).
        const p = affineApply(elementAffine(idx, { id: "m", parentId: "g" }, resolved), 0, 0)
        near(p.x, 22); near(p.y, 0)
    })

    test("folders stay identity: no rest transform, no animation", () => {
        const groups = [{ id: "g", frameId: "f", order: 0 }, { id: "h", frameId: "f", order: 0, parentId: "g" }]
        const idx = groupIndex(groups)
        expect(chainIsIdentity(idx, "h")).toBe(true)
        expect(frameHasGroupTransforms(groups)).toBe(false)
        // A moved pivot alone moves nothing.
        expect(frameHasGroupTransforms([{ id: "g", transform: XF({ pivot: { x: 40, y: 40 } }) }])).toBe(false)
        expect(frameHasGroupTransforms([{ id: "g", transform: XF({ rotation: 0.1 }) }])).toBe(true)
        expect(frameHasGroupTransforms(groups, new Map([["g", { opacity: 0.5 }]]))).toBe(true)
    })

    test("affineToPivotTRS: a TRS chain decomposes exactly, a skew says so", () => {
        const m = affineMultiply(trsAffine({ pivot: { x: 5, y: 5 }, translate: { x: 3, y: -2 }, scale: { x: 2, y: 2 }, rotation: 0.7 }),
            trsAffine({ pivot: { x: 1, y: 9 }, translate: { x: 0, y: 4 }, scale: { x: 1.5, y: 1.5 }, rotation: -0.2 }))
        const { trs, exact } = affineToPivotTRS(m, { x: 10, y: 20 })
        expect(exact).toBe(true)
        const r = trsAffine(trs)
        for (let i = 0; i < 6; i++) near(r[i], m[i])
        // A flip keeps its sign in the y scale.
        const flip = affineToPivotTRS([1, 0, 0, -1, 0, 0], { x: 0, y: 0 })
        expect(flip.exact).toBe(true); near(flip.trs.scale.y, -1)
        // A squash then a turn skews.
        const skew = affineMultiply(trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 0.5 }, rotation: 0 }),
            trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 4 }))
        expect(affineToPivotTRS(skew, { x: 0, y: 0 }).exact).toBe(false)
    })

    test("groupAnimationPivots: the rest pivot where the rest put it, else the members' bounds centre", () => {
        const pivots = groupAnimationPivots(
            [{ id: "outer" }, { id: "inner", parentId: "outer" }, { id: "rest", transform: XF({ pivot: { x: 4, y: 4 }, translate: { x: 1, y: 2 } }) }, { id: "empty" }],
            [{ parentId: "inner", bounds: { x: 0, y: 0, width: 10, height: 10 } }, { parentId: "outer", bounds: { x: 20, y: 0, width: 10, height: 30 } }],
        )
        expect(pivots.get("inner")).toEqual({ x: 5, y: 5 })
        expect(pivots.get("outer")).toEqual({ x: 15, y: 15 })
        expect(pivots.get("rest")).toEqual({ x: 5, y: 6 })
        expect(pivots.get("empty")).toEqual({ x: 0, y: 0 })
    })

    test("a dangling parentId and a cycle both end the chain", () => {
        const idx = groupIndex([
            { id: "a", parentId: "b", transform: XF({ translate: { x: 1, y: 0 } }) },
            { id: "b", parentId: "a", transform: XF({ translate: { x: 1, y: 0 } }) },
        ])
        expect(ancestorIds(idx, "gone")).toEqual([])
        expect(ancestorIds(idx, "a").length).toBe(2)
    })

    test("setVectorGroupProps stores a transform, keeps a pivot-only one, and null clears", () => {
        const g: VectorGroup = { id: "g", frameId: "f", order: 0 }
        const set = applySetVectorGroupProps([g], { groupId: "g", transform: XF({ rotation: 1 }) })
        expect(set[0].transform?.rotation).toBe(1)
        const pivotOnly = applySetVectorGroupProps(set, { groupId: "g", transform: XF({ pivot: { x: 3, y: 4 } }) })
        expect(pivotOnly[0].transform?.pivot).toEqual({ x: 3, y: 4 })
        const cleared = applySetVectorGroupProps(pivotOnly, { groupId: "g", transform: null })
        expect("transform" in cleared[0]).toBe(false)
    })
})

describe("frame hierarchy: States", () => {
    test("groups stay out of the stagger: member offsets match a Frame without them", () => {
        const s0: FrameState = { id: "s0", holdSec: 0, overrides: {} }
        const moved = { transform: { pivot: { x: 0, y: 0 }, translate: { x: 100, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } }
        const s1: FrameState = { id: "s1", holdSec: 1, overrides: { a: moved, b: moved, g: moved } }
        const tr = [{ ...DEFAULT_STATE_TRANSITION, duration: 0.5, bounce: 0, stagger: 0.4, staggerFrom: "start" as const }]
        const at = (t: number, ids: string[], groupIds?: Set<string>) =>
            evaluateStates({ states: [s0, s1], transitions: tr, t, elementIds: ids, groupIds })
        for (const t of [0.1, 0.3, 0.5]) {
            const plain = at(t, ["a", "b"])
            const withGroup = at(t, ["a", "g", "b"], new Set(["g"]))
            near(withGroup.get("a")!.transform.translate.x, plain.get("a")!.transform.translate.x)
            near(withGroup.get("b")!.transform.translate.x, plain.get("b")!.transform.translate.x)
            // The group starts with the transition, like the first member.
            near(withGroup.get("g")!.transform.translate.x, plain.get("a")!.transform.translate.x)
        }
    })
})

describe("frame hierarchy: bounds and inverses (smart alignment's API)", () => {
    test("today's Frame: world bounds are the drawn geometry; Frame bounds subtract the Frame's origin", () => {
        const sc = scene([square("p", 120, 70, 20)], [])
        expect(elementWorldBounds(sc, "p")).toEqual({ minX: 120, minY: 70, maxX: 140, maxY: 90 })
        expect(elementFrameBounds(sc, "p")).toEqual({ minX: 20, minY: 20, maxX: 40, maxY: 40 })
        expect(isIdentityAffine(worldToParentMatrix(sc, "p"))).toBe(true)
        expect(frameDeltaToLocal(sc, "p", 3, 4)).toEqual({ dx: 3, dy: 4 })
        expect(parentOf(sc, "p")).toBe(null)
        expect(elementWorldBounds(sc, "nope")).toBe(null)
    })

    test("a group is the union of its children, and a rotated group's members move", () => {
        // Two 20 px squares at Frame (20,20) and (60,20); the group turns a
        // quarter about Frame (50, 30), the pair's bounds centre.
        const paths = [square("a", 120, 70, 20, "g"), square("b", 160, 70, 20, "g")]
        const folder = scene(paths, [{ id: "g", frameId: "f", order: 0 }])
        expect(frameElementsFrameBounds(folder).get("g")).toEqual({ minX: 20, minY: 20, maxX: 80, maxY: 40 })
        expect(parentOf(folder, "a")).toBe("g")

        const turned = scene(paths, [{ id: "g", frameId: "f", order: 0, transform: XF({ pivot: { x: 50, y: 30 }, rotation: Math.PI / 2 }) }])
        const fb = frameElementsFrameBounds(turned)
        const g = fb.get("g")!
        near(g.minX, 40); near(g.maxX, 60); near(g.minY, 0); near(g.maxY, 60)
        const a = fb.get("a")!   // (20..40, 20..40) about (50,30) -> x 40..60, y 0..20
        near(a.minX, 40); near(a.maxX, 60); near(a.minY, 0); near(a.maxY, 20)
        const wb = frameElementsWorldBounds(turned).get("a")!
        near(wb.minX, 140); near(wb.minY, 50)
    })

    test("the inverse maps a Frame-space drag into the rotated parent's space", () => {
        const paths = [square("a", 120, 70, 20, "g")]
        const sc = scene(paths, [{ id: "g", frameId: "f", order: 0, transform: XF({ pivot: { x: 30, y: 30 }, rotation: Math.PI / 2 }) }])
        // Dragging right on screen moves a quarter-turned child along its own -y.
        const d = frameDeltaToLocal(sc, "a", 10, 0)
        near(d.dx, 0); near(d.dy, -10)
        const w = worldDeltaToLocal(sc, "a", 10, 0)
        near(w.dx, 0); near(w.dy, -10)
        // Round trip: a stored point, drawn, then mapped back, is itself.
        const m = frameToParentMatrix(sc, "a")
        const drawn = affineApply(affineInvert(m), 125, 75)
        const back = affineApply(m, drawn.x, drawn.y)
        near(back.x, 125); near(back.y, 75)
    })

    test("a Keyframes key on the group moves its bounds at the playhead", () => {
        const params: Partial<VectorFrameParams> = {
            animationMode: "keyframes",
            keyframes: {
                playhead: 1,
                tracks: { g: { pivot: { x: 30, y: 30 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 2, v: { x: 40, y: 0 } }] } },
            },
        }
        const sc = scene([square("a", 120, 70, 20, "g")], [{ id: "g", frameId: "f", order: 0 }], params)
        const b = elementFrameBounds(sc, "a")!
        near(b.minX, 40); near(b.maxX, 60)
        // `time` resolves elsewhere than the playhead.
        const at0 = elementFrameBounds({ ...sc, time: 0 }, "a")!
        near(at0.minX, 20)
    })

    test("a pivot-less member track turns about the member's centre, as the raster does", () => {
        const params: Partial<VectorFrameParams> = {
            animationMode: "keyframes",
            keyframes: { playhead: 1, tracks: { p: { rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: Math.PI / 2 }] } } },
        }
        const b = elementFrameBounds(scene([square("p", 120, 70, 20)], [], params), "p")!
        near(b.minX, 20); near(b.minY, 20); near(b.maxX, 40); near(b.maxY, 40)
    })

    test("a hidden group, and members under it, have no bounds", () => {
        const sc = scene([square("a", 120, 70, 20, "g")], [{ id: "g", frameId: "f", order: 0, visible: false }])
        expect(elementFrameBounds(sc, "a")).toBe(null)
        expect(elementFrameBounds(sc, "g")).toBe(null)
    })

    test("a stray rotation on a Frame is not its space's (#999)", () => {
        // A Frame has no rotation (frame-no-rotation.test); one that reaches
        // a scene anyway turns nothing, as nothing draws it.
        const f = { ...frame(), rotation: Math.PI / 2 }
        const c = affineApply(frameToWorldMatrix(f), 0, 0)
        near(c.x, 100); near(c.y, 50)
        const sc: FrameScene = { frame: f, paths: [square("p", 100, 50, 10)], groups: [], images: [], texts: [] }
        const d = frameDeltaToLocal(sc, "p", 10, 0)
        near(d.dx, 10); near(d.dy, 0)
    })
})
