// A small box drops its edge handles (TransformOverlay, lasso/): a side so
// short on screen that a press on a drawn corner could land in the edge
// handle's hit square, or the other way round, loses the handles on it, and
// keeps its corners and the turn handle. Measured in screen px, so zooming in brings them back. One rule for
// every box the overlay draws: the paint Lasso's (modal), a member's, the
// joint box and the points box (not modal).

import React from "react"
import { View } from "magerie-react"
import { useSharedValue } from "../src/animation"
import { TransformOverlay, transformationFromPivot, type Transformation } from "../src/lasso"
import { ThemeProvider } from "../src/theme"
import type { OpsBbox } from "../src/lasso"
import { describe, test, expect, mountTestHarness, elementExists, advanceFrames, pointerSequence } from "./framework"

const EDGES = ["top", "right", "bottom", "left"] as const
const CORNERS = ["tl", "tr", "br", "bl"] as const

function Harness({ rect, zoom = 1, modal = true, onChange }: { rect: OpsBbox; zoom?: number; modal?: boolean; onChange?: (t: Transformation) => void }) {
    const x = useSharedValue(0)
    const y = useSharedValue(0)
    const scale = useSharedValue(zoom)
    const screenToWorld = React.useCallback((cx: number, cy: number) => ({ x: cx / zoom, y: cy / zoom }), [zoom])
    const [t, setT] = React.useState<Transformation>(() => transformationFromPivot({ x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 }))
    const tRef = React.useRef(t)
    tRef.current = t
    const change = React.useCallback((next: Transformation | ((prev: Transformation) => Transformation)) => {
        const v = typeof next === "function" ? next(tRef.current) : next
        tRef.current = v
        setT(v)
        onChange?.(v)
    }, [onChange])
    return (
        <ThemeProvider>
            <View testID="overlay-root" style={{ width: 320, height: 240 }}>
                <TransformOverlay
                    active
                    modal={modal}
                    localRect={rect}
                    transformation={t}
                    viewportX={x}
                    viewportY={y}
                    viewportScale={scale}
                    worldScale={zoom}
                    screenToWorld={screenToWorld}
                    onTransformationChange={change}
                />
            </View>
        </ThemeProvider>
    )
}

const edgesShown = (prefix: string) => EDGES.filter(e => elementExists(`${prefix}-edge-${e}`))

describe("transform small box - which handles show", () => {
    test("a 30 x 20 box keeps its corners and turn handle and drops its edge handles", () => {
        mountTestHarness(<Harness rect={{ minX: 145, minY: 120, maxX: 175, maxY: 140 }} />)
        advanceFrames(2)
        expect(CORNERS.every(c => elementExists(`lasso-transform-handle-corner-${c}`))).toBe(true)
        expect(elementExists("lasso-transform-handle-rotate")).toBe(true)
        expect(edgesShown("lasso-transform-handle")).toEqual([])
    })

    test("not modal: no edge targets either", () => {
        mountTestHarness(<Harness rect={{ minX: 145, minY: 120, maxX: 175, maxY: 140 }} modal={false} />)
        advanceFrames(2)
        expect(edgesShown("lasso-transform-hit")).toEqual([])
        expect(CORNERS.every(c => elementExists(`lasso-transform-hit-corner-${c}`))).toBe(true)
    })

    test("a thin box drops only the handles on its short sides", () => {
        mountTestHarness(<Harness rect={{ minX: 60, minY: 120, maxX: 260, maxY: 140 }} />)
        advanceFrames(2)
        // The top and bottom handles sit on the 200 px sides, left and right on the 20 px ones.
        expect(edgesShown("lasso-transform-handle")).toEqual(["top", "bottom"])
    })

    test("held out: zoomed in, the same box is big on screen and keeps all its handles", () => {
        mountTestHarness(<Harness rect={{ minX: 45, minY: 40, maxX: 75, maxY: 60 }} zoom={3} />)
        advanceFrames(2)
        expect(edgesShown("lasso-transform-handle")).toEqual([...EDGES])
    })

    test("held out: a box the size of the paint Lasso's usual one keeps all eight", () => {
        mountTestHarness(<Harness rect={{ minX: 60, minY: 70, maxX: 260, maxY: 190 }} />)
        advanceFrames(2)
        expect(edgesShown("lasso-transform-handle")).toEqual([...EDGES])
    })
})

describe("transform small box - through a gesture", () => {
    test("a box shrunk past the size keeps its edge handles until let go", () => {
        mountTestHarness(<Harness rect={{ minX: 110, minY: 80, maxX: 210, maxY: 180 }} modal={false} />)
        advanceFrames(2)
        // The bottom-right corner in to a 30 x 30 box, about the top-left.
        pointerSequence([{ type: "down", x: 210, y: 180 }])
        for (const k of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: 210 - 70 * k, y: 180 - 70 * k }])
        advanceFrames(2)
        expect(edgesShown("lasso-transform-handle")).toEqual([...EDGES])
        pointerSequence([{ type: "up", x: 140, y: 110 }])
        advanceFrames(2)
        expect(edgesShown("lasso-transform-handle")).toEqual([])
    })
})

describe("transform small box - a press where an edge handle was", () => {
    test("drags the box, not one side", () => {
        let last: Transformation | null = null
        mountTestHarness(<Harness rect={{ minX: 145, minY: 120, maxX: 175, maxY: 140 }} onChange={t => { last = t }} />)
        advanceFrames(2)
        // The right side's midpoint, 10 px from each corner on it: past their slop.
        pointerSequence([{ type: "down", x: 175, y: 130 }])
        for (const k of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: 175 + 20 * k, y: 130 }])
        pointerSequence([{ type: "up", x: 195, y: 130 }])
        advanceFrames(2)
        const t = last as Transformation | null
        expect(t === null ? null : [Math.round(t.translate.x), Math.round(t.translate.y), t.scale.x, t.scale.y]).toEqual([20, 0, 1, 1])
    })
})
