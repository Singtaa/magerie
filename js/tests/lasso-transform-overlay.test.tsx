// TransformOverlay tests — rendering + drag interactions.
//
// Coverage:
//   - bbox / 8 handles / pivot dot at correct world-space positions
//     under identity, translate, and uniform-scale transformations
//   - input layer presence + click capture (events don't propagate to
//     siblings while transform is active)
//   - drag interactions: body-translate, corner-scale (anchor opposite
//     corner), edge-scale (anchor opposite edge)
//
// Top-edge integration is intentionally omitted — its handle sits at
// screen y=40 in the test harness, close enough to the test runner's
// window chrome that pointer dispatch is unreliable. The math is
// identical to the bottom-edge case (sign-flipped diagonal); manual
// verification in the running app confirms it works.

import React, { useState, useCallback } from "react"
import { View, Text } from "magerie-react"
import { useSharedValue } from "../src/animation"
import { TransformOverlay, transformationFromPivot, type Transformation } from "../src/lasso"
import { ThemeProvider } from "../src/theme"
import type { OpsBbox } from "../src/lasso"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    elementExists,
    getRect,
    advanceFrames,
    click,
    drag,
    getText,
    pressReceipt,
    pointerSequence,
} from "./framework"

/** A modal transform's handles are drawn under its input layer, which takes
 *  the press and finds the handle by position. */
function dragHandle(handleId: string, dx: number, dy: number): void {
    expect(pressReceipt(handleId).landedOn).toBe("lasso-transform-input-layer")
    drag(handleId, dx, dy, { allowMiss: true })
}

// Identity transform centred at the bbox centre — the canonical "just
// lifted, nothing changed yet" state.
function makeIdentityTransformation(rect: OpsBbox): Transformation {
    return transformationFromPivot({
        x: (rect.minX + rect.maxX) * 0.5,
        y: (rect.minY + rect.maxY) * 0.5,
    })
}

interface HarnessProps {
    rect: OpsBbox
    transformation: Transformation
    active?: boolean
}

function Harness({ rect, transformation, active = true }: HarnessProps) {
    // scale=1 + offsets=0 keeps world coords == screen coords (under the
    // 320×240 root). This makes handle position assertions readable —
    // a corner at world (250, 160) renders at screen (250, 160).
    const x = useSharedValue(0)
    const y = useSharedValue(0)
    const scale = useSharedValue(1)
    // Identity screenToWorld for tests where the world == container.
    const screenToWorld = React.useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])
    const onChange = React.useCallback(() => {}, [])
    return (
        <ThemeProvider>
            <View testID="overlay-root" style={{ width: 320, height: 240, backgroundColor: "#222" }}>
                <TransformOverlay
                    active={active}
                    localRect={rect}
                    transformation={transformation}
                    viewportX={x}
                    viewportY={y}
                    viewportScale={scale}
                    worldScale={scale.value as number}
                    screenToWorld={screenToWorld}
                    onTransformationChange={onChange}
                />
            </View>
        </ThemeProvider>
    )
}

const STD_RECT: OpsBbox = { minX: 50, minY: 40, maxX: 250, maxY: 160 }

describe("TransformOverlay - mount + presence", () => {
    test("renders bbox + 8 handles + pivot dot when active", () => {
        mountTestHarness(<Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} />)
        advanceFrames(2)
        expect(elementExists("lasso-transform-overlay")).toBe(true)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        // 4 corner handles
        expect(elementExists("lasso-transform-handle-corner-tl")).toBe(true)
        expect(elementExists("lasso-transform-handle-corner-tr")).toBe(true)
        expect(elementExists("lasso-transform-handle-corner-br")).toBe(true)
        expect(elementExists("lasso-transform-handle-corner-bl")).toBe(true)
        // 4 edge-midpoint handles
        expect(elementExists("lasso-transform-handle-edge-top")).toBe(true)
        expect(elementExists("lasso-transform-handle-edge-right")).toBe(true)
        expect(elementExists("lasso-transform-handle-edge-bottom")).toBe(true)
        expect(elementExists("lasso-transform-handle-edge-left")).toBe(true)
        // Pivot dot
        expect(elementExists("lasso-transform-pivot")).toBe(true)
    })

    test("renders nothing when active is false", () => {
        mountTestHarness(
            <Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} active={false} />,
        )
        advanceFrames(2)
        expect(elementExists("lasso-transform-overlay")).toBe(false)
    })
})

describe("TransformOverlay - identity transform positions", () => {
    test("corner handles centre at the four bbox corners", () => {
        mountTestHarness(<Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} />)
        advanceFrames(2)
        // Handle is 12×12 px; left = cx - 6, top = cy - 6; centre = left+6, top+6.
        const checkCentre = (testId: string, expectedX: number, expectedY: number) => {
            const r = getRect(testId)
            const cx = r.x + r.width / 2
            const cy = r.y + r.height / 2
            // Allow 0.5px slop for sub-pixel rounding inside the engine.
            expect(Math.abs(cx - expectedX)).toBeLessThan(1)
            expect(Math.abs(cy - expectedY)).toBeLessThan(1)
        }
        checkCentre("lasso-transform-handle-corner-tl", STD_RECT.minX, STD_RECT.minY)
        checkCentre("lasso-transform-handle-corner-tr", STD_RECT.maxX, STD_RECT.minY)
        checkCentre("lasso-transform-handle-corner-br", STD_RECT.maxX, STD_RECT.maxY)
        checkCentre("lasso-transform-handle-corner-bl", STD_RECT.minX, STD_RECT.maxY)
    })

    test("edge-midpoint handles centre at the bbox edge midpoints", () => {
        mountTestHarness(<Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} />)
        advanceFrames(2)
        const midX = (STD_RECT.minX + STD_RECT.maxX) * 0.5
        const midY = (STD_RECT.minY + STD_RECT.maxY) * 0.5
        const checkCentre = (testId: string, expectedX: number, expectedY: number) => {
            const r = getRect(testId)
            const cx = r.x + r.width / 2
            const cy = r.y + r.height / 2
            expect(Math.abs(cx - expectedX)).toBeLessThan(1)
            expect(Math.abs(cy - expectedY)).toBeLessThan(1)
        }
        checkCentre("lasso-transform-handle-edge-top", midX, STD_RECT.minY)
        checkCentre("lasso-transform-handle-edge-right", STD_RECT.maxX, midY)
        checkCentre("lasso-transform-handle-edge-bottom", midX, STD_RECT.maxY)
        checkCentre("lasso-transform-handle-edge-left", STD_RECT.minX, midY)
    })

    test("pivot dot centres at the bbox centre under identity transform", () => {
        mountTestHarness(<Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} />)
        advanceFrames(2)
        const r = getRect("lasso-transform-pivot")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        const expectedX = (STD_RECT.minX + STD_RECT.maxX) * 0.5
        const expectedY = (STD_RECT.minY + STD_RECT.maxY) * 0.5
        expect(Math.abs(cx - expectedX)).toBeLessThan(1)
        expect(Math.abs(cy - expectedY)).toBeLessThan(1)
    })
})

describe("TransformOverlay - transformation applied to handles", () => {
    test("translate moves all corners + pivot by the same offset", () => {
        const dx = 30, dy = -20
        const t = makeIdentityTransformation(STD_RECT)
        const translated: Transformation = { ...t, translate: { x: dx, y: dy } }
        mountTestHarness(<Harness rect={STD_RECT} transformation={translated} />)
        advanceFrames(2)
        const corner = getRect("lasso-transform-handle-corner-tl")
        const cx = corner.x + corner.width / 2
        const cy = corner.y + corner.height / 2
        expect(Math.abs(cx - (STD_RECT.minX + dx))).toBeLessThan(1)
        expect(Math.abs(cy - (STD_RECT.minY + dy))).toBeLessThan(1)
        const pivot = getRect("lasso-transform-pivot")
        const pcx = pivot.x + pivot.width / 2
        const pcy = pivot.y + pivot.height / 2
        const expectedPivotX = (STD_RECT.minX + STD_RECT.maxX) * 0.5 + dx
        const expectedPivotY = (STD_RECT.minY + STD_RECT.maxY) * 0.5 + dy
        expect(Math.abs(pcx - expectedPivotX)).toBeLessThan(1)
        expect(Math.abs(pcy - expectedPivotY)).toBeLessThan(1)
    })

    test("uniform scale=2 about the pivot doubles the bbox extent", () => {
        const t = makeIdentityTransformation(STD_RECT)
        const scaled: Transformation = { ...t, scale: { x: 2, y: 2 } }
        mountTestHarness(<Harness rect={STD_RECT} transformation={scaled} />)
        advanceFrames(2)
        const tl = getRect("lasso-transform-handle-corner-tl")
        const br = getRect("lasso-transform-handle-corner-br")
        const tlX = tl.x + tl.width / 2
        const tlY = tl.y + tl.height / 2
        const brX = br.x + br.width / 2
        const brY = br.y + br.height / 2
        // Width/height of the transformed bbox, measured between corner centres.
        const width = brX - tlX
        const height = brY - tlY
        const origW = STD_RECT.maxX - STD_RECT.minX
        const origH = STD_RECT.maxY - STD_RECT.minY
        expect(Math.abs(width - origW * 2)).toBeLessThan(2)
        expect(Math.abs(height - origH * 2)).toBeLessThan(2)
    })
})

describe("TransformOverlay - bbox path", () => {
    test("bbox Path element is present and registered", () => {
        mountTestHarness(<Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} />)
        advanceFrames(2)
        // No Path-d introspection API exists on the test element interface;
        // the corner-position assertions above already pin the visual
        // shape (handles centre at the transformed corners). The bbox
        // Path is rendered with the same set of points as those handles.
        expect(elementExists("lasso-transform-bbox")).toBe(true)
    })
})

describe("TransformOverlay - body-drag translate", () => {
    function DragHarness() {
        const [transformation, setTransformation] = useState<Transformation>(
            () => makeIdentityTransformation(STD_RECT),
        )
        const x = useSharedValue(0)
        const y = useSharedValue(0)
        const scale = useSharedValue(1)
        const screenToWorld = useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])
        return (
            <ThemeProvider>
                <View testID="drag-root" style={{ width: 320, height: 240 }}>
                    <TransformOverlay
                        active
                        localRect={STD_RECT}
                        transformation={transformation}
                        viewportX={x}
                        viewportY={y}
                        viewportScale={scale}
                        worldScale={scale.value as number}
                        screenToWorld={screenToWorld}
                        onTransformationChange={setTransformation}
                    />
                    {/* Off-board: in flow, the probe rows stack from y 0 and cover the TL handle on the Mac. */}
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="probe-translate-x">{String(transformation.translate.x)}</Text>
                        <Text testID="probe-translate-y">{String(transformation.translate.y)}</Text>
                        <Text testID="probe-scale-x">{String(transformation.scale.x)}</Text>
                        <Text testID="probe-scale-y">{String(transformation.scale.y)}</Text>
                    </View>
                </View>
            </ThemeProvider>
        )
    }

    test("dragging from bbox interior updates transformation.translate", () => {
        // The 320×240 root puts the input-layer centre at (160, 120),
        // which lands inside STD_RECT (50,40)-(250,160). drag() starts
        // from the element's centre and moves by (deltaX, deltaY).
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        expect(getText("probe-translate-x")).toBe("0")
        expect(getText("probe-translate-y")).toBe("0")
        const ok = drag("lasso-transform-input-layer", 40, -20)
        expect(ok).toBe(true)
        // Allow tiny float drift.
        const tx = parseFloat(getText("probe-translate-x"))
        const ty = parseFloat(getText("probe-translate-y"))
        expect(Math.abs(tx - 40)).toBeLessThan(1)
        expect(Math.abs(ty - -20)).toBeLessThan(1)
    })

    test("dragging BR corner outward sets per-axis scale (anchor opposite)", () => {
        // BR sits at (250, 160) under identity. Opposite (TL) at (50, 40).
        // Drag BR by (+50, +30) → corner ends at (300, 190). Solving for
        // T(localBR)=(300,190) AND T(localTL)=(50,40) with pivot at bbox
        // centre (150, 100):
        //   sx = (300-50)/(250-50) = 250/200 = 1.25
        //   sy = (190-40)/(160-40) = 150/120 = 1.25
        //   tx = (300+50)/2 - 150 = 25
        //   ty = (190+40)/2 - 100 = 15
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        expect(parseFloat(getText("probe-scale-x"))).toBe(1)
        dragHandle("lasso-transform-handle-corner-br", 50, 30)
        const sx = parseFloat(getText("probe-scale-x"))
        const sy = parseFloat(getText("probe-scale-y"))
        const tx = parseFloat(getText("probe-translate-x"))
        const ty = parseFloat(getText("probe-translate-y"))
        expect(Math.abs(sx - 1.25)).toBeLessThan(0.05)
        expect(Math.abs(sy - 1.25)).toBeLessThan(0.05)
        expect(Math.abs(tx - 25)).toBeLessThan(1)
        expect(Math.abs(ty - 15)).toBeLessThan(1)
    })

    test("dragging BR corner outward keeps the TL corner FIXED (anchor opposite)", () => {
        // The whole point of opposite-corner anchoring: TL must not move.
        // TL at (50, 40) under identity. Verify it's still at (50, 40)
        // (within slop) after a BR-corner drag.
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        dragHandle("lasso-transform-handle-corner-br", 50, 30)
        // Re-read the TL handle's centre — should match its drag-start
        // world position regardless of the BR drag delta.
        const tl = getRect("lasso-transform-handle-corner-tl")
        const tlCx = tl.x + tl.width / 2
        const tlCy = tl.y + tl.height / 2
        expect(Math.abs(tlCx - STD_RECT.minX)).toBeLessThan(1)
        expect(Math.abs(tlCy - STD_RECT.minY)).toBeLessThan(1)
    })

    test("dragging BR corner along ONE axis only produces non-uniform scale", () => {
        // Pure horizontal drag → only scale.x changes; scale.y stays = 1.
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        dragHandle("lasso-transform-handle-corner-br", 100, 0)
        const sx = parseFloat(getText("probe-scale-x"))
        const sy = parseFloat(getText("probe-scale-y"))
        // sx = (250+100 - 50)/200 = 300/200 = 1.5
        // sy = (160 - 40)/120 = 1.0
        expect(Math.abs(sx - 1.5)).toBeLessThan(0.05)
        expect(Math.abs(sy - 1)).toBeLessThan(0.05)
    })

    test("dragging TL corner keeps BR corner fixed", () => {
        // Symmetric to the BR test — TL = index 0, opposite = BR = index 2.
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        dragHandle("lasso-transform-handle-corner-tl", -20, -10)
        // Liveness: TL moved with the drag, so BR staying put is the anchor at work.
        const tl = getRect("lasso-transform-handle-corner-tl")
        expect(Math.abs(tl.x + tl.width / 2 - (STD_RECT.minX - 20))).toBeLessThan(1)
        expect(Math.abs(tl.y + tl.height / 2 - (STD_RECT.minY - 10))).toBeLessThan(1)
        const br = getRect("lasso-transform-handle-corner-br")
        const brCx = br.x + br.width / 2
        const brCy = br.y + br.height / 2
        expect(Math.abs(brCx - STD_RECT.maxX)).toBeLessThan(1)
        expect(Math.abs(brCy - STD_RECT.maxY)).toBeLessThan(1)
    })

    // Helper: drag from a specific screen position (centre of the named
    // handle) by (dx, dy). Calls injectPointerCaptureLoss first to flush
    // any stale capture left over from prior tests in the suite — without
    // it, the framework's pointer state carries the previous test's
    // captured element across mountTestHarness boundaries and the new
    // drag's pointer-down lands at the previously-captured position
    // instead of the named handle's centre.
    function dragFromHandle(handleId: string, dx: number, dy: number) {
        magerie.injectPointerCaptureLoss()
        const r = getRect(handleId)
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        magerie.injectDrag(cx, cy, cx + dx, cy + dy, { steps: 5 })
    }

    test("dragging the right edge changes scale.x only (1-axis scale)", () => {
        // Right edge at (250, 100). Drag +30 horizontally.
        //   scale.x = (250 + 30 - 50) / (250 - 50) = 230/200 = 1.15
        //   scale.y unchanged at 1
        //   translate.x  = (280 + 50)/2 - 150 = 15 (centres rect on new midpoint)
        //   left edge stays at world x = 50 (verified analytically via the
        //   anchor-opposite math; redundantly checked above by sx + tx)
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        dragFromHandle("lasso-transform-handle-edge-right", 30, 0)
        const sx = parseFloat(getText("probe-scale-x"))
        const sy = parseFloat(getText("probe-scale-y"))
        const tx = parseFloat(getText("probe-translate-x"))
        const ty = parseFloat(getText("probe-translate-y"))
        expect(Math.abs(sx - 1.15)).toBeLessThan(0.05)
        expect(Math.abs(sy - 1)).toBeLessThan(0.05)
        expect(Math.abs(tx - 15)).toBeLessThan(1)
        expect(Math.abs(ty - 0)).toBeLessThan(1)
    })

    test("dragging the bottom edge changes scale.y only (1-axis scale)", () => {
        // Bottom edge at (150, 160). Drag +30 vertically (down).
        //   scale.y = (160 + 30 - 40) / (160 - 40) = 150/120 = 1.25
        //   scale.x unchanged at 1
        //   translate.y  = (190 + 40)/2 - 100 = 15
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        dragFromHandle("lasso-transform-handle-edge-bottom", 0, 30)
        const sx = parseFloat(getText("probe-scale-x"))
        const sy = parseFloat(getText("probe-scale-y"))
        const tx = parseFloat(getText("probe-translate-x"))
        const ty = parseFloat(getText("probe-translate-y"))
        expect(Math.abs(sx - 1)).toBeLessThan(0.05)
        expect(Math.abs(sy - 1.25)).toBeLessThan(0.05)
        expect(Math.abs(tx - 0)).toBeLessThan(1)
        expect(Math.abs(ty - 15)).toBeLessThan(1)
    })

    test("dragging the left edge changes scale.x only with negative translate", () => {
        // Left edge at (50, 100). Drag -20 horizontally (left).
        //   scale.x = (250 - (50 - 20)) / (250 - 50) = 220/200 = 1.10
        //                        ^ left edge moved to 30
        //   Note diagonal localDiagX = localLeft.x - localRight.x = -200
        //   scale.x = ((50 - 20) - 250) / -200 = -220 / -200 = 1.1 ✓
        //   translate.x = ((50 - 20) + 250)/2 - 150 = 140 - 150 = -10
        mountTestHarness(<DragHarness />)
        advanceFrames(2)
        dragFromHandle("lasso-transform-handle-edge-left", -20, 0)
        const sx = parseFloat(getText("probe-scale-x"))
        const tx = parseFloat(getText("probe-translate-x"))
        expect(Math.abs(sx - 1.10)).toBeLessThan(0.05)
        expect(Math.abs(tx - -10)).toBeLessThan(1)
    })

    // NOTE: no TOP-edge integration test. The top handle sits at screen y=40
    // in the harness, close enough to the runner's window chrome that
    // injectPointerEvent dispatches do not reliably reach the input layer
    // (something at the top of the window takes them). The math is the
    // bottom-edge case sign-flipped, the bottom-edge test above runs the same
    // code path, and top-edge drag was checked by hand in the running app.
})

// Centred rect for rotation / pivot drag tests — places the rotation
// handle (28 screen-px above the top-edge midpoint) safely away from the
// test runner's window chrome (the top-edge integration test in the
// scale-drag suite skips for this same reason at y=40).
const CENTRED_RECT: OpsBbox = { minX: 80, minY: 120, maxX: 240, maxY: 200 }

describe("TransformOverlay - rotation handle presence + position", () => {
    test("renders rotation handle + stem when active", () => {
        mountTestHarness(<Harness rect={CENTRED_RECT} transformation={makeIdentityTransformation(CENTRED_RECT)} />)
        advanceFrames(2)
        expect(elementExists("lasso-transform-handle-rotate")).toBe(true)
        expect(elementExists("lasso-transform-rotate-stem")).toBe(true)
    })

    test("rotation handle centres above the top-edge midpoint at identity", () => {
        // Top-edge midpoint = ((80+240)/2, 120) = (160, 120). Handle sits
        // 28 screen-px above (i.e. y - 28 at scale=1). Allow 1px slop for
        // sub-pixel rounding.
        mountTestHarness(<Harness rect={CENTRED_RECT} transformation={makeIdentityTransformation(CENTRED_RECT)} />)
        advanceFrames(2)
        const r = getRect("lasso-transform-handle-rotate")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        expect(Math.abs(cx - 160)).toBeLessThan(1)
        expect(Math.abs(cy - (120 - 28))).toBeLessThan(1)
    })

    test("rotation handle follows top-edge orientation when transformation rotates", () => {
        // After a 90° rotation around the bbox centre (160, 160), the
        // top edge runs vertically along the LEFT side (TL was at (80,
        // 120), now at (120, 80) — well, after 90° CW rotation around
        // (160,160), TL goes from (80, 120) → (200, 80)). The handle's
        // outward normal flips accordingly. We just check that the
        // handle moved off its identity position (we're not pinning the
        // exact rotated position — the helper is unit-tested implicitly
        // by the body of this test mounting + the math being shared).
        const rotated: Transformation = {
            ...makeIdentityTransformation(CENTRED_RECT),
            rotation: Math.PI / 2,
        }
        mountTestHarness(<Harness rect={CENTRED_RECT} transformation={rotated} />)
        advanceFrames(2)
        const r = getRect("lasso-transform-handle-rotate")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        // After 90° CW rotation around (160, 160), the top-edge midpoint
        // (was at (160, 120)) lands at (200, 160), and the outward
        // normal points in the +X direction. Handle centre = (200 + 28,
        // 160) = (228, 160). Allow 2px slop for sub-pixel + atan
        // precision.
        expect(Math.abs(cx - 228)).toBeLessThan(2)
        expect(Math.abs(cy - 160)).toBeLessThan(2)
    })
})

describe("TransformOverlay - rotate / pivot drag", () => {
    function RotatePivotHarness(props: { initial?: Partial<Transformation> }) {
        const [transformation, setTransformation] = useState<Transformation>(() => ({
            ...makeIdentityTransformation(CENTRED_RECT),
            ...props.initial,
        }))
        const x = useSharedValue(0)
        const y = useSharedValue(0)
        const scale = useSharedValue(1)
        const screenToWorld = useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])
        return (
            <ThemeProvider>
                <View testID="rotate-root" style={{ width: 320, height: 240 }}>
                    <TransformOverlay
                        active
                        localRect={CENTRED_RECT}
                        transformation={transformation}
                        viewportX={x}
                        viewportY={y}
                        viewportScale={scale}
                        worldScale={scale.value as number}
                        screenToWorld={screenToWorld}
                        onTransformationChange={setTransformation}
                    />
                    {/* Off-screen debug mirrors — without this, the probe Text
                        elements stack vertically inside rotate-root and on
                        DirectWrite the line height makes them tall enough to
                        cover the rotate handle area (y≈92), so pointer events
                        hit a probe instead of the overlay's input layer. */}
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="probe-rotation">{String(transformation.rotation)}</Text>
                        <Text testID="probe-pivot-x">{String(transformation.pivot.x)}</Text>
                        <Text testID="probe-pivot-y">{String(transformation.pivot.y)}</Text>
                        <Text testID="probe-translate-x">{String(transformation.translate.x)}</Text>
                        <Text testID="probe-translate-y">{String(transformation.translate.y)}</Text>
                    </View>
                </View>
            </ThemeProvider>
        )
    }

    function dragFromHandle(handleId: string, dx: number, dy: number, modifiers?: number) {
        magerie.injectPointerCaptureLoss()
        const r = getRect(handleId)
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        magerie.injectDrag(cx, cy, cx + dx, cy + dy, { steps: 5, modifiers })
        // Drive a frame so React state propagates into native layout —
        // otherwise getRect() returns the pre-drag layout.
        advanceFrames(2)
    }

    test("dragging the rotation handle horizontally rotates by the expected angle", () => {
        // CENTRED_RECT bbox centre (= pivot at identity) = (160, 160).
        // Rotation handle starts at (160, 92), 68px above the pivot.
        // Drag +68 horizontally → handle ends at (228, 92).
        //   v0 = (0, -68), angle = -π/2
        //   v1 = (68, -68), angle = atan2(-68, 68) = -π/4
        //   delta = -π/4 - (-π/2) = π/4 ≈ 0.785
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        expect(parseFloat(getText("probe-rotation"))).toBe(0)
        dragFromHandle("lasso-transform-handle-rotate", 68, 0)
        const rot = parseFloat(getText("probe-rotation"))
        expect(Math.abs(rot - Math.PI / 4)).toBeLessThan(0.1)
    })

    // Control for the Shift-snap test below: this drag must NOT land on a
    // 15° multiple, otherwise the snap test would pass trivially. Pivot at
    // (160, 160), handle at (160, 92). Drag (+23, +4) → end vector from the
    // pivot is (23, -64); raw rotation = atan2(-64, 23) - (-π/2) ≈ 0.344 rad
    // (≈19.7°), sitting between the 15° and 30° snap steps.
    test("without Shift, the rotation drag keeps the raw (unsnapped) angle", () => {
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        expect(parseFloat(getText("probe-rotation"))).toBe(0)
        dragFromHandle("lasso-transform-handle-rotate", 23, 4)
        const rot = parseFloat(getText("probe-rotation"))
        expect(Math.abs(rot - 0.344)).toBeLessThan(0.05)
        // Confirm it is genuinely off a 15° grid line (margin > tolerance).
        const SNAP = Math.PI / 12
        const rem = ((rot % SNAP) + SNAP) % SNAP
        expect(Math.min(rem, SNAP - rem)).toBeGreaterThan(0.05)
    })

    test("holding Shift snaps the rotation to the nearest 15° increment", () => {
        // Same (+23, +4) drag as the control above (raw ≈0.344 rad / 19.7°),
        // but with Shift held the APPLIED rotation snaps to the nearest 15°
        // step — π/12 ≈ 0.2618 rad — matching the Image node's rotate handle.
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        expect(parseFloat(getText("probe-rotation"))).toBe(0)
        dragFromHandle("lasso-transform-handle-rotate", 23, 4, magerie.Modifier.Shift)
        const rot = parseFloat(getText("probe-rotation"))
        const SNAP = Math.PI / 12
        // Lands on a 15° multiple…
        const rem = ((rot % SNAP) + SNAP) % SNAP
        const onGrid = rem < 1e-4 || Math.abs(rem - SNAP) < 1e-4
        expect(onGrid).toBe(true)
        // …specifically 15° (the nearest step to the raw ≈19.7°), and clearly
        // different from the unsnapped value the control test produced.
        expect(Math.abs(rot - SNAP)).toBeLessThan(0.01)
    })

    test("Shift-snapping a rotation that already has a prior rotation snaps the absolute angle", () => {
        // Start with a non-grid rotation (0.1 rad ≈ 5.7°) already applied,
        // like the Image node: the snap targets absolute 15° multiples, not
        // 15° increments measured from the starting rotation. The (+23, +4)
        // drag adds ≈0.344 rad → ≈0.444 rad total; Shift snaps that to the
        // nearest absolute step, 30° (π/6 ≈ 0.5236) — round(0.444/0.2618)=2.
        mountTestHarness(<RotatePivotHarness initial={{ rotation: 0.1 }} />)
        advanceFrames(2)
        dragFromHandle("lasso-transform-handle-rotate", 23, 4, magerie.Modifier.Shift)
        const rot = parseFloat(getText("probe-rotation"))
        const SNAP = Math.PI / 12
        const rem = ((rot % SNAP) + SNAP) % SNAP
        const onGrid = rem < 1e-4 || Math.abs(rem - SNAP) < 1e-4
        expect(onGrid).toBe(true)
        expect(Math.abs(rot - Math.PI / 6)).toBeLessThan(0.01)
    })

    test("releasing Shift mid-drag resumes smooth (unsnapped) rotation with no carryover jump", () => {
        // The snap is applied ONLY to the output value; the raw angle
        // accumulator (rotateDelta / prevRotateAngle) keeps tracking the true
        // pointer angle. So toggling Shift OFF mid-drag must resume free
        // rotation at the cursor's actual angle — not stay on the 15° grid,
        // and not carry the snapped-vs-raw offset forward as a permanent jump.
        // injectDrag applies one constant modifier mask to the whole gesture,
        // so drive the events by hand to vary Shift per move.
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        magerie.injectPointerCaptureLoss()
        const r = getRect("lasso-transform-handle-rotate")
        const cx = r.x + r.width / 2   // ≈160; pivot (160,160), start vec (0,-68)
        const cy = r.y + r.height / 2  // ≈92

        pointerSequence([{ type: "down", x: cx, y: cy, button: 0 }], { flush: "layout" })
        advanceFrames(1)

        // Move 1 WITH Shift to (183, 96): raw ≈0.344 rad → snaps to 15° (π/12).
        pointerSequence([{ type: "move", x: 183, y: 96, modifiers: magerie.Modifier.Shift }], { flush: "layout" })
        advanceFrames(2)
        expect(Math.abs(parseFloat(getText("probe-rotation")) - Math.PI / 12)).toBeLessThan(0.01)

        // Move 2 WITHOUT Shift to (198, 104): vec from pivot (38, -56), raw
        // rotation = atan2(-56, 38) - (-π/2) ≈ 0.596 rad — a clean, off-grid
        // angle. If the snap had contaminated the accumulator, the resumed
        // value would be offset from this pure raw angle.
        pointerSequence([{ type: "move", x: 198, y: 104 }], { flush: "layout" })
        advanceFrames(2)
        const rot = parseFloat(getText("probe-rotation"))
        expect(Math.abs(rot - 0.596)).toBeLessThan(0.03)
        // …and it is genuinely off the 15° grid (the snap did not stick).
        const SNAP = Math.PI / 12
        const rem = ((rot % SNAP) + SNAP) % SNAP
        expect(Math.min(rem, SNAP - rem)).toBeGreaterThan(0.05)

        pointerSequence([{ type: "up", x: 198, y: 104 }], { flush: "layout" })
    })

    test("dragging the rotation handle does NOT change pivot or translate", () => {
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        const pivotX0 = parseFloat(getText("probe-pivot-x"))
        const pivotY0 = parseFloat(getText("probe-pivot-y"))
        dragFromHandle("lasso-transform-handle-rotate", 40, 0)
        const pivotX1 = parseFloat(getText("probe-pivot-x"))
        const pivotY1 = parseFloat(getText("probe-pivot-y"))
        const tx = parseFloat(getText("probe-translate-x"))
        const ty = parseFloat(getText("probe-translate-y"))
        expect(Math.abs(pivotX1 - pivotX0)).toBeLessThan(0.01)
        expect(Math.abs(pivotY1 - pivotY0)).toBeLessThan(0.01)
        expect(Math.abs(tx)).toBeLessThan(0.01)
        expect(Math.abs(ty)).toBeLessThan(0.01)
    })

    test("dragging the pivot at identity moves the pivot, leaves translate alone", () => {
        // At identity (rotation=0, scale=1), R·S = I → newPivot moves
        // by the full drag delta and translate is unchanged.
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        // Pivot starts at bbox centre (160, 160).
        expect(parseFloat(getText("probe-pivot-x"))).toBe(160)
        expect(parseFloat(getText("probe-pivot-y"))).toBe(160)
        dragFromHandle("lasso-transform-pivot", 30, -20)
        const px = parseFloat(getText("probe-pivot-x"))
        const py = parseFloat(getText("probe-pivot-y"))
        const tx = parseFloat(getText("probe-translate-x"))
        const ty = parseFloat(getText("probe-translate-y"))
        expect(Math.abs(px - 190)).toBeLessThan(1)
        expect(Math.abs(py - 140)).toBeLessThan(1)
        expect(Math.abs(tx)).toBeLessThan(0.01)
        expect(Math.abs(ty)).toBeLessThan(0.01)
    })

    test("dragging the pivot under prior rotation keeps the bbox visually fixed", () => {
        // With rotation = π/2 already applied, dragging the pivot must
        // compensate the translate so the four bbox corners stay at their
        // pre-drag world positions. This is the visual-stability invariant
        // — applyTransformation must give the same result for any local
        // point before and after a pure pivot move.
        mountTestHarness(<RotatePivotHarness initial={{ rotation: Math.PI / 2 }} />)
        advanceFrames(2)
        // Read all 4 corner handle positions BEFORE the pivot drag.
        const cornersBefore = [
            getRect("lasso-transform-handle-corner-tl"),
            getRect("lasso-transform-handle-corner-tr"),
            getRect("lasso-transform-handle-corner-br"),
            getRect("lasso-transform-handle-corner-bl"),
        ].map(r => ({ cx: r.x + r.width / 2, cy: r.y + r.height / 2 }))
        // Drag the pivot by some non-trivial delta.
        dragFromHandle("lasso-transform-pivot", 25, 15)
        const cornersAfter = [
            getRect("lasso-transform-handle-corner-tl"),
            getRect("lasso-transform-handle-corner-tr"),
            getRect("lasso-transform-handle-corner-br"),
            getRect("lasso-transform-handle-corner-bl"),
        ].map(r => ({ cx: r.x + r.width / 2, cy: r.y + r.height / 2 }))
        // Each corner should be at the SAME screen position (within 1px slop).
        for (let i = 0; i < 4; i++) {
            expect(Math.abs(cornersAfter[i].cx - cornersBefore[i].cx)).toBeLessThan(1.5)
            expect(Math.abs(cornersAfter[i].cy - cornersBefore[i].cy)).toBeLessThan(1.5)
        }
    })

    test("dragging the pivot moves the rendered pivot dot to the cursor", () => {
        // The pivot dot is rendered at (pivot + translate) in world coords
        // (line in TransformOverlay's render). After a drag by (dx, dy),
        // the dot's screen position should have moved by exactly (dx, dy)
        // — equivalent to "dot follows the cursor". This holds for any
        // initial transformation, because pivot + translate is exactly
        // the constraint we maintain.
        mountTestHarness(<RotatePivotHarness initial={{ rotation: Math.PI / 4 }} />)
        advanceFrames(2)
        const before = getRect("lasso-transform-pivot")
        const beforeCx = before.x + before.width / 2
        const beforeCy = before.y + before.height / 2
        dragFromHandle("lasso-transform-pivot", 20, 10)
        const after = getRect("lasso-transform-pivot")
        const afterCx = after.x + after.width / 2
        const afterCy = after.y + after.height / 2
        expect(Math.abs((afterCx - beforeCx) - 20)).toBeLessThan(1.5)
        expect(Math.abs((afterCy - beforeCy) - 10)).toBeLessThan(1.5)
    })

    test("rotation handle drag crossing atan2 ±π boundary produces continuous rotation", () => {
        // Without unwrap, atan2's discontinuity at the negative x-axis (from
        // the pivot's frame) makes the per-frame angle jump by ~2π and the
        // rotation snaps by a full turn. Pin this by dragging from above-
        // pivot down-and-left FAR ENOUGH that the linear-interpolated path
        // crosses the negative-x-axis (y_rel = 0 with x_rel < 0).
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        // Pivot at bbox centre (160, 160). Rotate handle at (160, 92).
        // Drag (−30, +110) → handle ends at (130, 202). Pivot-relative
        // start (0, −68), end (−30, +42). Linear path passes through
        // y_rel = 0 around t ≈ 0.62 with x_rel ≈ −18.6 (left of pivot,
        // i.e., on the negative-x-axis). The 4th injectDrag step has
        // x_rel < 0 and y_rel just positive; the previous step has the
        // same x_rel side but y_rel just negative, so atan2 jumps from
        // near −π to near +π between them.
        //
        // Without unwrap, total accumulated delta ≈ +π−(−π/2) = +3π/2
        // (because the inter-step delta of +5.5 rad never gets normalized).
        // With unwrap, total ≈ −(2π − 3π/2) = −π/2 (the actual
        // counterclockwise gesture, expressed as the smaller signed
        // arc).
        dragFromHandle("lasso-transform-handle-rotate", -30, 110)
        const rot = parseFloat(getText("probe-rotation"))
        // Expected continuous rotation lies in (−π, 0): below the start.
        // The wraparound bug would yield +3π/2 (or +π depending on the
        // exact path), well above zero.
        expect(rot).toBeLessThan(0)
        expect(rot).toBeGreaterThan(-Math.PI)
    })

    test("rotation handle drag with non-uniform scale already applied", () => {
        // Pre-existing per-axis scale shouldn't disturb the rotation handle's
        // angle math — the rotation handle is positioned via the transformed
        // top-edge midpoint and outward normal, and the rotation drag is
        // computed in world space relative to (pivot + translate).
        // Setup: scale = (2, 1) — bbox stretched horizontally. Drag rotate
        // handle so the resulting rotation is the angle delta from the
        // start-handle to the end-handle, around the pivot.
        mountTestHarness(<RotatePivotHarness initial={{ scale: { x: 2, y: 1 } }} />)
        advanceFrames(2)
        // Pivot at (160, 160). With scale=(2,1), the top-edge midpoint
        // stays at (160, 120) (pivot-centred scaling preserves the top
        // edge's midpoint in y; in x the midpoint stays on the pivot's
        // vertical axis). Rotate handle still 28px above → (160, 92).
        // Drag +68 horizontally → end at (228, 92). Same math as the
        // no-scale rotate test → expect ≈ +π/4.
        dragFromHandle("lasso-transform-handle-rotate", 68, 0)
        const rot = parseFloat(getText("probe-rotation"))
        expect(Math.abs(rot - Math.PI / 4)).toBeLessThan(0.1)
    })

    test("rotating after pivot relocation rotates around the NEW pivot", () => {
        // Drag the pivot off-centre, then rotate. The bbox should rotate
        // around the relocated pivot — not the original bbox centre.
        mountTestHarness(<RotatePivotHarness />)
        advanceFrames(2)
        // Move pivot from (160, 160) to (190, 160) by dragging +30, 0.
        dragFromHandle("lasso-transform-pivot", 30, 0)
        const movedPivot = getRect("lasso-transform-pivot")
        const pivotCx = movedPivot.x + movedPivot.width / 2
        expect(Math.abs(pivotCx - 190)).toBeLessThan(1.5)
        // Snapshot TL corner before rotation.
        const tlBefore = getRect("lasso-transform-handle-corner-tl")
        const tlBeforeCx = tlBefore.x + tlBefore.width / 2
        const tlBeforeCy = tlBefore.y + tlBefore.height / 2
        // Drag the rotate handle by (−38, +98). The handle starts at
        // (160, 92) (28px above the unrotated top-edge midpoint) and ends
        // at (122, 190). injectDrag interpolates linearly across 5 steps;
        // accumulating the per-frame angle delta around the new pivot
        // (190, 160) yields a continuous CW rotation of ~−π/2 (negative
        // because screen-space y is flipped relative to math convention).
        // The pre-fix wraparound bug would yield ~+3π/2 instead.
        dragFromHandle("lasso-transform-handle-rotate", -38, 98)
        const rot = parseFloat(getText("probe-rotation"))
        expect(Math.abs(rot - (-Math.PI / 2))).toBeLessThan(0.4)
        // TL was at (80, 120). After rotation = −π/2:
        //   Around new pivot (190, 160): (80, 120) → (150, 270).
        //   Around old centre (160, 160): (80, 120) → (120, 240).
        // The correct answer (rotating around the new pivot) is closer to
        // (150, 270) than to (120, 240).
        const tlAfter = getRect("lasso-transform-handle-corner-tl")
        const tlAfterCx = tlAfter.x + tlAfter.width / 2
        const tlAfterCy = tlAfter.y + tlAfter.height / 2
        // Confirm we actually rotated (TL moved meaningfully from start).
        expect(Math.hypot(tlAfterCx - tlBeforeCx, tlAfterCy - tlBeforeCy)).toBeGreaterThan(20)
        const distToNewPivotResult = Math.hypot(tlAfterCx - 150, tlAfterCy - 270)
        const distToOldCentreResult = Math.hypot(tlAfterCx - 120, tlAfterCy - 240)
        expect(distToNewPivotResult).toBeLessThan(distToOldCentreResult)
    })
})

describe("TransformOverlay - input capture", () => {
    test("input layer is present with pointerEvents auto when active", () => {
        mountTestHarness(<Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} />)
        advanceFrames(2)
        expect(elementExists("lasso-transform-input-layer")).toBe(true)
    })

    test("input layer is absent when overlay is inactive", () => {
        mountTestHarness(
            <Harness rect={STD_RECT} transformation={makeIdentityTransformation(STD_RECT)} active={false} />,
        )
        advanceFrames(2)
        expect(elementExists("lasso-transform-input-layer")).toBe(false)
    })

    test("clicking inside the overlay area does not propagate to sibling pointer handlers", () => {
        // A wrapper with a sibling pointer handler attached. If the
        // input layer captures correctly, the sibling's count stays at 0
        // when we click on the bbox region.
        let outsideHits = 0
        function CaptureHarness() {
            const x = useSharedValue(0)
            const y = useSharedValue(0)
            const scale = useSharedValue(1)
            const screenToWorld = React.useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])
            const onChange = React.useCallback(() => {}, [])
            return (
                <ThemeProvider>
                    <View
                        testID="capture-root"
                        style={{ width: 320, height: 240 }}
                        onPointerDown={() => { outsideHits++ }}
                    >
                        <TransformOverlay
                            active
                            localRect={STD_RECT}
                            transformation={makeIdentityTransformation(STD_RECT)}
                            viewportX={x}
                            viewportY={y}
                            viewportScale={scale}
                            worldScale={scale.value as number}
                            screenToWorld={screenToWorld}
                            onTransformationChange={onChange}
                        />
                    </View>
                </ThemeProvider>
            )
        }
        mountTestHarness(<CaptureHarness />)
        advanceFrames(2)
        // Click on the input layer at the bbox centre.
        // (clicking via testID dispatches a pointer-down event on the element.)
        const before = outsideHits
        const clickResult = click("lasso-transform-input-layer")
        expect(clickResult).toBe(true)
        // The outer harness's onPointerDown should NOT fire because the
        // overlay's input layer stopPropagated.
        expect(outsideHits).toBe(before)
    })
})

describe("TransformOverlay - resize under rotation", () => {
    // Regression: corner/edge resize used to divide the WORLD-space delta by
    // the LOCAL diagonal, ignoring rotation. Since the transform is
    // R·S·(p-pivot)+pivot+translate, that conflated the axes and the box
    // spasmed at any non-zero rotation. The invariants below (opposite handle
    // anchored, dragged handle tracks the cursor) hold ONLY with the
    // inverse-rotation fix. ROT ~17° keeps every handle inside the 320×240
    // root.
    const ROT = 0.3

    function RotatedDragHarness() {
        const [transformation, setTransformation] = useState<Transformation>(() => ({
            ...makeIdentityTransformation(STD_RECT),
            rotation: ROT,
        }))
        const x = useSharedValue(0)
        const y = useSharedValue(0)
        const scale = useSharedValue(1)
        const screenToWorld = useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])
        return (
            <ThemeProvider>
                <View testID="rot-drag-root" style={{ width: 320, height: 240 }}>
                    <TransformOverlay
                        active
                        localRect={STD_RECT}
                        transformation={transformation}
                        viewportX={x}
                        viewportY={y}
                        viewportScale={scale}
                        worldScale={scale.value as number}
                        screenToWorld={screenToWorld}
                        onTransformationChange={setTransformation}
                    />
                    <Text testID="probe-rot-scale-x">{String(transformation.scale.x)}</Text>
                    <Text testID="probe-rot-scale-y">{String(transformation.scale.y)}</Text>
                </View>
            </ThemeProvider>
        )
    }

    function handleCentre(id: string): { x: number; y: number } {
        const r = getRect(id)
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }

    test("BR corner drag keeps TL anchored and tracks the cursor (no spasm)", () => {
        mountTestHarness(<RotatedDragHarness />)
        advanceFrames(2)
        magerie.injectPointerCaptureLoss()
        const tlBefore = handleCentre("lasso-transform-handle-corner-tl")
        const brBefore = handleCentre("lasso-transform-handle-corner-br")
        const dx = 30, dy = 20
        dragHandle("lasso-transform-handle-corner-br", dx, dy)
        // Opposite (TL) corner stays fixed — the anchoring invariant the
        // rotation-ignorant math broke.
        const tlAfter = handleCentre("lasso-transform-handle-corner-tl")
        expect(Math.abs(tlAfter.x - tlBefore.x)).toBeLessThan(2)
        expect(Math.abs(tlAfter.y - tlBefore.y)).toBeLessThan(2)
        // Dragged (BR) corner follows the cursor by exactly (dx, dy).
        const brAfter = handleCentre("lasso-transform-handle-corner-br")
        expect(Math.abs(brAfter.x - (brBefore.x + dx))).toBeLessThan(2)
        expect(Math.abs(brAfter.y - (brBefore.y + dy))).toBeLessThan(2)
        // Scales stay sane (the spasm produced wild/coupled values).
        const sx = parseFloat(getText("probe-rot-scale-x"))
        const sy = parseFloat(getText("probe-rot-scale-y"))
        expect(sx).toBeGreaterThan(0.5)
        expect(sx).toBeLessThan(3)
        expect(sy).toBeGreaterThan(0.5)
        expect(sy).toBeLessThan(3)
    })

    test("right-edge drag under rotation keeps the left edge anchored (1-axis)", () => {
        mountTestHarness(<RotatedDragHarness />)
        advanceFrames(2)
        magerie.injectPointerCaptureLoss()
        const leftBefore = handleCentre("lasso-transform-handle-edge-left")
        dragHandle("lasso-transform-handle-edge-right", 24, 16)
        const leftAfter = handleCentre("lasso-transform-handle-edge-left")
        expect(Math.abs(leftAfter.x - leftBefore.x)).toBeLessThan(2)
        expect(Math.abs(leftAfter.y - leftBefore.y)).toBeLessThan(2)
        // Horizontal-edge drag is a 1-axis scale: scale.y stays ~1.
        const sy = parseFloat(getText("probe-rot-scale-y"))
        expect(Math.abs(sy - 1)).toBeLessThan(0.05)
    })
})
