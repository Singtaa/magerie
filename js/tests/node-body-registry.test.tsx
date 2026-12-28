// GraphNodeSlot draws the registered body; a registered body without a sizing
// rule floors at its declared size.

import React from "react"
import { describe, test, expect } from "./framework"
import {
    calculateNodeMinSize, getNodeBody, hasNodeBody, registerNodeBody, resolveNodeSizing,
} from "../src/node-graph"
import { _unregisterNodeBodyForTests } from "../src/node-graph/testing"
import { nodeRegistry, getNodeRegistry } from "../src/nodes"
import { HEADER_HEIGHT } from "../src/graph-model"

/** Every type the old GraphNodeSlot chain had an arm for. */
const OLD_SWITCH_TYPES = [
    "image", "text", "videoProxy", "audioSource", "videoRender", "videoTimelapse", "flipbook",
    "frameBaker", "videoMonitor", "videoTimeline", "renderer2d", "vectorFrame",
    "materialPreview", "brush", "terminal", "markdown",
] as const

/** The chain's codeSource arm: one body for every code node. */
const CODE_TYPES = ["javascript", "plot", "sl"] as const

describe("node bodies come from the registry (M29)", () => {
    test("every type the old switch named has a registered body", () => {
        const missing = OLD_SWITCH_TYPES.filter(t => !hasNodeBody(t))
        expect(missing).toEqual([])
    })

    test("the code nodes share one body, through their codeSource capability", () => {
        const bodies = CODE_TYPES.map(t => getNodeBody(t))
        // Liveness: these really are code nodes.
        for (const t of CODE_TYPES) expect(!!getNodeRegistry().get(t)?.capabilities?.codeSource).toBe(true)
        expect(bodies.every(b => b !== undefined)).toBe(true)
        expect(new Set(bodies).size).toBe(1)
        // ...and it is not some type's own body.
        expect(OLD_SWITCH_TYPES.some(t => getNodeBody(t) === bodies[0])).toBe(false)
    })

    test("a memo() body registers as itself, not as an empty record", () => {
        // memo() returns an object; telling it from { body, size } by typeof
        // stored undefined and the Mesh node drew as a generic strip.
        const Body = React.memo(() => null) as never
        const type = "test:memoBody"
        registerNodeBody(type, Body)
        try {
            expect(getNodeBody(type) === Body ? "own body" : String(getNodeBody(type))).toBe("own body")
        } finally {
            _unregisterNodeBodyForTests(type)
        }
        expect(hasNodeBody("mesh")).toBe(true)
    })

    test("a generic node has no registered body, so <Node> draws it", () => {
        expect(getNodeRegistry().get("blur")).toBeDefined()
        expect(hasNodeBody("blur")).toBe(false)
        expect(hasNodeBody("noSuchType")).toBe(false)
    })

    test("a new node with a body and no sizing rule floors at its declared size", () => {
        const type = "test:bodyNoSizing"
        nodeRegistry.register({
            type,
            displayName: "Body No Sizing",
            description: "synthetic custom-body node for the sizing default",
            category: "INPUT",
            width: 300,
            height: 260,
            ports: { inputs: [], outputs: [] },
            parameters: {},
            getDefaultParams: () => ({}),
            execute: async () => [],
        } as never)
        try {
            // No body: generic, header pad only (the collapsed strip a custom
            // body must avoid). The generic node is drawn at its content, so
            // no floor (#1470).
            const generic = calculateNodeMinSize(type)
            expect(resolveNodeSizing(getNodeRegistry().get(type)!).kind).toBe("auto")
            expect(generic.height).toBe(HEADER_HEIGHT)

            registerNodeBody(type, () => null)
            try {
                expect(resolveNodeSizing(getNodeRegistry().get(type)!).kind).toBe("resizable")
                expect(calculateNodeMinSize(type)).toEqual({ width: 300, height: 260 })
            } finally {
                _unregisterNodeBodyForTests(type)
            }
            expect(hasNodeBody(type)).toBe(false)
        } finally {
            nodeRegistry.unregister(type)
        }
    })

    test("a declared rule wins over the body default", () => {
        // Markdown has a body and declares `auto`: it keeps the generic floor.
        const md = getNodeRegistry().get("markdown")!
        expect(hasNodeBody("markdown")).toBe(true)
        expect(resolveNodeSizing(md).kind).toBe("auto")
        expect(calculateNodeMinSize("markdown").height).toBeLessThan(md.height!)
    })
})
