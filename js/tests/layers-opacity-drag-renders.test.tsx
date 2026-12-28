// A drag on the Layers popover's opacity slider must not re-render the board
// per move (#967). Each move sent an interim setOpacity that built and applied
// a whole layer op: native sync, then setNodes and a paintOverlayVersion bump,
// both board-level state, so every move re-rendered NodeGraph (the #965
// harness counted samples + 16 board renders a drag). The gesture rule:
// a move changes the native layer and what shows it
// (the node's slot, the popover), and the board-level update and the history
// entry land on release.
//
// Pinned on a real drag: no board render from the first move to the last,
// while the node's pixels and the slider's fill follow the drag; the release
// then commits the opacity once, as one undo step.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, click, getRect, settle, pointerSequence, pixelAt, skip, missing } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { paintStroke } from "./node-graph-utils"
import { createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { SettingsProvider } from "../src/settings"

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

let setTool: (tool: "brush" | "select") => void = () => {}
/** Every move the board's subtree sees, captured or not (the capture phase). */
let moves = 0

function Board({ log, onAction }: { log: ActionLog; onAction: (a: NodeGraphAction) => void }) {
    const [tool, setToolState] = useState<"brush" | "select">("brush")
    setTool = setToolState
    const [graph] = useState<Graph>(() => {
        const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
        img.width = 240
        img.height = 240
        return { nodes: [img], connections: [] }
    })
    return (
        <SettingsProvider>
            <View style={{ width: 1100, height: 900 }}>
                <NodeGraphTestWrapper
                    initialGraph={graph}
                    actionLog={log}
                    onAction={onAction}
                    initialViewport={{ x: 0, y: 0, scale: 1 }}
                    toolMode={tool === "brush" ? "brush" : "select"}
                    activeDesignTool={tool === "brush" ? null : "pointer"}
                    renderAround={ng => <View style={{ flex: 1 }} onPointerMoveCapture={() => { moves++ }}>{ng}</View>}
                />
            </View>
        </SettingsProvider>
    )
}

describe("a Layers opacity drag renders the board once, at release (#967)", () => {
    test("no board render across the moves, the pixels and the fill follow, one undo step after", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        magerie.setWindowSize(1100, 900)
        const log = new ActionLog()
        const committed: number[] = []
        const onAction = (a: NodeGraphAction) => {
            if (a.type !== "layerOp" || a.nodeId !== "img1") return
            const active = a.layers.find(l => l.id === a.activeLayerId)
            if (active) committed.push(active.opacity)
        }
        mountTestHarness(<Board log={log} onAction={onAction} />)
        flushAll()
        advanceFrames(3)

        // A stroke gives the node its native paint session (and ink to dim).
        const node = getRect("node-img1")
        const cy = node.y + node.height / 2
        paintStroke(node.x + 40, cy, node.x + node.width - 40, cy, { steps: 6 })
        advanceFrames(3)
        setTool("select")
        flushAll()
        click("node-img1")
        await settle("the layers badge", () => hasRect("node-layers-badge-img1"))
        click("node-layers-badge-img1")
        await settle("the layers popover", () => hasRect("layers-popover-img1"))

        const opsBefore = log.getActions().filter(a => a.label === "Set opacity").length
        const s = getRect("layers-opacity-slider")
        const y = s.y + s.height / 2
        const x0 = s.x + s.width - 4, x1 = s.x + s.width / 2
        const inkX = Math.round(node.x + node.width / 2), inkY = Math.round(cy)
        const inkBefore = JSON.stringify(pixelAt(inkX, inkY))
        const fillBefore = getRect("layers-opacity-fill").width

        pointerSequence([{ type: "down", x: x0, y }])
        const rendersBefore = getNodeGraphRenderCount()
        const movesBefore = moves
        for (let i = 1; i <= 6; i++) pointerSequence([{ type: "move", x: x0 + (x1 - x0) * i / 6, y }])
        advanceFrames(2)
        const boardRenders = getNodeGraphRenderCount() - rendersBefore
        const movesSeen = moves - movesBefore
        const inkDuring = JSON.stringify(pixelAt(inkX, inkY))
        const fillDuring = getRect("layers-opacity-fill").width
        pointerSequence([{ type: "up", x: x1, y }])
        flushAll()
        advanceFrames(2)

        // Liveness: the six moves reached the board, and the release set ~50%.
        expect(movesSeen >= 6 ? "moves seen" : `${movesSeen} moves seen`).toBe("moves seen")
        const last = committed[committed.length - 1]
        expect(last !== undefined && Math.abs(last - 0.5) < 0.05 ? "about 50%" : `opacity ${last}`).toBe("about 50%")
        expect({
            boardRendersDuringMoves: boardRenders,
            pixelsFollow: inkDuring !== inkBefore,
            fillFollows: fillDuring < fillBefore - 10,
            undoSteps: log.getActions().filter(a => a.label === "Set opacity").length - opsBefore,
        }).toEqual({ boardRendersDuringMoves: 0, pixelsFollow: true, fillFollows: true, undoSteps: 1 })
    })
})
