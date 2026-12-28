// The brush ring comes back after a popover closes under the pointer, and
// hides over what is drawn above the board (#912).
//
// The ring hides over an Image node's Layers and History popovers. It once
// did by counting the UI regions the pointer was in, and a region that
// unmounts while the pointer is in it gets no PointerLeave (App only drops it
// from the hover path), so the count never came back down and the ring stayed
// off over the whole board until a tool that is not a brush. Cmd+Shift+T over
// the Layers popover does exactly that: it swaps Layers for History in the
// same place. Nothing is counted now: the ring follows what a press at the
// pointer reaches first. This drives it through the app's wiring and reads
// the OS cursor the window shows.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, beforeEach, afterEach, click, elementExists, primaryModifier } from "./framework"
import { getRect } from "./framework/utils"
import { GraphContentAreaBoard, hoverBoard, releaseBoard } from "./graph-content-area-harness"
import { raiseActionBar } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"
import type { GraphContentAreaProps } from "../src/app/testing"
import { createEmptyActionBar } from "../src/action-bar"

const CMD = primaryModifier()

// The board frames its nodes on open: a second node below leaves the room
// the popovers open into inside the window.
function graph(): Graph {
    return {
        nodes: [
            createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 240, height: 240 }),
            createGraphNode({ type: "noise", id: "below", x: 100, y: 700 }),
        ],
        connections: [],
    }
}

const ring = () => magerie._cursorStateForTests!()!.cursor === "custom"
// Hidden: BrushCursor cleared its custom cursor (not a cursor style beating it).
const ringCleared = () => !magerie._cursorStateForTests!()!.hasCustom
// Every point of a region where it is drawn (the hit path includes it),
// each reached in one move straight from `from` on the board, so a control
// that stops its moves from bubbling can't hide its arrival: how many, and
// where the ring showed.
function ringOver(testId: string, from: { x: number; y: number }): { checked: number; ringAt: string[] } {
    const r = getRect(testId)
    let checked = 0
    const ringAt: string[] = []
    for (let y = Math.ceil(r.y) + 1; y < r.y + r.height; y += 4) {
        for (let x = Math.ceil(r.x) + 1; x < r.x + r.width; x += 4) {
            if (!magerie.hitTestPath(x, y).includes(testId)) continue
            hoverBoard(from.x, from.y)
            hoverBoard(x, y)
            checked++
            if (!ringCleared()) ringAt.push(`${x},${y} ${magerie.hitTestPath(x, y).slice(-1)[0]}`)
        }
    }
    return { checked, ringAt }
}

function hoverCenter(testId: string): void {
    const r = getRect(testId)
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    hoverBoard(x, y)
    // Liveness: the pointer is on it (a popover below the window is not).
    expect(magerie.hitTestPath(x, y).includes(testId)).toBe(true)
}

describeIf(magerie._cursorStateForTests?.() !== undefined, "the brush ring after a popover closes under the pointer (#912)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        magerie.clearCustomCursor()
        magerie.setCursorOverride("")
        releaseBoard()
    })

    // Chrome above the board hides the ring, by where it is drawn rather than
    // a list of regions: the Action Bar showed the ring, as anything new drawn
    // over the board would have.
    test("the ring hides over the Action Bar and shows on the board and on an image", () => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "brush", presetId: "builtin:ink" }
        mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="brush" initialActionBar={bar} />)
        advanceFrames(2)
        const node = getRect("node-img1")
        hoverBoard(node.x + 30, node.y + 30)
        // Liveness: the ring shows on the board.
        expect(ring()).toBe(true)
        raiseActionBar()
        hoverCenter("action-bar")
        expect(ringCleared()).toBe(true)
        hoverBoard(node.x + node.width / 2, node.y + node.height / 2)
        expect(ring()).toBe(true)
    })

    // Every node panel hides it, with no list: a Frame's panel was on none.
    test("the ring hides over a Frame's panel", () => {
        const frame: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "vf1",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            width: 300, height: 300, params: { width: 300, height: 300 },
        }
        const g: Graph = { nodes: [frame, createGraphNode({ type: "noise", id: "below", x: 100, y: 900 })], connections: [] }
        mountTestHarness(<GraphContentAreaBoard graph={g} activeTool="brush" />)
        advanceFrames(2)
        const r = getRect("node-vf1")
        const onBoard = () => hoverBoard(r.x + r.width + 60, r.y + 20)
        onBoard()
        // Liveness: the ring shows on the board.
        expect(ring()).toBe(true)
        click("vector-frame-tab-options-vf1")
        advanceFrames(2)
        expect(elementExists("vector-frame-popover-vf1")).toBe(true)
        hoverCenter("vector-frame-popover-vf1")
        expect(ringCleared()).toBe(true)
        onBoard()
        expect(ring()).toBe(true)
    })

    // Not just the middle: no point of a panel or the paint-mode pill shows
    // the ring, its bare background included. A press anywhere on them does
    // something else or nothing, never paints.
    test("no point of an image's pill, its popovers, a Frame's or a Flipbook's panel shows the ring", () => {
        const toolRef: React.MutableRefObject<((tool: GraphContentAreaProps["activeTool"]) => void) | null> = { current: null }
        const imageWith = (badge?: string) => {
            releaseBoard()
            mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="pointer" toolRef={toolRef} />)
            advanceFrames(2)
            click("node-img1")
            toolRef.current!("brush")
            flushAll()
            advanceFrames(2)
            if (badge) {
                click(badge)
                advanceFrames(2)
            }
        }
        const nodeWithPanel = (node: GraphNode, toggle: string) => {
            releaseBoard()
            mountTestHarness(<GraphContentAreaBoard graph={{ nodes: [node, createGraphNode({ type: "noise", id: "below", x: 100, y: 900 })], connections: [] }} activeTool="brush" />)
            advanceFrames(2)
            click(toggle)
            advanceFrames(2)
        }
        const frame: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "vf1",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            width: 300, height: 300, params: { width: 300, height: 300 },
        }
        const regions: [string, () => void][] = [
            ["node-title-pill-img1", () => imageWith()],
            ["layers-popover-img1", () => imageWith("node-layers-badge-img1")],
            ["history-popover-img1", () => imageWith("node-timelapse-badge-img1")],
            ["vector-frame-popover-vf1", () => nodeWithPanel(frame, "vector-frame-tab-options-vf1")],
            ["flipbook-settings-fb1", () => nodeWithPanel(createGraphNode({ type: "flipbook", id: "fb1", x: 100, y: 100 }), "flipbook-gear-fb1")],
        ]
        const shown: string[] = []
        for (const [region, open] of regions) {
            open()
            // Liveness: the ring shows on the board beside it.
            const r = getRect(region)
            const from = { x: r.x + r.width + 40, y: r.y + r.height / 2 }
            hoverBoard(from.x, from.y)
            expect(ring()).toBe(true)
            const { checked, ringAt } = ringOver(region, from)
            // Liveness: the region is on screen and was walked.
            expect(checked).toBeGreaterThan(20)
            shown.push(...ringAt.map(p => `${region} at ${p}`))
        }
        expect(shown).toEqual([])
    })

    // A panel that opens under a still pointer hides the ring with no move:
    // what a press there reaches changed, and the board hears of it.
    test("History opening under a still pointer hides the ring", () => {
        const toolRef: React.MutableRefObject<((tool: GraphContentAreaProps["activeTool"]) => void) | null> = { current: null }
        mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="pointer" toolRef={toolRef} />)
        advanceFrames(2)
        click("node-img1")
        toolRef.current!("brush")
        flushAll()
        advanceFrames(2)
        const toggleHistory = () => {
            magerie.injectKey("t", "KeyT", { modifiers: CMD | magerie.Modifier.Shift })
            flushAll()
            advanceFrames(2)
        }
        // Where History opens: open it to find it, then close it.
        toggleHistory()
        expect(elementExists("history-popover-img1")).toBe(true)
        const r = getRect("history-popover-img1")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        toggleHistory()
        expect(elementExists("history-popover-img1")).toBe(false)
        hoverBoard(x, y)
        // Liveness: with it closed, the ring shows there.
        expect(ring()).toBe(true)
        toggleHistory()
        // Liveness: it opened under the pointer.
        expect(magerie.hitTestPath(x, y).includes("history-popover-img1")).toBe(true)
        // A frame: App re-reads what is under the still pointer there.
        magerie.forceRender()
        flushAll()
        expect(ringCleared()).toBe(true)
    })

    test("Cmd+Shift+T over Layers: the ring is back on the board, and History hides it once", () => {
        const toolRef: React.MutableRefObject<((tool: GraphContentAreaProps["activeTool"]) => void) | null> = { current: null }
        mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool="pointer" toolRef={toolRef} />)
        advanceFrames(2)
        // Select the image with the Pointer, then take the Brush: one Image
        // selected keeps its pill and the Layers badge.
        click("node-img1")
        toolRef.current!("brush")
        flushAll()
        advanceFrames(2)
        const node = getRect("node-img1")
        const onBoard = () => hoverBoard(node.x + 30, node.y + 30)
        onBoard()
        // Liveness: the ring shows on the board.
        expect(ring()).toBe(true)

        click("node-layers-badge-img1")
        advanceFrames(2)
        expect(elementExists("layers-popover-img1")).toBe(true)
        hoverCenter("layers-popover-img1")
        // Liveness: the popover hides the ring.
        expect(ringCleared()).toBe(true)

        magerie.injectKey("t", "KeyT", { modifiers: CMD | magerie.Modifier.Shift })
        flushAll()
        advanceFrames(2)
        // Liveness: the key swapped the popovers under the pointer.
        expect(elementExists("layers-popover-img1")).toBe(false)
        expect(elementExists("history-popover-img1")).toBe(true)

        onBoard()
        expect(ring()).toBe(true)
        hoverCenter("history-popover-img1")
        expect(ringCleared()).toBe(true)
        onBoard()
        expect(ring()).toBe(true)
    })
})
