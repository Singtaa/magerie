// BrushCurveEditor — PEN Phase 2 response-graph component tests.
//
// Covers rendering, layout audit, insert (click empty), drag (handle moves;
// endpoint x stays locked), interior delete (double-click), and maxPoints.

import React, { useState } from "react"
import {
    describe, test, expect, mountTestHarness, getRect,
    expectElement, auditLayout, flushAll, elementExists, getText,
} from "./framework"
import { View } from "magerie-react"
import { BrushCurveEditor } from "../src/node-graph"
import type { CurvePoint } from "../src/brush"

interface WrapProps {
    initial?: CurvePoint[]
    maxPoints?: number
    onValues?: (commits: { value: CurvePoint[]; interim: boolean }[]) => void
}

function StatefulCurve({ initial, maxPoints, onValues }: WrapProps) {
    const [pts, setPts] = useState<CurvePoint[] | undefined>(initial)
    const changes: { value: CurvePoint[]; interim: boolean }[] = []
    return (
        <View testID="wrapper" style={{ width: 240, padding: 8 }}>
            <BrushCurveEditor
                label="Pressure"
                value={pts}
                maxPoints={maxPoints}
                onChange={(v, phase) => {
                    setPts(v)
                    changes.push({ value: v, interim: phase === "live" })
                    onValues?.(changes)
                }}
            />
        </View>
    )
}

function readPoints(): CurvePoint[] {
    const t = getText("brush-curve-editor-debug-points")
    if (!t) return []
    return t.split(";").map(s => {
        const [x, y] = s.split(",").map(Number)
        return { x, y }
    })
}

describe("BrushCurveEditor - rendering", () => {
    test("renders identity with two endpoint handles + the curve", () => {
        mountTestHarness(<StatefulCurve />)
        expectElement("brush-curve-editor").toBeVisible()
        expectElement("brush-curve-editor-plot").toBeVisible()
        expect(elementExists("brush-curve-editor-handle-0")).toBe(true)
        expect(elementExists("brush-curve-editor-handle-1")).toBe(true)
        expect(elementExists("brush-curve-editor-curve")).toBe(true)
        const pts = readPoints()
        expect(pts.length).toBe(2)
        expect(pts[0].x).toBe(0)
        expect(pts[0].y).toBe(0)
        expect(pts[1].x).toBe(1)
        expect(pts[1].y).toBe(1)
    })

    test("layout audit reports no errors", () => {
        mountTestHarness(<StatefulCurve />)
        const issues = auditLayout("wrapper").filter(i => i.severity === "error")
        expect(issues).toHaveLength(0)
    })

    test("handles sit inside the plot", () => {
        mountTestHarness(<StatefulCurve initial={[{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]} />)
        expectElement("brush-curve-editor-handle-1").toBeInsideOf("brush-curve-editor-plot")
    })
})

describe("BrushCurveEditor - interaction", () => {
    test("clicking empty plot area inserts a control point", () => {
        const commits: { value: CurvePoint[]; interim: boolean }[] = []
        mountTestHarness(<StatefulCurve onValues={v => { commits.length = 0; commits.push(...v) }} />)
        const r = getRect("brush-curve-editor-plot")
        // Center of the plot = input 0.5, output 0.5 — far from both corner endpoints.
        magerie.injectClick(r.x + r.width * 0.5, r.y + r.height * 0.5)
        flushAll()
        const pts = readPoints()
        expect(pts.length).toBe(3)
        const mid = pts[1]
        expect(mid.x).toBeGreaterThan(0.4)
        expect(mid.x).toBeLessThan(0.6)
        expect(mid.y).toBeGreaterThan(0.4)
        expect(mid.y).toBeLessThan(0.6)
        expect(commits.filter(c => !c.interim).length).toBeGreaterThan(0)
    })

    test("dragging an endpoint changes its output but x stays locked at 0", () => {
        mountTestHarness(<StatefulCurve />)
        const r = getRect("brush-curve-editor-plot")
        // Endpoint 0 lives at the bottom-left (input 0, output 0). Drag it up to
        // mid-height (output ~0.5). A couple px inset so the corner is inside.
        magerie.injectDrag(r.x + 2, r.y + r.height - 2, r.x + 2, r.y + r.height * 0.5, { steps: 4 })
        flushAll()
        const pts = readPoints()
        expect(pts.length).toBe(2)
        expect(pts[0].x).toBe(0)            // x locked
        expect(pts[0].y).toBeGreaterThan(0.3) // output raised
    })

    test("create-and-drag in one motion moves the new interior point", () => {
        mountTestHarness(<StatefulCurve />)
        const r = getRect("brush-curve-editor-plot")
        // Down at center (insert at 0.5,0.5), drag to upper-right (~0.7, 0.7).
        magerie.injectDrag(r.x + r.width * 0.5, r.y + r.height * 0.5,
            r.x + r.width * 0.7, r.y + r.height * 0.3, { steps: 5 })
        flushAll()
        const pts = readPoints()
        expect(pts.length).toBe(3)
        expect(pts[1].x).toBeGreaterThan(0.55)
        expect(pts[1].y).toBeGreaterThan(0.55)
    })

    test("tapping an interior handle deletes it", () => {
        mountTestHarness(<StatefulCurve initial={[{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]} />)
        const r = getRect("brush-curve-editor-plot")
        // A tap (press+release, no drag) on the middle handle deletes it.
        magerie.injectClick(r.x + r.width * 0.5, r.y + r.height * 0.5)
        flushAll()
        expect(readPoints().length).toBe(2)
    })

    test("tapping an endpoint does not delete it", () => {
        mountTestHarness(<StatefulCurve />)
        const r = getRect("brush-curve-editor-plot")
        // Tap the bottom-left endpoint — endpoints are never deleted (still 2).
        magerie.injectClick(r.x + 2, r.y + r.height - 2)
        flushAll()
        expect(readPoints().length).toBe(2)
    })

    test("respects maxPoints — no insert beyond the cap", () => {
        mountTestHarness(<StatefulCurve maxPoints={2} />)
        const r = getRect("brush-curve-editor-plot")
        magerie.injectClick(r.x + r.width * 0.5, r.y + r.height * 0.5)
        flushAll()
        expect(readPoints().length).toBe(2)
    })
})
