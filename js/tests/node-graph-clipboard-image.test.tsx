// Tests for pasting images from the system clipboard into the node graph
//
// Since we can't programmatically set clipboard images in the test environment,
// we mock magerie.hasClipboardImage and magerie.getClipboardImagePath.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, click, advanceFrames, stubNative, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createBasicTestGraph, getNodeGraphDebugState, selectNode } from "./node-graph-utils"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"

describe("NodeGraph clipboard image paste", () => {
    let actions: NodeGraphAction[]

    beforeEach(() => {
        actions = []
    })

    function mountGraph(graph?: Graph) {
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={graph ?? createBasicTestGraph()}
                onAction={(action) => actions.push(action)}
            />
        )
        advanceFrames(2)
    }

    function paste() {
        // Cmd+V — triggers graphPaste through the command system
        magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
        advanceFrames(2)
    }

    test("paste creates image node when clipboard has image", () => {
        mountGraph()
        // No text on it: a package an earlier file left would paste first.
        magerie.copyToClipboard("")

        // Mock clipboard APIs
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (destPath: string) => destPath)

        paste()

        // Should have emitted an addNode action with type "image"
        const addNodeActions = actions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addAction = addNodeActions[0] as { type: "addNode"; node: { type: string; params?: Record<string, unknown> } }
        expect(addAction.node.type).toBe("image")
        expect(addAction.node.params).toBeDefined()
        expect(typeof (addAction.node.params as Record<string, unknown>).assetRef).toBe("string")
    })

    test("in-memory node paste takes priority when clipboard unchanged", () => {
        // Use a fixed change count so it stays the same between copy and paste
        let changeCount = 100
        stubNative(magerie, "getClipboardChangeCount", () => changeCount)

        mountGraph()

        // Select a node and copy it
        selectNode("source")
        magerie.injectKeyboardEvent("down", "c", "KeyC", primaryModifier())
        magerie.injectKeyboardEvent("up", "c", "KeyC", primaryModifier())
        advanceFrames(1)

        // Mock clipboard image (should NOT be used since change count is unchanged)
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (_destPath: string) => {
            throw new Error("Should not be called — node paste has priority")
        })

        paste()

        // Should have pasted a node copy, not a clipboard image
        const addNodeActions = actions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addAction = addNodeActions[0] as { type: "addNode"; node: { type: string } }
        // Pasted node is a copy of "source" which is type "noise", not "image"
        expect(addAction.node.type).toBe("noise")
    })

    test("external clipboard change invalidates internal node clipboard", () => {
        let changeCount = 100
        stubNative(magerie, "getClipboardChangeCount", () => changeCount)

        mountGraph()

        // Copy a node internally
        selectNode("source")
        magerie.injectKeyboardEvent("down", "c", "KeyC", primaryModifier())
        magerie.injectKeyboardEvent("up", "c", "KeyC", primaryModifier())
        advanceFrames(1)

        // Simulate user copying something else externally (change count increments)
        changeCount = 101
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (destPath: string) => destPath)

        paste()

        // Should have pasted clipboard image, not the internally copied node
        const addNodeActions = actions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addAction = addNodeActions[0] as { type: "addNode"; node: { type: string } }
        expect(addAction.node.type).toBe("image")
    })

    test("no-op when clipboard has neither nodes nor image", () => {
        mountGraph()

        // Mock: no clipboard image
        stubNative(magerie, "hasClipboardImage", () => false)

        paste()

        // No actions should have been emitted
        const addNodeActions = actions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)
    })

    test("no-op when getClipboardImagePath fails", () => {
        mountGraph()

        // Mock: image exists but saving fails
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", () => "")

        paste()

        // No actions should have been emitted
        const addNodeActions = actions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)
    })
})
