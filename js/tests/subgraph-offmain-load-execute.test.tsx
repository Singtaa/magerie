// #438 finding #0 ROUND 2 — subgraph interiors must execute on a FRESH document
// LOAD through the OFF-MAIN eval-lane path (the production doc-open path), not
// only through the synchronous on-main path the earlier subgraph tests used.
//
// The bug: on load the pipeline runs its first epoch on the eval thread. The
// native subgraph re-entry (RunChildGraphInterior) dispatched the interior
// image-proxy nodes there; off-main those JS executors trampoline to main and
// PARK, so the wrapper's synchronous collect came back empty and cached empty
// -> the downstream node showed "No output" until a manual enter/exit. Worse,
// the parked interior's settle was dropped by CompleteAsyncNode (child-graph
// node, not in the root graph). Every prior subgraph test ran the interior
// SYNCHRONOUSLY on-main (native-subgraph-reentry via pipe.execute(); subgraph-
// load-execute via syncGraphToNativeShadow), where the executor binding drains
// the promise in-place — so the suite was green while production was broken.
//
// This test drives the SAME production wiring as agr-midpass-safety: usePipeline
// with autoExecute + sliceBudgetMs 0, so the native scheduler runs sliced epochs
// on the eval lane exactly as a doc open does. It asserts the downstream Soften
// node collects a REAL output texture with no manual entry. Verified RED on
// 6803d0fb (the round-1 fix) and with Fix D's off-main guard disabled; GREEN
// with Fix D (the off-main cold re-entry re-dispatches the wrapper on main).

import React, { useEffect } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, settle } from "./framework"
import { View } from "magerie-react"
import { createGraphNode, installChildGraphSyncProvider } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { buildSubgraphMin } from "../src/fixtures/subgraph-min"
import type { DocumentGraph } from "../src/document"
import "../src/nodes"

const HAS_GPU = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.graph

// DocumentGraph -> runtime Graph, preserving the subgraph sidecar that
// createGraphNode drops (ports already prefixed `${id}-${port}`).
function toRuntime(doc: DocumentGraph): Graph {
    return {
        nodes: doc.nodes.map((n) => {
            const g = createGraphNode({
                type: n.type, x: n.x, y: n.y, label: n.label, id: n.id,
                params: (n as { params?: unknown }).params as never,
            })
            const sg = (n as { subgraph?: unknown }).subgraph
            if (sg) (g as GraphNode & { subgraph?: unknown }).subgraph = sg
            return g
        }),
        connections: doc.connections.map((c) => ({ ...c })),
    }
}

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

interface Api { pipe: UsePipelineResult; softenId: string; wrapperId: string }

function Harness({ onReady }: { onReady: (a: Api) => void }) {
    // autoExecute + sliceBudgetMs 0 -> the NATIVE scheduler drives sliced
    // epochs on the eval lane, off-main, exactly as a document open does.
    const pipe = usePipeline({ autoExecute: true, debounceMs: 10, sliceBudgetMs: 0 })
    useEffect(() => {
        const doc = buildSubgraphMin() // Source SDF -> [subgraph: Flip] -> Soften
        const runtime = toRuntime(doc)
        const wrapper = runtime.nodes.find((n) => (n as GraphNode & { subgraph?: unknown }).subgraph)!
        const soften = runtime.nodes.find((n) => n.type === "blur")!
        const nodes = runtime.nodes.map(toExec)
        // Mirror the production setPipelineGraph: arm the child-graph mirror,
        // then push (syncGraph -> syncGraphToNativeShadow stamps the child link
        // + ensureGraphBound binds the pipeline to the root shadow graph).
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, runtime.connections)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        onReady({ pipe, softenId: soften.id, wrapperId: wrapper.id })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return <View testID="offmain-root" style={{ width: 8, height: 8 }} />
}

interface Readback { data: Uint8Array; width: number; height: number }

// The downstream Soften output must be a real, non-empty texture whose pixels
// aren't all-transparent (blur of the inverted SDF circle has real content).
function softenOutputContent(pipe: UsePipelineResult, softenId: string): {
    hasTexture: boolean; nonZero: boolean
} {
    const out = pipe.getNodeOutput(softenId, "out-image")
    const texId = out?.type === "image" ? out.handle.textureId : ""
    if (!texId || !magerie.gpu?.readbackTexture) return { hasTexture: false, nonZero: false }
    const tex = magerie.gpu.readbackTexture(texId) as Readback | null
    if (!tex) return { hasTexture: false, nonZero: false }
    let nonZero = false
    for (let i = 0; i < tex.data.length; i++) {
        if (tex.data[i] !== 0) { nonZero = true; break }
    }
    return { hasTexture: true, nonZero }
}

describeIf(HAS_GPU, "#438 finding #0: subgraph executes on off-main document load", () => {
    test("fresh load through the eval-lane path collects a real downstream output (no entry)", async () => {
        let api: Api | null = null
        mountTestHarness(<Harness onReady={(a) => { api = a }} />)
        expect(api).toBeTruthy()

        // Drive the native scheduler across frames while the off-main epoch
        // slices run + async interior executors settle. On pre-fix builds the
        // wrapper caches empty and Soften never gets a texture, so this poll
        // times out and the assertions below fail (RED).
        await settle("Soften's texture", () => {
            advanceFrames(2)
            return softenOutputContent(api!.pipe, api!.softenId).hasTexture
        }, { budgetMs: 5000 })

        const content = softenOutputContent(api!.pipe, api!.softenId)
        expect(content.hasTexture).toBe(true)   // Soften collected a real texture...
        expect(content.nonZero).toBe(true)      // ...with actual (non-transparent) content
    })
})
