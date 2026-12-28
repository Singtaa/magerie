// The brushes a document exports come first in the brush picker, above
// the Library ones. The board still starts on the first Library brush
// (Pencil): a document with exported brushes must not launch on one of them
// because the picker lists them first.
//
// GraphContentArea as App mounts it, with the shipped Library (MAL) loaded.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, flushAll, advanceFrames, click, elementExists, getText, mountTestHarness } from "./framework"
import { getRect } from "./framework/utils"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { MalProvider, getMalSingleton, getMalSingletonError } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"

function boardWithExportedBrush(): Graph {
    const brush = createGraphNode({ type: "brush", id: "mybrush", x: 80, y: 80 })
    brush.label = "My Brush"
    brush.exported = true
    return { nodes: [brush], connections: [] }
}

function firstLibraryPreset() {
    const mal = getMalSingleton()
    if (!mal) throw new Error(`the shipped Library did not load: ${getMalSingletonError()}`)
    return getMalBrushPresets(mal)[0]
}

function mountBoard(): void {
    mountTestHarness(
        <MalProvider>
            <GraphContentAreaBoard graph={boardWithExportedBrush()} activeTool="brush" />
        </MalProvider>,
    )
    advanceFrames(2)
    flushAll()
}

describe("the brush picker lists the document's exported brushes first", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("the board starts on the first Library brush, not the document's", () => {
        const first = firstLibraryPreset()
        mountBoard()
        expect(getText("debug-active-preset")).toBe(first.id)
        expect(first.name).toBe("Pencil")
    })

    test("the Document section and its brush sit above the Library", () => {
        mountBoard()
        click("brush-slot")
        flushAll()
        // Liveness: the picker is open with both sections.
        expect(elementExists("brush-dropdown-panel")).toBe(true)
        expect(elementExists("dropdown-section-document")).toBe(true)
        expect(elementExists("dropdown-section-library")).toBe(true)
        expect(getRect("dropdown-section-document").y).toBeLessThan(getRect("dropdown-section-library").y)
        expect(getRect("dropdown-preset-node:mybrush").y).toBeLessThan(getRect(`dropdown-preset-${firstLibraryPreset().id}`).y)
        // The keyboard highlight starts on the first tile: the document's.
        expect(getText("brush-picker-debug-highlight")).toBe("0")
    })
})
