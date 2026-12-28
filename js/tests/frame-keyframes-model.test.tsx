// Frame Keyframes K-P0 (#631): the ops + THE RULE pins (model level).
// docs/frame-keyframes-design.md § 3.3: keys on the channel -> upsert at the
// playhead; no keys + playhead 0 -> base; no keys + playhead > 0 -> two keys.

import { describe, test, expect } from "./framework"
import {
    writeKeyAt, translateKeyAt, setKeyframeTransformAt, keyframeTransformAt, setKeyOpacityAt, setKeyVisibleAt,
    deleteKeyAt, pruneKeyTracks, setKeyframePlayhead, keyWriteTarget, memberHasKeys, sampleChannelAt,
    memberEditTarget, suppressesAnchorEdit, translateMemberOverride, setMemberOverrideTransform, memberOverrideTransform,
    setMemberVisible, setMemberOpacity, isMemberVisible, memberOpacity, animationParamWrite, memberAuthoringLabel,
    computeFrameStatesContentHash, planGroupMove,
} from "../src/node-graph"
import type { GroupMoveSnapshot } from "../src/node-graph"
import type { VectorFrameParams, FrameState } from "../src/node-types"
import type { VectorPath } from "../src/graph-model"

function near(a: number, b: number, eps = 1e-6) {
    expect(Math.abs(a - b) < eps).toBe(true)
}

const BASE: VectorFrameParams = { width: 300, height: 300 }
const at = (t: number, p: VectorFrameParams = BASE) => setKeyframePlayhead(p, t)

describe("frame keyframes model: THE RULE", () => {
    test("no keys + t=0 is a base edit (no key written)", () => {
        const p = at(0)
        expect(keyWriteTarget(p, "m1", "translate")).toBe("base")
        expect(writeKeyAt(p, "m1", "translate", 0, { x: 5, y: 5 })).toBe(p)
        expect(memberEditTarget(p, "m1")).toBe("base")
        expect(suppressesAnchorEdit(p)).toBe(false)
    })

    test("no keys + t>0 writes TWO keys: identity at 0, the value at t", () => {
        const p = at(1)
        expect(keyWriteTarget(p, "m1", "translate")).toBe("key")
        expect(memberEditTarget(p, "m1")).toBe("override")
        expect(suppressesAnchorEdit(p)).toBe(true)
        const next = writeKeyAt(p, "m1", "translate", 1, { x: 40, y: 20 })
        const keys = next.keyframes!.tracks.m1.translate!
        expect(keys.length).toBe(2)
        expect(keys[0]).toEqual({ t: 0, v: { x: 0, y: 0 } })
        expect(keys[1]).toEqual({ t: 1, v: { x: 40, y: 20 } })
        // Mode is derived from the keys - no second write needed.
        expect(memberHasKeys(next, "m1")).toBe(true)
    })

    test("keys present: a write at an existing time updates in place, a new time inserts sorted", () => {
        let p = writeKeyAt(at(1), "m1", "opacity", 1, 0.5)
        p = writeKeyAt(p, "m1", "opacity", 1, 0.25)
        expect(p.keyframes!.tracks.m1.opacity!.length).toBe(2)
        near(p.keyframes!.tracks.m1.opacity![1].v, 0.25)
        p = writeKeyAt(p, "m1", "opacity", 0.5, 0.75)
        expect(p.keyframes!.tracks.m1.opacity!.map(k => k.t)).toEqual([0, 0.5, 1])
        // With keys, t=0 IS a key write (THE RULE), not a base edit.
        p = writeKeyAt(p, "m1", "opacity", 0, 0.1)
        near(p.keyframes!.tracks.m1.opacity![0].v, 0.1)
        expect(memberEditTarget(at(0, p), "m1")).toBe("override")
    })

    test("a no-op write returns the input unchanged", () => {
        const p = writeKeyAt(at(1), "m1", "opacity", 1, 0.5)
        expect(writeKeyAt(p, "m1", "opacity", 1, 0.5)).toBe(p)
    })
})

describe("frame keyframes model: writers", () => {
    test("translateKeyAt adds a TOTAL delta to the value shown at t (snapshot semantics)", () => {
        let p = writeKeyAt(at(2), "m1", "translate", 2, { x: 100, y: 0 })
        // At t=1 the linear-ish value is mid-way; the drag delta measures from THAT.
        const shown = sampleChannelAt(p, "m1", "translate", 1)
        p = translateKeyAt(p, "m1", 1, 10, 5)
        const k1 = p.keyframes!.tracks.m1.translate!.find(k => k.t === 1)!
        near(k1.v.x, shown.x + 10)
        near(k1.v.y, shown.y + 5)
        // Re-planning from the SAME snapshot never compounds.
        const p2 = translateKeyAt(p, "m1", 1, 10, 5)
        near(p2.keyframes!.tracks.m1.translate!.find(k => k.t === 1)!.v.x, k1.v.x + 10)
        expect(translateKeyAt(p, "m1", 1, 0, 0)).toBe(p)
    })

    test("setKeyframeTransformAt records the pivot once and rebases later writes onto it", () => {
        const xf = { pivot: { x: 50, y: 50 }, translate: { x: 10, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0 }
        let p = setKeyframeTransformAt(at(1), "m1", 1, xf)
        const tr = p.keyframes!.tracks.m1
        expect(tr.pivot).toEqual({ x: 50, y: 50 })
        expect(tr.translate!.length).toBe(2)
        expect(tr.scale!.length).toBe(2)
        // Rotation stayed 0 and has no keys: no identity pair (#722).
        expect(tr.rotation).toBe(undefined)
        near(tr.scale![1].v.x, 2)
        // A second write about a DIFFERENT pivot must not move the pivot;
        // the mapping is preserved by rebasing (identity check: same
        // mapping expressed about the stored pivot gives the same values).
        const xfElsewhere = { ...xf, pivot: { x: 0, y: 0 }, translate: { x: 10 + 50 - 100, y: 50 - 100 } }
        p = setKeyframeTransformAt(p, "m1", 1, xfElsewhere)
        expect(p.keyframes!.tracks.m1.pivot).toEqual({ x: 50, y: 50 })
        const r = keyframeTransformAt(p, "m1", 1)!
        near(r.translate.x, 10)
        near(r.translate.y, 0)
        near(r.scale.x, 2)
    })

    test("the transform box writes no key on an unkeyed channel it left alone (#722)", () => {
        const pivot = { x: 50, y: 50 }
        // At 0 on a member keyed only in translate: a turn keys rotation alone.
        let p = writeKeyAt(at(0), "m1", "translate", 1, { x: 30, y: 0 })
        p = setKeyframeTransformAt(p, "m1", 0, { pivot, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5 })
        let tr = p.keyframes!.tracks.m1
        expect(tr.rotation).toEqual([{ t: 0, v: 0.5 }])
        expect(tr.scale).toBe(undefined)
        expect(tr.translate!.length).toBe(2)
        // Past 0 on an unkeyed member: a move keys translate alone.
        p = setKeyframeTransformAt(at(1), "m2", 1, { pivot, translate: { x: 12, y: 4 }, scale: { x: 1, y: 1 }, rotation: 0 })
        tr = p.keyframes!.tracks.m2
        expect(tr.translate).toEqual([{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 12, y: 4 } }])
        expect(tr.scale).toBe(undefined)
        expect(tr.rotation).toBe(undefined)
    })

    test("a channel that has keys is still written by the box, even unchanged (#722)", () => {
        const pivot = { x: 50, y: 50 }
        let p = writeKeyAt(at(1), "m1", "scale", 1, { x: 2, y: 2 })
        // Scale has keys, so the box keys it at 0.5 whatever value it carries.
        p = setKeyframeTransformAt(setKeyframePlayhead(p, 0.5), "m1", 0.5, { pivot, translate: { x: 5, y: 0 }, scale: { x: 1.5, y: 1.5 }, rotation: 0 })
        const tr = p.keyframes!.tracks.m1
        expect(tr.scale!.map(k => k.t)).toEqual([0, 0.5, 1])
        expect(tr.rotation).toBe(undefined)
        expect(tr.translate!.map(k => k.t)).toEqual([0, 0.5])
    })

    test("opacity / visible writers, delete, prune", () => {
        let p = setKeyOpacityAt(at(1), "m1", 1, 0.3)
        p = setKeyVisibleAt(p, "m2", 1, false)
        expect(p.keyframes!.tracks.m1.opacity!.length).toBe(2)
        expect(p.keyframes!.tracks.m2.visible).toEqual([{ t: 0, v: true }, { t: 1, v: false }])
        p = deleteKeyAt(p, "m1", "opacity", 1)
        expect(p.keyframes!.tracks.m1.opacity!.length).toBe(1)
        p = deleteKeyAt(p, "m1", "opacity", 0)
        expect(p.keyframes!.tracks.m1.opacity).toBe(undefined)
        const pruned = pruneKeyTracks(p, new Set(["m1"]))
        expect(Object.keys(pruned.keyframes!.tracks)).toEqual(["m1"])
        expect(pruneKeyTracks(pruned, new Set(["m1"]))).toBe(pruned)
    })
})

describe("frame keyframes model: the writer seam dispatches on mode", () => {
    const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
    const statesParams: VectorFrameParams = { ...BASE, states, activeState: 1 }

    test("States: the seam is the old behaviour, verbatim", () => {
        const next = translateMemberOverride(statesParams, "m1", 7, -3)
        expect(next.states![1].overrides.m1.transform!.translate).toEqual({ x: 7, y: -3 })
        expect(animationParamWrite(statesParams, next)!.paramKey).toBe("states")
        expect(memberOverrideTransform(next, "m1")!.translate).toEqual({ x: 7, y: -3 })
        expect(memberAuthoringLabel(statesParams)).toBe("in state 2")
        expect(isMemberVisible(setMemberVisible(statesParams, "m1", false), "m1")).toBe(false)
        near(memberOpacity(setMemberOpacity(statesParams, "m1", 0.4), "m1"), 0.4)
    })

    test("Keyframes: the same calls write keys at the playhead", () => {
        const p = at(1.2)
        const next = translateMemberOverride(p, "m1", 7, -3)
        const w = animationParamWrite(p, next)!
        expect(w.paramKey).toBe("keyframes")
        expect(next.keyframes!.tracks.m1.translate!.map(k => k.t)).toEqual([0, 1.2])
        expect(memberOverrideTransform(next, "m1")!.translate).toEqual({ x: 7, y: -3 })
        // Nothing in Keyframes: the timeline already shows the playhead.
        expect(memberAuthoringLabel(p)).toBe("")
        const vis = setMemberVisible(p, "m1", false)
        expect(isMemberVisible(vis, "m1")).toBe(false)
        expect(isMemberVisible(at(0, vis), "m1")).toBe(true)
        const op = setMemberOpacity(p, "m1", 0.4)
        near(memberOpacity(op, "m1"), 0.4)
        near(memberOpacity(at(0, op), "m1"), 1)
        const xf = setMemberOverrideTransform(p, "m1", { pivot: { x: 1, y: 1 }, translate: { x: 3, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5 })
        near(memberOverrideTransform(xf, "m1")!.rotation, 0.5)
        // A no-mode frame writes nothing anywhere.
        expect(translateMemberOverride(BASE, "m1", 1, 1)).toBe(BASE)
        expect(animationParamWrite(BASE, BASE)).toBe(null)
    })

    test("group move plans a `keyframes` write for keyed / scrubbed members", () => {
        const anch = (x: number, y: number) => [{ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }]
        const snap: GroupMoveSnapshot = {
            leadId: "a",
            leadBase: { x: 0, y: 0 },
            members: [
                { id: "a", anchors: anch(0, 0), frameId: "fK", stateIndex: 0, override: true },   // keyframes, scrubbed
                { id: "c", anchors: anch(20, 0), frameId: "fK", stateIndex: 0, override: false }, // keyframes, base
            ],
            frameParams: new Map([["fK", at(1)]]),
        }
        const plan = planGroupMove(snap, 7, -3)
        expect(plan.stateWrites.length).toBe(1)
        expect(plan.stateWrites[0].paramKey).toBe("keyframes")
        const kf = plan.stateWrites[0].value as VectorFrameParams["keyframes"]
        expect(kf!.tracks.a.translate!.map(k => k.t)).toEqual([0, 1])
        expect("c" in kf!.tracks).toBe(false)
        expect(plan.basePathIds).toEqual(["c"])
    })

    test("the content hash covers tracks but not the playhead", () => {
        const path: VectorPath = { id: "m1", anchors: [{ x: 10, y: 10, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: { fill: "none", stroke: "#000000", strokeWidth: 1 }, frameId: "vf" }
        const frame = (params: VectorFrameParams) => ({ id: "vf", x: 0, y: 0, params })
        const h0 = computeFrameStatesContentHash(frame(BASE), [path])
        const keyed = writeKeyAt(at(1), "m1", "opacity", 1, 0.5)
        const h1 = computeFrameStatesContentHash(frame(keyed), [path])
        expect(h1 === h0).toBe(false)
        expect(computeFrameStatesContentHash(frame(at(2, keyed)), [path])).toBe(h1)
        expect(computeFrameStatesContentHash(frame(writeKeyAt(keyed, "m1", "opacity", 1, 0.6)), [path]) === h1).toBe(false)
    })
})
