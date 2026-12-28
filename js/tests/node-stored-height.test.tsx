// Every node kind is drawn exactly as tall as the height it stores (#1470).
//
// createGraphNode stores node.height from calculateNodeMinSize, and every
// placement rule reads that height (spawnPlacement for Omni adds, wire-release
// adds and pastes; the MCP placement). A generic node draws its content, not
// its stored height, so a row the sizer misses makes the drawn body taller
// than the stored one and a neighbour placed below it lands under its body.
// Noise drew 666 against a stored 658; 115 of 147 kinds were off on main.
//
// Each registered kind mounts alone on the board at 100% with its default
// params (as it lands from the Omni menu), and its body rect must equal the
// stored height to the pixel. A few param variants whose rows the sizer
// counts by hand ride along.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, elementExists, getRect } from "./framework"
import { createGraphNode, hasNodeBody, type Graph } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { SHARE_PAUSED } from "../src/share"
import { _setSharePausedForTests } from "../src/share/testing"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

const NODE = "sh"

/** Types whose definition depends on what is installed (an addon model is a
 *  placeholder until its model is), so their size is not the app's to pin. */
const isInstallDependent = (type: string) => type.startsWith("addon:")

/** Mounts one node and returns "" when its drawn body matches the stored
 *  height, else what differs. */
function heightMismatch(type: string, params?: Record<string, unknown>, variant = "defaults"): string {
    const node = createGraphNode({ type, x: 100, y: 100, id: NODE, params })
    const graph: Graph = { nodes: [node], connections: [] }
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    if (!elementExists(`node-${NODE}`)) return `${type} (${variant}): no node-${NODE} body`
    const drawn = getRect(`node-${NODE}`).height
    const stored = node.height ?? NaN
    return Math.abs(drawn - stored) <= 0.5 ? "" : `${type} (${variant}): stored ${stored}, drawn ${drawn}`
}

const slot = (direction: string, label: string) => ({ nodeId: `n-${label}`, label, type: "image", direction })
const asset = (label: string) => ({ nodeId: `a-${label}`, label, type: "image", reExported: false })

describe("stored node height matches the drawn body (#1470)", () => {
    beforeEach(() => {
        _setSharePausedForTests(SHARE_PAUSED)
        // Room for the tallest kind (Tile Grid, 876) below y 100.
        magerie.setWindowSize(1280, 1200)
    })

    test("every registered kind, at its default params, is drawn at the height it stores", () => {
        const off: string[] = []
        let checked = 0
        for (const def of getNodeRegistry().getAll()) {
            if (isInstallDependent(def.type)) continue
            const miss = heightMismatch(def.type)
            checked++
            if (miss) off.push(miss)
        }
        // Liveness: the registry was walked, not an empty one.
        expect(checked).toBeGreaterThan(100)
        expect(off).toEqual([])
    })

    test("a subgraph's port and asset rows, and an empty one's placeholder, are drawn at the stored height", () => {
        const off = [
            heightMismatch("subgraph", { portSlots: [], assetSlots: [] }, "empty"),
            heightMismatch("subgraph", { portSlots: [slot("input", "A"), slot("input", "B"), slot("output", "C")] }, "2 in, 1 out"),
            heightMismatch("subgraph", { assetSlots: [asset("X"), asset("Y")] }, "2 assets"),
            heightMismatch("subgraph", { portSlots: [slot("output", "C")], assetSlots: [asset("X")] }, "1 out, 1 asset"),
        ].filter(Boolean)
        expect(off).toEqual([])
    })

    test("a body that declares auto sizing (Markdown) still spawns at its definition height", () => {
        // Its body draws the stored height, so the generic node's
        // content-height rule must not shrink it to the floor.
        const md = getNodeRegistry().get("markdown")!
        expect(hasNodeBody("markdown")).toBe(true)
        expect(md.height! > 0).toBe(true)
        expect(createGraphNode({ type: "markdown", x: 0, y: 0 }).height).toBe(md.height!)
        expect(heightMismatch("markdown")).toBe("")
    })

    test("Publish, with its hint (share paused) and without, is drawn at the stored height", () => {
        _setSharePausedForTests(true)
        const paused = heightMismatch("publish", undefined, "paused")
        // Liveness: the hint is drawn, so the paused case measures its line.
        expect(elementExists(`node-bodyhint-${NODE}`)).toBe(true)
        _setSharePausedForTests(false)
        const live = heightMismatch("publish", undefined, "live")
        expect(elementExists(`node-bodyhint-${NODE}`)).toBe(false)
        expect([paused, live].filter(Boolean)).toEqual([])
    })
})
