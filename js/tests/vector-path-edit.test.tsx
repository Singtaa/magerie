// Path editing tests (#350 Phase 2).
// Covers VectorEditOverlay: select a path, drag anchors/handles to reshape
// (smooth-handle mirroring), single-undo per gesture, delete + deselect, and
// the updateVectorPath / removeVectorPath reducer cases + undo/redo.

import React, { useCallback } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    elementExists,
    click,
    pressKey,
    getRect,
    getText,
    expectElement,
    auditLayout,
    pointerSequence,
    primaryModifier,
} from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { withAppProviders } from "./framework/providers"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { VectorPath } from "../src/graph-model"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

interface ActionLog {
    actions: NodeGraphAction[]
}

function graphWithPaths(paths: VectorPath[]): Graph {
    return { nodes: [], connections: [], annotations: { strokes: [], paths } }
}

// A straight 2-anchor line (no handles) for selection / anchor-drag / delete.
function lineSeed(): VectorPath {
    return {
        id: "line-1",
        anchors: [
            { x: 200, y: 200, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 320, y: 200, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: false,
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
    }
}

// A smooth 3-anchor horizontal path; anchor 1 is smooth (no corner flag) with
// collinear in/out handles, for the handle-mirror test.
function smoothSeed(): VectorPath {
    return {
        id: "smooth-1",
        anchors: [
            { x: 200, y: 300, inDx: 0, inDy: 0, outDx: 40, outDy: 0 },
            { x: 300, y: 300, inDx: -40, inDy: 0, outDx: 40, outDy: 0 },
            { x: 400, y: 300, inDx: -40, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: false,
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
    }
}

function PathEditHarness({
    seedPaths,
    log,
    tool = "pointer",
    initialViewport,
}: {
    seedPaths: VectorPath[]
    log?: ActionLog
    tool?: "pointer" | "path"
    initialViewport?: { x: number; y: number; scale: number }
}) {
    const { graph, handleAction, undo } = useGraphActions(graphWithPaths(seedPaths))
    const onAction = useCallback((a: NodeGraphAction) => {
        if (log) log.actions.push(a)
        handleAction(a)
    }, [handleAction, log])

    const paths = graph.annotations?.paths ?? []
    const p0 = paths[0]
    const a0 = p0?.anchors[0]
    const a1 = p0?.anchors[1]

    return (
        <View testID="edit-root" style={{ width: 800, height: 600, backgroundColor: "#101020" }}>
            <NodeGraph initialGraph={graph} onAction={onAction} activeDesignTool={tool} initialViewport={initialViewport} />
            <Text testID="dbg-path-count" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(paths.length)}</Text>
            <Text testID="dbg-a0x" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(a0?.x ?? "")}</Text>
            <Text testID="dbg-a0y" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(a0?.y ?? "")}</Text>
            <Text testID="dbg-a1-outdy" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(a1?.outDy ?? "")}</Text>
            <Text testID="dbg-a1-indy" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(a1?.inDy ?? "")}</Text>
            <Text testID="dbg-a1-mirror" style={{ position: "absolute", left: -9999, top: -9999 }}>{a1?.corner ? "none" : a1?.mirror ?? "angleLength"}</Text>
            <Pressable testID="undo-btn" style={{ position: "absolute", top: 0, left: 0, width: 40, height: 20 }} onPress={undo}>
                <Text>undo</Text>
            </Pressable>
        </View>
    )
}

function mountEdit(props: { seedPaths: VectorPath[]; log?: ActionLog; tool?: "pointer" | "path"; initialViewport?: { x: number; y: number; scale: number } }): void {
    // withAppProviders supplies Theme + Command + Keybindings (so useShortcut
    // for Delete/Escape works); Settings + Tooltip are what NodeGraph needs.
    mountTestHarness(
        withAppProviders(
            <SettingsProvider>
                <TooltipProvider>
                    <PathEditHarness {...props} />
                </TooltipProvider>
            </SettingsProvider>,
        ),
    )
}

function clickAt(x: number, y: number): void {
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
}

function dragFromTo(x0: number, y0: number, x1: number, y1: number): void {
    pointerSequence([
        { type: "down", x: x0, y: y0 },
        { type: "move", x: x1, y: y1 },
        { type: "up", x: x1, y: y1 },
    ])
}

// Selection + chrome

describe("VectorEditOverlay - selection", () => {
    test("clicking a path in Pointer mode shows its anchor chrome", () => {
        mountEdit({ seedPaths: [lineSeed()] })
        advanceFrames(2)

        expect(elementExists("vector-anchor-0")).toBe(false)
        clickAt(260, 200) // on the line stroke
        advanceFrames(2)

        expect(elementExists("vector-anchor-0")).toBe(true)
        expect(elementExists("vector-anchor-1")).toBe(true)
    })

    test("no chrome in Path (draw) mode - committed paths are not pickable", () => {
        mountEdit({ seedPaths: [lineSeed()], tool: "path" })
        advanceFrames(2)
        clickAt(260, 200)
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(false)
    })

    test("Escape deselects (chrome disappears)", () => {
        mountEdit({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, 200)
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(true)

        pressKey("Escape", "Escape")
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(false)
    })
})

// One-motion move of a committed path (press-drag, no select-first)

describe("VectorEditOverlay - one-motion committed-path move", () => {
    test("press-drag on a committed path moves it in a single gesture", () => {
        const log: ActionLog = { actions: [] }
        mountEdit({ seedPaths: [lineSeed()], log })
        advanceFrames(2)

        // Nothing selected; one press-drag on the stroke both moves AND selects.
        expect(elementExists("vector-anchor-0")).toBe(false)
        dragFromTo(260, 200, 360, 300) // delta +100, +100
        advanceFrames(2)

        // Anchor 0 moved 200,200 -> 300,300 (no prior select gesture).
        expect(getText("dbg-a0x")).toBe("300")
        expect(getText("dbg-a0y")).toBe("300")
        // And it ends up selected (edit chrome shows).
        expect(elementExists("vector-anchor-0")).toBe(true)
        // One commit (the live drag frames are commit:false).
        const commits = log.actions.filter(a => a.type === "updateVectorPath")
        expect(commits.length).toBeGreaterThanOrEqual(1)
    })

    test("a tap (no movement) selects without moving", () => {
        mountEdit({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, 200)
        advanceFrames(2)
        expect(getText("dbg-a0x")).toBe("200") // unchanged
        expect(elementExists("vector-anchor-0")).toBe(true) // selected
    })
})

// Anchor drag

describe("VectorEditOverlay - anchor drag", () => {
    test("dragging an anchor moves it and records one undo entry", () => {
        const log: ActionLog = { actions: [] }
        mountEdit({ seedPaths: [lineSeed()], log })
        advanceFrames(2)

        clickAt(260, 200)
        advanceFrames(2)
        expect(getText("dbg-a0x")).toBe("200")

        // Grab anchor 0 at (200,200), drag by (+50, +60).
        dragFromTo(200, 200, 250, 260)
        advanceFrames(2)

        expect(getText("dbg-a0x")).toBe("250")
        expect(getText("dbg-a0y")).toBe("260")

        // Exactly one undoable updateVectorPath (the live preview does not emit).
        const edits = log.actions.filter(a => a.type === "updateVectorPath")
        expect(edits).toHaveLength(1)
    })

    test("anchor drag tracks the cursor at 2x zoom (screen delta / scale)", () => {
        // Regression: the chrome lives in the scaled world layer, so the drag
        // must convert SCREEN delta to world delta by dividing by viewportScale.
        // The old containerX -> screenToWorld path moved at the wrong rate here.
        mountEdit({ seedPaths: [lineSeed()], initialViewport: { x: 0, y: 0, scale: 2 } })
        advanceFrames(2)

        // Select via a box-select over the whole board (robust regardless of the
        // path's exact on-screen position); start below the undo button.
        pointerSequence([
            { type: "down", x: 60, y: 60 },
            { type: "move", x: 400, y: 400 },
            { type: "up", x: 790, y: 590 },
        ])
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(true)

        // Drag anchor 0 by a SCREEN delta of (+100, +120); at 2x the world delta
        // must be exactly half: anchor 0 (200,200) -> (250,260).
        const ar = getRect("vector-anchor-0")
        const cx = ar.x + ar.width / 2
        const cy = ar.y + ar.height / 2
        dragFromTo(cx, cy, cx + 100, cy + 120)
        advanceFrames(2)

        expect(getText("dbg-a0x")).toBe("250")
        expect(getText("dbg-a0y")).toBe("260")
    })

    test("undo restores the dragged anchor", () => {
        mountEdit({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, 200)
        advanceFrames(2)
        dragFromTo(200, 200, 250, 260)
        advanceFrames(2)
        expect(getText("dbg-a0y")).toBe("260")

        click("undo-btn")
        advanceFrames(2)
        expect(getText("dbg-a0y")).toBe("200")
    })
})

// Box-select + single-render (feedback fixes)

describe("VectorEditOverlay - box-select + single render", () => {
    test("a marquee over a path selects it for editing", () => {
        mountEdit({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(false)

        // Drag a marquee on empty background that covers the line at y=200.
        pointerSequence([
            { type: "down", x: 150, y: 150 },
            { type: "move", x: 250, y: 200 },
            { type: "move", x: 360, y: 260 },
            { type: "up", x: 360, y: 260 },
        ])
        advanceFrames(2)

        expect(elementExists("vector-anchor-0")).toBe(true)
    })

    test("the selected path renders once (edit overlay, not the committed layer)", () => {
        mountEdit({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        // Unselected: committed path present, no edit body.
        expect(elementExists("vector-path-line-1")).toBe(true)
        expect(elementExists("vector-body")).toBe(false)

        clickAt(260, 200)
        advanceFrames(2)
        // Selected: committed render skipped (no double image), edit body shown.
        expect(elementExists("vector-path-line-1")).toBe(false)
        expect(elementExists("vector-body")).toBe(true)
    })
})

// Multi-select (box-select over several paths)

// A second straight line below line-1 (y=320) so a single marquee can cover
// both. Disjoint from line-1 (y=200) so each gets its own selection box.
function secondLineSeed(): VectorPath {
    return {
        id: "line-2",
        anchors: [
            { x: 200, y: 320, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 320, y: 320, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: false,
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
    }
}

describe("VectorEditOverlay - multi-select via box-select", () => {
    test("a marquee over two paths selects BOTH (highlight, no edit chrome)", () => {
        mountEdit({ seedPaths: [lineSeed(), secondLineSeed()] })
        advanceFrames(2)

        // Marquee from empty background (above both lines) down past line-2.
        pointerSequence([
            { type: "down", x: 150, y: 150 },
            { type: "move", x: 260, y: 260 },
            { type: "move", x: 360, y: 380 },
            { type: "up", x: 360, y: 380 },
        ])
        advanceFrames(2)

        // Both paths show a dashed selection highlight...
        expect(elementExists("vector-path-selection-line-1")).toBe(true)
        expect(elementExists("vector-path-selection-line-2")).toBe(true)
        // ...and BOTH committed strokes still render (none skipped for editing).
        expect(elementExists("vector-path-line-1")).toBe(true)
        expect(elementExists("vector-path-line-2")).toBe(true)
        // No single-path edit chrome when more than one is selected.
        expect(elementExists("vector-anchor-0")).toBe(false)
        expect(elementExists("vector-body")).toBe(false)
    })

    test("clicking one path collapses a multi-selection down to single-edit", () => {
        mountEdit({ seedPaths: [lineSeed(), secondLineSeed()] })
        advanceFrames(2)

        // Select both via marquee.
        pointerSequence([
            { type: "down", x: 150, y: 150 },
            { type: "move", x: 260, y: 260 },
            { type: "move", x: 360, y: 380 },
            { type: "up", x: 360, y: 380 },
        ])
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(false)

        // Click line-1 → single selection → edit chrome, no leftover highlights.
        clickAt(260, 200)
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(true)
        expect(elementExists("vector-body")).toBe(true)
        expect(elementExists("vector-path-selection-line-1")).toBe(false)
        expect(elementExists("vector-path-selection-line-2")).toBe(false)
    })

    test("Delete removes EVERY box-selected path in one undo entry", () => {
        const log: ActionLog = { actions: [] }
        mountEdit({ seedPaths: [lineSeed(), secondLineSeed()], log })
        advanceFrames(2)
        expect(getText("dbg-path-count")).toBe("2")

        // Box-select both, then Delete.
        pointerSequence([
            { type: "down", x: 150, y: 150 },
            { type: "move", x: 260, y: 260 },
            { type: "move", x: 360, y: 380 },
            { type: "up", x: 360, y: 380 },
        ])
        advanceFrames(2)
        pressKey("Delete", "Delete")
        advanceFrames(2)

        expect(getText("dbg-path-count")).toBe("0")
        const removed = log.actions.filter(
            (a): a is Extract<NodeGraphAction, { type: "removeVectorPaths" }> => a.type === "removeVectorPaths",
        )
        expect(removed).toHaveLength(1)
        expect(removed[0].pathIds.length).toBe(2)
    })

    test("undo restores all paths deleted by a multi-select Delete", () => {
        mountEdit({ seedPaths: [lineSeed(), secondLineSeed()] })
        advanceFrames(2)

        pointerSequence([
            { type: "down", x: 150, y: 150 },
            { type: "move", x: 260, y: 260 },
            { type: "move", x: 360, y: 380 },
            { type: "up", x: 360, y: 380 },
        ])
        advanceFrames(2)
        pressKey("Delete", "Delete")
        advanceFrames(2)
        expect(getText("dbg-path-count")).toBe("0")

        click("undo-btn")
        advanceFrames(2)
        expect(getText("dbg-path-count")).toBe("2")
    })
})

// Alt-drag breaks a smooth handle pair (independent handles)

describe("VectorEditOverlay - break handle pair", () => {
    test("Alt-dragging a smooth out-handle does NOT mirror the in-handle", () => {
        mountEdit({ seedPaths: [smoothSeed()] })
        advanceFrames(2)
        clickAt(250, 300)
        advanceFrames(2)

        const ALT = magerie.Modifier.Alt
        // anchor 1 out-handle dot at (340,300); Alt-drag up to (340,260).
        pointerSequence([
            { type: "down", x: 340, y: 300, modifiers: ALT },
            { type: "move", x: 340, y: 260, modifiers: ALT },
            { type: "up", x: 340, y: 260, modifiers: ALT },
        ])
        advanceFrames(2)

        // out moved to -40; in stays at its original 0 (broken, not mirrored).
        expect(getText("dbg-a1-outdy")).toBe("-40")
        expect(getText("dbg-a1-indy")).toBe("0")
    })
})

// Whole-path move (drag the body)

describe("VectorEditOverlay - whole-path move", () => {
    test("dragging the path body translates every anchor (one undo entry)", () => {
        const log: ActionLog = { actions: [] }
        mountEdit({ seedPaths: [lineSeed()], log })
        advanceFrames(2)

        clickAt(260, 200) // select (no body yet -> hits the path)
        advanceFrames(2)
        expect(elementExists("vector-body")).toBe(true)

        // Grab the body on the outline at (260,200) and move by (+40,+30).
        dragFromTo(260, 200, 300, 230)
        advanceFrames(2)

        // Anchor 0 was (200,200) -> (240,230).
        expect(getText("dbg-a0x")).toBe("240")
        expect(getText("dbg-a0y")).toBe("230")
        expect(log.actions.filter(a => a.type === "updateVectorPath")).toHaveLength(1)
    })
})

// Handle drag (smooth mirroring)

describe("VectorEditOverlay - handle drag", () => {
    test("dragging a smooth anchor's out-handle mirrors the in-handle", () => {
        mountEdit({ seedPaths: [smoothSeed()] })
        advanceFrames(2)

        clickAt(250, 300) // select the smooth path
        advanceFrames(2)
        expect(elementExists("vector-handle-1-out")).toBe(true)

        // anchor 1 is at (300,300); its out-handle dot is at (340,300).
        // Drag it up to (340,260): outDy -> -40, and (smooth) inDy mirrors -> +40.
        dragFromTo(340, 300, 340, 260)
        advanceFrames(2)

        expect(getText("dbg-a1-outdy")).toBe("-40")
        expect(getText("dbg-a1-indy")).toBe("40")
    })
})

describe("VectorEditOverlay - handle mirroring per point (Figma)", () => {
    test("a broken pair stays broken under a plain drag", () => {
        const seed = smoothSeed()
        seed.anchors[1] = { ...seed.anchors[1], corner: true }
        mountEdit({ seedPaths: [seed] })
        advanceFrames(2)
        clickAt(250, 300)
        advanceFrames(2)
        dragFromTo(340, 300, 340, 260)
        advanceFrames(2)
        expect(getText("dbg-a1-outdy")).toBe("-40")
        expect(getText("dbg-a1-indy")).toBe("0")
    })

    test("angle mirroring turns the other handle and keeps its length", () => {
        const seed = smoothSeed()
        seed.anchors[1] = { ...seed.anchors[1], inDx: -20, mirror: "angle" }
        mountEdit({ seedPaths: [seed] })
        advanceFrames(2)
        clickAt(250, 300)
        advanceFrames(2)
        // out (40, 0) -> (0, -40): in turns to (0, 20).
        dragFromTo(340, 300, 300, 260)
        advanceFrames(2)
        expect(getText("dbg-a1-outdy")).toBe("-40")
        expect(getText("dbg-a1-indy")).toBe("20")
    })
})

describe("VectorEditOverlay - the Point chip sets the selected point's mirroring", () => {
    test("shows with a point selected; None breaks the pair", () => {
        mountEdit({ seedPaths: [smoothSeed()] })
        advanceFrames(2)
        clickAt(250, 300)
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(true)
        expect(elementExists("vector-fmt-point")).toBe(false)
        clickAt(300, 300)
        advanceFrames(2)
        expectElement("vector-fmt-point").toBeVisible()
        expectElement("vector-fmt-point").toBeInsideOf("vector-style-toolbar")
        click("vector-fmt-point")
        advanceFrames(2)
        expectElement("vector-point-panel").toBeVisible()
        for (const m of ["none", "angle", "angleLength"]) expectElement(`vector-mirror-${m}`).toBeInsideOf("vector-point-panel")
        expect(auditLayout("vector-point-panel").filter(i => i.severity === "error")).toHaveLength(0)
        expect(getText("dbg-a1-mirror")).toBe("angleLength")
        click("vector-mirror-none")
        advanceFrames(2)
        expect(getText("dbg-a1-mirror")).toBe("none")
        // Closed, so the backdrop is gone; then a plain drag moves one handle.
        click("vector-fmt-point")
        advanceFrames(2)
        dragFromTo(340, 300, 340, 260)
        advanceFrames(2)
        expect([getText("dbg-a1-outdy"), getText("dbg-a1-indy")]).toEqual(["-40", "0"])
    })
})

describe("VectorEditOverlay - bend (Cmd-drag a segment)", () => {
    const CMD = primaryModifier()

    test("the grabbed spot follows the pointer; the anchors stay; one undo entry", () => {
        const log: ActionLog = { actions: [] }
        mountEdit({ seedPaths: [lineSeed()], log })
        advanceFrames(2)
        clickAt(260, 200)
        advanceFrames(2)
        expect(elementExists("vector-body")).toBe(true)
        const before = log.actions.length
        // Midpoint (t = 0.5) up 30: both inner handles move 30 / (3 * 0.25) = 40.
        pointerSequence([
            { type: "down", x: 260, y: 200, modifiers: CMD }, { type: "move", x: 260, y: 185, modifiers: CMD },
            { type: "move", x: 260, y: 170, modifiers: CMD }, { type: "up", x: 260, y: 170, modifiers: CMD },
        ])
        advanceFrames(2)
        expect([getText("dbg-a0x"), getText("dbg-a0y"), getText("dbg-a1-indy")]).toEqual(["200", "200", "-40"])
        expect(log.actions.slice(before).filter(a => a.type === "updateVectorPath")).toHaveLength(1)
    })
})

// Delete

describe("VectorEditOverlay - delete", () => {
    test("Delete removes the selected path", () => {
        const log: ActionLog = { actions: [] }
        mountEdit({ seedPaths: [lineSeed()], log })
        advanceFrames(2)
        expect(getText("dbg-path-count")).toBe("1")

        clickAt(260, 200)
        advanceFrames(2)
        pressKey("Delete", "Delete")
        advanceFrames(2)

        expect(getText("dbg-path-count")).toBe("0")
        expect(log.actions.filter(a => a.type === "removeVectorPath")).toHaveLength(1)
        expect(elementExists("vector-anchor-0")).toBe(false)
    })
})
