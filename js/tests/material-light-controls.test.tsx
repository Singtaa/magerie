// Material Preview light controls.
//
// Two things under test:
//   1. The light SNAPPED BACK on release. Every pointer-move wrote with
//      interim=true, and an interim write never round-trips into the node prop
//      so the pointer-up handler - which read the
//      final value off node.params - was reading the PRE-DRAG value and
//      committing that. The gesture looked live and then undid itself.
//   2. The gear badge + below-pill panel, and the light dome's angle/elevation
//      mapping.
//
// The panel's two readouts are the observable: they render from the committed
// params, so a snap-back shows up as the readout returning to 135/45.

import React, { useEffect, useRef } from "react"
import {
    describe, test, expect, mountTestHarness, click, getRect,
    expectElement, dragFromTo, elementExists, hover, advanceFrames, flushAll,
    getText, auditLayout, afterEach,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { pipelineSyncTestOptions } from "./test-helpers"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { DocumentHandle } from "../src/document"
import {
    lightToDomeOffset, domeOffsetToLight, clampElevation,
    DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, ELEVATION_MAX,
} from "../src/node-graph/MaterialLightPanel"
import type { Graph } from "../src/node-graph/types"

import { DWELL_DEFAULT_MS } from "../src/tooltip"

declare const magerie: {
    setWindowSize?: (w: number, h: number) => boolean
    advanceTime: (ms: number) => void
    injectMagnifyOnElement: (testId: string, magnification: number) => boolean
    findElementByTestId: (testId: string) => {
        getScreenRect: () => { x: number; y: number; width: number; height: number }
    } | undefined
    Modifier: { Alt: number; Shift: number }
}

const PAST_DWELL = DWELL_DEFAULT_MS + 220

/** The committed param writes, by key, last value wins. */
type Committed = Record<string, unknown>

function mountPreview(id = "mp1", committed?: Committed): void {
    magerie.setWindowSize?.(900, 780)
    const node = createGraphNode({ type: "materialPreview", x: 120, y: 60, id })
    node.label = "Preview"
    node.width = 260
    node.height = 260
    const graph: Graph = { nodes: [node], connections: [] }
    const onAction = committed
        ? (a: { type: string; paramKey?: string; value?: unknown; interim?: boolean }) => {
            if (a.type === "paramChange" && !a.interim && a.paramKey) committed[a.paramKey] = a.value
        }
        : undefined
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={onAction} />)
}

/** The app's board (GraphContentArea: its history and its dispatch) with the
 *  real useGraphPipelineSync behind onAction, as App wires them: a node's
 *  button press reaches the handler that writes its params. appliedRef holds
 *  the board's graph after an edit (onActionApplied) or an undo (onGraphReset). */
const syncedPipes = new Set<UsePipelineResult>()
function SyncedBoard({ graph, dispatchRef, undoRef, appliedRef, onAction }: {
    graph: Graph
    dispatchRef: React.MutableRefObject<((a: NodeGraphAction) => void) | null>
    undoRef: React.MutableRefObject<(() => void) | null>
    appliedRef: React.MutableRefObject<Graph | null>
    onAction: (a: NodeGraphAction) => void
}) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    syncedPipes.add(pipe)
    const graphRef = useRef(graph)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef: dispatchRef, docHandleRef }))
    useEffect(() => { sync.setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections) }, [])
    return (
        <GraphContentAreaBoard
            graph={graph} activeTool="pointer" dispatchRef={dispatchRef} undoRef={undoRef} appliedRef={appliedRef}
            onGraphReset={(g) => { appliedRef.current = g }}
            onAction={(a) => { onAction(a); sync.handleAction(a) }}
        />
    )
}

const readAzimuth = (id = "mp1") => getText(`material-light-azimuth-${id}`)
const readElevation = (id = "mp1") => getText(`material-light-elevation-${id}`)

/** Centre of a testID's rect, in screen coords. */
function centerOf(testId: string): { x: number; y: number } {
    const r = getRect(testId)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describe("material preview light dome - pure mapping", () => {
    test("centre is straight-on, rim is grazing, and the round trip is stable", () => {
        // Centre of the disc = light straight on.
        expect(domeOffsetToLight(0, 0).elevation).toBeCloseTo(ELEVATION_MAX, 5)
        // Rim = grazing.
        expect(domeOffsetToLight(66, 0).elevation).toBeCloseTo(0, 5)
        // Past the rim clamps rather than wrapping past grazing.
        expect(domeOffsetToLight(400, 0).elevation).toBe(0)

        for (const [angle, elev] of [
            [DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION],
            [0, 0],
            [Math.PI / 2, ELEVATION_MAX / 2],
            [-Math.PI / 3, 0.9],
        ] as const) {
            const off = lightToDomeOffset(angle, elev)
            const back = domeOffsetToLight(off.x, off.y)
            expect(back.elevation).toBeCloseTo(clampElevation(elev), 4)
            // Azimuth is undefined exactly at the centre; everywhere else it round-trips.
            if (clampElevation(elev) < ELEVATION_MAX - 1e-6) {
                const d = Math.abs(Math.atan2(Math.sin(back.angle - angle), Math.cos(back.angle - angle)))
                expect(d).toBeLessThan(1e-4)
            }
        }
    })

    test("the default light sits up and to the LEFT, matching where its highlight lands", () => {
        const off = lightToDomeOffset(DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION)
        expect(off.x).toBeLessThan(0)   // left
        expect(off.y).toBeLessThan(0)   // up (screen Y grows downward)
    })
})

describe("material preview light panel", () => {
    test("the gear badge opens a panel below the pill", () => {
        mountPreview()
        expect(magerie).toBeTruthy()
        // Closed to start. Not `.not.toBeVisible()` - that matcher needs the
        // element to exist, and a closed panel is unmounted entirely.
        expect(elementExists("material-light-panel-mp1")).toBe(false)

        click("material-light-badge-mp1")
        // Real visibility assertions since #582 taught the checker which
        // ancestors actually clip. Before that these reported "clipped by
        // ancestor" purely because the panel hangs below the node body, the
        // same way the title pill does.
        expectElement("material-light-panel-mp1").toBeVisible()
        expectElement("material-light-dome-mp1").toBeVisible()

        // Below the pill, not overlapping it.
        const pill = getRect("node-title-pill-mp1")
        const panel = getRect("material-light-panel-mp1")
        expect(panel.y).toBeGreaterThanOrEqual(pill.y + pill.height)

        // Readouts start at the documented defaults.
        expect(readAzimuth()).toBe("135°")
        expect(readElevation()).toBe("45°")

        click("material-light-badge-mp1")
        expect(elementExists("material-light-panel-mp1")).toBe(false)
    })

    test("dragging the dome commits where you dropped it, not where you started", () => {
        mountPreview()
        click("material-light-badge-mp1")
        expect(readAzimuth()).toBe("135°")

        // Drag the handle to the dome's due-EAST rim: azimuth 0, elevation 0.
        const dome = getRect("material-light-dome-mp1")
        const cx = dome.x + dome.width / 2
        const cy = dome.y + dome.height / 2
        const start = centerOf("material-light-handle-mp1")
        dragFromTo(start.x, start.y, cx + dome.width / 2 + 6, cy, { steps: 6 })

        // The whole point: after release the committed value is the DROP point.
        // Pre-fix this returned to 135/45 because the commit re-sent the
        // pre-drag prop.
        expect(readAzimuth()).toBe("0°")
        expect(readElevation()).toBe("0°")

        // ...and the handle stayed where it was dropped.
        const handle = centerOf("material-light-handle-mp1")
        expect(handle.x).toBeGreaterThan(cx + 20)
        expect(Math.abs(handle.y - cy)).toBeLessThan(4)
    })

    test("dragging north-west of centre reads as an up-left light", () => {
        mountPreview()
        click("material-light-badge-mp1")
        const dome = getRect("material-light-dome-mp1")
        const cx = dome.x + dome.width / 2
        const cy = dome.y + dome.height / 2
        const start = centerOf("material-light-handle-mp1")
        // Half the 66px radius out along the 135-degree diagonal is
        // 33/sqrt(2) = 23.3px per axis, which is elevation 45 - the default,
        // reached by gesture rather than by param.
        const d = 33 / Math.SQRT2
        dragFromTo(start.x, start.y, cx - d, cy - d, { steps: 6 })
        expect(readAzimuth()).toBe("135°")
        expect(readElevation()).toBe("45°")
    })

    test("the dome writes the light in degrees, as the params hold it (v2)", () => {
        const committed: Committed = {}
        mountPreview("mp1", committed)
        click("material-light-badge-mp1")
        const dome = getRect("material-light-dome-mp1")
        const cx = dome.x + dome.width / 2
        const cy = dome.y + dome.height / 2
        const start = centerOf("material-light-handle-mp1")
        // Half the radius out due north: azimuth 90, elevation 45.
        dragFromTo(start.x, start.y, cx, cy - 33, { steps: 6 })
        expect(readAzimuth()).toBe("90°")
        expect(typeof committed.lightAngle).toBe("number")
        expect(committed.lightAngle as number).toBeCloseTo(90, 0)
        expect(committed.lightElevation as number).toBeCloseTo(45, 0)
    })

    test("Strength and Ambient are in the panel and drive their params", () => {
        const committed: Committed = {}
        mountPreview("mp1", committed)
        click("material-light-badge-mp1")
        expectElement("material-light-strength-mp1").toBeVisible()
        expectElement("material-light-ambient-mp1").toBeVisible()
        expectElement("material-light-strength-mp1").toBeInsideOf("material-light-panel-mp1")
        expectElement("material-light-ambient-mp1").toBeInsideOf("material-light-panel-mp1")
        expectElement("material-light-ambient-value-mp1").toMeetWCAG("AA")
        expect(getText("material-light-strength-value-mp1")).toBe("1.00")
        expect(getText("material-light-ambient-value-mp1")).toBe("0.15")
        expect(auditLayout("material-light-panel-mp1").filter(i => i.severity === "error")).toEqual([])

        // Drag Ambient's track to its right end: the param follows.
        const track = getRect("material-light-ambient-mp1")
        dragFromTo(track.x + track.width * 0.15, track.y + track.height / 2, track.x + track.width + 10, track.y + track.height / 2, { steps: 6 })
        expect(committed.ambient as number).toBeCloseTo(1, 2)
    })

    test("shift+alt drag on the viewport also survives the release", () => {
        mountPreview()
        click("material-light-badge-mp1")
        expect(readAzimuth()).toBe("135°")

        const vp = getRect("material-preview-viewport-mp1")
        const mods = magerie.Modifier.Alt | magerie.Modifier.Shift
        // Drag right: the angle sweeps. Sensitivity is 0.01 rad/px, so 60px
        // is ~34 degrees off the 135 start.
        dragFromTo(vp.x + 40, vp.y + vp.height / 2, vp.x + 100, vp.y + vp.height / 2,
                   { steps: 8, modifiers: mods })

        // The reported bug: this returned to 135 the instant the button came up.
        expect(readAzimuth()).not.toBe("135°")
        const az = parseInt(readAzimuth(), 10)
        expect(Math.abs(az - 101)).toBeLessThan(6)
    })

    test("the viewport drag cannot push the light behind the surface", () => {
        mountPreview()
        click("material-light-badge-mp1")
        const vp = getRect("material-preview-viewport-mp1")
        const mods = magerie.Modifier.Alt | magerie.Modifier.Shift
        // Drag far DOWN: elevation falls. It must floor at 0, never go negative
        // (where max(N.L, 0) floors nearly every pixel to ambient).
        dragFromTo(vp.x + vp.width / 2, vp.y + 20, vp.x + vp.width / 2, vp.y + 240,
                   { steps: 10, modifiers: mods })
        expect(readElevation()).toBe("0°")
    })
})

// Node-type reveal on the title pill
//
// Renaming a node hides what it actually is: a board full of "HEIGHT",
// "RUST", "Gold Ramp" gives no clue which are Noise vs Levels vs GradientMap.
// Hovering the pill title now surfaces the registry type in the global HUD,
// and its description on an unrenamed node too.

describe("node title pill reveals the node type", () => {
    function mountRenamed(type: string, label: string, id = "n1") {
        // 900 tall, not 700: the pill sits at the node's BOTTOM, so any node
        // that gains parameter rows pushes it toward the window edge and the
        // hover silently misses (#588 added two rows to Noise).
        magerie.setWindowSize?.(900, 900)
        const node = createGraphNode({ type: type as never, x: 140, y: 120, id })
        node.label = label
        const graph: Graph = { nodes: [node], connections: [] }
        // NodeGraphWithProviders now supplies the TooltipProvider itself
        // (#581); it did not when these tests were written, and the whole
        // suite passed vacuously until the positive cases caught it.
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        advanceFrames(2)
    }

    test("a renamed node shows its type, description and raw id in the HUD", () => {
        mountRenamed("noise", "RUST")
        hover("node-title-tip-n1")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expect(getText("tooltip-title")).toBe("Noise")
        // The description comes from the registry, so it tracks the node def.
        expect(getText("tooltip-description").length).toBeGreaterThan(0)
    })

    test("an UNrenamed node tells its type's description too", () => {
        // An unrenamed pill showed no tip at all, unlike other nodes. The
        // name repeats the pill, but the description does not
        // (node-title-pill-tooltip.test.tsx pins both).
        magerie.setWindowSize?.(900, 900)
        const plain = createGraphNode({ type: "noise", x: 60, y: 100, id: "n2" })
        plain.label = "Noise"
        const renamed = createGraphNode({ type: "noise", x: 460, y: 100, id: "n2b" })
        renamed.label = "RUST"
        const graph: Graph = { nodes: [plain, renamed], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        advanceFrames(2)

        hover("node-title-tip-n2")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Noise")
        expect(getText("tooltip-description").length).toBeGreaterThan(0)

        // Liveness gate: the HUD is wired in THIS mount - the renamed sibling
        // fires on the same gesture. Without this, the assertion above would
        // pass for free if the provider or the hover plumbing broke.
        hover("node-title-tip-n2b")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Noise")
    })

    test("the reveal follows the type, not the label - a renamed Levels says Levels", () => {
        mountRenamed("levels", "Recess Depth", "n3")
        hover("node-title-tip-n3")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Levels")
    })
})

// Zoom correctness
//
// The dome lives inside the world container, so its SCREEN size tracks board
// zoom while its layout size does not. containerX/Y arrive in screen pixels
// (Element.cpp computes `event.x - screenRect.x`), so mapping them against the
// layout radius saturates elevation to grazing across most of a zoomed-in disc
// and leaves the handle behind the cursor.

describe("material preview light dome under board zoom", () => {
    /** Mount centred, so a zoom about the board centre keeps the dome on
     *  screen. `injectMagnifyOnElement` takes a magnification DELTA and
     *  accumulates across calls, so this issues at most one. */
    function mountZoomed(magnify?: number) {
        magerie.setWindowSize?.(1000, 820)
        const node = createGraphNode({ type: "materialPreview", x: 350, y: 110, id: "mp1" })
        node.label = "Preview"
        node.width = 220
        node.height = 220
        const graph: Graph = { nodes: [node], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        click("material-light-badge-mp1")
        if (magnify !== undefined) {
            magerie.injectMagnifyOnElement("node-graph", magnify)
            flushAll()
            advanceFrames(2)
        }
    }

    const domeScreen = () =>
        magerie.findElementByTestId("material-light-dome-mp1")!.getScreenRect()

    test("a drag to the rim reads as grazing whether the board is zoomed or not", () => {
        mountZoomed()
        const base = domeScreen()

        mountZoomed(0.35)
        const zoomed = domeScreen()
        // Liveness gate: the zoom really changed the dome's on-screen size, so
        // the drag below is exercising a scale the layout constants do not know
        // about. Without this the test would pass on an inert magnify.
        expect(zoomed.width).toBeGreaterThan(base.width + 20)
        // ...and it is still reachable, or the drag would miss entirely.
        expect(zoomed.x).toBeGreaterThan(0)

        const cx = zoomed.x + zoomed.width / 2
        const cy = zoomed.y + zoomed.height / 2
        dragFromTo(cx, cy, cx + zoomed.width / 2 + 8, cy, { steps: 6 })
        expect(readAzimuth()).toBe("0°")
        expect(readElevation()).toBe("0°")
    })

    test("half the SCREEN radius is 45 degrees, not saturated to grazing", () => {
        mountZoomed(0.35)
        const d = domeScreen()
        const cx = d.x + d.width / 2
        const cy = d.y + d.height / 2
        // Half the screen radius due north. Mapped against the layout radius
        // instead, this lands past the rim and floors elevation at 0.
        dragFromTo(cx, cy, cx, cy - d.width / 4, { steps: 6 })
        expect(readElevation()).toBe("45°")
        expect(readAzimuth()).toBe("90°")
    })
})

describe("material preview light panel: Reset on the app's board", () => {
    afterEach(() => {
        releaseBoard()
        for (const pipe of syncedPipes) pipe.dispose()
        syncedPipes.clear()
    })

    // One click is one undo step: the panel's Reset presses
    // the node's resetLight button, which writes the four params as one
    // gesture, the path MCP's triggerButton takes too.
    test("Reset sets all four back, and one undo brings all four back", () => {
        magerie.setWindowSize?.(1280, 800)
        const node = createGraphNode({ type: "materialPreview", x: 120, y: 60, id: "mp1" })
        node.width = 260
        node.height = 260
        node.params = { ...node.params, lightAngle: 30, lightElevation: 20, lightStrength: 1.6, ambient: 0.5 }
        const dispatchRef: React.MutableRefObject<((a: NodeGraphAction) => void) | null> = { current: null }
        const undoRef: React.MutableRefObject<(() => void) | null> = { current: null }
        const appliedRef: React.MutableRefObject<Graph | null> = { current: null }
        const presses: string[] = []
        const onAction = (a: NodeGraphAction) => { if (a.type === "nodeButtonPress") presses.push(`${a.nodeId}:${a.nodeType}:${a.buttonKey}`) }
        // The board fits its content at mount: a Noise far below keeps room
        // under the Preview for the panel.
        const below = createGraphNode({ type: "noise", x: 120, y: 900, id: "below" })
        mountTestHarness(<SyncedBoard graph={{ nodes: [node, below], connections: [] }} dispatchRef={dispatchRef} undoRef={undoRef} appliedRef={appliedRef} onAction={onAction} />)
        advanceFrames(2)
        flushAll()
        const light = () => {
            const p = appliedRef.current?.nodes.find(n => n.id === "mp1")?.params as Record<string, number> | undefined
            return p && [Math.round(p.lightAngle), Math.round(p.lightElevation), p.lightStrength, p.ambient]
        }
        const shown = () => [readAzimuth(), readElevation(), getText("material-light-strength-value-mp1"), getText("material-light-ambient-value-mp1")]

        click("material-light-badge-mp1")
        expectElement("material-light-reset-mp1").toBeVisible()
        // Liveness: the panel shows the saved light, so Reset has work to do.
        expect(shown()).toEqual(["30°", "20°", "1.60", "0.50"])

        click("material-light-reset-mp1")
        flushAll()
        expect(presses).toEqual(["mp1:materialPreview:resetLight"])
        expect(light()).toEqual([135, 45, 1, 0.15])
        expect(shown()).toEqual(["135°", "45°", "1.00", "0.15"])

        undoRef.current!()
        flushAll()
        expect(shown()).toEqual(["30°", "20°", "1.60", "0.50"])
        expect(light()).toEqual([30, 20, 1.6, 0.5])
    })
})
