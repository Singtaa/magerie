// Lottie drop e2e (K-P2, #633): a real .json on disk, magerie.injectFileDrop
// on the NodeGraph, ONE addNodes action carrying a Frame in Keyframes mode
// with the composition's members + tracks. Mirrors svg-drop-e2e.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, fileDrop, settle, wallSleep } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const BALL = JSON.stringify({
    v: "5.7.4", fr: 30, ip: 0, op: 30, w: 100, h: 100, nm: "ball",
    layers: [{
        ty: 4, ind: 1, nm: "Ball", ip: 0, op: 30,
        ks: { a: { a: 0, k: [0, 0] }, p: { a: 1, k: [{ t: 0, s: [20, 50] }, { t: 30, s: [80, 50] }] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
        shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } }, { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } }],
    }],
})

let fixtureCounter = 0
function writeFixture(contents: string, ext: string): string {
    const path = magerie.fs.join(magerie.fs.tempDir, `lottie-drop-fixture-${Date.now()}-${fixtureCounter++}${ext}`)
    const w = magerie.fs.writeFile(path, contents)
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

type AddNodes = Extract<NodeGraphAction, { type: "addNodes" }>
const addNodesOf = (log: NodeGraphAction[]): AddNodes | undefined => log.find((a): a is AddNodes => a.type === "addNodes")

describeIf(typeof magerie.injectFileDrop === "function", "lottie drop e2e", () => {
    test("dropping a .json Lottie creates ONE Frame in Keyframes mode with members + tracks, in one action", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        const path = writeFixture(BALL, ".json")
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const action = addNodesOf(log)!
            expect(action.label).toBe("Import animation")
            expect(action.nodes.length).toBe(1)
            const node = action.nodes[0] as GraphNode
            expect(node.type).toBe("vectorFrame")
            const params = node.params as { width: number; height: number; outputWidth: number; animationMode: string; keyframes: FrameKeyframes }
            expect(params.width).toBe(100)
            expect(params.outputWidth).toBe(100)
            expect(params.animationMode).toBe("keyframes")
            expect(params.keyframes.fps).toBe(30)
            expect(params.keyframes.duration).toBe(1)
            // Members tagged to the new frame, the layer as a group.
            expect(action.paths?.length).toBe(1)
            expect(action.paths![0].frameId).toBe(node.id)
            expect(action.groups?.length).toBe(1)
            // The path's track: translate 0 -> 60 over 1 s, pivot at the base centre.
            const tr = params.keyframes.tracks[action.paths![0].id]
            expect(tr).toBeTruthy()
            expect(tr.translate!.length).toBe(2)
            expect(Math.abs(tr.translate![1].v.x - 60) < 1e-6).toBe(true)
            // World placement: the path's base sits inside the frame rect.
            const a = action.paths![0].anchors[0]
            expect(a.x >= node.x && a.x <= node.x + 100).toBe(true)
        } finally {
            magerie.fs.delete(path)
        }
    })

    test("a .json that is not a Lottie is refused (no addNodes)", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        const path = writeFixture('{"nodes":[],"connections":[]}', ".json")
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await wallSleep(40)
            flushAll()
            expect(addNodesOf(log)).toBe(undefined)
        } finally {
            magerie.fs.delete(path)
        }
    })
})

// A masked layer, placed. The drop scales and moves the composition to the drop
// point, and MASKS have to make that journey with their art (#637 field
// 2026-09-12): they live on the group, and the drop used to push groups through
// untouched, leaving every mask in unplaced composition coordinates while its
// layer scaled and moved away from it. The mask then clipped a region the layer
// no longer occupied, so the layer vanished - demo-happy2016's "1" lost its
// stripes and its "6" its yellow, for the whole second half of the animation.
const MASKED = JSON.stringify({
    v: "5.7.4", fr: 30, ip: 0, op: 30, w: 4000, h: 4000, nm: "masked",
    layers: [{
        ty: 4, ind: 1, nm: "Striped", ip: 0, op: 30, ks: {},
        masksProperties: [{
            mode: "a", inv: false, o: { a: 0, k: 100 }, x: { a: 0, k: 0 },
            pt: { a: 0, k: { c: true, i: [[0, 0], [0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0], [0, 0]], v: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]] } },
        }],
        shapes: [
            { ty: "rc", p: { a: 0, k: [2000, 2000] }, s: { a: 0, k: [3000, 3000] }, r: 0 },
            { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
        ],
    }],
})

describeIf(typeof magerie.injectFileDrop === "function", "lottie drop e2e - masks are placed with their art (#637)", () => {
    test("a dropped layer mask lands on the same geometry its art does", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        const path = writeFixture(MASKED, ".json")
        try {
            expect(fileDrop("node-graph", [path])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const action = addNodesOf(log)!
            const groups = (action.groups ?? []) as Array<{ masks?: Array<{ anchors: Array<{ x: number; y: number }> }> }>
            const masked = groups.find(g => g.masks && g.masks.length > 0)
            expect(masked !== undefined).toBe(true)
            const paths = (action.paths ?? []) as Array<{ anchors: Array<{ x: number; y: number }> }>
            expect(paths.length > 0).toBe(true)
            const bbox = (pts: Array<{ x: number; y: number }>) => {
                let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
                for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
                return { x0, y0, x1, y1 }
            }
            const art = bbox(paths.flatMap(p => p.anchors))
            const mask = bbox(masked!.masks!.flatMap(m => m.anchors))
            // The comp is 4000 wide and the drop scales it down, so an unplaced
            // mask would be several times the size of the placed art and sit at
            // a different origin. Placed, the mask (the whole comp) contains the
            // art (3000 of 4000, centred) and is comparable in size.
            expect(mask.x0 <= art.x0 + 1).toBe(true)
            expect(mask.y0 <= art.y0 + 1).toBe(true)
            expect(mask.x1 >= art.x1 - 1).toBe(true)
            expect(mask.y1 >= art.y1 - 1).toBe(true)
            expect((mask.x1 - mask.x0) < (art.x1 - art.x0) * 2).toBe(true)
        } finally {
            magerie.fs.delete(path)
        }
    })
})
