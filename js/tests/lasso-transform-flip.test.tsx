// Free Transform Flip / Rotate 90 (lasso Transform sub-mode).
//
// A flip is a NEGATIVE per-axis scale in the piece's own Transformation,
// around its pivot; Rotate 90 adds a quarter turn. Covers:
//   - Pure helpers: flipTransformation / rotateTransformation, the
//     transformMenuItems builder, computeOverlayRect's flip flags and the
//     overlay style transform
//   - Handle drags: with allowFlip (lasso) dragging an edge past the
//     opposite edge mirrors the piece; without it (Frame members) the
//     scale clamps positive
//   - GPU commit: a negative scale bakes mirrored pixels (native
//     BlitTextureAffine keeps the sign)
//   - e2e for an Image node AND a Flipbook frame: lift, right-click the
//     piece, Flip Vertical, commit; the preview mirrors on screen, the
//     committed pixels mirror in the layer, and Cmd+Z inside the transform
//     undoes exactly the one flip

import React, { useCallback, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { useSharedValue } from "../src/animation"
import { ThemeProvider } from "../src/theme"
import { ContextMenuProvider, useContextMenu } from "../src/components"
import type { DesignTool } from "../src/components"
import { NodeGraph, createGraphNode, transformMenuItems, getNodeGraphRenderCount } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction, ContextMenuItem } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { getPaintSession, getActiveFlipbookFrame, releaseAllFlipbookSessions } from "../src/canvas"
import {
    TransformOverlay,
    applyTransformation,
    transformationFromPivot,
    flipTransformation,
    rotateTransformation,
    computeOverlayRect,
    overlayRectTransform,
    makeNodeTransform,
    liftFromNodes,
    commitFloatingBufferWithTransform,
    releaseCommitChanges,
    releaseLiftedSources,
    type Transformation,
    type FloatingOverlay,
    type OpsBbox,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { paintStroke } from "./node-graph-utils"
import {
    skip,
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    advanceFrames,
    click,
    rightClickAt,
    elementExists,
    expectElement,
    auditLayout,
    getText,
    getRect,
    pressKey,
    missing,
    primaryModifier,
    pointerSequence,
} from "./framework"
import type { MenuItemOrSeparator } from "../src/components/types"

// Pure helpers

function near(a: { x: number; y: number }, b: { x: number; y: number }, eps = 1e-6): boolean {
    return Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps
}

describe("Free Transform flip - transformation helpers", () => {
    const t0 = transformationFromPivot({ x: 100, y: 50 })

    test("flip horizontal mirrors x around the pivot, leaves y", () => {
        const t = flipTransformation(t0, "horizontal")
        expect(t.scale).toEqual({ x: -1, y: 1 })
        expect(near(applyTransformation(t, { x: 130, y: 70 }), { x: 70, y: 70 })).toBe(true)
        expect(near(applyTransformation(t, { x: 100, y: 50 }), { x: 100, y: 50 })).toBe(true)
    })

    test("flip vertical mirrors y around the pivot, leaves x", () => {
        const t = flipTransformation(t0, "vertical")
        expect(t.scale).toEqual({ x: 1, y: -1 })
        expect(near(applyTransformation(t, { x: 130, y: 70 }), { x: 130, y: 30 })).toBe(true)
    })

    test("flipping twice is the identity; a flip keeps an existing scale magnitude", () => {
        const scaled: Transformation = { ...t0, scale: { x: 2, y: 0.5 } }
        const once = flipTransformation(scaled, "horizontal")
        expect(once.scale).toEqual({ x: -2, y: 0.5 })
        expect(flipTransformation(once, "horizontal").scale).toEqual({ x: 2, y: 0.5 })
    })

    test("a flip on a rotated piece mirrors in the PIECE's frame, not the world's", () => {
        // Rotated 90 CW: the piece's local x axis points world-down. A
        // horizontal flip (local x) then moves a point along world y.
        const rotated = rotateTransformation(t0, Math.PI / 2)
        const flipped = flipTransformation(rotated, "horizontal")
        const p = { x: 130, y: 50 } // 30 along local +x
        expect(near(applyTransformation(rotated, p), { x: 100, y: 80 }, 1e-4)).toBe(true)
        expect(near(applyTransformation(flipped, p), { x: 100, y: 20 }, 1e-4)).toBe(true)
    })

    test("rotate 90 turns clockwise on screen (y-down) and accumulates", () => {
        const t = rotateTransformation(t0, Math.PI / 2)
        // A point to the right of the pivot lands below it.
        expect(near(applyTransformation(t, { x: 130, y: 50 }), { x: 100, y: 80 }, 1e-4)).toBe(true)
        const full = rotateTransformation(rotateTransformation(rotateTransformation(t, Math.PI / 2), Math.PI / 2), Math.PI / 2)
        expect(full.rotation).toBeCloseTo(2 * Math.PI)
        expect(full.translate).toEqual(t0.translate)
        expect(full.pivot).toEqual(t0.pivot)
    })
})

describe("Free Transform flip - transformMenuItems", () => {
    test("Flip Horizontal, Flip Vertical, Rotate 90° CW, each dispatching its own handler", () => {
        const calls: string[] = []
        const items = transformMenuItems({
            flipHorizontal: () => calls.push("h"),
            flipVertical: () => calls.push("v"),
            rotate90: () => calls.push("r"),
        })
        const plain = items.map(i => {
            if ("separator" in i || "stepper" in i || "submenu" in i) throw new Error("expected plain items only")
            return i
        })
        expect(plain.map(i => i.label)).toEqual(["Flip Horizontal", "Flip Vertical", "Rotate 90° CW"])
        for (const i of plain) i.onSelect()
        expect(calls).toEqual(["h", "v", "r"])
    })
})

describe("Free Transform flip - overlay rect", () => {
    function overlayWith(userScale: { x: number; y: number }, userRotation = 0): { rect: ReturnType<typeof computeOverlayRect> } {
        const node: GraphNode = {
            id: "n", type: "image", x: 0, y: 0, label: "Image",
            inputs: [], outputs: [], width: 100, height: 100,
        }
        const t = makeNodeTransform(node, { w: 100, h: 100 })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: 40, canvasH: 20,
            sourceTransform: t,
            dragWorldDelta: { x: 0, y: 0 },
            userScale,
            userRotation,
        }
        return { rect: computeOverlayRect(overlay, t) }
    }

    test("a negative scale keeps a positive rect and raises the flip flag", () => {
        const { rect } = overlayWith({ x: -1, y: 1 })
        expect(rect.width).toBe(40)
        expect(rect.height).toBe(20)
        expect(rect.flipX).toBe(true)
        expect(rect.flipY).toBe(false)
        expect(overlayRectTransform(rect)).toEqual([{ scaleX: -1 }])
    })

    test("unflipped + unrotated has no transform; rotation and both flips compose", () => {
        expect(overlayRectTransform(overlayWith({ x: 1, y: 1 }).rect)).toBe(undefined)
        const { rect } = overlayWith({ x: -2, y: -1 }, 0.5)
        expect(rect.width).toBe(80)
        expect(overlayRectTransform(rect)).toEqual([{ rotate: "0.5rad" }, { scaleX: -1 }, { scaleY: -1 }])
    })
})

// Handle drags: past the opposite edge

const STD_RECT: OpsBbox = { minX: 50, minY: 40, maxX: 250, maxY: 160 }

function FlipDragHarness({ allowFlip, initial }: { allowFlip: boolean; initial?: Partial<Transformation> }) {
    const [transformation, setTransformation] = useState<Transformation>(() => ({
        ...transformationFromPivot({ x: 150, y: 100 }),
        ...initial,
    }))
    const x = useSharedValue(0)
    const y = useSharedValue(0)
    const scale = useSharedValue(1)
    const screenToWorld = useCallback((cx: number, cy: number) => ({ x: cx, y: cy }), [])
    return (
        <ThemeProvider>
            <View testID="flip-drag-root" style={{ width: 320, height: 240 }}>
                <TransformOverlay
                    active
                    allowFlip={allowFlip}
                    localRect={STD_RECT}
                    transformation={transformation}
                    viewportX={x}
                    viewportY={y}
                    viewportScale={scale}
                    worldScale={scale.value as number}
                    screenToWorld={screenToWorld}
                    onTransformationChange={setTransformation}
                />
                <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                    <Text testID="probe-scale-x">{String(transformation.scale.x)}</Text>
                    <Text testID="probe-scale-y">{String(transformation.scale.y)}</Text>
                    <Text testID="probe-translate-x">{String(transformation.translate.x)}</Text>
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
    magerie.injectDrag(cx, cy, cx + dx, cy + dy, { steps: 6, modifiers })
}

function probe(id: string): number {
    return parseFloat(getText(id))
}

describe("Free Transform flip - drag past the opposite edge", () => {
    test("allowFlip: right edge dragged past the left edge mirrors x (negative scale)", () => {
        mountTestHarness(<FlipDragHarness allowFlip />)
        advanceFrames(2)
        // Right edge (250, 100) → (10, 100): 40 px past the left edge at 50.
        //   scale.x = (10 - 50) / 200 = -0.2, translate.x = (10+50)/2 - 150 = -120
        dragFromHandle("lasso-transform-handle-edge-right", -240, 0)
        expect(Math.abs(probe("probe-scale-x") - -0.2)).toBeLessThan(0.03)
        expect(Math.abs(probe("probe-scale-y") - 1)).toBeLessThan(0.01)
        expect(Math.abs(probe("probe-translate-x") - -120)).toBeLessThan(2)
    })

    test("without allowFlip (Frame members) the same drag clamps to a small positive scale", () => {
        mountTestHarness(<FlipDragHarness allowFlip={false} />)
        advanceFrames(2)
        dragFromHandle("lasso-transform-handle-edge-right", -240, 0)
        const sx = probe("probe-scale-x")
        expect(sx).toBeGreaterThan(0)
        expect(sx).toBeLessThan(0.05)
    })

    test("a menu-flipped piece stays flipped when its edge is resized", () => {
        // Start mirrored (scale.x = -1): the handle named "right" now sits on
        // the world LEFT at x=50. Dragging it further left grows the piece,
        // and it must stay mirrored, not snap back positive.
        mountTestHarness(<FlipDragHarness allowFlip initial={{ scale: { x: -1, y: 1 } }} />)
        advanceFrames(2)
        const r = getRect("lasso-transform-handle-edge-right")
        expect(Math.abs(r.x + r.width / 2 - STD_RECT.minX)).toBeLessThan(1)
        dragFromHandle("lasso-transform-handle-edge-right", -20, 0)
        // Width grows 200 → 220 and the sign is kept.
        expect(Math.abs(probe("probe-scale-x") - -1.1)).toBeLessThan(0.03)
    })

    test("Shift corner drag on a mirrored piece keeps the mirror (uniform scale)", () => {
        mountTestHarness(<FlipDragHarness allowFlip initial={{ scale: { x: -1, y: 1 } }} />)
        advanceFrames(2)
        // Mirrored in x: the "br" handle sits at world (50, 160). Drag it
        // outward along its diagonal (left + down).
        dragFromHandle("lasso-transform-handle-corner-br", -20, 12, magerie.Modifier.Shift)
        const sx = probe("probe-scale-x")
        const sy = probe("probe-scale-y")
        expect(sx).toBeLessThan(-1)
        expect(sy).toBeGreaterThan(1)
        // Uniform: magnitudes match.
        expect(Math.abs(Math.abs(sx) - sy)).toBeLessThan(0.02)
    })
})

// GPU commit: a negative scale bakes mirrored pixels

describe("Free Transform flip - commit", () => {
    test("scale.x = -1 around the centre bakes the left-half piece onto the right half", () => {
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        if (!gpu) return skip(missing("gpu"))
        const w = 8, h = 8
        // Left half opaque white, right half transparent.
        const rgba = new Uint8Array(w * h * 4)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w / 2; x++) {
                const i = (y * w + x) * 4
                rgba[i] = 255; rgba[i + 1] = 255; rgba[i + 2] = 255; rgba[i + 3] = 255
            }
        }
        const stamp = gpu.createTextureFromRGBA(rgba, w, h)
        const dest = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
        const node: GraphNode = {
            id: "n", type: "image", x: 0, y: 0, label: "Image",
            inputs: [], outputs: [], width: w, height: h,
        }
        const layer = { tex: stamp }
        const transforms = new Map([[node.id, makeNodeTransform(node, { w, h })]])
        const lifted = liftFromNodes(
            [{ nodeId: node.id, canvasW: w, canvasH: h, mask: new Uint8Array(w * h).fill(255) }],
            transforms,
            () => ({ textureId: layer.tex, layerId: null }),
        )
        expect(lifted).toHaveLength(1)
        layer.tex = dest
        const installed = { textureId: "" }
        const t = flipTransformation(transformationFromPivot({ x: w / 2, y: h / 2 }), "horizontal")
        const changes = commitFloatingBufferWithTransform(
            lifted, t, [node], () => ({ w, h }),
            () => ({ textureId: layer.tex, layerId: null }),
            (_id, newId) => { installed.textureId = newId },
        )
        expect(changes).toHaveLength(1)
        const back = gpu.readbackTexture(installed.textureId)!
        for (let y = 1; y < h - 1; y++) {
            // Mirrored: the right half is now opaque, the left half empty.
            expect(back.data[(y * w + 1) * 4 + 3]).toBeLessThan(40)
            expect(back.data[(y * w + (w - 2)) * 4 + 3]).toBeGreaterThan(200)
        }
        releaseCommitChanges(changes)
        releaseLiftedSources(lifted)
        gpu.releaseTexture(dest)
        gpu.releaseTexture(stamp)
    })
})

// End-to-end through NodeGraph: Image node and Flipbook frame

const emptyRegistry = new CommandRegistry<{}>()

function GraphWithMenu({
    initialGraph, actionLog, tool, designTool, transformActive, exitIntentRef,
}: {
    initialGraph: Graph
    actionLog: ActionLog
    tool: ToolMode
    designTool: DesignTool | null
    transformActive: boolean
    exitIntentRef: React.MutableRefObject<"cancel" | "commit">
}) {
    const { openContextMenu } = useContextMenu()
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    const handleOpenContextMenu = useCallback((items: ContextMenuItem[], position: { x: number; y: number }) => {
        const menuItems: MenuItemOrSeparator[] = items.map(item => {
            if ("separator" in item || "stepper" in item || "submenu" in item) return { separator: true as const }
            return { label: item.label, onSelect: item.onSelect, disabled: item.disabled, shortcut: item.shortcut }
        })
        openContextMenu(menuItems, position)
    }, [openContextMenu])
    return (
        <NodeGraph
            initialGraph={initialGraph}
            actionLog={actionLog}
            toolMode={tool}
            activeDesignTool={designTool}
            lassoTransformActive={transformActive}
            getLassoTransformExitIntent={() => exitIntentRef.current}
            onAction={handleAction}
            onOpenContextMenu={handleOpenContextMenu}
        />
    )
}

function Harness({ initialGraph, actionLog }: { initialGraph: Graph; actionLog: ActionLog }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const [designTool, setDesignTool] = useState<DesignTool | null>(null)
    const [transformActive, setTransformActive] = useState(false)
    const exitIntentRef = useRef<"cancel" | "commit">("cancel")
    const button = (testID: string, onPress: () => void) => (
        <Pressable testID={testID} onPress={onPress}>
            <View style={{ width: 1, height: 1 }} />
        </Pressable>
    )
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                            {button("set-tool-select", () => setTool("select"))}
                            {button("set-tool-brush", () => setTool("brush"))}
                            {button("set-design-lasso", () => setDesignTool("lasso"))}
                            {button("set-design-none", () => setDesignTool(null))}
                            {button("enter-transform", () => { exitIntentRef.current = "cancel"; setTransformActive(true) })}
                            {button("commit-transform", () => { exitIntentRef.current = "commit"; setTransformActive(false) })}
                            <View style={{ flex: 1 }}>
                                <GraphWithMenu
                                    initialGraph={initialGraph}
                                    actionLog={actionLog}
                                    tool={tool}
                                    designTool={designTool}
                                    transformActive={transformActive}
                                    exitIntentRef={exitIntentRef}
                                />
                            </View>
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

interface Kind {
    name: string
    nodeId: string
    graph: () => Graph
    /** The texture the lift cuts from and the commit bakes into. */
    layerTexture: () => string | null
}

const KINDS: Kind[] = [
    {
        name: "Image node",
        nodeId: "img1",
        graph: () => ({ nodes: [createGraphNode({ type: "image", id: "img1", x: 300, y: 120 })], connections: [] }),
        layerTexture: () => {
            const s = getPaintSession("img1")
            return s ? s.layerTextureId(s.activeLayerId) : null
        },
    },
    {
        name: "Flipbook frame",
        nodeId: "fb1",
        graph: () => ({ nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 120 })], connections: [] }),
        layerTexture: () => {
            const f = getActiveFlipbookFrame("fb1")
            return f ? f.session.layerTextureId(f.layerId) : null
        },
    },
]

/** Normalised centroid of every inked (alpha > 0) texel in the layer. */
function inkCentroid(kind: Kind): { fx: number; fy: number; count: number } {
    const tex = kind.layerTexture()
    if (!tex) throw new Error(`${kind.name}: no layer texture`)
    const rb = magerie.gpu!.readbackTexture(tex)
    if (!rb) throw new Error(`${kind.name}: readback failed`)
    let sx = 0, sy = 0, n = 0
    for (let y = 0; y < rb.height; y++) {
        for (let x = 0; x < rb.width; x++) {
            if (rb.data[(y * rb.width + x) * 4 + 3] > 0) { sx += x; sy += y; n++ }
        }
    }
    return n === 0 ? { fx: NaN, fy: NaN, count: 0 } : { fx: sx / n / rb.width, fy: sy / n / rb.height, count: n }
}

/** The checker's light and dark squares (CHECKER_LIGHT / CHECKER_DARK). */
const CHECKER_LUMS = [255, 204]

/** Two background samples match: the same luminance, or both a checker square. */
function sameBackground(a: number, b: number): boolean {
    if (Math.abs(a - b) < 20) return true
    const onChecker = (l: number) => CHECKER_LUMS.some(c => Math.abs(l - c) < 20)
    return onChecker(a) && onChecker(b)
}

function screenLum(x: number, y: number): number {
    magerie.forceRender()
    const p = magerie.readPixel(Math.round(x), Math.round(y))
    if (!p) throw new Error(`readPixel(${x}, ${y}) failed`)
    return (p.r + p.g + p.b) / 3
}

function dragLasso(points: ReadonlyArray<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }])
    for (let i = 1; i < points.length; ++i) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
    advanceFrames(2)
}

/** Paint a short stroke 30 px above the node centre, then lasso a rect
 *  whose vertical centre sits DROP px below the stroke, so a vertical flip
 *  around the selection's pivot moves the ink 2*DROP px down. Returns the
 *  stroke centre.
 *
 *  Off centre on purpose: an Image node's lifted texture is canvas-sized
 *  and centred on the node, so for a stroke AT the centre a translate-only
 *  bug (the piece's centre reflected, its pixels not) lands the ink exactly
 *  where a real mirror would. */
const DROP = 20
function paintAndLasso(kind: Kind): { cx: number; cy: number } {
    const el = magerie.findElementByTestId(`node-${kind.nodeId}`)!
    const r = el.getScreenRect()
    const cx = r.x + r.width / 2
    const cy = r.y + r.height / 2 - 30
    click("set-tool-brush")
    flushAll()
    paintStroke(cx - 5, cy, cx + 5, cy, { steps: 2 })
    advanceFrames(3)
    click("set-tool-select")
    flushAll()
    click("set-design-lasso")
    flushAll()
    const top = cy - DROP
    const bottom = cy + 3 * DROP
    dragLasso([[cx - 40, top], [cx + 40, top], [cx + 40, bottom], [cx - 40, bottom]])
    click("set-design-none")
    flushAll()
    return { cx, cy }
}

function openTransformMenuAndPick(at: { x: number; y: number }, index: number): void {
    rightClickAt(at.x, at.y)
    advanceFrames(2)
    expectElement("context-menu").toBeVisible()
    click(`context-menu-item-${index}`)
    advanceFrames(3)
}

const FLIP_VERTICAL = 1

describe("Free Transform flip e2e", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    for (const kind of KINDS) {
        test(`${kind.name}: right-click the lifted piece, Flip Vertical, commit mirrors the pixels`, () => {
            if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
            mountTestHarness(<Harness initialGraph={kind.graph()} actionLog={actionLog} />)
            advanceFrames(3)

            const { cx, cy } = paintAndLasso(kind)
            const before = inkCentroid(kind)
            expect(before.count).toBeGreaterThan(0)

            click("enter-transform")
            advanceFrames(3)
            expect(elementExists("lasso-transform-overlay")).toBe(true)
            expect(elementExists(`floating-overlay-clip-${kind.nodeId}`)).toBe(true)

            // The preview, before the flip: ink at the stroke, not at its mirror.
            const inkAt = screenLum(cx, cy)
            const mirrorAt = screenLum(cx, cy + 2 * DROP)
            expect(Math.abs(inkAt - mirrorAt)).toBeGreaterThan(30)

            // The menu opens on the piece while the transform is live.
            rightClickAt(cx, cy + DROP)
            advanceFrames(2)
            expectElement("context-menu").toBeVisible()
            expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
            // The three-item transform menu, not the selection menu (which
            // has at least seven rows).
            expect(elementExists("context-menu-item-2")).toBe(true)
            expect(elementExists("context-menu-item-3")).toBe(false)
            click(`context-menu-item-${FLIP_VERTICAL}`)
            advanceFrames(3)
            expect(elementExists("context-menu")).toBe(false)
            expect(elementExists("lasso-transform-overlay")).toBe(true)

            // The preview mirrored on screen: the ink is at the mirror, and
            // the stroke's pixel shows what the mirror showed before. On an
            // Image node that is the transparency checker, light or dark
            // square (its cells are a fixed size on the board, so the two
            // spots need not share a square).
            expect(Math.abs(screenLum(cx, cy + 2 * DROP) - inkAt)).toBeLessThan(20)
            expect(sameBackground(screenLum(cx, cy), mirrorAt)).toBe(true)

            click("commit-transform")
            advanceFrames(3)
            const after = inkCentroid(kind)
            // Same ink, same column, moved down by the mirror distance.
            expect(Math.abs(after.fx - before.fx)).toBeLessThan(0.01)
            expect(after.fy - before.fy).toBeGreaterThan(0.03)
        })

        test(`${kind.name}: Cmd+Z inside the transform undoes exactly the flip`, () => {
            if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
            mountTestHarness(<Harness initialGraph={kind.graph()} actionLog={actionLog} />)
            advanceFrames(3)

            const { cx, cy } = paintAndLasso(kind)
            const before = inkCentroid(kind)
            expect(before.count).toBeGreaterThan(0)

            click("enter-transform")
            advanceFrames(3)
            const inkAt = screenLum(cx, cy)
            openTransformMenuAndPick({ x: cx, y: cy + DROP }, FLIP_VERTICAL)
            // Liveness: the flip really happened before we undo it.
            expect(Math.abs(screenLum(cx, cy + 2 * DROP) - inkAt)).toBeLessThan(20)

            pressKey("z", "KeyZ", primaryModifier())
            advanceFrames(3)
            expect(elementExists("lasso-transform-overlay")).toBe(true)
            expect(Math.abs(screenLum(cx, cy) - inkAt)).toBeLessThan(20)

            click("commit-transform")
            advanceFrames(3)
            const after = inkCentroid(kind)
            expect(Math.abs(after.fx - before.fx)).toBeLessThan(0.01)
            expect(Math.abs(after.fy - before.fy)).toBeLessThan(0.01)
        })
    }
})

// #838: the transform box is screen-constant chrome in a memoized overlay. A
// pinch moves the board natively without a React render, so sizes read from
// the scale at render time stayed at the old scale.
describe("Free Transform under a pinch zoom (#838)", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
    })

    test("the handles keep their screen size, without re-rendering NodeGraph", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
        mountTestHarness(<Harness initialGraph={KINDS[0].graph()} actionLog={new ActionLog()} />)
        advanceFrames(3)
        paintAndLasso(KINDS[0])
        click("enter-transform")
        advanceFrames(3)
        expect(elementExists("lasso-transform-overlay")).toBe(true)

        const bbox0 = getRect("lasso-transform-bbox")
        const handle0 = getRect("lasso-transform-handle-corner-br")
        const rotate0 = getRect("lasso-transform-handle-rotate")
        const renders0 = getNodeGraphRenderCount()

        magerie.injectMagnifyOnElement?.("node-graph", 0.5)   // scale 1 -> 1.5
        flushAll()
        advanceFrames(3)

        // Liveness: the board really zoomed.
        expect(getRect("lasso-transform-bbox").width / bbox0.width).toBeGreaterThan(1.4)
        expect(Math.abs(getRect("lasso-transform-handle-corner-br").width - handle0.width)).toBeLessThan(2)
        expect(Math.abs(getRect("lasso-transform-handle-rotate").width - rotate0.width)).toBeLessThan(2)
        expect(getNodeGraphRenderCount() - renders0).toBe(0)
    })
})
