// Hovering a node's title pill tells its type in the tooltip HUD. The bug: the
// Mesh node's pill had no tooltip while other nodes' did. The cause was not
// the Mesh node's: every pill hid its tip until the node was renamed. Now a
// pill shows the type's description renamed or not, and a renamed one the
// type's name too.

import React from "react"
import { describeIf, test, expect, afterEach, mountTestHarness, flushAll, hover, advanceFrames, getText, elementExists, click, expectElement } from "./framework"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, Host } from "./mesh-editor-harness"

const PAST_DWELL = DWELL_DEFAULT_MS + 220

function mount(): void {
    registerUiIcons()
    const nodes = [
        createGraphNode({ type: "noise", x: 40, y: 80, id: "tp-noise" }),
        createGraphNode({ type: "noise", x: 880, y: 80, id: "tp-clouds", label: "Clouds" }),
        createGraphNode({ type: "mesh", x: 480, y: 80, id: "tp-mesh" }),
    ]
    mountTestHarness(<TooltipProvider><Host initial={{ nodes, connections: [] }} withBoard /></TooltipProvider>)
    flushAll()
}

/** The HUD's title and description after a dwell over `testID`. */
function tipOver(testID: string): { title: string; description: string } {
    hover("node-graph")
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    hover(testID)
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    advanceFrames(2)
    return {
        title: elementExists("tooltip-title") ? getText("tooltip-title") : "(none)",
        description: elementExists("tooltip-description") ? getText("tooltip-description") : "(none)",
    }
}

const descriptionOf = (type: string) => getNodeRegistry().get(type)!.description

describeIf(MESH_VIEW, "A node's title pill tells its type on hover", () => {
    afterEach(() => {
        mountTestHarness(null)
        releaseAllMeshes()
    })

    test("the Mesh node's pill, unrenamed: its name and description", () => {
        mount()
        // The Mesh node's pill shows while it is the one selected.
        click("node-tp-mesh")
        flushAll()
        expect(tipOver("node-title-tip-tp-mesh")).toEqual({ title: "Mesh", description: descriptionOf("mesh") })
        expectElement("tooltip").toBeVisible()
        expectElement("tooltip-description").toMeetWCAG("AA")
    })

    test("any node's pill, unrenamed or renamed: the type's name and description", () => {
        mount()
        expect(tipOver("node-title-tip-tp-noise")).toEqual({ title: "Noise", description: descriptionOf("noise") })
        expect(tipOver("node-title-tip-tp-clouds")).toEqual({ title: "Noise", description: descriptionOf("noise") })
    })
}, { platformGated: !MESH_VIEW })
