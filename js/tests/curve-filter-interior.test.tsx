// Curve node inside a filter child graph (#466 x #455 review H1)
//
// The interior time override (ClipClock) must re-sample time-driven
// interiors on every run: a Curve driving a filter param inside a child
// graph has NO inputs, so its cache key contains neither time nor the
// per-call filter epoch — if the child-graph path ever stops refreshing
// input-less time-driven interiors, the curve freezes at its first sample
// and every baked/live frame gets the t=0 value (the exact silent-freeze
// class the #455 noise-Aspect arc taught us to pin empirically).

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, settle } from "./framework"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { installChildGraphSyncProvider, getChildGraphId } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { SubgraphInternalGraph } from "../src/document"

const FILTER_ID = "curve-filter-sg"
const W = 128
const H = 128

/** Subgraph: [in image, exported] -> blur(radius 0, in-param-radius driven
 *  by an interior curve 0 -> 60 over 10s) -> [out image, exported]. */
function curveFilterSubgraphNode(): Graph["nodes"][number] {
    return {
        id: FILTER_ID, type: "subgraph", x: 700, y: 50,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: {
            nodes: [
                { id: "f-in", type: "image", label: "in", params: {}, exported: true },
                { id: "f-blur", type: "blur", label: "blur", params: { radius: 0, quality: "medium" } },
                { id: "f-curve", type: "curve", label: "curve", params: { points: [{ t: 0, v: 0 }, { t: 10, v: 60 }], duration: 10, vMin: 0, vMax: 60 } },
                { id: "f-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                { fromNodeId: "f-in", fromPortId: "out-image", toNodeId: "f-blur", toPortId: "in-image" },
                { fromNodeId: "f-curve", fromPortId: "out-value", toNodeId: "f-blur", toPortId: "in-param-radius" },
                { fromNodeId: "f-blur", fromPortId: "out-image", toNodeId: "f-out", toPortId: "in-image" },
            ],
            layout: { "f-in": { x: 0, y: 0 }, "f-blur": { x: 220, y: 0 }, "f-curve": { x: 0, y: 200 }, "f-out": { x: 440, y: 0 } },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

let harnessEngine: UsePipelineResult["engine"] | null = null
let harnessReady = false
function Harness() {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => [curveFilterSubgraphNode()], [])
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

function whiteNoiseTexture(): string {
    const rgba = new Uint8Array(W * H * 4)
    for (let i = 0; i < W * H; i++) {
        const v = (i * 2654435761 >>> 0) & 0xff
        rgba[i * 4] = v
        rgba[i * 4 + 1] = (v * 7 + 31) & 0xff
        rgba[i * 4 + 2] = (v * 13 + 7) & 0xff
        rgba[i * 4 + 3] = 255
    }
    return magerie.gpu!.createTextureFromRGBA(rgba, W, H)
}

function sample(texId: string): number[] {
    const rb = magerie.gpu?.readbackTexture(texId)
    if (!rb) throw new Error("readback failed")
    const out: number[] = []
    for (let y = 0; y < rb.height; y += 16) {
        for (let x = 0; x < rb.width; x += 16) {
            const i = (y * rb.width + x) * 4
            out.push(rb.data[i], rb.data[i + 1], rb.data[i + 2])
        }
    }
    return out
}

function countDiffs(a: number[], b: number[], tol = 2): number {
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tol) n++
    return n
}

describe("curve inside a filter child graph (#466 x #455)", () => {
    test("interior curve re-samples per runFilterGraph timeOverride (no silent freeze)", async () => {
        harnessEngine = null
        harnessReady = false
        mountTestHarness(<Harness />)
        await settle("harnessReady", () => harnessReady, { budgetMs: 8000 })
        const childId = getChildGraphId(FILTER_ID)
        expect(typeof childId).toBe("string")

        const tex = whiteNoiseTexture()
        try {
            // t=0: curve says radius 0 — output ~= input (sharp).
            const out0 = harnessEngine!.runFilterGraph(childId!, tex, W, H, 0)
            expect(out0).toBeTruthy()
            const sharp = sample(out0!)
            // t=10: curve says radius 60 — output must be heavily blurred.
            // If the child-graph path serves the interior curve from a stale
            // cache entry (time is in neither its params nor inputs hash),
            // this readback equals the sharp one and the assertion fails.
            const out10 = harnessEngine!.runFilterGraph(childId!, tex, W, H, 10)
            expect(out10).toBeTruthy()
            const blurred = sample(out10!)
            expect(countDiffs(sharp, blurred)).toBeGreaterThan(sharp.length / 4)

            // And back to t=0: not just "first call wins" — the sample must
            // follow the override in both directions.
            const out0b = harnessEngine!.runFilterGraph(childId!, tex, W, H, 0)
            expect(out0b).toBeTruthy()
            expect(countDiffs(sample(out0b!), sharp)).toBe(0)

            for (const id of [out0, out10, out0b]) {
                if (id) magerie.gpu?.releaseTexture(id)
            }
        } finally {
            magerie.gpu?.releaseTexture(tex)
        }
    })
})
