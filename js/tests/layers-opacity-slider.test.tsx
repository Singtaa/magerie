// The Layers popover's opacity slider takes a drag (hero D6: "drag its
// opacity slider to about 50%").
//
// The slider released with the value it had last rendered. When nothing
// rendered during the drag (an agent's ui drag ran as one input dispatch
// before mcp-ui-agent-gesture's fix), the release put the pre-drag 100% back.
// The last describe pins the contract directly: the release reports what the
// drag last sent, even when the value prop has not followed it.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, click, getRect, dragFromTo, pointerSequence, settle } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { Slider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

const views = [
    { name: "at 100%", view: { x: 0, y: 0, scale: 1 }, burst: false },
    { name: "zoomed out and panned, as a fitted board is", view: { x: 86, y: 254, scale: 0.83 }, burst: false },
    { name: "with the events back to back", view: { x: 0, y: 0, scale: 1 }, burst: true },
]

describe("the Layers popover's opacity slider (hero D6)", () => {
    for (const v of views) test(`${v.name}, a drag from the right end to the middle sets the active layer to about 50%`, async () => {
        magerie.setWindowSize(1100, 900)
        const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
        img.width = 240
        img.height = 240
        const opacities: number[] = []
        const onAction = (a: NodeGraphAction) => {
            if (a.type !== "layerOp" || a.nodeId !== "img1") return
            const active = a.layers.find(l => l.id === a.activeLayerId)
            if (active) opacities.push(active.opacity)
        }
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} activeDesignTool="pointer" initialViewport={v.view} onAction={onAction} />,
        )
        flushAll()
        click("node-img1")
        await settle("hasRect('node-layers-badge-img1')", () => hasRect("node-layers-badge-img1"))
        click("node-layers-badge-img1")
        await settle("hasRect('layers-popover-img1')", () => hasRect("layers-popover-img1"))

        const s = getRect("layers-opacity-slider")
        const y = s.y + s.height / 2
        expect(magerie.hitTestPath(Math.round(s.x + s.width - 4), Math.round(y))).toContain("layers-opacity-slider")

        const x0 = s.x + s.width - 4, x1 = s.x + s.width / 2
        const events = [
            { type: "down" as const, x: x0, y },
            ...[1, 2, 3, 4, 5, 6].map(i => ({ type: "move" as const, x: x0 + (x1 - x0) * i / 6, y })),
            { type: "up" as const, x: x1, y },
        ]
        if (v.burst) {
            pointerSequence(events)
        } else {
            dragFromTo(x0, y, x1, y, { steps: 6 })
        }
        flushAll()

        expect(opacities.length > 0 ? "set" : "never set").toBe("set")
        const last = opacities[opacities.length - 1]
        expect(Math.abs(last - 0.5) < 0.05 ? "about 50%" : `opacity ${last}`).toBe("about 50%")
    })
})

describe("Slider: the release reports the drag's last value", () => {
    test("when the value prop does not follow the drag (a parent that applies on release)", () => {
        const ends: number[] = []
        let changes = 0
        mountTestHarness(
            <View style={{ padding: 40 }}>
                <View style={{ width: 300 }}>
                    <Slider testID="held-slider" value={1} min={0} max={1} step={0.01}
                        onChange={() => { changes++ }}
                        onChangeEnd={(v) => ends.push(v as number)} />
                </View>
            </View>,
        )
        flushAll()
        const s = getRect("held-slider")
        const y = s.y + s.height / 2
        dragFromTo(s.x + s.width - 4, y, s.x + s.width / 2, y, { steps: 6 })
        flushAll()

        // Liveness: the drag reached the slider.
        expect(changes > 0 ? "changed" : "never changed").toBe("changed")
        expect(ends.length).toBe(1)
        expect(Math.abs(ends[0] - 0.5) < 0.05 ? "about 50%" : `released at ${ends[0]}`).toBe("about 50%")
    })
})
