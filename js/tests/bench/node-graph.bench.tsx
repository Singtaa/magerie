// NodeGraph Performance Benchmarks

import { bench, benchSuite } from "./runner"
import { mountTestHarness, flushAll, flushAndRender, click } from "../framework/utils"
import { getPortCenter, DRAG_THRESHOLD } from "../node-graph-utils"
import React from "react"
import { NodeGraph, createGraphNode } from "../../src/node-graph"
import type { Graph, Connection } from "../../src/graph-model"
import type { NodeType } from "../../src/document/nodeParams"
import "../../src/nodes"

function createBenchGraph(nodeCount: number, offsetX: number = 0): Graph {
    const cols = Math.ceil(Math.sqrt(nodeCount))
    const nodeTypes: NodeType[] = ["blur", "colorAdjust", "noise", "gradient", "blend"]
    const nodes = []
    const connections: Connection[] = []

    for (let i = 0; i < nodeCount; i++) {
        const col = i % cols
        const row = Math.floor(i / cols)
        const nodeType = nodeTypes[i % nodeTypes.length]

        const node = createGraphNode({
            type: nodeType,
            x: col * 250 + offsetX,
            y: row * 200,
            id: `bench-node-${i}`,
        })
        nodes.push(node)

        if (i > 0 && nodes[i - 1].outputs.length > 0 && node.inputs.length > 0) {
            connections.push({
                id: `bench-conn-${i}`,
                fromNodeId: nodes[i - 1].id,
                fromPortId: nodes[i - 1].outputs[0].id,
                toNodeId: node.id,
                toPortId: node.inputs[0].id,
            })
        }
    }

    return { nodes, connections }
}

function mountGraph(nodeCount: number): void {
    // Set a production-representative window size so viewportCull fires
    // (s_viewportWidth = 0 without this, which disables all culling). 800×600
    // is the standard test window used throughout the test suite.
    magerie.setWindowSize(800, 600)
    mountTestHarness(<NodeGraph initialGraph={createBenchGraph(nodeCount)} />)
    flushAll()
}

function countElements(snapshot: unknown): number {
    if (!snapshot || typeof snapshot !== "object") return 0
    let count = 1
    const s = snapshot as Record<string, unknown>
    if (Array.isArray(s.children)) {
        for (const child of s.children) {
            count += countElements(child)
        }
    }
    return count
}

// Mount benchmarks (first render)

benchSuite("mount", () => {
    bench("10n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(10)} />)
        flushAndRender()
    })
    bench("20n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(20)} />)
        flushAndRender()
    })
    bench("30n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(30)} />)
        flushAndRender()
    })
    bench("20n+brush", () => {
        const g = createBenchGraph(20)
        g.nodes.push(createGraphNode({ type: "brush", x: 800, y: 400, id: "bench-mount-brush" }))
        mountTestHarness(<NodeGraph initialGraph={g} />)
        flushAndRender()
    })
})

// Pan benchmarks (sustained scrolling — triggers drift-threshold re-renders)

benchSuite("pan", () => {
    // 10 consecutive scroll events, each past the 200px drift threshold
    bench("20n x10", () => {
        for (let i = 0; i < 10; i++) {
            magerie.injectScrollOnElement("node-graph", 0, -201)
            flushAndRender()
        }
    }, {
        setup: () => mountGraph(20),
    })

    // AGR scale point: per-event cost today includes a whole-tree native
    // layout pass (App.cpp blanket _layoutDirty on scroll), so this should
    // grow with node count until AGR P1 scopes the dirty flag.
    bench("100n x10", () => {
        for (let i = 0; i < 10; i++) {
            magerie.injectScrollOnElement("node-graph", 0, -201)
            flushAndRender()
        }
    }, {
        setup: () => mountGraph(100),
    })
})

// Zoom benchmarks (magnify events that cross the 15% scale threshold)

benchSuite("zoom", () => {
    // 5 zoom steps, each crossing the 15% re-render threshold
    // Simulates a sustained pinch-zoom gesture
    bench("20n x5", () => {
        for (let i = 0; i < 5; i++) {
            magerie.injectMagnifyOnElement("node-graph", 0.2)
            flushAndRender()
        }
    }, {
        setup: () => mountGraph(20),
    })
})

// Node drag benchmarks (pointer down + moves + up on a node)

benchSuite("drag-node", () => {
    // Drag a node 100px right, 50px down with 10 intermediate move events
    bench("20n", () => {
        magerie.injectDragOnElement("node-bench-node-5", 100, 50, { steps: 10 })
        flushAndRender()
    }, {
        setup: () => mountGraph(20),
    })

    // AGR scale point: captured-drag moves blanket-dirty layout natively,
    // so per-move cost scales with total element count today.
    bench("100n", () => {
        magerie.injectDragOnElement("node-bench-node-50", 100, 50, { steps: 10 })
        flushAndRender()
    }, {
        setup: () => mountGraph(100),
    })

    // Regression guard for the brush-drag FPS drop: a brush node has many
    // native children (preview Image + 7 sliders + name input), so broken
    // React.memo on its props is catastrophic. Keep this bench near the
    // generic 20n number — if it regresses, something is re-rendering the
    // brush node on every pointer frame again (likely an unstable callback
    // prop from a hook returning a fresh object literal).
    bench("20n brush", () => {
        magerie.injectDragOnElement("node-bench-brush", 100, 50, { steps: 10 })
        flushAndRender()
    }, {
        setup: () => {
            const graph = createBenchGraph(20)
            graph.nodes.push(createGraphNode({ type: "brush", x: 800, y: 400, id: "bench-brush" }))
            mountTestHarness(<NodeGraph initialGraph={graph} />)
            flushAll()
        },
    })
})

// Connection drag benchmarks (port-to-port drag to create a connection)

benchSuite("drag-connection", () => {
    bench("20n", () => {
        // Port IDs include the node ID prefix: {nodeId}-{basePortId}
        const from = getPortCenter("bench-node-0", "bench-node-0-out-image")
        const to = getPortCenter("bench-node-1", "bench-node-1-in-image")
        if (!from || !to) return

        // Pointer down on source port
        magerie.injectPointerEvent("down", from.x, from.y)
        flushAndRender()

        magerie.injectPointerEvent("move", from.x + DRAG_THRESHOLD + 2, from.y)
        flushAndRender()

        // Interpolate to target in 5 steps (each triggers re-render for temp wire + hover detection)
        for (let i = 1; i <= 5; i++) {
            const t = i / 5
            const x = from.x + (to.x - from.x) * t
            const y = from.y + (to.y - from.y) * t
            magerie.injectPointerEvent("move", x, y)
            flushAndRender()
        }

        // Release at target
        magerie.injectPointerEvent("up", to.x, to.y)
        flushAndRender()
    }, {
        setup: () => mountGraph(20),
    })
})

// Selection change

benchSuite("select-node", () => {
    bench("20n", () => {
        click("node-bench-node-5")
    }, {
        setup: () => mountGraph(20),
    })
})

// Full re-render (unmount + remount, simulates structural change)

benchSuite("full-rerender", () => {
    bench("10n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(10)} />)
        flushAndRender()
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(10, 10)} />)
        flushAndRender()
    })
    bench("20n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(20)} />)
        flushAndRender()
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(20, 10)} />)
        flushAndRender()
    })
    bench("30n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(30)} />)
        flushAndRender()
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(30, 10)} />)
        flushAndRender()
    })
    // AGR scale point: the documentKey remount storm on open is exactly this
    // shape — all node UI rebuilt in one QuickJS reconciliation, no culling.
    bench("100n", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(100)} />)
        flushAndRender()
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(100, 10)} />)
        flushAndRender()
    })
})

// Element count (informational)

benchSuite("info", () => {
    bench("elements-per-node", () => {
        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(1)} />)
        flushAll()
        const c1 = countElements(magerie.snapshotElementTree({ depth: 10 }))

        mountTestHarness(<NodeGraph initialGraph={createBenchGraph(5)} />)
        flushAll()
        const c5 = countElements(magerie.snapshotElementTree({ depth: 10 }))

        const perNode = Math.round((c5 - c1) / 4)
        console.log(`  [info] elements per additional node: ${perNode} (1-node total: ${c1}, 5-node total: ${c5})`)
    }, { warmup: 0, iterations: 1 })
})
