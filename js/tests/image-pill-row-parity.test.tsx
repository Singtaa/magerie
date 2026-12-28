// #584 - the image-node title pill renders identically from BOTH call sites.
//
// GraphNodeSlotBody reaches the pill down two mutually exclusive paths: the
// PAINT-MODE branch (`hideBrushNodes`, i.e. brush tool + "hide other nodes
// while painting") and the NORMAL branch. Those held byte-identical ~60-line
// JSX blocks differing only in the NAMES of their visibility gates, and the
// extraction into ImageTitlePillRow collapsed them into one component with the
// gates as props.
//
// The risk the extraction carries is that one branch now passes a subtly wrong
// prop, so these drive BOTH paths and assert the same observable pill. Existing
// coverage only ever exercised the normal branch.

import React, { useState, useMemo } from "react"
import {
    describe, test, expect, mountTestHarness, click, getText,
    elementExists, advanceFrames,
} from "./framework"
import { View, Pressable } from "../src/components"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import type { Graph } from "../src/node-graph/types"
import type { ToolMode } from "../src/node-graph/types"

function imageGraph(): Graph {
    const source = createGraphNode({ type: "image", x: 220, y: 140, id: "imgSrc" })
    source.params = { ...(source.params as object), canvasWidth: 1024, canvasHeight: 768 }
    const inst = createGraphNode({ type: "image", x: 620, y: 140, id: "imgInst" })
    inst.params = { ...(inst.params as object), canvasWidth: 1024, canvasHeight: 768 }
    inst.instanceOf = "imgSrc"
    return { nodes: [source, inst], connections: [] }
}

function Harness() {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    const actionLog = useMemo(() => new ActionLog(), [])
    return (
        <View style={{ flex: 1 }}>
            <NodeGraph
                initialGraph={imageGraph()}
                toolMode={toolMode}
                hideOtherNodesWhilePainting={true}
                actionLog={actionLog}
            />
            <Pressable testID="to-brush" onPress={() => setToolMode("brush")}>
                <View style={{ width: 1, height: 1 }} />
            </Pressable>
        </View>
    )
}

/** What the pill exposes, from whichever branch produced it. */
function pillShape(nodeId: string) {
    return {
        pill: elementExists(`node-title-pill-${nodeId}`),
        dimLabel: elementExists(`image-dim-label-${nodeId}`)
            ? getText(`image-dim-label-${nodeId}`)
            : null,
        layersBadge: elementExists(`node-layers-badge-${nodeId}`),
        timelapseBadge: elementExists(`node-timelapse-badge-${nodeId}`),
    }
}

describe("image title pill - both branches agree (#584)", () => {
    test("a SOURCE image's pill is the same in normal mode and paint mode", () => {
        mountTestHarness(<Harness />)
        advanceFrames(2)
        // Selecting the node is what mounts its pill in the normal branch.
        click("node-imgSrc")
        advanceFrames(2)
        const normal = pillShape("imgSrc")

        // Liveness gate: the normal branch really produced a full pill, so the
        // comparison below is between two real renders and not two blanks.
        expect(normal.pill).toBe(true)
        expect(normal.dimLabel).toBe("1024×768")
        expect(normal.layersBadge).toBe(true)

        click("to-brush")
        advanceFrames(3)
        const paint = pillShape("imgSrc")

        expect(paint).toEqual(normal)
    })

    test("an INSTANCE pill omits the badges in both branches", () => {
        // The badge suppression is `showBadges`, one of the two booleans the
        // extraction turned into a prop - the likeliest place for a call site
        // to have been wired backwards.
        mountTestHarness(<Harness />)
        advanceFrames(2)
        click("node-imgInst")
        advanceFrames(2)
        const normal = pillShape("imgInst")
        expect(normal.pill).toBe(true)
        expect(normal.layersBadge).toBe(false)
        expect(normal.timelapseBadge).toBe(false)

        click("to-brush")
        advanceFrames(3)
        expect(pillShape("imgInst")).toEqual(normal)
    })
})
