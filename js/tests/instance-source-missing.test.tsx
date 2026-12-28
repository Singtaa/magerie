// An instance whose library source is gone shows it (#77).
//
// A node whose `instanceOf` names a cross-doc source ("mal:<id>") that the
// library no longer holds used to look like every other library instance:
// the header kept its link badge in the library colour, and nothing said the
// source was gone (a subgraph's outputs just rendered empty, an image showed
// "Asset not found"). The badge now says so: an error-tinted link with a
// slash through it, and a tooltip. It is reactive: when the library brings
// the source back, the badge goes back to a plain link without a remount.
// Local instances (a bare node id) never show it: a missing local source is
// cleared by validateInstanceOfReferences instead.
//
// The library is a stub registered through the library layer's own provider
// seam, so the test decides which sources exist and when.

import React from "react"
import {
    describe,
    test,
    expect,
    afterEach,
    mountTestHarness,
    advanceFrames,
    flushAll,
    elementExists,
    expectElement,
    getElement,
    auditLayout,
} from "./framework"
import { createGraphNode, type Graph, type GraphNode } from "../src/node-graph"
import { registerLibraryProviders, notifyLibrariesChanged } from "../src/library"
import type { LibraryRegistry } from "../src/library"
import { getMalSingleton } from "../src/mal"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

const PRESENT = "present-77"
const GONE_SUBGRAPH = "gone-77-subgraph"
const GONE_IMAGE = "gone-77-image"

/** A MAL stand-in holding exactly the ids in `held`. Only `getNode` is
 *  reached by an instance's source lookup. */
function stubMal(held: Set<string>): LibraryRegistry {
    return {
        getNode: (id: string) => held.has(id) ? createGraphNode({ type: "subgraph", x: 0, y: 0, id, label: id }) : null,
    } as unknown as LibraryRegistry
}

function subgraphInstance(id: string, instanceOf: string, x: number): GraphNode {
    const node = createGraphNode({
        type: "subgraph",
        x,
        y: 100,
        id,
        label: id,
        params: {
            portSlots: [
                { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    })
    node.instanceOf = instanceOf
    return node
}

function imageInstance(id: string, instanceOf: string, x: number): GraphNode {
    const node = createGraphNode({ type: "image", x, y: 420, id, label: id })
    node.instanceOf = instanceOf
    return node
}

function mount(graph: Graph): void {
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={() => {}} />)
    advanceFrames(2)
    flushAll()
}

const missing = (nodeId: string) => `node-instance-missing-${nodeId}`
const badge = (nodeId: string) => `node-instance-badge-${nodeId}`

describe("Instance whose library source is gone (#77)", () => {
    afterEach(() => {
        // Back to the real MAL for every later test.
        registerLibraryProviders({ getMal: getMalSingleton })
        notifyLibrariesChanged()
    })

    test("a subgraph or image instance with its MAL source gone shows a broken link; one with its source does not", () => {
        const held = new Set([PRESENT])
        registerLibraryProviders({ getMal: () => stubMal(held) })
        mount({
            nodes: [
                subgraphInstance("sg-present", `mal:${PRESENT}`, 100),
                subgraphInstance("sg-gone", `mal:${GONE_SUBGRAPH}`, 500),
                imageInstance("img-gone", `mal:${GONE_IMAGE}`, 100),
            ],
            connections: [],
        })

        // Liveness: every instance has its link badge.
        for (const id of ["sg-present", "sg-gone", "img-gone"]) {
            expect({ id, badge: elementExists(badge(id)) }).toEqual({ id, badge: true })
        }
        expect(elementExists(missing("sg-present"))).toBe(false)
        for (const id of ["sg-gone", "img-gone"]) {
            expectElement(missing(id)).toBeVisible()
            expectElement(missing(id)).toBeInsideOf(badge(id))
        }
        for (const id of ["sg-gone", "img-gone"]) {
            expect(auditLayout(badge(id)).filter(i => i.severity === "error")).toHaveLength(0)
        }

        // The slash paints in the error red over the board (#ef4444).
        magerie.flushLayout()
        magerie.forceRender?.()
        const rect = getElement(missing("sg-gone"))!.getScreenRect()
        const px = magerie.readPixel(Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2))
        expect(px).not.toBeNull()
        expect({ redDominant: px!.r > 150 && px!.r > px!.g + 60 && px!.r > px!.b + 60 })
            .toEqual({ redDominant: true })
    })

    test("the broken link clears when the library brings the source back, without a remount", () => {
        const held = new Set<string>()
        registerLibraryProviders({ getMal: () => stubMal(held) })
        mount({ nodes: [subgraphInstance("sg-gone", `mal:${GONE_SUBGRAPH}`, 100)], connections: [] })
        expectElement(missing("sg-gone")).toBeVisible()

        held.add(GONE_SUBGRAPH)
        notifyLibrariesChanged()
        advanceFrames(1)
        flushAll()
        expect(elementExists(badge("sg-gone"))).toBe(true)
        expect(elementExists(missing("sg-gone"))).toBe(false)

        // And back again when it goes.
        held.delete(GONE_SUBGRAPH)
        notifyLibrariesChanged()
        advanceFrames(1)
        flushAll()
        expectElement(missing("sg-gone")).toBeVisible()
    })

    test("with no library loaded at all, a MAL instance shows the broken link", () => {
        registerLibraryProviders({ getMal: () => null })
        mount({ nodes: [subgraphInstance("sg-nolib", `mal:${PRESENT}`, 100)], connections: [] })
        expectElement(missing("sg-nolib")).toBeVisible()
    })

    test("a local instance never shows it", () => {
        registerLibraryProviders({ getMal: () => stubMal(new Set()) })
        const source = subgraphInstance("local-source", "", 100)
        delete source.instanceOf
        mount({ nodes: [source, subgraphInstance("local-inst", "local-source", 500)], connections: [] })
        expect(elementExists(badge("local-inst"))).toBe(true)
        expect(elementExists(missing("local-inst"))).toBe(false)
    })
})
