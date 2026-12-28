// Lottie export of Frame groups as real parents (#993, #995, docs/frame-
// hierarchy-design.md): a group with a rest transform or animation is a
// precomp whose ks is the group's own, its members inside at their own keys;
// every other member exports exactly as before.

import React, { useEffect, useRef } from "react"
import { describe, describeIf, test, expect, repoPath, mountTestHarness, flushAll, fileDrop, advanceFrames, readTexture, scratchFolder, removeScratchFolder } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { NodeGraphAction } from "../src/node-graph"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import { describeLottieExportLoss, exportLottie, importLottie } from "../src/lottie"
import type { LottieExportGroup, LottieExportInput, LottieExportMember } from "../src/lottie"
import { evaluateTracks } from "../src/pipeline-core"
import { importSvg, vectorPathBounds } from "../src/vector"
import { useLottieExport } from "../src/app"
import type { Graph, GraphNode, VectorAnchor, VectorGroup, VectorGroupTransform, VectorPath } from "../src/graph-model"
import type { LottieAnimation } from "../src/lottie/types"
import type { MemberKeyTracks } from "../src/node-types"

type Affine = [number, number, number, number, number, number]

const FLAT = "js/tests/fixtures/lottie/export-flat"

function readText(rel: string): string {
    const r = magerie.fs.readFile(`${repoPath(FLAT)}/${rel}`)
    expect(r.ok).toBe(true)
    return r.ok ? r.value : ""
}

function compose(p: Affine, q: Affine): Affine {
    return [
        p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
        p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
        p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
    ]
}

/** The raster's override affine: T(pivot + translate) . R . S . T(-pivot). */
function overrideAffine(tr: { pivot: { x: number; y: number }; translate: { x: number; y: number }; scale: { x: number; y: number }; rotation: number }): Affine {
    const c = Math.cos(tr.rotation), s = Math.sin(tr.rotation)
    const a = c * tr.scale.x, b = s * tr.scale.x, cc = -s * tr.scale.y, d = c * tr.scale.y
    return [a, b, cc, d, tr.pivot.x + tr.translate.x - (a * tr.pivot.x + cc * tr.pivot.y), tr.pivot.y + tr.translate.y - (b * tr.pivot.x + d * tr.pivot.y)]
}

function mapAnchors(anchors: readonly VectorAnchor[], m: Affine): VectorAnchor[] {
    return anchors.map(p => ({
        ...p,
        x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5],
        inDx: m[0] * p.inDx + m[2] * p.inDy, inDy: m[1] * p.inDx + m[3] * p.inDy,
        outDx: m[0] * p.outDx + m[2] * p.outDy, outDy: m[1] * p.outDx + m[3] * p.outDy,
    }))
}

const pt = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

// The scene pinned against lottie-web (#995): a group with a rest transform
// (turned, moved, at 60%) and a keyed turn and move, so a precomp under a
// null; a scaled group nested in it; a keyed member; a loose one. Nothing
// overlaps, where a player that composites a precomp and one that
// multiplies its opacity down agree. fixtures/lottie/export-groups/
// precomp.json is its export; the f*.svg beside it are lottie-web's frames.
const REF_DIR = "js/tests/fixtures/lottie/export-groups"
const REF_FRAMES = [0, 5, 12, 19]
const box = (id: string, x: number, y: number, w: number, h: number, fill: string, parentId?: string): LottieExportMember => ({
    id, anchors: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)], closed: true, style: { fill, stroke: "none", strokeWidth: 0 },
    pivot: { x: x + w / 2, y: y + h / 2 }, kind: "path", ...(parentId ? { parentId } : {}),
})
const REF_INPUT: LottieExportInput = {
    name: "precomp", width: 200, height: 200, pixelsPerUnit: 1, fps: 10, duration: 2,
    members: [box("loose", 10, 10, 30, 30, "#2060ff"), box("a", 80, 70, 40, 20, "#ff2020", "G"), box("b", 120, 120, 20, 30, "#20c040", "H")],
    groups: [
        { id: "G", name: "Turning", transform: { pivot: { x: 100, y: 100 }, translate: { x: 20, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 6, opacity: 0.6 } },
        { id: "H", name: "Small", parentId: "G", transform: { pivot: { x: 130, y: 135 }, translate: { x: 0, y: 0 }, scale: { x: 0.8, y: 0.8 }, rotation: 0, opacity: 1 } },
    ],
    tracks: {
        a: { pivot: { x: 100, y: 80 }, scale: [{ t: 0, v: { x: 1, y: 1 }, ease: { kind: "bezier", x1: 0.3, y1: 0, x2: 0.2, y2: 1 } }, { t: 2, v: { x: 1.3, y: 1.3 } }] },
        G: {
            pivot: { x: 120, y: 100 },
            rotation: [{ t: 0, v: 0, ease: { kind: "bezier", x1: 0.4, y1: 0, x2: 0.6, y2: 1 } }, { t: 2, v: Math.PI / 2 }],
            translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 2, v: { x: 10, y: -10 } }],
        },
    },
}

// Members parked offstage and slid in by their groups (#995): lottie-web
// clips a precomp to its w x h box in its own space, so a precomp the size
// of the Frame cut them off. parked.json is its export, f*.svg lottie-web's.
const PARKED_FRAMES = [0, 9]
const PARKED_INPUT: LottieExportInput = {
    name: "parked", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1,
    members: [box("p", -60, 40, 40, 20, "#ff2020", "G"), box("q", 130, 10, 20, 20, "#20c040", "K")],
    groups: [
        { id: "G", name: "From the left", transform: { pivot: { x: 0, y: 0 }, translate: { x: 80, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1 } },
        { id: "K", name: "From the right" },
    ],
    tracks: {
        G: { pivot: { x: 0, y: 0 }, translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 0, y: 20 } }] },
        K: { pivot: { x: 140, y: 20 }, translate: [{ t: 0, v: { x: -60, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: -60, y: 50 } }] },
    },
}

describe("lottie export - Frame groups (#995): an untransformed Frame", () => {
    test("exports byte for byte as before groups existed, folders and all", () => {
        // expected.json is the output of the exporter at 777f244bd, before #993,
        // for input.json: keyed TRS, eases, a hold, visibility, a trim, a keyed
        // width, a dash, an arrowhead, a gradient and a skipped text member.
        const input = JSON.parse(readText("input.json")) as LottieExportInput
        const expected = readText("expected.json").trim()
        expect(JSON.stringify(exportLottie(input).anim)).toBe(expected)
        // Folder groups (no rest transform, no track) change nothing.
        const folders: LottieExportGroup[] = [{ id: "outer" }, { id: "inner", parentId: "outer" }]
        const filed = input.members.map((m, i) => ({ ...m, parentId: i % 2 === 0 ? "inner" : "outer" }))
        expect(JSON.stringify(exportLottie({ ...input, members: filed, groups: folders }).anim)).toBe(expected)
    })

    test("a group track that never moves adds no precomp (States sample every id)", () => {
        const still: MemberKeyTracks = { pivot: { x: 50, y: 50 }, translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 0, y: 0 } }], rotation: [{ t: 0, v: 0 }], opacity: [{ t: 0, v: 1 }], visible: [{ t: 0, v: true }] }
        const plain = exportLottie({ ...one(), groups: [] })
        const grouped = exportLottie({ ...one("g"), groups: [{ id: "g" }], tracks: { ...one().tracks, g: still } })
        expect(JSON.stringify(grouped.anim)).toBe(JSON.stringify(plain.anim))
    })
})

/** One member m1 at 60..80 x 40..60 with a keyed, eased scale; `parentId` files it. */
function one(parentId?: string): LottieExportInput {
    const m: LottieExportMember = { id: "m1", anchors: [pt(60, 40), pt(80, 40), pt(80, 60), pt(60, 60)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, pivot: { x: 70, y: 50 }, kind: "path", ...(parentId ? { parentId } : {}) }
    const tracks: Record<string, MemberKeyTracks> = { m1: { pivot: { x: 70, y: 50 }, scale: [{ t: 0, v: { x: 1, y: 1 }, ease: { kind: "bezier", x1: 0.3, y1: 0, x2: 0.2, y2: 1 } }, { t: 1, v: { x: 1.5, y: 1.5 } }] } }
    return { name: "g", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1, members: [m], tracks }
}

const REST = (over: Partial<VectorGroupTransform> = {}): VectorGroupTransform => ({ pivot: { x: 50, y: 50 }, translate: { x: 10, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 1, ...over })
const SPIN: MemberKeyTracks = { pivot: { x: 40, y: 30 }, rotation: [{ t: 0, v: 0, ease: { kind: "bezier", x1: 0.4, y1: 0, x2: 0.6, y2: 1 } }, { t: 1, v: Math.PI }] }

/** The precomp asset a ty 0 layer names. */
function assetOf(anim: LottieAnimation, layer: { refId?: string }) {
    const a = (anim.assets ?? []).find(x => x.id === layer.refId)
    expect(a?.layers !== undefined).toBe(true)
    return a!
}

describe("lottie export - Frame groups (#995): a transformed group is a precomp", () => {
    test("a rest transform: one precomp whose ks is the rest, its member inside at its own keys", () => {
        const plain = exportLottie(one())
        const out = exportLottie({ ...one("g"), groups: [{ id: "g", name: "Card", transform: REST() }] })
        expect(out.anim.layers.length).toBe(1)
        const pre = out.anim.layers[0]
        expect([pre.ty, pre.nm, pre.w, pre.h, pre.parent]).toEqual([0, "Card", 100, 100, undefined])
        // anchor = pivot, position = pivot + translate, a quarter turn.
        expect(pre.ks as unknown).toEqual({ a: { a: 0, k: [50, 50] }, p: { a: 0, k: [60, 50] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: [90] }, o: { a: 0, k: [100] } })
        // Inside: the member's layer exactly as with no group, keys and eases 1:1.
        const inner = assetOf(out.anim, pre).layers!
        expect(JSON.stringify(inner)).toBe(JSON.stringify(plain.anim.layers))
        expect(out.lossy).toBe(false)
    })

    test("a keyed group: the precomp's ks are its track's keys 1:1, eases and all", () => {
        // The same track on a member is the reference: a group's keys map as a member's do.
        const asMember = exportLottie({ ...one(), tracks: { m1: SPIN } }).anim.layers[0].ks
        const out = exportLottie({ ...one("g"), groups: [{ id: "g" }], tracks: { ...one().tracks, g: SPIN } })
        const pre = out.anim.layers[0]
        expect(pre.ty).toBe(0)
        expect(JSON.stringify(pre.ks)).toBe(JSON.stringify(asMember))
        expect((pre.ks.r!.k as unknown[]).length).toBe(2)
    })

    test("a track with no stored pivot turns about the group's given pivot", () => {
        const { pivot: _drop, ...spin } = SPIN
        const out = exportLottie({ ...one("g"), groups: [{ id: "g", pivot: { x: 45, y: 40 } }], tracks: { ...one().tracks, g: spin } })
        expect(out.anim.layers[0].ks.a as unknown).toEqual({ a: 0, k: [45, 40] })
    })

    test("rest and keys together: the precomp holds the rest, parented to a null with the keys", () => {
        const out = exportLottie({ ...one("g"), groups: [{ id: "g", transform: REST() }], tracks: { ...one().tracks, g: SPIN } })
        expect(out.anim.layers.map(l => l.ty)).toEqual([0, 3])
        const [pre, nul] = out.anim.layers
        expect(pre.parent).toBe(nul.ind)
        expect(pre.ks.r as unknown).toEqual({ a: 0, k: [90] })
        // A (the animation) acts over R (the rest): the null is the parent.
        const asMember = exportLottie({ ...one(), tracks: { m1: SPIN } }).anim.layers[0].ks
        expect(JSON.stringify(nul.ks)).toBe(JSON.stringify(asMember))
        expect([nul.ip, nul.op]).toEqual([0, 10])
    })

    test("nested transformed groups nest precomps; a folder between them adds none", () => {
        const groups: LottieExportGroup[] = [
            { id: "outer", transform: REST() },
            { id: "folder", parentId: "outer" },
            { id: "inner", parentId: "folder", transform: REST({ rotation: 0, translate: { x: 0, y: 5 } }) },
        ]
        const loose = { ...one().members[0], id: "m2", anchors: one().members[0].anchors.map(a => ({ ...a, x: a.x - 50 })), parentId: "folder" }
        const out = exportLottie({ ...one("inner"), members: [loose, { ...one().members[0], parentId: "inner" }], groups })
        expect(out.anim.layers.map(l => l.ty)).toEqual([0])
        const outerLayers = assetOf(out.anim, out.anim.layers[0]).layers!
        // Top first: the inner group's precomp over the loose member, which sits in outer directly.
        expect(outerLayers.map(l => l.ty)).toEqual([0, 4])
        const innerLayers = assetOf(out.anim, outerLayers[0]).layers!
        expect(innerLayers.map(l => l.ty)).toEqual([4])
        expect(outerLayers[0].ks.p as unknown).toEqual({ a: 0, k: [50, 55] })
    })

    test("content parked offstage: the precomp's box holds it, and nothing moves", () => {
        const out = exportLottie(PARKED_INPUT)
        const byName = (nm: string) => out.anim.layers.find(l => l.ty === 0 && l.nm === nm)!
        // From the left: its member sits at x -60..-20 in the group's space,
        // so everything inside shifts 61 right (1 px of fringe) and the
        // anchor takes it back.
        const left = byName("From the left")
        expect(left.ks.a as unknown).toEqual({ a: 0, k: [61, 0] })
        expect(assetOf(out.anim, left).layers![0].ks.p as unknown).toEqual({ a: 0, k: [21, 50] })
        // The box is the Frame's grown to the content: x -61..100, 161 wide.
        expect([left.w, left.h]).toEqual([161, 100])
        // From the right: x up to 151, so the box grows; no shift.
        const right = byName("From the right")
        expect([right.w, right.h]).toEqual([151, 100])
        expect(assetOf(out.anim, right).layers![0].ks.p as unknown).toEqual({ a: 0, k: [140, 20] })
    })

    test("paint order holds across a group: a member above and below it stay there", () => {
        const base = one().members[0]
        const members = [{ ...base, id: "under" }, { ...base, id: "in", parentId: "g" }, { ...base, id: "over" }]
        const out = exportLottie({ ...one(), members, tracks: {}, groups: [{ id: "g", transform: REST() }] })
        // Lottie lists the top layer first.
        expect(out.anim.layers.map(l => l.ty)).toEqual([4, 0, 4])
        expect(out.anim.layers.map(l => l.nm)).toEqual(["Path 3", undefined, "Path 1"])
    })
})

describe("lottie export - Frame groups (#995): opacity and visibility", () => {
    test("opacity is the rest times the keys, on the precomp; a translucent group of two is named", () => {
        const fade: MemberKeyTracks = { opacity: [{ t: 0, v: 1, ease: { kind: "linear" } }, { t: 1, v: 0.5 }] }
        const two = [one().members[0], { ...one().members[0], id: "m2", anchors: one().members[0].anchors.map(a => ({ ...a, y: a.y + 30 })) }].map(m => ({ ...m, parentId: "g" }))
        const out = exportLottie({ ...one(), members: two, groups: [{ id: "g", transform: REST({ opacity: 0.5 }) }], tracks: { g: fade } })
        const o = out.anim.layers[0].ks.o!.k as { s: number[] }[]
        expect(o.map(k => k.s[0])).toEqual([50, 25])
        // Our importer multiplies it down, as the board does; a player that
        // composites the precomp blends where the two overlap.
        expect(out.stats.groupOpacity).toBe(1)
        expect(out.lossy).toBe(true)
        expect(describeLottieExportLoss(out.stats)).toBe("1 translucent group blends as one layer in some players")
        // One member: nothing to blend.
        const alone = exportLottie({ ...one("g"), groups: [{ id: "g", transform: REST({ opacity: 0.5 }) }] })
        expect(alone.stats.groupOpacity).toBe(0)
    })

    test("a group hidden by its track takes its precomp out from then, as in / out", () => {
        const out = exportLottie({ ...one("g"), groups: [{ id: "g" }], tracks: { g: { visible: [{ t: 0, v: true }, { t: 0.5, v: false }] } } })
        const pre = out.anim.layers[0]
        expect([pre.ty, pre.ip, pre.op]).toEqual([0, 0, 5])
    })
})

describe("lottie import - a precomp comes back as its group (#995)", () => {
    const back = (input: LottieExportInput) => {
        let n = 0
        return importLottie(exportLottie(input).anim, { newId: () => `b${++n}`, frameId: "vf" })
    }
    const named = (r: ReturnType<typeof importLottie>, name: string) => {
        const g = r.groups.find(x => x.name === name)
        if (!g) throw new Error(`no group ${name}: ${r.groups.map(x => x.name).join(", ")}`)
        return g
    }
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

    test("a rest transform comes back as the group's, its member at its own geometry and keys", () => {
        const input = { ...one("g"), groups: [{ id: "g", name: "Card", transform: REST() }] }
        const r = back(input)
        const g = named(r, "Card")
        const t = g.transform!
        expect(near(t.pivot.x, 50) && near(t.pivot.y, 50) && near(t.translate.x, 10) && near(t.translate.y, 0)).toBe(true)
        expect(near(t.rotation, Math.PI / 2) && near(t.scale.x, 1) && near(t.opacity, 1)).toBe(true)
        // The member sits in the group, untouched by its turn.
        const p = r.paths.find(q => q.parentId !== undefined && r.groups.some(x => x.id === q.parentId))!
        expect(p.anchors.map(a => [a.x, a.y])).toEqual(one().members[0].anchors.map(a => [a.x, a.y]))
        const scale = r.tracks[p.id].scale!
        expect(scale.map(kf => [kf.t, kf.v.x])).toEqual([[0, 1], [1, 1.5]])
        expect(scale[0].ease).toEqual({ kind: "bezier", x1: 0.3, y1: 0, x2: 0.2, y2: 1 })
        // Not turned by the group: its own rotation stays 0.
        expect(r.tracks[p.id].rotation!.every(kf => kf.v === 0)).toBe(true)
    })

    test("a keyed group comes back as its track, keys and eases 1:1", () => {
        const r = back({ ...one("g"), groups: [{ id: "g", name: "Spin" }], tracks: { ...one().tracks, g: SPIN } })
        const g = named(r, "Spin")
        expect(g.transform).toBe(undefined)
        const tr = r.tracks[g.id]
        expect(tr.pivot).toEqual({ x: 40, y: 30 })
        expect(tr.rotation!.map(kf => [kf.t, near(kf.v, kf.t * Math.PI)])).toEqual([[0, true], [1, true]])
        expect(tr.rotation![0].ease).toEqual({ kind: "bezier", x1: 0.4, y1: 0, x2: 0.6, y2: 1 })
    })

    test("rest and keys together: the precomp and its null come back as one group's rest and track", () => {
        const r = back({ ...one("g"), groups: [{ id: "g", name: "Both", transform: REST() }], tracks: { ...one().tracks, g: SPIN } })
        const g = named(r, "Both")
        expect(near(g.transform!.rotation, Math.PI / 2)).toBe(true)
        expect(r.tracks[g.id].rotation!.length).toBe(2)
        expect(r.tracks[g.id].pivot).toEqual({ x: 40, y: 30 })
    })

    test("nested groups come back nested", () => {
        const groups: LottieExportGroup[] = [{ id: "outer", name: "Outer", transform: REST() }, { id: "inner", name: "Inner", parentId: "outer", transform: REST({ rotation: 0, translate: { x: 0, y: 5 } }) }]
        const r = back({ ...one("inner"), groups })
        const outer = named(r, "Outer"), inner = named(r, "Inner")
        expect(inner.parentId).toBe(outer.id)
        expect(near(inner.transform!.translate.y, 5) && near(outer.transform!.rotation, Math.PI / 2)).toBe(true)
    })

    test("a precomp with a time stretch still composes into its members, as before", () => {
        const anim = exportLottie({ ...one("g"), groups: [{ id: "g", name: "Slow", transform: REST() }] }).anim
        anim.layers[0].sr = 2
        let n = 0
        const r = importLottie(anim, { newId: () => `b${++n}`, frameId: "vf" })
        expect(named(r, "Slow").transform).toBe(undefined)
        // Its quarter turn is baked into the member: 60..80 x 40..60 turned
        // about (50, 50) is 40..60 x 60..80, and moved 10 right 50..70.
        const p = r.paths[0]
        const xs = p.anchors.map(a => a.x), ys = p.anchors.map(a => a.y)
        expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map(v => Math.round(v))).toEqual([50, 70, 60, 80])
    })
})

describe("lottie import - a dropped file keeps its group in place (#995)", () => {
    test("a group's rest transform takes the drop's placement, as its paths do", async () => {
        // 2048 px square: the drop shows it at 1024, half size.
        const m = { ...one("g").members[0], anchors: [pt(1100, 900), pt(1300, 900), pt(1300, 1100), pt(1100, 1100)], pivot: { x: 1200, y: 1000 } }
        const anim = exportLottie({ name: "Card", width: 2048, height: 2048, pixelsPerUnit: 1, fps: 10, duration: 0, members: [m], groups: [{ id: "g", name: "Turned", transform: REST({ pivot: { x: 1000, y: 1000 }, translate: { x: 100, y: 0 } }) }] }).anim
        const dir = magerie.fs.join(magerie.fs.tempDir, `lottie-995-drop-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const file = magerie.fs.join(dir, "Card.json")
        expect(magerie.fs.writeFile(file, JSON.stringify(anim)).ok).toBe(true)
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error("no document")
        const doc: DocumentHandle = created.value
        try {
            const added: Array<{ nodes: GraphNode[]; paths?: VectorPath[]; groups?: VectorGroup[] }> = []
            mountTestHarness(
                <DocumentProvider handle={doc}>
                    <NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") added.push(a as never) }} />
                </DocumentProvider>,
            )
            advanceFrames(3)
            expect(fileDrop("node-graph", [file])).toBe(true)
            const start = Date.now()
            while (added.length === 0 && Date.now() - start < 8000) { await new Promise(r => setTimeout(r, 5)); flushAll() }
            const a = added[0]
            expect(a !== undefined).toBe(true)
            const frame = a.nodes[0]
            const g = a.groups!.find(x => x.name === "Turned")!
            // Frame-local, half size: pivot (500, 500), translate (50, 0); the turn holds.
            const t = g.transform!
            expect([t.pivot.x, t.pivot.y, t.translate.x, t.translate.y]).toEqual([500, 500, 50, 0])
            expect(Math.abs(t.rotation - Math.PI / 2) < 1e-9).toBe(true)
            // Its path, in world space, at the same placement.
            const p = a.paths!.find(q => q.parentId !== undefined && a.groups!.some(x => x.id === q.parentId))!
            expect([p.anchors[0].x - frame.x, p.anchors[0].y - frame.y]).toEqual([550, 450])
        } finally {
            doc.close()
            removeScratchFolder(dir)
        }
    })
})

describe("lottie export - Frame groups (#995): the Frame's Export Lottie", () => {
    // The hook as the button and an agent's press run it (the 8b harness in
    // mcp-node-buttons.test.tsx): the Frame's groups reach the exporter.
    function Harness({ graph, onReady }: { graph: Graph; onReady: (press: (id: string, args: Record<string, unknown>) => void) => void }) {
        const graphRef = useRef<Graph>(graph)
        const dispatchRef = useRef(() => {})
        const { handleLottieExportFromNode } = useLottieExport({ graphRef, dispatchGraphActionRef: dispatchRef as never })
        useEffect(() => { onReady(handleLottieExportFromNode) }, [])
        return null
    }

    test("a turning group is a precomp holding its member; the loose one stays at the top", () => {
        const square = (id: string, x: number, parentId?: string): VectorPath => ({ id, anchors: [pt(x, 100), pt(x + 40, 100), pt(x + 40, 140), pt(x, 140)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "f1", ...(parentId ? { parentId } : {}) })
        const frame = {
            id: "f1", type: "vectorFrame", x: 0, y: 0, label: "Frame", inputs: [], outputs: [{ id: "f1-out-image", name: "Image", type: "image" }],
            params: { width: 400, height: 300, lastBakeAt: 0, keyframes: { fps: 10, duration: 1, playhead: 0, tracks: { g: { rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: Math.PI / 2 }] } } } },
        } as unknown as GraphNode
        const graph = { nodes: [frame], connections: [], annotations: { paths: [square("p1", 60, "g"), square("p2", 260)], groups: [{ id: "g", frameId: "f1", order: 0, name: "Spinner" }] } } as unknown as Graph
        let press: ((id: string, args: Record<string, unknown>) => void) | null = null
        mountTestHarness(<Harness graph={graph} onReady={p => { press = p }} />)
        flushAll()
        const dir = scratchFolder("magerie-995-lottie")
        magerie.fs.mkdir(dir, true)
        try {
            const file = magerie.fs.join(dir, "f.json")
            press!("f1", { path: file })
            const r = magerie.fs.readFile(file)
            expect(r.ok).toBe(true)
            if (!r.ok) return
            const anim = JSON.parse(r.value) as LottieAnimation
            const pre = anim.layers.find(l => l.ty === 0)!
            expect(pre.nm).toBe("Spinner")
            const keys = pre.ks.r!.k as { s: number[] }[]
            expect(Math.abs(keys[keys.length - 1].s[0] - 90) < 1e-6).toBe(true)
            // A pivot-less track turns about the box of its member: (80, 120),
            // in output pixels.
            const k = anim.w / 400
            expect(pre.ks.a as unknown).toEqual({ a: 0, k: [80 * k, 120 * k] })
            const inner = assetOf(anim, pre).layers!
            expect(inner.map(l => l.nm)).toEqual(["Path 1"])
            // The member itself is not turned: the precomp turns it.
            expect(inner[0].ks.r as unknown).toEqual({ a: 0, k: [0] })
            expect(anim.layers.find(l => l.nm === "Path 2")!.ks.r as unknown).toEqual({ a: 0, k: [0] })
        } finally {
            removeScratchFolder(dir)
        }
    })
})

describeIf(isGPUAvailable(), "lottie export - Frame groups (#995): a turning group with a rest transform round-trips", () => {
    test("to the same pixels at three times", async () => {
        const gpu = createGPUContext()!
        const W = 100, H = 100, FPS = 30
        const pivot = { x: 50, y: 50 }
        // The member sits off the group's pivot, and keys its own scale, so the
        // order of the chain and its own override shows.
        const m: LottieExportMember = { id: "m1", anchors: [pt(62, 42), pt(86, 42), pt(86, 58), pt(62, 58)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, pivot: { x: 74, y: 50 }, kind: "path" }
        const tracks: Record<string, MemberKeyTracks> = { m1: { pivot: m.pivot, scale: [{ t: 0, v: { x: 1, y: 1 }, ease: { kind: "linear" } }, { t: 1, v: { x: 1.5, y: 1.5 } }] } }
        // The group: a rest transform (an eighth turn, nudged right) under a
        // full turn keyed about its pivot, so the precomp is parented to a null.
        const rest = { pivot, translate: { x: 4, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 4, opacity: 1 }
        tracks.g = { pivot: { x: 54, y: 50 }, rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 2 * Math.PI }] }
        const chain = (t: number): Affine => {
            const a = evaluateTracks({ keyframes: { tracks }, t, elementIds: ["g"], pivots: new Map([["g", tracks.g.pivot!]]) }).get("g")!
            return compose(overrideAffine(a.transform), overrideAffine(rest))
        }
        const out = exportLottie({ name: "disk", width: W, height: H, pixelsPerUnit: 1, fps: FPS, duration: 1, members: [{ ...m, parentId: "g" }], tracks, groups: [{ id: "g", transform: rest }] })
        expect(out.anim.layers.map(l => l.ty)).toEqual([0, 3])
        let n = 0
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        expect(Object.keys(back.stats.skipped)).toEqual([])
        // The member draws through the groups it came back in, outermost first.
        const chainOf = (parentId: string | undefined) => {
            const out: Array<{ id: string; transform?: VectorGroupTransform }> = []
            for (let id = parentId; id !== undefined; id = back.groups.find(g => g.id === id)?.parentId) {
                const g = back.groups.find(x => x.id === id)
                if (!g) break
                out.unshift({ id: g.id, ...(g.transform ? { transform: g.transform } : {}) })
            }
            return out
        }
        const asMember = (p: VectorPath) => {
            const b = vectorPathBounds(p)
            return { id: p.id, anchors: p.anchors, closed: p.closed, style: p.style, pivot: b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 }, groups: chainOf(p.parentId) }
        }
        const base = { width: W, height: H, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [] }
        const report: string[] = []
        for (const t of [0.2, 0.5, 0.8]) {
            // The truth: the chain over the member's own override, applied to
            // its geometry, drawn as a still.
            const own = evaluateTracks({ keyframes: { tracks }, t, elementIds: ["m1"], pivots: new Map([["m1", m.pivot!]]) }).get("m1")!
            const truth = mapAnchors(m.anchors, compose(chain(t), overrideAffine(own.transform)))
            const refRes = await vectorFrameNode.execute({ ...base, _members: [{ id: "m1", anchors: truth, closed: true, style: m.style, pivot: m.pivot }] } as never, createMockContext({ gpu }))
            const ourRes = await vectorFrameNode.execute({ ...base, keyframes: { fps: back.fps, duration: back.duration, playhead: t, tracks: back.tracks }, _members: back.paths.map(asMember) } as never, createMockContext({ gpu }))
            const rt = refRes[0].output.type === "image" && refRes[0].output.handle.isGPU ? refRes[0].output.handle.textureId : null
            const ot = ourRes[0].output.type === "image" && ourRes[0].output.handle.isGPU ? ourRes[0].output.handle.textureId : null
            expect(rt !== null && ot !== null).toBe(true)
            if (!rt || !ot) return
            const A = readTexture(rt), B = readTexture(ot)
            let bad = 0, painted = 0
            for (let i = 0; i < W * H * 4; i += 4) {
                if (A.data[i + 3] > 0) painted++
                const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) + Math.abs(A.data[i + 3] - B.data[i + 3])
                if (d > 60) bad++
            }
            gpu.releaseTexture(rt); gpu.releaseTexture(ot)
            // Liveness: the truth painted the member.
            expect(painted > 300).toBe(true)
            const pct = (100 * bad) / (W * H)
            report.push(`t${t}=${pct.toFixed(2)}%`)
            expect(pct < 0.5).toBe(true)
        }
        console.log("lottie-export-groups disk " + report.join(" "))
    })
})

/** Each lottie-web frame of `file` (scripts/lottie-ref/svgframes.js),
 *  through our SVG importer and the raster, against the raster of `input`
 *  itself at the same playhead; `chain` names each member's groups,
 *  outermost first. The mismatch per frame, in percent of pixels. */
async function againstLottieWeb(input: LottieExportInput, file: string, frames: number[], chain: Record<string, string[]>): Promise<string[]> {
    const gpu = createGPUContext()!
    const W = input.width, H = input.height
    const groupOf = (id: string) => input.groups!.find(g => g.id === id)!
    const ours = input.members.map(m => ({ ...m, ...(chain[m.id] ? { groups: chain[m.id].map(id => ({ id, ...(groupOf(id).transform ? { transform: groupOf(id).transform } : {}) })) } : {}) }))
    const base = { width: W, height: H, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [] }
    const report: string[] = []
    for (const f of frames) {
        const svg = magerie.fs.readFile(`${repoPath(REF_DIR)}/${file}-f${f}.svg`)
        expect(svg.ok).toBe(true)
        if (!svg.ok) return report
        let n = 0
        const ref = importSvg(svg.value, { newId: () => `s${++n}` })
        expect(Object.keys(ref.stats.skipped)).toEqual([])
        const refMembers = ref.paths.map(p => { const b = vectorPathBounds(p); return { id: p.id, anchors: p.anchors, closed: p.closed, style: p.style, pivot: b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 } } })
        const refRes = await vectorFrameNode.execute({ ...base, _members: refMembers } as never, createMockContext({ gpu }))
        const ourRes = await vectorFrameNode.execute({ ...base, keyframes: { fps: input.fps, duration: input.duration, playhead: f / input.fps, tracks: input.tracks }, _members: ours } as never, createMockContext({ gpu }))
        const rt = refRes[0].output.type === "image" && refRes[0].output.handle.isGPU ? refRes[0].output.handle.textureId : null
        const ot = ourRes[0].output.type === "image" && ourRes[0].output.handle.isGPU ? ourRes[0].output.handle.textureId : null
        expect(rt !== null && ot !== null).toBe(true)
        if (!rt || !ot) return report
        const A = readTexture(rt), B = readTexture(ot)
        let bad = 0, painted = 0, ourPainted = 0
        for (let i = 0; i < W * H * 4; i += 4) {
            if (A.data[i + 3] > 0) painted++
            if (B.data[i + 3] > 0) ourPainted++
            const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) + Math.abs(A.data[i + 3] - B.data[i + 3])
            if (d > 60) bad++
        }
        gpu.releaseTexture(rt); gpu.releaseTexture(ot)
        // Liveness: Magerie painted the scene here, so a reference that
        // painted nothing cannot pass by matching an empty frame.
        expect(ourPainted > 300).toBe(true)
        const pct = (100 * bad) / (W * H)
        report.push(`f${f}=${pct.toFixed(2)}%`)
        expect(pct < 1).toBe(true)
    }
    return report
}

describe("lottie export - Frame groups (#995): the lottie-web reference files", () => {
    test("the exporter still writes them byte for byte", () => {
        for (const [file, input] of [["precomp", REF_INPUT], ["parked", PARKED_INPUT]] as const) {
            const r = magerie.fs.readFile(`${repoPath(REF_DIR)}/${file}.json`)
            expect(r.ok).toBe(true)
            if (r.ok) expect(JSON.stringify(exportLottie(input).anim)).toBe(r.value)
        }
    })
})

describeIf(isGPUAvailable(), "lottie export - Frame groups (#995): against lottie-web", () => {
    test("lottie-web paints the exported precomps as Magerie paints the groups", async () => {
        const report = await againstLottieWeb(REF_INPUT, "precomp", REF_FRAMES, { a: ["G"], b: ["G", "H"] })
        console.log("lottie-export-groups lottie-web " + report.join(" "))
    })

    test("members parked offstage and slid in draw where Magerie draws them", async () => {
        const report = await againstLottieWeb(PARKED_INPUT, "parked", PARKED_FRAMES, { p: ["G"], q: ["K"] })
        console.log("lottie-export-groups lottie-web parked " + report.join(" "))
    })
})

describe("lottie export - Frame groups (#995): lottie-web's precomp clips", () => {
    test("lottie-web clips each precomp to the box the exporter sized to hold its content", () => {
        // Our SVG importer drops clip-path, so the pixel check above cannot
        // see a clip. lottie-web writes each precomp's clip as a rect path in
        // its own space; these are the boxes "content parked offstage" pins.
        for (const f of PARKED_FRAMES) {
            const svg = magerie.fs.readFile(`${repoPath(REF_DIR)}/parked-f${f}.svg`)
            expect(svg.ok).toBe(true)
            if (!svg.ok) return
            const clips = [...svg.value.matchAll(/<clipPath id="[^"]+"><path d="M0,0 L([\d.]+),0 L\1,([\d.]+) L0,\2z"/g)].map(m => `${m[1]}x${m[2]}`)
            expect(clips.includes("161x100") && clips.includes("151x100")).toBe(true)
        }
    })
})
