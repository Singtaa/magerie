// Layer Thumbnail Drag-Out
//
// Pins the wiring between LayerRow's pointer handlers and
// LayersPopover's `onThumbnailDragOut` callback. The full
// "spawn an Image node on drop" flow lives in NodeGraph and is
// exercised separately by the manual-verify path; this file just
// guarantees that:
//   1. A small wiggle below the drag threshold still fires the
//      row's `select` action (i.e. clicks aren't eaten).
//   2. Dragging past the threshold fires `begin` + `end` (with
//      `move`s in between) and *does not* fall through to `select`.
//   3. The reported layerId matches the thumbnail you dragged from.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { drag, pointerSequence, getElement } from "./framework/utils"
import { LayersPopover } from "../src/node-graph/LayersPopover"
import type { Layer, LayerAction } from "../src/nodes/io/image/layers"

type DragPhase = "begin" | "move" | "end" | "cancel"
interface DragEvent { phase: DragPhase; layerId: string; x: number; y: number }

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id,
        name: `Layer ${id}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

describe("LayerRow thumbnail drag-out", () => {
    test("small wiggle on thumbnail still fires row select", () => {
        const actions: LayerAction[] = []
        const drags: DragEvent[] = []
        mountTestHarness(
            <LayersPopover
                layers={[makeLayer("a"), makeLayer("b")]}
                activeLayerId={"a"}
                onAction={(a) => actions.push(a)}
                onThumbnailDragOut={(phase, layerId, x, y) =>
                    drags.push({ phase, layerId, x, y })
                }
            />,
        )

        // 2px wiggle — well under the 6px THUMB_DRAG_THRESHOLD.
        drag("layer-thumb-target-b", 2, 0)

        expect(drags.length).toBe(0)
        expect(actions.length).toBe(1)
        expect(actions[0].type).toBe("select")
        if (actions[0].type === "select") {
            expect(actions[0].layerId).toBe("b")
        }
    })

    test("crossing the drag threshold fires begin + end and skips select", () => {
        const actions: LayerAction[] = []
        const drags: DragEvent[] = []
        mountTestHarness(
            <LayersPopover
                layers={[makeLayer("a"), makeLayer("b")]}
                activeLayerId={"a"}
                onAction={(a) => actions.push(a)}
                onThumbnailDragOut={(phase, layerId, x, y) =>
                    drags.push({ phase, layerId, x, y })
                }
            />,
        )

        const thumb = getElement("layer-thumb-target-b").getScreenRect()
        const startX = thumb.x + thumb.width / 2
        const startY = thumb.y + thumb.height / 2
        // 40px horizontal drag — past the 6px threshold.
        const endX = startX + 40
        const endY = startY

        pointerSequence([
            { type: "down", x: startX, y: startY, button: 0 },
            { type: "move", x: startX + 10, y: startY, button: 0 },
            { type: "move", x: startX + 25, y: startY, button: 0 },
            { type: "move", x: endX, y: endY, button: 0 },
            { type: "up", x: endX, y: endY, button: 0 },
        ])
        flushAll()

        const begins = drags.filter(d => d.phase === "begin")
        const ends = drags.filter(d => d.phase === "end")
        const moves = drags.filter(d => d.phase === "move")
        expect(begins.length).toBe(1)
        expect(ends.length).toBe(1)
        expect(moves.length).toBeGreaterThan(0)
        expect(begins[0].layerId).toBe("b")
        expect(ends[0].layerId).toBe("b")
        // Drag must NOT have fallen through to a row press.
        expect(actions.length).toBe(0)
    })

    test("right-click on thumbnail bubbles to row context-menu handler", () => {
        const actions: LayerAction[] = []
        const drags: DragEvent[] = []
        const menus: Array<{ layerId: string }> = []
        mountTestHarness(
            <LayersPopover
                layers={[makeLayer("a"), makeLayer("b")]}
                activeLayerId={"a"}
                onAction={(a) => actions.push(a)}
                onThumbnailDragOut={(phase, layerId, x, y) =>
                    drags.push({ phase, layerId, x, y })
                }
                onRowContextMenu={(layerId) => menus.push({ layerId })}
            />,
        )

        const thumb = getElement("layer-thumb-target-b").getScreenRect()
        const cx = thumb.x + thumb.width / 2
        const cy = thumb.y + thumb.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy, button: 2 },
            { type: "up", x: cx, y: cy, button: 2 },
        ])
        flushAll()

        // Right-clicks must bypass the drag handler entirely.
        expect(drags.length).toBe(0)
        expect(menus.length).toBe(1)
        expect(menus[0].layerId).toBe("b")
    })
})
