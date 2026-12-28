// Every paint tool treats a Frame's art as the Brush does (#912).
//
// A paint tool switches the design tool off, so a Frame's members stop taking
// the pointer and the brush ring shows over them. The rule listed Brush,
// Eraser and Smudge only: it predates Clone, Heal and Spot (#334), which kept
// the Pointer design tool. Over a Frame's art those showed the move cursor
// instead of the ring, and a heal drag moved the art. These pin it through the
// app's wiring (GraphContentArea, the design tool App selects): per tool, the
// OS cursor over a path and an image member, and what a drag on the image
// member does: it paints the image under the art (Clone and Heal from an
// Alt-clicked source). The Pointer tool is the liveness gate: there the
// members take the drag.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, beforeEach, afterEach, pointerSequence } from "./framework"
import { getRect } from "./framework/utils"
import { GraphContentAreaBoard, hoverBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { GraphNode, VectorPath, FrameImageElement } from "../src/graph-model"
import { PlaybackStore, isGPUAvailable } from "../src/pipeline"
import type { GraphContentAreaProps } from "../src/app/testing"

const PAINT_TOOLS = ["brush", "eraser", "smudge", "clone", "heal", "spot"] as const

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h },
    }
}

function square(id: string, x: number, y: number, size: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)],
        closed: true,
        style: { fill: "#00ff00", stroke: "none", strokeWidth: 0 }, // eslint-disable-line magerie/no-raw-hex-colors -- member art, not theme chrome
        frameId,
    }
}

// The Frame sits over the image node, as art laid over a photo does.
function graph(): Graph {
    const image: FrameImageElement = { id: "i1", frameId: "vf1", x: 400, y: 400, width: 80, height: 80, source: { kind: "node", nodeId: "src1" } }
    return {
        nodes: [
            createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 620, height: 620 }),
            frame("vf1", 250, 250, 300, 300),
        ],
        connections: [],
        annotations: { strokes: [], paths: [square("p1", 280, 280, 60, "vf1")], images: [image], texts: [] },
    }
}

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 0, 0, 1, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

type Seen = { overPath: string; overImage: string; movedMember: boolean; painted: boolean }

function tryTool(tool: GraphContentAreaProps["activeTool"]): Seen {
    const log: NodeGraphAction[] = []
    mountTestHarness(<GraphContentAreaBoard graph={graph()} activeTool={tool} onAction={(a) => log.push(a)} playbackStore={texturedStore()} />)
    advanceFrames(2)
    const node = getRect("node-img1")
    const scale = node.width / 620
    const at = (wx: number, wy: number) => ({ x: node.x + (wx - 100) * scale, y: node.y + (wy - 100) * scale })
    const cursor = () => magerie._cursorStateForTests?.()?.cursor ?? "no probe"
    const path = at(310, 310), image = at(440, 440)
    hoverBoard(path.x, path.y)
    const overPath = cursor()
    hoverBoard(image.x, image.y)
    const overImage = cursor()
    const pen = { pressure: 1, tiltX: 0.0001 }
    if (tool === "clone" || tool === "heal") {
        // Their source: an Alt-click on the image, clear of the Frame.
        const source = at(160, 160)
        const alt = { ...pen, modifiers: magerie.Modifier.Alt }
        pointerSequence([
            { type: "down", x: source.x, y: source.y, ...alt },
            { type: "up", x: source.x, y: source.y, ...alt },
        ])
    }
    pointerSequence([{ type: "down", x: image.x, y: image.y, ...pen }])
    for (let dx = 8; dx <= 40; dx += 8) {
        pointerSequence([{ type: "move", x: image.x + dx, y: image.y, ...pen }])
    }
    pointerSequence([{ type: "up", x: image.x + 40, y: image.y, ...pen }])
    // The stroke reports its paintVersion a few frames after the pen lifts.
    advanceFrames(10)
    return {
        overPath, overImage,
        movedMember: log.some((a) => JSON.stringify(a).includes("\"i1\"")),
        painted: log.some((a) => a.type === "paramChange" && a.nodeId === "img1" && a.paramKey === "paintVersion"),
    }
}

describeIf(isGPUAvailable(), "every paint tool treats a Frame's art as the Brush does (#912)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        magerie.clearCustomCursor()
        magerie.setCursorOverride("")
        releaseBoard()
    })

    test("the ring over the art, and a drag there paints instead of moving it", () => {
        const select = tryTool("pointer")
        console.log(`[#912] pointer: ${JSON.stringify(select)}`)
        // Liveness: the members take the pointer under the Pointer tool.
        expect(select.overImage).toBe("move")
        expect(select.movedMember).toBe(true)
        const rows: string[] = []
        for (const tool of PAINT_TOOLS) rows.push(`${tool} ${JSON.stringify(tryTool(tool))}`)
        console.log(`[#912] ${rows.join("\n[#912] ")}`)
        const brush = tryTool("brush")
        // Liveness: the Brush shows its ring and paints the image under the art.
        expect(brush.overImage).toBe("custom")
        expect(brush.painted).toBe(true)
        for (const tool of PAINT_TOOLS) {
            const seen = tryTool(tool)
            expect(`${tool} ${seen.overPath} ${seen.overImage} moved ${seen.movedMember} painted ${seen.painted}`).toBe(`${tool} custom custom moved false painted true`)
        }
    })
})
