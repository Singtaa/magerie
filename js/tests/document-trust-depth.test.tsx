// Document trust is decided for the whole document, once per document
// (#894 sweep). A .mage from disk whose JavaScript sits only inside a
// Subgraph (or a layer filter's Subgraph) must still ask before any of it
// runs; and moving between levels must neither grant trust the person
// declined nor take back trust they gave.
//
// Mounts useDocumentTrust as index.tsx wires it: getRootGraph is the whole
// document whatever level is shown, and documentSwitchKey moves only when
// another document comes in. A level swap re-renders the App and moves
// documentKey (the old trigger), so the harness does both.

import React, { useRef } from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { useDocumentTrust } from "../src/app"
import type { UseDocumentTrustResult } from "../src/app"
import { isJavaScriptDocumentTrusted, setJavaScriptDocumentTrusted } from "../src/nodes"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph"

interface Keys { documentKey: number; documentSwitchKey: number }
interface Probe { result: UseDocumentTrustResult; rerender: (keys: Keys, shown: Graph) => void }

/** `root` is the whole document; `shown` is the level on the board. */
function mount(root: Graph, filePath: string): Probe {
    let probe: Probe | null = null
    let setState: ((s: { keys: Keys; shown: Graph }) => void) | null = null
    function Harness() {
        const [state, set] = React.useState({ keys: { documentKey: 1, documentSwitchKey: 1 }, shown: root })
        setState = set
        const filePathRef = useRef<string | null>(filePath)
        const result = useDocumentTrust({
            documentSwitchKey: state.keys.documentSwitchKey,
            filePathRef,
            getRootGraph: () => root,
        })
        probe = { result, rerender: (keys, shown) => setState!({ keys, shown }) }
        return <View testID="trust-depth-harness" style={{ width: 4, height: 4 }} />
    }
    mountTestHarness(<Harness />)
    flushAll()
    return { get result() { return probe!.result }, rerender: (k, s) => { probe!.rerender(k, s); flushAll() } }
}

/** A board node and a Subgraph holding `inner` (default: a JavaScript node). */
function doc(innerType = "javascript"): { root: Graph; inside: Graph; wrapperId: string } {
    const board = createGraphNode({ type: "noise", id: "n1", x: 0, y: 0 })
    const inner = createGraphNode({ type: innerType, id: "in1", x: 0, y: 0 })
    const g = convertSelectionToSubgraph({ nodes: [board, inner], connections: [] }, new Set(["in1"]))
    if (!g) throw new Error("group")
    const wrapper = g.graph.nodes.find(n => n.id === g.wrapperId)!
    const sub = wrapper.subgraph as unknown as Graph
    return { root: g.graph, inside: { nodes: sub.nodes, connections: sub.connections }, wrapperId: g.wrapperId }
}

const FROM_DISK = "/Users/someone/Documents/shared.mage"

describe("document trust covers every level, once per document", () => {
    // Trust is process-wide: every later suite runs JavaScript nodes.
    beforeEach(() => { setJavaScriptDocumentTrusted(true) })
    afterEach(() => { setJavaScriptDocumentTrusted(true) })

    test("control: JavaScript on the board asks", () => {
        const js = createGraphNode({ type: "javascript", id: "js", x: 0, y: 0 })
        const p = mount({ nodes: [js], connections: [] }, FROM_DISK)
        expect(p.result.showTrustPrompt).toBe(true)
        expect(isJavaScriptDocumentTrusted()).toBe(false)
    })

    test("JavaScript only inside a Subgraph asks at open", () => {
        const { root } = doc()
        // Liveness: the board level has no JavaScript of its own.
        expect(root.nodes.some(n => n.type === "javascript")).toBe(false)
        const p = mount(root, FROM_DISK)
        expect(p.result.showTrustPrompt).toBe(true)
        expect(isJavaScriptDocumentTrusted()).toBe(false)
    })

    test("declined, then entering a Subgraph without JavaScript does not grant trust", () => {
        const js = createGraphNode({ type: "javascript", id: "js", x: 0, y: 0 })
        const { root, inside } = doc("blur")
        root.nodes.push(js)
        const p = mount(root, FROM_DISK)
        expect(p.result.showTrustPrompt).toBe(true)
        p.result.declineTrust()
        flushAll()
        expect(p.result.showTrustPrompt).toBe(false)
        // Enter: documentKey moves, documentSwitchKey does not.
        p.rerender({ documentKey: 2, documentSwitchKey: 1 }, inside)
        expect(isJavaScriptDocumentTrusted()).toBe(false)
    })

    test("trusted, then entering a Subgraph with JavaScript does not ask again", () => {
        const { root, inside } = doc()
        const p = mount(root, FROM_DISK)
        p.result.trustDocument()
        flushAll()
        expect(isJavaScriptDocumentTrusted()).toBe(true)
        p.rerender({ documentKey: 2, documentSwitchKey: 1 }, inside)
        expect(p.result.showTrustPrompt).toBe(false)
        expect(isJavaScriptDocumentTrusted()).toBe(true)
        // And back out to the board.
        p.rerender({ documentKey: 3, documentSwitchKey: 1 }, root)
        expect(p.result.showTrustPrompt).toBe(false)
        expect(isJavaScriptDocumentTrusted()).toBe(true)
    })

    test("another document comes in: decided afresh", () => {
        const { root } = doc()
        const p = mount(root, FROM_DISK)
        p.result.trustDocument()
        flushAll()
        p.rerender({ documentKey: 2, documentSwitchKey: 2 }, root)
        expect(p.result.showTrustPrompt).toBe(true)
        expect(isJavaScriptDocumentTrusted()).toBe(false)
    })
})
