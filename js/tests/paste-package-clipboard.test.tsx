// Cmd+V of a NodePackage as clipboard text (audit M11), as copied on
// magerie.com: usePasteNodes step 1b imports it at the viewport centre.
// The test clipboard is process-local (#590).

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, advanceFrames, getRect, expectElement, stubNative, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction, GraphNode, Connection } from "../src/node-graph/types"
import { packageFromNodes } from "../src/document"

function pressPaste(): void {
    magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
    magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
    advanceFrames(2)
}

describe("Paste a NodePackage from the text clipboard (M11)", () => {
    const added: GraphNode[] = []
    const wired: Connection[] = []
    let filePathReads = 0

    beforeEach(() => {
        expect(magerie.clipboardIsProcessLocal?.() ?? false).toBe(true)
        added.length = 0
        wired.length = 0
        filePathReads = 0
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [], connections: [] }}
                onAction={(a: NodeGraphAction) => {
                    if (a.type === "addNode") added.push(a.node)
                    if (a.type === "addConnection") wired.push(a.connection)
                }}
            />,
        )
        advanceFrames(2)
    })

    test("a copied two-node recipe lands as fresh copies, wired, centred on the board", () => {
        const noise = createGraphNode({ type: "noise", id: "site-noise", x: 0, y: 0 })
        const invert = createGraphNode({ type: "invert", id: "site-invert", x: 300, y: 0 })
        const link: Connection = {
            id: "site-link",
            fromNodeId: noise.id, fromPortId: noise.outputs[0].id,
            toNodeId: invert.id, toPortId: invert.inputs[0].id,
        }
        const pkg = packageFromNodes({
            nodes: [noise, invert], connections: [link],
            selectedNodeIds: new Set([noise.id, invert.id]), label: "Site recipe",
        })
        magerie.copyToClipboard(JSON.stringify(pkg))

        pressPaste()

        expect(added.map(n => n.type).sort()).toEqual(["invert", "noise"])
        // Fresh ids: pasting twice cannot alias.
        expect(added.some(n => n.id === noise.id || n.id === invert.id)).toBe(false)
        const byType = new Map(added.map(n => [n.type, n]))
        expect(wired.map(c => `${c.fromNodeId}>${c.toNodeId}`)).toEqual([`${byType.get("noise")!.id}>${byType.get("invert")!.id}`])

        // What the user sees: both nodes on the board, around its centre.
        // 8 px: rendered height differs from the declared box by a few px;
        // a wrong anchor (origin, last cursor) is off by hundreds.
        const board = getRect("node-graph")
        const rects = added.map(n => {
            expectElement(`node-${n.id}`).toBeVisible()
            expectElement(`node-${n.id}`).toBeInsideOf("node-graph")
            return getRect(`node-${n.id}`)
        })
        const left = Math.min(...rects.map(r => r.x))
        const right = Math.max(...rects.map(r => r.x + r.width))
        const top = Math.min(...rects.map(r => r.y))
        const bottom = Math.max(...rects.map(r => r.y + r.height))
        expect(Math.abs((left + right) / 2 - (board.x + board.width / 2))).toBeLessThan(8)
        expect(Math.abs((top + bottom) / 2 - (board.y + board.height / 2))).toBeLessThan(8)
    })

    test("ordinary text that starts with { is not a package: it pastes as text, past files and images", () => {
        stubNative(magerie, "getClipboardFilePaths", () => { filePathReads++; return [] })
        magerie.copyToClipboard("{ this is a note, not a package }")
        pressPaste()
        // The paste ran past the package step.
        expect(filePathReads).toBe(1)
        expect(added.map(n => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "{ this is a note, not a package }"]])
    })
})
