// Execute-pass duration: the synchronous main-thread block (AGR audit B1).
//
// Today handle.execute() runs the entire dirty chain inline on the calling
// thread (Pipeline.cpp RunExecutePass): per dirty node, a QuickJS executor
// dispatch plus real GPU kernel work, most kernels ending in
// waitUntilCompleted. On document open every node is dirty, so "cold" below
// is the open-time freeze; "param-cone" is the per-debounce-gap cost while
// dragging a slider to never-seen values (the head's fresh entry version
// re-keys the downstream, so the cone re-executes — the legitimate work).
//
// AGR Phase 2 moves this pass to an eval thread. These wall-time numbers
// then become eval-thread latency, and main-thread block should go to ~0 —
// keep the bench semantics (wall time of one full pass) across that change
// so the curves stay comparable.
//
// Notes on honesty of the measurement:
//   - The native cache is content-addressed (nodeType|params|inputs|WxH).
//     "cold" stamps a fresh benchTick into EVERY node's params per
//     iteration so all keys miss — otherwise iteration 2+ would cache-hit
//     and measure the cache-walk, not execution.
//   - engine.execute() is async-shaped but the work is synchronous
//     (handle.execute() blocks; the Promise resolves immediately), so the
//     sync bench fn times the real pass.

import { bench, benchSuite } from "./runner"
import { NativePipelineEngine } from "../../src/pipeline"
import { createGraphNode } from "../../src/node-graph"
import type { Connection, GraphNode } from "../../src/node-graph/types"
import type { ExecutableNode } from "../../src/pipeline/types"
import type { NodeType, NodeParamsMap } from "../../src/document"
import "../../src/nodes"

function toExec(node: GraphNode): ExecutableNode {
    return {
        ...node,
        type: node.type as NodeType,
        params: { ...(node.params ?? {}) } as NodeParamsMap[NodeType],
    }
}

// noise head feeding an alternating blur/invert chain — single-input
// filters only, no assets needed, all real GPU executors.
function buildExecChain(n: number): { nodes: ExecutableNode[]; connections: Connection[] } {
    const nodes: ExecutableNode[] = []
    const connections: Connection[] = []
    for (let i = 0; i < n; i++) {
        const type: NodeType = i === 0 ? "noise" : (i % 2 === 1 ? "blur" : "invert")
        const node = toExec(createGraphNode({
            type,
            x: (i % 10) * 250,
            y: Math.floor(i / 10) * 220,
            id: `bench-ep-${i}`,
        }))
        nodes.push(node)
        if (i > 0 && nodes[i - 1].outputs.length > 0 && node.inputs.length > 0) {
            connections.push({
                id: `bench-ep-c-${i}`,
                fromNodeId: nodes[i - 1].id,
                fromPortId: nodes[i - 1].outputs[0].id,
                toNodeId: node.id,
                toPortId: node.inputs[0].id,
            })
        }
    }
    return { nodes, connections }
}

let epGraph: { nodes: ExecutableNode[]; connections: Connection[] }
let epEngine: NativePipelineEngine | null = null
let epTick = 0

function prime(n: number): void {
    epGraph = buildExecChain(n)
    // One engine reused across suites — setGraph fully replaces the bound
    // graph, and the byte-capped LRU cache evicts older entries.
    if (!epEngine) epEngine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
}

// "Open" shape: push a never-seen-before graph (fresh benchTick in every
// node's params → every cache key misses) and run the full first pass.
function runCold(): void {
    const t = ++epTick
    const nodes = epGraph.nodes.map(nd => ({
        ...nd,
        params: { ...(nd.params as Record<string, unknown>), benchTick: t } as NodeParamsMap[NodeType],
    }))
    epEngine!.setGraph(nodes, epGraph.connections)
    void epEngine!.execute()
}

function primeWarm(n: number): void {
    prime(n)
    runCold() // leave caches warm and all nodes clean
}

// "Slider" shape: one upstream param change, then the pass. Production
// updateNodeParams marks dirty + force-evicts the downstream cone.
function runParamCone(): void {
    epEngine!.updateNodeParams(
        epGraph.nodes[0].id,
        { benchTick: ++epTick } as unknown as Partial<NodeParamsMap[NodeType]>,
    )
    void epEngine!.execute()
}

benchSuite("execute-pass cold", () => {
    for (const n of [12, 30, 100]) {
        bench(`${n}n`, runCold, { setup: () => prime(n), warmup: 1, iterations: 3 })
    }
})

// "Heavy 4K" shape (#1277): the cold pass over a 30-node chain at 3840x2160,
// so one tick makes about 1 GB of textures past a 512 MB cache and drops what
// it evicts as it goes, then a 1 x 1 readback, which waits for all the work
// queued before it. D3D11 frees a released texture only once the work queued
// before it is submitted, and the Windows renderer flushes past 256 MB
// released, so the row is timed to GPU idle: the pass's GPU work lands inside
// the measured window on every build.
//
// Without the readback the row times only the CPU's pass, which misleads both
// ways on Windows: unflushed it submits nothing and read 8-9
// ms, its work landing on the rows after it (param-cone 100n 39-50 ms against
// 16-17); flushed, each pass queued behind the last one's GPU work and read
// 54-57 ms. To GPU idle: 55 ms unflushed, 39-40 ms flushed.
function prime4K(n: number): void {
    prime(n)
    const head = epGraph.nodes[0]
    epGraph.nodes[0] = {
        ...head,
        params: { ...(head.params as Record<string, unknown>), width: 3840, height: 2160 } as NodeParamsMap[NodeType],
    }
}

let drainTexture: string | null = null
function runColdToIdle(): void {
    runCold()
    magerie.gpu!.readbackTexture(drainTexture!)
}

benchSuite("execute-pass cold 4K to GPU idle", () => {
    bench("30n", runColdToIdle, {
        setup: () => {
            prime4K(30)
            drainTexture ??= magerie.gpu!.createTextureFromRGBA(new Uint8Array(4), 1, 1) as unknown as string
        },
        warmup: 1,
        iterations: 3,
    })
})

benchSuite("execute-pass param-cone", () => {
    for (const n of [12, 30, 100]) {
        bench(`${n}n`, runParamCone, { setup: () => primeWarm(n), warmup: 1, iterations: 5 })
    }
})

// "A/B toggle" shape: alternate the head between two param values that
// have both executed before. With entry-version keying (#303) the head
// AND its whole downstream cache-hit, so steady-state cost is a pure
// cache walk — orders of magnitude below param-cone. Regressing back
// toward param-cone means someone reintroduced force-eviction or broke
// version stability on cache hits.
let toggleTick = 0

function runParamToggle(): void {
    epEngine!.updateNodeParams(
        epGraph.nodes[0].id,
        { benchTick: toggleTick++ % 2 } as unknown as Partial<NodeParamsMap[NodeType]>,
    )
    void epEngine!.execute()
}

benchSuite("execute-pass param-toggle", () => {
    for (const n of [30]) {
        bench(`${n}n`, runParamToggle, {
            setup: () => {
                primeWarm(n)
                runParamToggle() // cache the benchTick=0 variant
                runParamToggle() // cache the benchTick=1 variant
            },
            warmup: 1,
            iterations: 5,
        })
    }
})

// "Image feed" shape (#885): the same chain with an Image node second, fed by
// the head, as a person paints over a generated picture. A drag to fresh
// values runs the Image's feed path each pass; an A/B toggle hits all the
// way down and runs no executor at all. The Image keeps the picture it last
// showed for when its feed goes (#885), so neither shape may cost more.
function primeImageFeed(n: number): void {
    epGraph = buildExecChain(n)
    const image = toExec(createGraphNode({ type: "image", x: 250, y: 0, id: "bench-ep-image" }))
    const head = epGraph.nodes[0]
    const next = epGraph.nodes[1]
    epGraph = {
        nodes: [head, image, ...epGraph.nodes.slice(1)],
        connections: [
            { id: "bench-ep-c-image-in", fromNodeId: head.id, fromPortId: head.outputs[0].id, toNodeId: image.id, toPortId: image.inputs[0].id },
            { id: "bench-ep-c-image-out", fromNodeId: image.id, fromPortId: image.outputs[0].id, toNodeId: next.id, toPortId: next.inputs[0].id },
            ...epGraph.connections.slice(1),
        ],
    }
    if (!epEngine) epEngine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    runCold()
}

benchSuite("execute-pass image-feed cone", () => {
    for (const n of [30]) {
        bench(`${n}n`, runParamCone, { setup: () => primeImageFeed(n), warmup: 1, iterations: 5 })
    }
})

benchSuite("execute-pass image-feed toggle", () => {
    for (const n of [30]) {
        bench(`${n}n`, runParamToggle, {
            setup: () => {
                primeImageFeed(n)
                runParamToggle()
                runParamToggle()
            },
            warmup: 1,
            iterations: 5,
        })
    }
})
