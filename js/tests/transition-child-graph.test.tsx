// Transition child graph (#456 / #419 V3b K1)
//
// runTransitionChildGraph is the 2-input + progress twin of
// runFilterChildGraph: the caller names the exported-input interiors
// explicitly (outgoing image, incoming image, progress number) and the
// scheduler injects into exactly those nodes. Pinned here end-to-end
// against the real native scheduler with the canonical transition
// interior — Blend with in-param-opacity driven by an exported Number:
// progress 0 must return the OUTGOING frame, 1 the INCOMING frame,
// 0.5 a genuine mix. Also pins the refcount contract (returned texture
// is caller-owned +1) and the ""-on-failure degrade path.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, settle } from "./framework"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { installChildGraphSyncProvider, getChildGraphId, getChildGraphPortSlots } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { SubgraphInternalGraph } from "../src/document"

const SG_ID = "transition-sg"
const W = 64
const H = 64

/** The canonical custom transition: two exported image inputs feeding a
 *  Blend (normal mode) whose opacity is driven by an exported Number
 *  (progress). opacity 0 = base (outgoing) … 1 = top (incoming). */
function transitionSubgraphNode(): Graph["nodes"][number] {
    return {
        id: SG_ID, type: "subgraph", x: 700, y: 50,
        inputs: [
            { id: "in-a", name: "Out Frame", type: "image" },
            { id: "in-b", name: "In Frame", type: "image" },
            { id: "in-p", name: "Progress", type: "number" },
        ],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {
            portSlots: [
                { nodeId: "t-a", label: "Out Frame", type: "image", direction: "input" },
                { nodeId: "t-b", label: "In Frame", type: "image", direction: "input" },
                { nodeId: "t-p", label: "Progress", type: "number", direction: "input" },
                { nodeId: "t-out", label: "Out", type: "image", direction: "output" },
            ],
        },
        subgraph: {
            nodes: [
                { id: "t-a", type: "image", label: "out frame", params: {}, exported: true },
                { id: "t-b", type: "image", label: "in frame", params: {}, exported: true },
                { id: "t-p", type: "number", label: "progress", params: { mode: "scalar", value: 0 }, exported: true },
                { id: "t-blend", type: "blend", label: "blend", params: { mode: "normal", opacity: 0 } },
                { id: "t-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                { fromNodeId: "t-a", fromPortId: "out-image", toNodeId: "t-blend", toPortId: "in-a" },
                { fromNodeId: "t-b", fromPortId: "out-image", toNodeId: "t-blend", toPortId: "in-b" },
                { fromNodeId: "t-p", fromPortId: "out-value", toNodeId: "t-blend", toPortId: "in-param-opacity" },
                { fromNodeId: "t-blend", fromPortId: "out-image", toNodeId: "t-out", toPortId: "in-image" },
            ],
            layout: {
                "t-a": { x: 0, y: 0 }, "t-b": { x: 0, y: 160 }, "t-p": { x: 0, y: 320 },
                "t-blend": { x: 260, y: 80 }, "t-out": { x: 520, y: 80 },
            },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

let harnessEngine: UsePipelineResult["engine"] | null = null
let harnessReady = false
function Harness() {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => [transitionSubgraphNode()], [])
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(toExecutableNodes(nodes), [])
        harnessEngine = pipe.engine
        harnessReady = true
    }, [])
    return null
}

function solidTexture(r: number, g: number, b: number): string {
    const rgba = new Uint8Array(W * H * 4)
    for (let i = 0; i < W * H; i++) {
        rgba[i * 4] = r
        rgba[i * 4 + 1] = g
        rgba[i * 4 + 2] = b
        rgba[i * 4 + 3] = 255
    }
    return magerie.gpu!.createTextureFromRGBA(rgba, W, H)
}

/** Center-pixel RGB. Order-invariant checks below use per-channel maxima
 *  so a BGRA-vs-RGBA readback seam can't flip an assertion (see
 *  windows-bgra-readback-seam). Here red and blue are the two poles, so
 *  compare R-vs-B dominance instead of exact channels. */
function centerRGB(texId: string): [number, number, number] {
    const rb = magerie.gpu?.readbackTexture(texId)
    if (!rb) throw new Error("readback failed")
    const i = ((H / 2) * rb.width + W / 2) * 4
    return [rb.data[i], rb.data[i + 1], rb.data[i + 2]]
}

describe("transition child graph (#456 K1)", () => {
    test("progress binds the blend: 0 = outgoing, 1 = incoming, 0.5 = mix", async () => {
        harnessEngine = null
        harnessReady = false
        mountTestHarness(<Harness />)
        await settle("harnessReady", () => harnessReady, { budgetMs: 8000 })
        const childId = getChildGraphId(SG_ID)
        expect(typeof childId).toBe("string")

        // The recorded manifest resolves the interior ids in slot order —
        // the exact lookup the live transition provider performs.
        const slots = getChildGraphPortSlots(SG_ID)
        expect(slots).toBeTruthy()
        const imageIns = slots!.filter((s) => s.direction === "input" && s.type === "image")
        const numberIns = slots!.filter((s) => s.direction === "input" && s.type === "number")
        expect(imageIns.map((s) => s.nodeId)).toEqual(["t-a", "t-b"])
        expect(numberIns.map((s) => s.nodeId)).toEqual(["t-p"])

        const texOut = solidTexture(255, 0, 0)   // outgoing = red
        const texIn = solidTexture(0, 0, 255)    // incoming = blue
        const run = (progress: number) => harnessEngine!.runTransitionGraph(
            childId!, texOut, texIn, "t-a", "t-b", "t-p", progress, W, H)
        try {
            const at0 = run(0)
            expect(at0).toBeTruthy()
            const rgb0 = centerRGB(at0!)
            // progress 0 → outgoing (red pole): one extreme channel ~255,
            // the other ~0. Middle channel (G) stays 0 either order.
            expect(Math.max(...rgb0)).toBeGreaterThan(250)
            expect(Math.min(...rgb0)).toBeLessThan(5)
            expect(rgb0[1]).toBeLessThan(5)

            const at1 = run(1)
            expect(at1).toBeTruthy()
            const rgb1 = centerRGB(at1!)
            expect(Math.max(...rgb1)).toBeGreaterThan(250)
            expect(Math.min(...rgb1)).toBeLessThan(5)
            // The pole must have FLIPPED between progress 0 and 1: whichever
            // channel carried ~255 at 0 must carry ~0 at 1 (red → blue).
            const hi0 = rgb0.indexOf(Math.max(...rgb0))
            expect(rgb1[hi0]).toBeLessThan(5)

            const atHalf = run(0.5)
            expect(atHalf).toBeTruthy()
            const rgbH = centerRGB(atHalf!)
            // A genuine mix: both poles present at intermediate strength.
            const sorted = [...rgbH].sort((a, b) => b - a)
            expect(sorted[0]).toBeGreaterThan(80)
            expect(sorted[0]).toBeLessThan(200)
            expect(sorted[1]).toBeGreaterThan(80)
            expect(sorted[1]).toBeLessThan(200)

            for (const id of [at0, at1, atHalf]) {
                if (id) magerie.gpu?.releaseTexture(id)
            }
        } finally {
            magerie.gpu?.releaseTexture(texOut)
            magerie.gpu?.releaseTexture(texIn)
        }
    })

    test("degrade contract: unknown child graph returns undefined, inputs stay alive", async () => {
        // Self-sufficient under test filters that split this file: a filter
        // matching only this test (e.g. "degrade") skips the mount above, so
        // harnessReady would never flip and the poll times out.
        if (!harnessReady) mountTestHarness(<Harness />)
        await settle("harnessReady", () => harnessReady, { budgetMs: 8000 })
        const texOut = solidTexture(255, 0, 0)
        const texIn = solidTexture(0, 0, 255)
        try {
            const out = harnessEngine!.runTransitionGraph(
                "no-such-graph", texOut, texIn, "t-a", "t-b", "t-p", 0.5, W, H)
            expect(out).toBe(undefined)
            // Sources are caller-owned and must survive the failed run.
            expect(magerie.gpu!.hasTexture(texOut)).toBe(true)
            expect(magerie.gpu!.hasTexture(texIn)).toBe(true)
        } finally {
            magerie.gpu?.releaseTexture(texOut)
            magerie.gpu?.releaseTexture(texIn)
        }
    })
})
