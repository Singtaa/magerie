// Document-open cost: the synchronous io half of the open path (AGR audit
// B9): SQLite store open (today twice — openDocument then the edit re-open),
// manifest JSON.parse, validation, schema + per-node migrations, and
// DocumentHandle construction. Deliberately excludes the React mount storm
// (covered by the node-graph mount benches) and the first execute pass
// (covered by execute-pass.bench) so each phase of open has its own curve.
//
// AGR Phase 4 moves this work off the main thread; this number should then
// collapse to the cost of receiving the ready document object.
//
// The .mage under test is synthesized once per size in setup() via
// FixtureBuilder + createDocument into tempDir — no committed binary
// fixtures, fully deterministic node/connection IDs.

import { bench, benchSuite } from "./runner"
import { FixtureBuilder } from "../../src/fixtures/helpers"
import { createDocument, openDocumentForEdit } from "../../src/document"
import { getNodeRegistry } from "../../src/nodes"
import type { NodeType } from "../../src/document"
import "../../src/nodes"
import React from "react"
import { NodeGraph } from "../../src/node-graph"
import { mountTestHarness, flushAndRender } from "../framework/utils"

const OPENS_PER_FN = 5 // io is ms-scale; loop so each sample is well above timer resolution

function buildDocAt(n: number): string {
    const path = `${magerie.fs.tempDir}/bench-open-${n}.mage`
    const registry = getNodeRegistry()
    const g = new FixtureBuilder()

    let prev: { node: ReturnType<FixtureBuilder["addNode"]>; type: NodeType } | null = null
    for (let i = 0; i < n; i++) {
        // Fresh noise head every 7 nodes so the doc is several disjoint
        // chains (closer to a real board than one mega-chain).
        const type: NodeType = i % 7 === 0 ? "noise" : (i % 2 === 1 ? "blur" : "invert")
        const node = g.addNode({ type, x: (i % 10) * 250, y: Math.floor(i / 10) * 220 })
        if (prev && type !== "noise") {
            const fromPort = registry.get(prev.type as never)?.ports.outputs[0]?.id
            const toPort = registry.get(type as never)?.ports.inputs[0]?.id
            if (fromPort && toPort) g.connect(prev.node, fromPort, node, toPort)
        }
        prev = { node, type }
    }

    const created = createDocument(path, `bench-open-${n}`)
    if (!created.ok) throw new Error(`document-open.bench: createDocument failed: ${created.error.message}`)
    created.value.updateGraph(g.build())
    created.value.save()
    created.value.close()
    return path
}

let docPath = ""

benchSuite("document-open", () => {
    for (const n of [30, 100]) {
        bench(`${n}n x${OPENS_PER_FN}`, () => {
            for (let i = 0; i < OPENS_PER_FN; i++) {
                const res = openDocumentForEdit(docPath)
                if (!res.ok) throw new Error(`document-open.bench: ${res.error.message}`)
                res.value.close()
            }
        }, { setup: () => { docPath = buildDocAt(n) } })
    }
})

// The board's mount at open: every node of a 100-node board renders in
// the first frame (the skeleton-first mount, AGR P4.2, never engaged and is
// gone).
benchSuite("open-to-interactive", () => {
    bench("100n", () => {
        mountTestHarness(<NodeGraph initialGraph={buildOpenBenchGraph(100)} />)
        flushAndRender()
    })
})

function buildOpenBenchGraph(n: number): import("../../src/graph-model").Graph {
    const registry = getNodeRegistry()
    const g = new FixtureBuilder()
    let prev: { node: ReturnType<FixtureBuilder["addNode"]>; type: NodeType } | null = null
    for (let i = 0; i < n; i++) {
        const type: NodeType = i % 7 === 0 ? "noise" : (i % 2 === 1 ? "blur" : "invert")
        const node = g.addNode({ type, x: (i % 10) * 250, y: Math.floor(i / 10) * 220 })
        if (prev && type !== "noise") {
            const fromPort = registry.get(prev.type as never)?.ports.outputs[0]?.id
            const toPort = registry.get(type as never)?.ports.inputs[0]?.id
            if (fromPort && toPort) g.connect(prev.node, fromPort, node, toPort)
        }
        prev = { node, type }
    }
    return g.build()
}
