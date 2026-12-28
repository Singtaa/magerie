// Text node — typed text commits to params.text on blur.
//
// Regression: TextNode used to sync `textRef.current = text` from the prop in
// the render body. Because interim paramChange updates skip setNodes, the
// `text` prop lagged behind keystrokes — so on blur, the ref still held the
// last committed value and the user's typed text was committed as the old
// value. The user-visible symptom: copy a Text node into the chatbox, drag
// the pill onto the board → resulting Text node is blank.
//
// Fix mirrors ShaderNode's codeRef pattern: sync from prop only via useEffect,
// and update the ref directly in the change handler.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    click,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"

interface ParamChangeAction {
    type: "paramChange"
    nodeId: string
    paramKey: string
    value: unknown
    interim: boolean
}

describe("TextNode editor commits typed text", () => {
    test("typing then blur commits the user's text (not stale prop)", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "text", x: 100, y: 100, id: "txt-1", label: "Text" })],
            connections: [],
        }
        const actions: Array<{ type: string } & Partial<ParamChangeAction>> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as ParamChangeAction)}
            />,
        )
        magerie.flushLayout()

        // Click the node so isSelected = true and the editor wrapper enables
        // pointer events. Without selection, the editor area is pointer-none.
        click("node-txt-1")
        flushAll()

        const editorTestId = "text-editor-txt-1"
        magerie.setFocusByTestId(editorTestId)
        magerie.injectType("hello world")
        flushAll()

        // Move focus off the editor to fire onBlur.
        magerie.setFocusByTestId("node-graph")
        flushAll()

        // The final commit (interim=false) must carry the typed text — not
        // the stale prop value. Older code path committed "" (default) here.
        const commits = actions.filter(
            (a): a is ParamChangeAction =>
                a.type === "paramChange" && a.paramKey === "text" && a.interim === false,
        )
        expect(commits.length > 0).toBe(true)
        const finalCommit = commits[commits.length - 1]
        expect(finalCommit.value).toBe("hello world")
    })
})
