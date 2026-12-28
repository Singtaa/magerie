// A focused field has its keys (hotkeys Phase 2 slice B): every field pushes
// the text scope, the renderer-mode editors (a Text node's and a Code node's
// StyledTextEdit) included, so Cmd+A in one selects its text, not every node,
// and a Backspace erases a character, not the node it edits.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, advanceFrames, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

const CMD = primaryModifier()

let actions: NodeGraphAction[] = []

/** The node under test, beside a Noise node so Select All has a second
 *  node to take. */
function mount(type: "text" | "javascript", id: string) {
    actions = []
    const graph: Graph = {
        nodes: [
            createGraphNode({ type, x: 100, y: 100, id, label: "Node" }),
            createGraphNode({ type: "noise", x: 600, y: 100, id: "other", label: "Other" }),
        ],
        connections: [],
    }
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => { actions.push(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />,
    )
    flushAll()
    click(`node-${id}`)
    flushAll()
    expect(getNodeGraphDebugState().selectedNodeIds).toEqual([id])
}

function key(k: string, code: string, modifiers = 0) {
    magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(1)
}

const removed = () => actions.filter(a => a.type === "removeNodes")

function focus(testId: string) {
    magerie.setFocusByTestId(testId)
    flushAll()
    expect(magerie.getFocusedTestId?.()).toBe(testId)
}

describe("a renderer-mode editor has its keys", () => {
    test("on the board, Cmd+A selects every node and Backspace deletes the selection (control)", () => {
        mount("text", "txt-1")
        focus("node-graph")
        key("a", "KeyA", CMD)
        expect([...getNodeGraphDebugState().selectedNodeIds].sort()).toEqual(["other", "txt-1"])
        key("Backspace", "Backspace")
        expect(removed().length).toBe(1)
    })

    test("in a Text node's editor, Cmd+A and Backspace stay in the text", () => {
        mount("text", "txt-1")
        focus("text-editor-txt-1")
        key("a", "KeyA", CMD)
        key("Backspace", "Backspace")
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["txt-1"])
        expect(removed()).toEqual([])
    })

    test("in a Code node's editor, Cmd+A and Backspace stay in the code", () => {
        mount("javascript", "js-1")
        focus("javascript-editor-js-1")
        key("a", "KeyA", CMD)
        key("Backspace", "Backspace")
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["js-1"])
        expect(removed()).toEqual([])
    })
})
