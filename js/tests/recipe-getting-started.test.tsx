// The Handbook's Getting Started, "Your first stroke", done as the page says,
// on the board as App mounts it (GraphContentArea under the app's command
// registry, keys through the native key path). If a step stops working, or a
// page edit says something the board doesn't do, this fails at that step.
//
//   1. Press Tab. The Omni menu opens.
//   2. Type "image", pick Image. That is your canvas.
//   3. With it selected, press B.
//   4. Paint.
//   [ and ] size the brush. Cmd/Ctrl + Z undoes.
//
// The pattern for a recipe test: one test per recipe, one step per numbered
// line, each step asserting what the page says a newcomer sees after it.

import React from "react"
import { describeIf, test, expect, flushAll, advanceFrames, beforeEach, afterEach, pointerSequence, primaryModifier, mountTestHarness, readTexture } from "./framework"
import { getRect, getText, elementExists, pressKey } from "./framework/utils"
import { GraphContentAreaBoard, hoverBoard, releaseBoard } from "./graph-content-area-harness"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { isGPUAvailable } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"

/** Red brush pixels on the node's canvas, one in four (the harness
 *  paints in red); -1 while the node has no canvas yet. */
function paintedPixels(nodeId: string): number {
    const ids = JSON.parse(getText("debug-native-canvas-ids") || "{}") as Record<string, string>
    const canvas = ids[nodeId] ? magerie.canvas!.get(ids[nodeId]) : undefined
    if (!canvas) return -1
    const p = readTexture(canvas.compositeTextureId())
    let n = 0
    for (let y = 0; y < p.height; y += 2) {
        for (let x = 0; x < p.width; x += 2) {
            const c = p.at(x, y)
            if (c.r > 150 && c.g < 100 && (c.a ?? 255) > 128) n++
        }
    }
    return n
}

describeIf(isGPUAvailable(), "Handbook recipe: Getting Started, your first stroke", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("Tab, image, Enter, B, paint; ] sizes the brush; Cmd/Ctrl + Z undoes the stroke", () => {
        const applied: { current: Graph | null } = { current: null }
        mountTestHarness(<GraphContentAreaBoard graph={{ nodes: [], connections: [] }} activeTool="pointer" appliedRef={applied} />)
        advanceFrames(2)
        const board = getRect("node-graph")
        hoverBoard(board.x + board.width / 2, board.y + board.height / 2)
        magerie.setFocusByTestId("node-graph")

        // 1. Press Tab. The Omni menu opens.
        expect(elementExists("omni-menu")).toBe(false)
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)

        // 2. Type "image", pick Image. That is your canvas.
        magerie.setFocusByTestId("omni-search")
        magerie.injectType("image")
        flushAll()
        pressKey("Enter", "Enter")
        advanceFrames(2)
        expect(elementExists("omni-menu")).toBe(false)
        const nodes = applied.current?.nodes ?? []
        expect(nodes.map(n => n.type)).toEqual(["image"])
        const id = nodes[0].id
        const node = getRect(`node-${id}`)
        // On screen, inside the board, where a newcomer can paint on it.
        expect(node.width > 100 && node.height > 100).toBe(true)
        expect(node.x >= board.x && node.y >= board.y && node.x + node.width <= board.x + board.width && node.y + node.height <= board.y + board.height).toBe(true)

        // 3. With it selected, press B.
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([id])
        pressKey("b", "KeyB")
        advanceFrames(1)

        // 4. Paint. A drag across the canvas leaves paint on it (under the
        //    pointer tool the same drag would move the node instead).
        // A fresh Image has no canvas until its first stroke (-1): unpainted.
        expect(paintedPixels(id) <= 0).toBe(true)
        const pen = { pressure: 1, tiltX: 0.0001 }
        const y = node.y + node.height / 2
        pointerSequence([{ type: "down", x: node.x + 30, y, ...pen }])
        for (let x = node.x + 40; x <= node.x + node.width - 30; x += 10) pointerSequence([{ type: "move", x, y, ...pen }])
        pointerSequence([{ type: "up", x: node.x + node.width - 30, y, ...pen }])
        magerie.forceRender()
        advanceFrames(1)
        const painted = paintedPixels(id)
        expect(painted).toBeGreaterThan(50)
        expect(getRect(`node-${id}`).x).toBe(node.x)

        // [ and ] size the brush.
        const size = Number(getText("size-slider-value"))
        pressKey("]", "BracketRight")
        expect(Number(getText("size-slider-value"))).toBeGreaterThan(size)
        pressKey("[", "BracketLeft")
        expect(Number(getText("size-slider-value"))).toBe(size)

        // Cmd/Ctrl + Z undoes.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        magerie.forceRender()
        advanceFrames(1)
        expect(paintedPixels(id)).toBe(0)
        console.log(`[recipe getting-started] node ${node.width}x${node.height} at ${node.x},${node.y}; painted ${painted} sampled px, 0 after undo; brush ${size}`)
    })
})
