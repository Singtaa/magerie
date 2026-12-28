// Lasso tool tests — Phase 2 freeform.
//
// Covers:
//   - Pure selectionState helpers (emptySelection, applySelection,
//     clearSelection, hasSelection, opTypeFromModifiers,
//     resolveSelectionPolylines)
//   - LassoOverlay rendering: input layer mounts; cursor crosshair when active
//   - Drawing flow: drag commits onSelectionCommit with a polygon
//   - Click-without-drag is dropped (< 3 points)
//   - Preview Path appears during the drag
//   - Marching ants render after commit
//   - Inactive tool ignores pointer events

import React, { useCallback, useState } from "react"
import { View, Text } from "magerie-react"
import { useSharedValue } from "../src/animation"
import {
    LassoOverlay,
    emptySelection,
    applySelection,
    clearSelection,
    hasSelection,
    opTypeFromModifiers,
    trimClosingDuplicates,
    resolveSelectionPolylines,
    translateSelection,
    transformSelection,
    type Selection,
    type SelectionOp,
} from "../src/lasso"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    flushAll,
    elementExists,
    mountTestHarness,
    mountWithProviders,
    getText,
    primaryModifier,
    pointerSequence,
} from "./framework"

// Pure helpers

describe("Lasso - selectionState", () => {
    test("emptySelection has no ops and version 0", () => {
        const sel = emptySelection()
        expect(sel.ops).toHaveLength(0)
        expect(sel.version).toBe(0)
    })

    test("applySelection with replace resets the ops list", () => {
        let sel: Selection | null = null
        sel = applySelection(sel, {
            type: "replace",
            polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
        })
        sel = applySelection(sel, {
            type: "replace",
            polygon: [{ x: 5, y: 5 }, { x: 25, y: 5 }, { x: 25, y: 25 }],
        })
        expect(sel.ops).toHaveLength(1)
        expect(sel.ops[0].polygon[0]).toEqual({ x: 5, y: 5 })
        expect(sel.version).toBe(2)
    })

    test("applySelection with union appends to the ops list", () => {
        let sel: Selection | null = null
        sel = applySelection(sel, {
            type: "replace",
            polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
        })
        sel = applySelection(sel, {
            type: "union",
            polygon: [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }],
        })
        expect(sel.ops).toHaveLength(2)
        expect(sel.ops[0].type).toBe("replace")
        expect(sel.ops[1].type).toBe("union")
    })

    test("clearSelection returns null", () => {
        const sel = applySelection(null, {
            type: "replace",
            polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
        })
        expect(clearSelection(sel)).toBeNull()
    })

    test("hasSelection requires at least one op with >= 3 vertices", () => {
        expect(hasSelection(null)).toBe(false)
        expect(hasSelection({ ops: [], version: 0 })).toBe(false)
        expect(hasSelection({
            ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }],
            version: 1,
        })).toBe(false)
        expect(hasSelection({
            ops: [{
                type: "replace",
                polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }],
            }],
            version: 1,
        })).toBe(true)
    })

    test("trimClosingDuplicates drops trailing samples near the start", () => {
        const trimmed = trimClosingDuplicates([
            { x: 100, y: 100 },
            { x: 200, y: 100 },
            { x: 200, y: 200 },
            { x: 100.1, y: 100.1 }, // < 0.5px from start → dropped
            { x: 100.05, y: 100.05 }, // also dropped
        ])
        expect(trimmed).toHaveLength(3)
    })

    test("trimClosingDuplicates keeps a clearly-distinct end point", () => {
        const trimmed = trimClosingDuplicates([
            { x: 0, y: 0 },
            { x: 10, y: 0 },
            { x: 10, y: 10 },
            { x: 5, y: 5 },
        ])
        expect(trimmed).toHaveLength(4)
    })

    test("rasterizeSelectionMask — returns null for null/empty selections", () => {
        // Imported lazily to keep this block focused on selectionState.
        const { rasterizeSelectionMask } = require("../src/lasso") as typeof import("../src/lasso")
        expect(rasterizeSelectionMask(null)).toBeNull()
        expect(rasterizeSelectionMask({ ops: [], version: 0 })).toBeNull()
        expect(rasterizeSelectionMask({
            ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }], // < 3 verts
            version: 1,
        })).toBeNull()
    })

    test("rasterizeSelectionMask — produces a mask covering the selection bbox", () => {
        const { rasterizeSelectionMask } = require("../src/lasso") as typeof import("../src/lasso")
        const sel: Selection = {
            ops: [{
                type: "replace",
                polygon: [
                    { x: 0, y: 0 },
                    { x: 100, y: 0 },
                    { x: 100, y: 50 },
                    { x: 0, y: 50 },
                ],
            }],
            version: 1,
        }
        const m = rasterizeSelectionMask(sel)!
        expect(m).not.toBeNull()
        expect(m.w).toBeGreaterThan(0)
        expect(m.h).toBeGreaterThan(0)
        expect(m.mask.length).toBe(m.w * m.h)
        // Origin is shifted 1px (in world units) up-and-left for the AA margin.
        const margin = 1 / m.pxPerUnit
        expect(m.originX).toBeCloseTo(-margin, 5)
        expect(m.originY).toBeCloseTo(-margin, 5)
    })

    test("isInsideSelectionMask — inside / outside / off-mask sampling", () => {
        const { rasterizeSelectionMask, isInsideSelectionMask } =
            require("../src/lasso") as typeof import("../src/lasso")
        const sel: Selection = {
            ops: [{
                type: "replace",
                polygon: [
                    { x: 0, y: 0 },
                    { x: 100, y: 0 },
                    { x: 100, y: 100 },
                    { x: 0, y: 100 },
                ],
            }],
            version: 1,
        }
        const m = rasterizeSelectionMask(sel)!

        // Center of the rect — solidly inside.
        expect(isInsideSelectionMask(m, 50, 50)).toBe(true)
        // Outside the rect's world bbox — far outside the mask.
        expect(isInsideSelectionMask(m, -50, -50)).toBe(false)
        expect(isInsideSelectionMask(m, 200, 200)).toBe(false)
        // Just inside near a corner.
        expect(isInsideSelectionMask(m, 5, 5)).toBe(true)
        // Just outside the rect (still within the AA-margin mask region).
        expect(isInsideSelectionMask(m, 110, 50)).toBe(false)
    })

    test("isInsideSelectionMask — respects compound boolean ops", () => {
        const { rasterizeSelectionMask, isInsideSelectionMask } =
            require("../src/lasso") as typeof import("../src/lasso")
        // Big rect minus a small inner rect → donut-ish shape.
        const sel: Selection = {
            ops: [
                { type: "replace", polygon: [
                    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
                ]},
                { type: "subtract", polygon: [
                    { x: 40, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 60 }, { x: 40, y: 60 },
                ]},
            ],
            version: 2,
        }
        const m = rasterizeSelectionMask(sel)!
        // Outer ring — inside.
        expect(isInsideSelectionMask(m, 10, 10)).toBe(true)
        expect(isInsideSelectionMask(m, 90, 90)).toBe(true)
        // Hole — outside.
        expect(isInsideSelectionMask(m, 50, 50)).toBe(false)
    })

    test("opTypeFromModifiers — shift = union, ctrl = subtract", () => {
        expect(opTypeFromModifiers({})).toBe("replace")
        expect(opTypeFromModifiers({ shiftKey: true })).toBe("union")
        expect(opTypeFromModifiers({ ctrlKey: true })).toBe("subtract")
        // Ctrl wins over Shift — destructive intent is more specific.
        expect(opTypeFromModifiers({ shiftKey: true, ctrlKey: true })).toBe("subtract")
        // Other modifiers (cmd, alt) are ignored — fall through to replace.
        expect(opTypeFromModifiers({} as { shiftKey?: boolean; ctrlKey?: boolean })).toBe("replace")
    })

    test("resolveSelectionPolylines returns one closed polyline per op (Phase 2)", () => {
        const sel: Selection = {
            ops: [
                {
                    type: "replace",
                    polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
                },
            ],
            version: 1,
        }
        const polys = resolveSelectionPolylines(sel)
        expect(polys).toHaveLength(1)
        expect(polys[0].closed).toBe(true)
        expect(polys[0].points).toHaveLength(3)
    })

    test("resolveSelectionPolylines skips ops with < 3 vertices", () => {
        const sel: Selection = {
            ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }],
            version: 1,
        }
        expect(resolveSelectionPolylines(sel)).toHaveLength(0)
    })

    test("resolveSelectionPolylines handles null", () => {
        expect(resolveSelectionPolylines(null)).toHaveLength(0)
    })

    test("translateSelection: shifts every vertex and bumps version", () => {
        const sel = applySelection(null, {
            type: "replace",
            polygon: [{ x: 5, y: 10 }, { x: 15, y: 10 }, { x: 15, y: 20 }],
        })
        const moved = translateSelection(sel, 100, -5)
        expect(moved.version).toBe(sel.version + 1)
        expect(moved.ops[0].polygon[0]).toEqual({ x: 105, y: 5 })
        expect(moved.ops[0].polygon[1]).toEqual({ x: 115, y: 5 })
        expect(moved.ops[0].polygon[2]).toEqual({ x: 115, y: 15 })
    })

    test("transformSelection: applies the callback to every vertex", () => {
        const sel: Selection = {
            ops: [{
                type: "replace",
                polygon: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }],
            }],
            version: 3,
        }
        // Scale by 2x, translate by (10, 20).
        const out = transformSelection(sel, p => ({ x: p.x * 2 + 10, y: p.y * 2 + 20 }))
        expect(out.version).toBe(4)
        expect(out.ops[0].polygon).toEqual([
            { x: 10, y: 20 },
            { x: 14, y: 20 },
            { x: 14, y: 24 },
            { x: 10, y: 24 },
        ])
    })
})

// LassoOverlay harness

interface CommitLog {
    ops: SelectionOp[]
}

function LassoHarness({
    active,
    mode = "freeform",
    log,
}: {
    active: boolean
    mode?: "freeform" | "rect"
    log?: CommitLog
}) {
    const viewportX = useSharedValue(0)
    const viewportY = useSharedValue(0)
    const viewportScale = useSharedValue(1)
    const [selection, setSelection] = useState<Selection | null>(null)

    const onSelectionCommit = useCallback((op: SelectionOp) => {
        if (log) log.ops.push(op)
        setSelection(prev => applySelection(prev, op))
    }, [log])

    // Identity transform — the harness uses screen coords as world coords.
    const screenToWorld = useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])

    const polylines = resolveSelectionPolylines(selection)
    const lastPoly = selection?.ops[0]?.polygon
    return (
        <View
            testID="lasso-harness-root"
            style={{ width: 600, height: 400, backgroundColor: "#101020" }}
        >
            <LassoOverlay
                active={active}
                mode={mode}
                antsPolylines={polylines}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                screenToWorld={screenToWorld}
                onSelectionCommit={onSelectionCommit}
            />
            <Text
                testID="debug-op-count"
                style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}
            >
                {String(selection?.ops.length ?? 0)}
            </Text>
            <Text
                testID="debug-poly-len"
                style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}
            >
                {String(selection?.ops[0]?.polygon.length ?? 0)}
            </Text>
            <Text
                testID="debug-poly-first-x"
                style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}
            >
                {String(selection?.ops[0]?.polygon[0]?.x ?? 0)}
            </Text>
            <Text
                testID="debug-poly-corners"
                style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}
            >
                {lastPoly ? lastPoly.map(p => `${p.x},${p.y}`).join("|") : ""}
            </Text>
        </View>
    )
}

function dragLasso(points: ReadonlyArray<[number, number]>): void {
    if (points.length === 0) return
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }], { flush: "none" })
    for (let i = 1; i < points.length; ++i) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }], { flush: "none" })
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
}

// Layer rendering

describe("LassoOverlay - Layers", () => {
    test("input + overlay layers mount when active", () => {
        mountTestHarness(<LassoHarness active={true} />)
        advanceFrames(2)
        expect(elementExists("lasso-input-layer")).toBe(true)
        expect(elementExists("lasso-overlay-layer")).toBe(true)
    })

    test("input layer also mounts when inactive (just non-interactive)", () => {
        mountTestHarness(<LassoHarness active={false} />)
        advanceFrames(2)
        expect(elementExists("lasso-input-layer")).toBe(true)
    })

    test("no marching ants when there is no selection", () => {
        mountTestHarness(<LassoHarness active={true} />)
        advanceFrames(2)
        expect(elementExists("lasso-ants-underlay")).toBe(false)
        expect(elementExists("lasso-ants-dashed")).toBe(false)
    })

    test("no preview Path before any drag", () => {
        mountTestHarness(<LassoHarness active={true} />)
        advanceFrames(2)
        expect(elementExists("lasso-preview")).toBe(false)
    })
})

// Drawing

describe("LassoOverlay - Drawing", () => {
    let log: CommitLog
    beforeEach(() => {
        log = { ops: [] }
    })

    test("a multi-point drag commits a replace op", () => {
        mountTestHarness(<LassoHarness active={true} log={log} />)
        advanceFrames(2)

        dragLasso([[100, 100], [200, 100], [200, 200], [100, 200], [100, 100]])
        advanceFrames(2)

        expect(log.ops).toHaveLength(1)
        expect(log.ops[0].type).toBe("replace")
        // After trim of the trailing point that returned to start, polygon
        // should still have 4+ vertices.
        expect(log.ops[0].polygon.length).toBeGreaterThanOrEqual(3)
        expect(getText("debug-op-count")).toBe("1")
    })

    test("first sampled point lands in world coords (identity transform)", () => {
        mountTestHarness(<LassoHarness active={true} />)
        advanceFrames(2)

        dragLasso([[150, 180], [200, 180], [200, 220], [150, 220]])
        advanceFrames(2)

        expect(getText("debug-poly-first-x")).toBe("150")
    })

    test("after commit, marching ants render and preview disappears", () => {
        mountTestHarness(<LassoHarness active={true} />)
        advanceFrames(2)

        dragLasso([[100, 100], [220, 100], [220, 200], [100, 200]])
        advanceFrames(2)

        expect(elementExists("lasso-ants-underlay")).toBe(true)
        expect(elementExists("lasso-ants-dashed")).toBe(true)
        expect(elementExists("lasso-preview")).toBe(false)
    })

    test("click without drag is dropped (< 3 points)", () => {
        mountTestHarness(<LassoHarness active={true} log={log} />)
        advanceFrames(2)

        pointerSequence([
            { type: "down", x: 200, y: 150 },
            { type: "up", x: 200, y: 150 },
        ])
        advanceFrames(2)

        expect(log.ops).toHaveLength(0)
        expect(getText("debug-op-count")).toBe("0")
    })

    test("preview Path is visible mid-drag (before pointerUp)", () => {
        mountTestHarness(<LassoHarness active={true} />)
        advanceFrames(2)

        pointerSequence([
            { type: "down", x: 100, y: 100 },
            { type: "move", x: 150, y: 120 },
            { type: "move", x: 200, y: 150 },
            { type: "move", x: 220, y: 200 },
        ])
        advanceFrames(1)

        expect(elementExists("lasso-preview")).toBe(true)
        expect(elementExists("lasso-preview-underlay")).toBe(true)

        // Ants shouldn't render until commit.
        expect(elementExists("lasso-ants-underlay")).toBe(false)

        // Finish so we don't leak pointer capture into later tests.
        pointerSequence([{ type: "up", x: 220, y: 200 }])
    })

    test("inactive tool ignores pointer events — no commit", () => {
        mountTestHarness(<LassoHarness active={false} log={log} />)
        advanceFrames(2)

        dragLasso([[100, 100], [200, 100], [200, 200], [100, 200]])
        advanceFrames(2)

        expect(log.ops).toHaveLength(0)
        expect(getText("debug-op-count")).toBe("0")
    })
})

// Rect mode

describe("LassoOverlay - Rect mode", () => {
    let log: CommitLog
    beforeEach(() => {
        log = { ops: [] }
    })

    test("a drag commits a 4-vertex axis-aligned rectangle", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" log={log} />)
        advanceFrames(2)

        // Drag from (100,80) to (300,200). The committed polygon should be
        // exactly four corners — not interpolated samples.
        dragLasso([[100, 80], [200, 140], [300, 200]])
        advanceFrames(2)

        expect(log.ops).toHaveLength(1)
        expect(log.ops[0].type).toBe("replace")
        expect(log.ops[0].polygon).toHaveLength(4)

        // Corners in TL, TR, BR, BL order.
        const poly = log.ops[0].polygon
        expect(poly[0]).toEqual({ x: 100, y: 80 })
        expect(poly[1]).toEqual({ x: 300, y: 80 })
        expect(poly[2]).toEqual({ x: 300, y: 200 })
        expect(poly[3]).toEqual({ x: 100, y: 200 })
    })

    test("intermediate samples don't add vertices (rect always = 4 corners)", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" log={log} />)
        advanceFrames(2)

        // Lots of move samples in between — should not affect the committed
        // polygon (still exactly 4 corners derived from down + up).
        dragLasso([
            [50, 50], [70, 60], [100, 80], [150, 100], [180, 120], [220, 140], [250, 150],
        ])
        advanceFrames(2)

        expect(log.ops).toHaveLength(1)
        expect(log.ops[0].polygon).toHaveLength(4)
        expect(log.ops[0].polygon[0]).toEqual({ x: 50, y: 50 })
        expect(log.ops[0].polygon[2]).toEqual({ x: 250, y: 150 })
    })

    test("preview Path is visible mid-drag in rect mode", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" />)
        advanceFrames(2)

        pointerSequence([
            { type: "down", x: 100, y: 100 },
            { type: "move", x: 200, y: 200 },
        ])
        advanceFrames(1)

        expect(elementExists("lasso-preview")).toBe(true)
        expect(elementExists("lasso-preview-underlay")).toBe(true)
        expect(elementExists("lasso-ants-dashed")).toBe(false)

        pointerSequence([{ type: "up", x: 200, y: 200 }])
    })

    test("click without drag does not commit (degenerate rect)", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" log={log} />)
        advanceFrames(2)

        pointerSequence([
            { type: "down", x: 200, y: 150 },
            { type: "up", x: 200, y: 150 },
        ])
        advanceFrames(2)

        expect(log.ops).toHaveLength(0)
    })

    test("very thin drag (< 1 world unit on either axis) does not commit", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" log={log} />)
        advanceFrames(2)

        // 200px wide but 0.5px tall — collapses to a line
        dragLasso([[100, 100], [300, 100.5]])
        advanceFrames(2)

        expect(log.ops).toHaveLength(0)
    })

    test("dragging up-and-left still produces a valid axis-aligned rect", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" log={log} />)
        advanceFrames(2)

        // Drag from (300, 200) up-left to (100, 50). Corners should be
        // [start, [endX, startY], end, [startX, endY]] regardless of direction.
        dragLasso([[300, 200], [200, 100], [100, 50]])
        advanceFrames(2)

        expect(log.ops).toHaveLength(1)
        const poly = log.ops[0].polygon
        expect(poly).toHaveLength(4)
        expect(poly[0]).toEqual({ x: 300, y: 200 })
        expect(poly[1]).toEqual({ x: 100, y: 200 })
        expect(poly[2]).toEqual({ x: 100, y: 50 })
        expect(poly[3]).toEqual({ x: 300, y: 50 })
    })

    test("after rect commit, marching ants render and preview disappears", () => {
        mountTestHarness(<LassoHarness active={true} mode="rect" />)
        advanceFrames(2)

        dragLasso([[80, 60], [240, 200]])
        advanceFrames(2)

        expect(elementExists("lasso-ants-dashed")).toBe(true)
        expect(elementExists("lasso-preview")).toBe(false)
    })
})

// Deselect — Cmd+D wiring
//
// Cmd+D / Ctrl+D is handled directly in NodeGraph's `handleKeyDown` (not via
// the App-level command system), so injecting the keypress reaches the
// handler regardless of whether App is mounted.

import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

// Image node large enough to fully contain the test lasso (drawn between
// roughly (200, 200) and (320, 320)). With dynamic clipping in place, the
// selection only resolves into ants when there's an Image node underneath
// — so the deselect tests need at least one node positioned to overlap.
function NodeGraphLassoHarness() {
    const initialGraph: Graph = {
        nodes: [createGraphNode({ type: "image", id: "img", x: 100, y: 100, width: 400, height: 400 })],
        connections: [],
    }
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View
                        testID="ng-lasso-root"
                        style={{ width: 800, height: 600, backgroundColor: "#101020" }}
                    >
                        <NodeGraph
                            initialGraph={initialGraph}
                            onAction={() => {}}
                            activeDesignTool="lasso"
                        />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("LassoOverlay - Deselect (NodeGraph integration)", () => {
    beforeEach(() => {
        // App's providers: Cmd+D is a board binding, which needs the KeybindingsProvider.
        mountWithProviders(<NodeGraphLassoHarness />)
        advanceFrames(2)
    })

    test("Cmd+D clears the active selection", () => {
        dragLasso([[200, 200], [320, 200], [320, 320], [200, 320]])
        advanceFrames(2)
        expect(elementExists("lasso-ants-dashed")).toBe(true)

        magerie.injectKey("d", "KeyD", { modifiers: primaryModifier() })
        flushAll()
        advanceFrames(2)

        expect(elementExists("lasso-ants-dashed")).toBe(false)
    })

    test("Ctrl+D clears the active selection (Windows/Linux convention)", () => {
        dragLasso([[200, 200], [320, 200], [320, 320], [200, 320]])
        advanceFrames(2)
        expect(elementExists("lasso-ants-dashed")).toBe(true)

        magerie.injectKey("d", "KeyD", { modifiers: magerie.Modifier.Ctrl })
        flushAll()
        advanceFrames(2)

        expect(elementExists("lasso-ants-dashed")).toBe(false)
    })

    test("Cmd+D with no active selection is a no-op", () => {
        expect(elementExists("lasso-ants-dashed")).toBe(false)
        magerie.injectKey("d", "KeyD", { modifiers: primaryModifier() })
        flushAll()
        advanceFrames(2)
        expect(elementExists("lasso-input-layer")).toBe(true)
    })
})
