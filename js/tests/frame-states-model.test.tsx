// Frame States P1 (#537): the pure state-ops model + state-aware members.
//
// Pins the invariants from docs/archive/design/frame-states-design.md and frameStates.ts:
// base state (index 0) never deleted/reordered/overridden, duplication copies
// the override map deeply (id carry-over IS the matching), and
// computeFrameMembers renders the SELECTED arrangement (visible filter,
// frame-local transform after rebase, opacity threading, member ids).

import { describe, test, expect } from "./framework"
import {
    addFrameState,
    selectFrameState,
    deleteFrameState,
    reorderFrameState,
    setFrameStateHold,
    translateStateOverride,
    setStateOverrideVisible,
    setStateOverrideOpacity,
    stateOverrideOpacity,
    isElementVisibleInState,
    pruneStateOverrides,
    activeStateIndex,
    computeFrameMembers,
    DEFAULT_STATE_HOLD_SEC,
    graphToDocumentGraph,
    applyGraphAction,
    applyReparentVectorItem,
    planGroupMove,
    frameMembersInOrder,
} from "../src/node-graph"
import type { GroupMoveSnapshot } from "../src/node-graph"
import type { VectorFrameParams } from "../src/node-types"
import type { VectorPath, TextObject } from "../src/graph-model"
import { getFrameImagePhantomConnections } from "../src/graph-model"
import { vectorFrameNode, frameBakesAlpha } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import type { VideoCompositionDesc } from "../src/video"
import { evaluateStates, buildStateSchedule } from "../src/pipeline-core"

const BASE_PARAMS: VectorFrameParams = { width: 200, height: 150 }

function memberPath(id: string, x: number, y: number): VectorPath {
    return {
        id,
        anchors: [{ x, y, inDx: -2, inDy: 0, outDx: 3, outDy: 1 }],
        closed: false,
        style: { fill: "none", stroke: "#fff", strokeWidth: 1 },
        frameId: "vf1",
    }
}

describe("frame states - ops", () => {
    test("first add materializes base + duplicate, selects the new state", () => {
        const p = addFrameState(BASE_PARAMS)
        expect(p.states?.length).toBe(2)
        expect(p.activeState).toBe(1)
        expect(Object.keys(p.states![0].overrides).length).toBe(0)
        expect(p.states![0].holdSec).toBe(DEFAULT_STATE_HOLD_SEC)
        expect(p.states![0].id === p.states![1].id).toBe(false)
        // Input untouched (pure op).
        expect(BASE_PARAMS.states).toBe(undefined)
    })

    test("add duplicates the ACTIVE state's overrides deeply", () => {
        let p = addFrameState(BASE_PARAMS)
        p = translateStateOverride(p, 1, "el1", 10, 5)
        p = addFrameState(p) // duplicates state 1 -> new state 2, selected
        expect(p.states?.length).toBe(3)
        expect(p.activeState).toBe(2)
        expect(p.states![2].overrides.el1.transform?.translate.x).toBe(10)
        // Deep copy: moving el1 further in state 2 must not touch state 1.
        p = translateStateOverride(p, 2, "el1", 1, 1)
        expect(p.states![2].overrides.el1.transform?.translate.x).toBe(11)
        expect(p.states![1].overrides.el1.transform?.translate.x).toBe(10)
    })

    test("select clamps and no-ops on same index", () => {
        let p = addFrameState(BASE_PARAMS)
        p = selectFrameState(p, 0)
        expect(activeStateIndex(p)).toBe(0)
        expect(selectFrameState(p, 99).activeState).toBe(1)
        expect(selectFrameState(BASE_PARAMS, 3)).toBe(BASE_PARAMS)
    })

    test("delete refuses base, adjusts the active index", () => {
        let p = addFrameState(addFrameState(BASE_PARAMS)) // [base, s1, s2], active 2
        expect(deleteFrameState(p, 0)).toBe(p)
        p = deleteFrameState(p, 2)
        expect(p.states?.length).toBe(2)
        expect(p.activeState).toBe(1)
        p = deleteFrameState(p, 1)
        expect(p.states?.length).toBe(1)
        expect(p.activeState).toBe(0)
        expect(deleteFrameState(p, 0)).toBe(p) // last state = the base, kept
    })

    test("reorder moves non-base states and follows the active state by id", () => {
        let p = addFrameState(addFrameState(BASE_PARAMS)) // [base, s1, s2], active 2
        const s2id = p.states![2].id
        p = reorderFrameState(p, 2, 1)
        expect(p.states![1].id).toBe(s2id)
        expect(activeStateIndex(p)).toBe(1) // still the same state, new slot
        expect(reorderFrameState(p, 0, 1)).toBe(p) // base never moves
        expect(reorderFrameState(p, 1, 0)).toBe(p) // nothing moves INTO base
    })

    test("hold set + clamp", () => {
        let p = addFrameState(BASE_PARAMS)
        p = setFrameStateHold(p, 1, 2.5)
        expect(p.states![1].holdSec).toBe(2.5)
        expect(setFrameStateHold(p, 1, -3).states![1].holdSec).toBe(0)
        expect(setFrameStateHold(p, 9, 1)).toBe(p)
    })

    test("translateStateOverride refuses base and composes deltas", () => {
        let p = addFrameState(BASE_PARAMS)
        expect(translateStateOverride(p, 0, "el1", 5, 5)).toBe(p)
        p = translateStateOverride(p, 1, "el1", 10, 5)
        p = translateStateOverride(p, 1, "el1", -3, 2)
        const t = p.states![1].overrides.el1.transform!
        expect(t.translate.x).toBe(7)
        expect(t.translate.y).toBe(7)
        expect(t.scale.x).toBe(1)
        expect(t.rotation).toBe(0)
        expect(translateStateOverride(p, 1, "el1", 0, 0)).toBe(p)
    })

    test("pruneStateOverrides drops orphan element keys", () => {
        let p = addFrameState(BASE_PARAMS)
        p = translateStateOverride(p, 1, "gone", 1, 1)
        p = translateStateOverride(p, 1, "kept", 2, 2)
        const pruned = pruneStateOverrides(p, new Set(["kept"]))
        expect("gone" in pruned.states![1].overrides).toBe(false)
        expect(pruned.states![1].overrides.kept.transform?.translate.x).toBe(2)
        expect(pruneStateOverrides(pruned, new Set(["kept"]))).toBe(pruned)
    })
})

describe("frame states - computeFrameMembers carries BASE geometry (#538)", () => {
    const frameAt = (params: VectorFrameParams) => ({ id: "vf1", x: 100, y: 100, params })

    test("members carry ids and frame-local bbox pivots", () => {
        const members = computeFrameMembers(frameAt(BASE_PARAMS), [memberPath("m1", 150, 130)])
        expect(members).toHaveLength(1)
        expect(members[0].id).toBe("m1")
        expect(members[0].anchors[0].x).toBe(50)
        expect(members[0].pivot !== undefined).toBe(true)
        expect(members[0].opacity).toBe(undefined)
    })

    test("state overrides do NOT bake into members - the executor resolves them", () => {
        let params = addFrameState(BASE_PARAMS) // active = state 1
        params = translateStateOverride(params, 1, "m1", 20, -10)
        const members = computeFrameMembers(frameAt(params), [memberPath("m1", 150, 130)])
        // Base geometry regardless of the active state (resolution is the
        // executor's job via evaluateHold/evaluateStates - #538 restructure).
        expect(members[0].anchors[0].x).toBe(50)
        expect(members[0].anchors[0].y).toBe(30)
        expect(members[0].anchors[0].outDx).toBe(3)
        const base = computeFrameMembers(frameAt(selectFrameState(params, 0)), [memberPath("m1", 150, 130)])
        expect(base[0].anchors[0].x).toBe(50)
    })
})

describe("frame states - out-video descriptor (#539)", () => {
    const bakedParams: VectorFrameParams = {
        width: 201, height: 150,   // odd width: descriptor must even-clamp
        states: [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ],
        assetRef: "assets/fake-mp4",
        sourceGuid: "guid-frame-1",
        bakeFps: 30,
        bakeDurationSec: 1.4,
    }

    test("baked params emit a playable descriptor: guid, duration, even dims", async () => {
        const ctx = createMockContext({ readAsset: () => new Uint8Array([0, 0, 0, 24]).buffer })
        const outputs = await vectorFrameNode.execute(bakedParams, ctx)
        const video = outputs.find(o => o.portId === "out-video")!
        expect(video.output.type).toBe("video")
        const desc = (video.output as { type: "video"; descriptor: VideoCompositionDesc }).descriptor
        expect(desc.duration).toBe(1.4)
        expect(desc.fps).toBe(30)
        expect(desc.width % 2).toBe(0)
        expect(desc.tracks[0].clips[0].sourceRef.guid).toBe("guid-frame-1")
        expect(desc.tracks[0].clips[0].sourceRef.path.length > 0).toBe(true)
    })

    test("un-baked (or asset-less) frames emit empty on out-video", async () => {
        const ctx = createMockContext({ readAsset: () => null })
        const unbaked = await vectorFrameNode.execute({ width: 200, height: 150 }, ctx)
        expect(unbaked.find(o => o.portId === "out-video")!.output.type).toBe("empty")
        // Baked params whose asset cannot be read degrade to empty, not throw.
        const missing = await vectorFrameNode.execute({ ...bakedParams, assetRef: "assets/gone-missing" }, ctx)
        expect(missing.find(o => o.portId === "out-video")!.output.type).toBe("empty")
    })
})

// Hero prep, 5 Oct: a Frame with no background baked as opaque H.264, so on a
// Timeline lane its empty pixels were black and hid every lane below. A
// background that is not opaque now bakes the two-stream alpha pair, and the
// descriptor carries the matte the way Image to Video's does.
describe("frame bake alpha (two-stream matte)", () => {
    test("frameBakesAlpha: any background that is not fully opaque", () => {
        for (const bg of ["transparent", "#ffffff00", "#ffffff80", "rgba(0,0,0,0.5)"]) {
            expect(frameBakesAlpha({ width: 10, height: 10, backgroundColor: bg })).toBe(true)
        }
        for (const bg of [undefined, "#ffffff", "#ffffffff", "#123"]) {
            expect(frameBakesAlpha({ width: 10, height: 10, backgroundColor: bg })).toBe(false)
        }
    })

    test("a matted bake carries matteRef + mattePath on the clip; an opaque one carries neither", async () => {
        const ctx = createMockContext({ readAsset: () => new Uint8Array([0, 0, 0, 24]).buffer })
        const baked: VectorFrameParams = {
            width: 200, height: 150, states: [], assetRef: "assets/fake-color", sourceGuid: "guid-frame-2",
            bakeFps: 30, bakeDurationSec: 2,
        }
        const clipOf = async (p: VectorFrameParams) => {
            const out = (await vectorFrameNode.execute(p, ctx)).find(o => o.portId === "out-video")!
            return (out.output as { type: "video"; descriptor: VideoCompositionDesc }).descriptor.tracks[0].clips[0].sourceRef
        }
        const matted = await clipOf({ ...baked, bakeMatteRef: "assets/fake-matte" })
        expect(matted.matteRef).toBe("assets/fake-matte")
        expect((matted.mattePath ?? "").length > 0).toBe(true)
        const opaque = await clipOf({ ...baked, bakeMatteRef: "" })
        expect(opaque.matteRef).toBe(undefined)
        expect(opaque.mattePath).toBe(undefined)
    })
})

describe("frame raster members - model (#541)", () => {
    const IMG = (id: string, x: number, y: number): import("../src/graph-model").FrameImageElement => ({
        id, frameId: "vf1", x, y, width: 80, height: 60,
        source: { kind: "asset", assetRef: "assets/img-1" },
    })

    test("computeFrameMembers rebases image rects frame-local, with pivots", () => {
        const members = computeFrameMembers(
            { id: "vf1", x: 100, y: 100, params: BASE_PARAMS },
            [memberPath("m1", 150, 130)],
            [],
            [IMG("img1", 120, 110), { ...IMG("other", 0, 0), frameId: "elsewhere" }],
        )
        expect(members).toHaveLength(2)   // the other frame's image excluded
        const img = members.find(m => m.id === "img1")!
        expect(img.image?.rect.x).toBe(20)
        expect(img.image?.rect.y).toBe(10)
        expect(img.image?.assetRef).toBe("assets/img-1")
        expect(img.pivot?.x).toBe(60)   // 20 + 80/2
        expect(members.some(m => m.id === "m1")).toBe(true)
    })

    test("z-order interleaves by tree `order` (#541 - images are tree citizens)", () => {
        const frame = { id: "vf1", x: 0, y: 0, params: BASE_PARAMS }
        const path = { ...memberPath("m1", 10, 10), order: 1 }
        const above = { ...IMG("imgTop", 0, 0), order: 2 }
        const below = { ...IMG("imgBot", 0, 0), order: 0 }
        const ids = computeFrameMembers(frame, [path], [], [below, above]).map(m => m.id)
        expect(ids).toEqual(["imgBot", "m1", "imgTop"])
    })

    test("images nest in groups: hidden group hides its image children", () => {
        const frame = { id: "vf1", x: 0, y: 0, params: BASE_PARAMS }
        const group = { id: "g1", frameId: "vf1", order: 0, visible: false }
        const nested = { ...IMG("imgIn", 0, 0), parentId: "g1" }
        const loose = { ...IMG("imgOut", 0, 0) }
        const ids = computeFrameMembers(frame, [], [group], [nested, loose]).map(m => m.id)
        expect(ids).toEqual(["imgOut"])
    })

    test("reparent moves an image into a group (same op as paths)", () => {
        const r = applyReparentVectorItem([], [{ id: "g1", frameId: "vf1", order: 0 }],
            { kind: "image", id: "img1", parentId: "g1", frameId: "vf1", order: 3 },
            [IMG("img1", 0, 0)])
        expect(r.images?.[0].parentId).toBe("g1")
        expect(r.images?.[0].order).toBe(3)
    })

    test("save gate: a doc with ONLY image annotations keeps them", () => {
        const doc = graphToDocumentGraph({
            nodes: [], connections: [],
            annotations: { strokes: [], images: [IMG("img1", 0, 0)] },
        })
        expect(doc.annotations?.images?.length).toBe(1)
    })

    test("add/update/remove actions round-trip through the reducer", () => {
        let g: import("../src/node-graph/types").Graph = { nodes: [], connections: [] }
        g = applyGraphAction(g, { type: "addFrameImage", element: IMG("img1", 5, 5) })
        expect(g.annotations?.images?.[0].x).toBe(5)
        g = applyGraphAction(g, { type: "updateFrameImage", elementId: "img1", x: 9, y: 9, width: 40, height: 30 })
        expect(g.annotations?.images?.[0].x).toBe(9)
        expect(g.annotations?.images?.[0].width).toBe(40)
        g = applyGraphAction(g, { type: "removeFrameImage", elementId: "img1" })
        expect(g.annotations?.images?.length).toBe(0)
    })
})

describe("frame raster members - node-source phantoms (#541 P5b)", () => {
    const NODE_IMG: import("../src/graph-model").FrameImageElement = {
        id: "el-live", frameId: "vf1", x: 10, y: 10, width: 50, height: 50,
        source: { kind: "node", nodeId: "img-src" },
    }
    const nodes = [
        { id: "vf1", type: "vectorFrame", x: 0, y: 0, label: "vf1", inputs: [], outputs: [], params: { width: 300, height: 300 } },
        { id: "img-src", type: "image", x: 500, y: 0, label: "src", inputs: [], outputs: [], params: {} },
    ]

    test("node-source members mint a managed phantom onto a synthetic frame input", () => {
        const phantoms = getFrameImagePhantomConnections(nodes, [NODE_IMG])
        expect(phantoms).toHaveLength(1)
        expect(phantoms[0].id).toBe("_phantomImg:el-live")
        expect(phantoms[0].fromNodeId).toBe("img-src")
        expect(phantoms[0].fromPortId).toBe("out-image")
        expect(phantoms[0].toNodeId).toBe("vf1")
        expect(phantoms[0].toPortId).toBe("in-image-el-live")
        expect(phantoms[0].managed).toBe(true)
    })

    test("asset sources and dangling node refs mint nothing", () => {
        expect(getFrameImagePhantomConnections(nodes, [{ ...NODE_IMG, source: { kind: "asset", assetRef: "assets/x" } }])).toHaveLength(0)
        expect(getFrameImagePhantomConnections(nodes, [{ ...NODE_IMG, source: { kind: "node", nodeId: "gone" } }])).toHaveLength(0)
    })
})


describe("per-state presentation overrides (#550)", () => {
    test("visibility is legal in the BASE state - that IS build-in", () => {
        // Hidden in state 1 + visible in state 2 = the element builds in.
        let p = addFrameState(BASE_PARAMS)          // [base, s1], active 1
        p = setStateOverrideVisible(p, 0, "el1", false)
        expect(isElementVisibleInState(p, 0, "el1")).toBe(false)
        expect(isElementVisibleInState(p, 1, "el1")).toBe(true)
        // Base geometry is untouched: only presentation lives at index 0.
        expect(p.states![0].overrides.el1.transform).toBe(undefined)
    })

    test("transform writes are still refused in the base state", () => {
        const p = addFrameState(BASE_PARAMS)
        expect(translateStateOverride(p, 0, "el1", 10, 10)).toBe(p)
    })

    test("toggling back to visible prunes the entry (overrides stay minimal)", () => {
        let p = addFrameState(BASE_PARAMS)
        p = setStateOverrideVisible(p, 1, "el1", false)
        expect(p.states![1].overrides.el1.visible).toBe(false)
        p = setStateOverrideVisible(p, 1, "el1", true)
        expect("el1" in p.states![1].overrides).toBe(false)
    })

    test("visibility and transform coexist on one element; no-ops return input", () => {
        let p = addFrameState(BASE_PARAMS)
        p = translateStateOverride(p, 1, "el1", 5, 5)
        p = setStateOverrideVisible(p, 1, "el1", false)
        expect(p.states![1].overrides.el1.transform?.translate.x).toBe(5)
        expect(p.states![1].overrides.el1.visible).toBe(false)
        expect(setStateOverrideVisible(p, 1, "el1", false)).toBe(p)   // no-op
        expect(setStateOverrideVisible(p, 9, "el1", false)).toBe(p)   // bad index
    })

    test("opacity clamps, prunes at 1, and survives a state duplicate", () => {
        let p = addFrameState(BASE_PARAMS)
        p = setStateOverrideOpacity(p, 1, "el1", 5)
        expect("el1" in p.states![1].overrides).toBe(false)   // >=1 clears
        p = setStateOverrideOpacity(p, 1, "el1", -3)
        expect(p.states![1].overrides.el1.opacity).toBe(0)
        p = addFrameState(p)   // duplicate carries presentation overrides
        expect(p.states![2].overrides.el1.opacity).toBe(0)
    })

    test("stateOverrideOpacity reads the effective value (default 1, clamped)", () => {
        // The panel's slider reads through this, so an absent entry must
        // report the DEFAULT rather than undefined - otherwise the control
        // renders at 0 and one stray drag wipes an untouched element out.
        let p = addFrameState(BASE_PARAMS)
        expect(stateOverrideOpacity(p, 1, "el1")).toBe(1)
        p = setStateOverrideOpacity(p, 1, "el1", 0.4)
        expect(stateOverrideOpacity(p, 1, "el1")).toBe(0.4)
        expect(stateOverrideOpacity(p, 0, "el1")).toBe(1)   // per-state, not global
        expect(stateOverrideOpacity(p, 9, "el1")).toBe(1)   // bad index
    })

    test("a hidden element renders nothing in that state and enter/exit runs", () => {
        let p = addFrameState(BASE_PARAMS)
        p = setStateOverrideVisible(p, 0, "el1", false)   // hidden in base
        const opts = { states: p.states!, elementIds: ["el1"] }
        // Hold on base: not rendered.
        expect(evaluateStates({ ...opts, t: 0.1 }).get("el1")!.visible).toBe(false)
        // Mid-transition: rendering, mid-fade (the build-in).
        const mid = evaluateStates({ ...opts, t: 0.5 + 0.2 })
        expect(mid.get("el1")!.visible).toBe(true)
        expect(mid.get("el1")!.opacity > 0 && mid.get("el1")!.opacity < 1).toBe(true)
        // Settled in state 2: fully present.
        const total = buildStateSchedule(p.states!, undefined).total
        expect(evaluateStates({ ...opts, t: total - 0.05 }).get("el1")!.opacity).toBe(1)
    })
})

// Group-move partitioning (#550 A4). The e2e drives one frame; this pins the
// mixed case a gesture can reach but a test can barely stage: a selection
// spanning two frames on DIFFERENT states plus a loose board path.
describe("planGroupMove - per-path routing (#550 A4)", () => {
    const anch = (x: number, y: number) => [{ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }]
    const twoStates = (active: number): VectorFrameParams => ({
        width: 300,
        height: 300,
        states: [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ],
        activeState: active,
    })

    function snapshot(): GroupMoveSnapshot {
        return {
            leadId: "a",
            leadBase: { x: 0, y: 0 },
            members: [
                { id: "a", anchors: anch(0, 0), frameId: "fA", stateIndex: 1 },     // frame A, state 2
                { id: "b", anchors: anch(10, 0), frameId: "fA", stateIndex: 1 },    // frame A, state 2
                { id: "c", anchors: anch(20, 0), frameId: "fB", stateIndex: 0 },    // frame B, BASE
                { id: "d", anchors: anch(30, 0), frameId: null, stateIndex: 0 },    // loose path
            ],
            frameParams: new Map([["fA", twoStates(1)], ["fB", twoStates(0)]]),
        }
    }

    test("state members compose into ONE write per frame; everything else is geometry", () => {
        const plan = planGroupMove(snapshot(), 7, -3)
        // Frame A gets a single states value carrying BOTH its members.
        expect(plan.stateWrites.length).toBe(1)
        expect(plan.stateWrites[0].frameId).toBe("fA")
        const s = plan.stateWrites[0].states
        expect(s[1].overrides.a.transform!.translate).toEqual({ x: 7, y: -3 })
        expect(s[1].overrides.b.transform!.translate).toEqual({ x: 7, y: -3 })
        // Base-state member + loose path move geometry instead.
        expect(plan.basePathIds.slice().sort()).toEqual(["c", "d"])
        // Every moved path previews, state or base alike.
        expect(plan.previewAnchors.length).toBe(4)
        expect(plan.previewAnchors.find(p => p.id === "c")!.anchors[0].x).toBe(27)
    })

    test("re-planning from the snapshot carries TOTALS, never compounding steps", () => {
        // The gesture re-plans on every event; a second plan at a larger delta
        // must read as the total, not as delta1 + delta2.
        const snap = snapshot()
        planGroupMove(snap, 5, 5)
        const second = planGroupMove(snap, 12, 9)
        expect(second.stateWrites[0].states[1].overrides.a.transform!.translate).toEqual({ x: 12, y: 9 })
        // ...and the source snapshot was never mutated.
        expect("a" in snap.frameParams.get("fA")!.states![1].overrides).toBe(false)
    })

    test("a zero delta plans no writes at all", () => {
        const plan = planGroupMove(snapshot(), 0, 0)
        expect(plan.stateWrites.length).toBe(0)
    })
})

// P6a text members (#542): text objects are ordinary tree citizens - they
// nest, reorder against paths and images, cascade with group visibility, and
// reach the raster as a type spec the platform text engine can render.
describe("frame text members (#542 P6a)", () => {
    const txt = (id: string, over: Partial<TextObject> = {}): TextObject => ({
        id, x: 20, y: 30, text: "Hello", fontFamily: "Helvetica", fontSize: 24,
        color: "#ff8800", frameId: "vf1", ...over,
    })
    const pth = (id: string, over: Partial<VectorPath> = {}): VectorPath => ({
        id,
        anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
        closed: false,
        style: { fill: "none", stroke: "#fff", strokeWidth: 1 },
        frameId: "vf1",
        ...over,
    })

    test("text interleaves with paths by `order`, not by kind", () => {
        const members = frameMembersInOrder(
            "vf1",
            [pth("p1", { order: 0 }), pth("p2", { order: 2 })],
            [],
            [],
            false,
            [txt("t1", { order: 1 })],
        )
        expect(members.map(m => (m.kind === "path" ? m.path.id : m.kind === "text" ? m.text.id : "?")))
            .toEqual(["p1", "t1", "p2"])
    })

    test("a hidden group cascades over its text children", () => {
        const nest = (visible: boolean) => frameMembersInOrder(
            "vf1",
            [],
            [{ id: "g1", frameId: "vf1", order: 0, name: "G", visible }],
            [],
            true,
            [txt("t1", { parentId: "g1" })],
        )
        // Liveness FIRST: a visible group really does yield the nested text.
        // Without it, "hidden -> 0 members" passes for free on a build where
        // texts never enter the tree at all.
        expect(nest(true).map(m => (m.kind === "text" ? m.text.id : "?"))).toEqual(["t1"])
        expect(nest(false).length).toBe(0)
    })

    test("computeFrameMembers emits a frame-local text spec the raster can render", () => {
        const frame = { id: "vf1", x: 100, y: 200, params: {} }
        const members = computeFrameMembers(frame, [], [], [], [
            txt("t1", { x: 140, y: 260, fontWeight: 700, italic: true, align: "center", maxWidth: 180, rotation: 15 }),
        ])
        expect(members.length).toBe(1)
        const m = members[0]
        expect(m.id).toBe("t1")
        expect(m.anchors.length).toBe(0)          // text carries no geometry
        // Frame-LOCAL origin: world minus the frame origin, so moving the
        // frame leaves the raster byte-identical.
        expect(m.text!.x).toBe(40)
        expect(m.text!.y).toBe(60)
        expect(m.text!.content).toBe("Hello")
        expect(m.text!.fontSize).toBe(24)
        expect(m.text!.color).toBe("#ff8800")
        expect(m.text!.fontWeight).toBe(700)
        expect(m.text!.italic).toBe(true)
        expect(m.text!.align).toBe("center")
        expect(m.text!.maxWidth).toBe(180)
        expect(m.text!.rotation).toBe(15)
    })

    test("a text member's id + pivot reach the evaluator, so it animates like any element", () => {
        // The whole point of membership: the executor keys overrides by the
        // ids computeFrameMembers emits, so text has to arrive with an id
        // (and a pivot, which grounds the fadeScale enter/exit).
        const members = computeFrameMembers({ id: "vf1", x: 0, y: 0, params: {} }, [], [], [], [txt("t1")])
        const elementIds = members.map((m, i) => m.id ?? `#${i}`)
        expect(elementIds).toEqual(["t1"])
        expect(members[0].pivot).toBeTruthy()

        let p = addFrameState(BASE_PARAMS)
        p = translateStateOverride(p, 1, elementIds[0], 60, 0)
        const total = buildStateSchedule(p.states!, undefined).total
        const settled = evaluateStates({ states: p.states!, elementIds, t: total - 0.05 })
        expect(settled.get("t1")!.transform.translate.x).toBeCloseTo(60, 1)
    })

    test("reparent moves a text between frames and releases it to the board", () => {
        const texts = [txt("t1", { order: 3 })]
        const intoB = applyReparentVectorItem([], [], { kind: "text", id: "t1", parentId: null, frameId: "vf2", order: 0 }, [], texts)
        expect(intoB.texts![0].frameId).toBe("vf2")
        expect(intoB.texts![0].order).toBe(0)
        // Unlike an image (which only exists inside a frame), a text object
        // can live wild - a null frameId RELEASES it.
        const released = applyReparentVectorItem([], [], { kind: "text", id: "t1", parentId: null, frameId: null, order: 0 }, [], texts)
        expect("frameId" in released.texts![0]).toBe(false)
    })
})
