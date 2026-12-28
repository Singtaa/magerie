// Action Bar recall keeps the active paint tool (#834).
//
// A color, brush or Omni Library brush slot loads into whichever paint tool
// is active and leaves it active: a preset recalled in Heal stays in Heal, a
// color recalled in Clone stays in Clone. Only off the paint tools does a
// recall switch to Brush. The active-brush highlight follows the same rule:
// every paint tool has a brush in hand, so its brush slot is ringed.
//
// The harness is GraphContentArea's wiring: the real NodeGraph and Action Bar,
// recall through usePaintRecall, the tool mode derived from the active tool,
// and one remembered preset per paint tool. The slots are clicked like a
// person does.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, click, flushAll, expectElement } from "./framework"
import { NodeGraphWithProviders, raiseActionBar } from "./node-graph-utils"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { refToString } from "../src/assets"
import { usePaintRecall } from "../src/app"
import { paintToolFor, PAINT_TOOLS } from "../src/paint-tool-contract"
import { isBrushToolMode, type ActiveTool, type ToolMode } from "../src/document"
import type { Graph } from "../src/node-graph/types"

const MAL_REF = { kind: "mal", id: "charcoal" } as const

function createGraph(): Graph {
    return {
        nodes: [{
            id: "node-a", type: "noise", x: 50, y: 50, width: 160, height: 80, label: "A",
            inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }],
        }],
        connections: [],
    }
}

/** Slot 0 a color, slot 1 a picker preset, slot 2 an Omni Library brush. */
function recallBar(): ActionBarData {
    const bar = createEmptyActionBar()
    bar.slots[0] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
    bar.slots[1] = { kind: "brush", presetId: "builtin:ink" }
    bar.slots[2] = { kind: "brush", assetRef: MAL_REF }
    return bar
}

interface Probe {
    activeTool: ActiveTool
    activations: ActiveTool[]
    colors: number
    /** Which paint tool each preset load landed in. */
    loads: { tool: string; presetId: string }[]
    /** The tool picker: switch tools without a recall. */
    pickTool: (tool: ActiveTool) => void
}

let probe: Probe

function RecallHarness({ initialTool }: { initialTool: ActiveTool }) {
    const [activeTool, setActiveTool] = useState<ActiveTool>(initialTool)
    const [presetIds, setPresetIds] = useState<Record<string, string>>({})
    // GraphContentArea's derivation: a paint tool is its own mode, anything else is select.
    const toolMode: ToolMode = isBrushToolMode(activeTool) ? activeTool : "select"
    probe.activeTool = activeTool
    probe.pickTool = setActiveTool

    const load = (presetId: string) => {
        const tool = paintToolFor(toolMode)
        probe.loads.push({ tool, presetId })
        setPresetIds(prev => ({ ...prev, [tool]: presetId }))
    }
    const recall = usePaintRecall({
        toolMode,
        onActivateTool: tool => { probe.activations.push(tool); setActiveTool(tool) },
        activePresetId: presetIds[paintToolFor(toolMode)],
        getColor: () => ({ r: 0, g: 0, b: 0 }),
        applyColor: () => { probe.colors++ },
        applyPreset: load,
        applyBrushAsset: ref => { load(refToString(ref)); return true },
    })

    return (
        <NodeGraphWithProviders
            initialGraph={createGraph()}
            initialActionBar={recallBar()}
            toolMode={toolMode}
            onRecallColor={recall.onRecallColor}
            onRecallBrush={recall.onRecallBrush}
            onRecallBrushAsset={recall.onRecallBrushAsset}
            activeBrushPresetId={recall.activeBrushPresetId}
        />
    )
}

function mount(initialTool: ActiveTool): void {
    probe = { activeTool: initialTool, activations: [], colors: 0, loads: [], pickTool: () => {} }
    mountTestHarness(<RecallHarness initialTool={initialTool} />)
    magerie.flushLayout()
}

function ringed(slot: number): boolean {
    return magerie.findElementByTestId(`action-bar-slot-${slot}-active`) !== undefined
}

describe("Action Bar recall keeps the active paint tool (#834)", () => {
    for (const tool of PAINT_TOOLS) {
        test(`${tool}: a color recall sets the color and stays in ${tool}`, () => {
            mount(tool)
            raiseActionBar()
            click("action-bar-slot-0")
            expect(probe.colors).toBe(1)
            expect(probe.activations).toEqual([])
            expect(probe.activeTool).toBe(tool)
        })

        test(`${tool}: a brush recall loads into ${tool}, stays there, and rings the slot`, () => {
            mount(tool)
            expect(ringed(1)).toBe(false)
            raiseActionBar()
            click("action-bar-slot-1")
            expect(probe.loads).toEqual([{ tool, presetId: "builtin:ink" }])
            expect(probe.activations).toEqual([])
            expect(probe.activeTool).toBe(tool)
            expectElement("action-bar-slot-1-active").toHaveNonZeroSize()
            expect(ringed(2)).toBe(false)
        })

        test(`${tool}: an Omni Library brush recall loads into ${tool}, stays there, and rings the slot`, () => {
            mount(tool)
            raiseActionBar()
            click("action-bar-slot-2")
            expect(probe.loads).toEqual([{ tool, presetId: refToString(MAL_REF) }])
            expect(probe.activations).toEqual([])
            expect(probe.activeTool).toBe(tool)
            expectElement("action-bar-slot-2-active").toHaveNonZeroSize()
            expect(ringed(1)).toBe(false)
        })
    }

    test("off the paint tools a color recall switches to Brush", () => {
        mount("pointer")
        raiseActionBar()
        click("action-bar-slot-0")
        expect(probe.colors).toBe(1)
        expect(probe.activations).toEqual(["brush"])
        expect(probe.activeTool).toBe("brush")
    })

    test("off the paint tools a brush recall switches to Brush, which then rings the slot", () => {
        mount("pointer")
        raiseActionBar()
        click("action-bar-slot-1")
        expect(probe.loads).toEqual([{ tool: "brush", presetId: "builtin:ink" }])
        expect(probe.activations).toEqual(["brush"])
        expect(probe.activeTool).toBe("brush")
        expectElement("action-bar-slot-1-active").toHaveNonZeroSize()
    })

    test("no ring off the paint tools: the pointer has no brush in hand", () => {
        mount("brush")
        raiseActionBar()
        click("action-bar-slot-1")
        expect(ringed(1)).toBe(true)   // liveness: Brush rings its remembered preset
        probe.pickTool("pointer")
        flushAll()
        magerie.flushLayout()
        expect(probe.activeTool).toBe("pointer")
        expect(ringed(1)).toBe(false)
        expect(ringed(2)).toBe(false)
    })
})
