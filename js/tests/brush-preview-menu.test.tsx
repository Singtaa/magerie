// Brush preview stroke menu (#546 UX).
//
// Right-clicking a Brush node's preview area opens a dedicated menu for the
// preview STROKE (as opposed to the node menu):
//
//   Reset Stroke           -> the factory stroke
//   Apply Default Stroke   -> the user's saved default
//   Save Stroke as Default -> this stroke becomes the default for new nodes
//   Clear Saved Default    -> forget it (factory becomes the default again)
//
// The disabled states carry the meaning here: an action that would be a no-op
// (reset a node already on the factory stroke, apply a default that doesn't
// exist) must read as unavailable rather than silently doing nothing.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode, brushPreviewMenuItems } from "../src/node-graph"
import type { Graph, ContextMenuItem, ToolMode, PreviewStrokeValue } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { paintStroke } from "./node-graph-utils"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

function stroke(tag: string): PreviewStrokeValue {
    return {
        points: [
            { x: 0.2, y: 0.5, pressure: 0.7 },
            { x: 0.8, y: 0.5, pressure: 0.7 },
        ],
        sizeRatio: 0.05,
        aspect: 1.4,
        opacity: 1,
        strokeId: tag,
    }
}

/** Items carry either an id+label or a separator; narrow to the actionable. */
function actionable(items: ReturnType<typeof brushPreviewMenuItems>) {
    return items.filter((i): i is Extract<typeof i, { id: string; label: string; onSelect: () => void }> => "id" in i)
}

function build(current: PreviewStrokeValue | undefined, dflt: PreviewStrokeValue | undefined) {
    const applied: Array<PreviewStrokeValue | undefined> = []
    const saved: Array<PreviewStrokeValue | undefined> = []
    const items = brushPreviewMenuItems({
        currentStroke: current,
        defaultStroke: dflt,
        applyStroke: s => applied.push(s),
        saveDefault: s => saved.push(s),
    })
    const byId = new Map(actionable(items).map(i => [i.id, i]))
    return { items, byId, applied, saved }
}

describe("brush preview stroke menu (#546)", () => {
    test("offers the four stroke actions, in a stable order", () => {
        const { byId } = build(stroke("cur"), stroke("def"))
        expect(byId.get("brush-preview-reset")!.label).toBe("Reset Stroke")
        expect(byId.get("brush-preview-apply-default")!.label).toBe("Apply Default Stroke")
        expect(byId.get("brush-preview-save-default")!.label).toBe("Save Stroke as Default")
        expect(byId.get("brush-preview-clear-default")!.label).toBe("Clear Saved Default")
    })

    test("Reset clears the node's stroke (undefined = fall back to factory)", () => {
        const { byId, applied } = build(stroke("cur"), undefined)
        byId.get("brush-preview-reset")!.onSelect()
        expect(applied.length).toBe(1)
        expect(applied[0]).toBe(undefined)
    })

    test("Apply Default installs the saved default, not the factory stroke", () => {
        const dflt = stroke("def")
        const { byId, applied } = build(stroke("cur"), dflt)
        byId.get("brush-preview-apply-default")!.onSelect()
        expect(applied[0]).toBe(dflt)
    })

    test("Save as Default stores THIS node's stroke", () => {
        const cur = stroke("cur")
        const { byId, saved } = build(cur, undefined)
        byId.get("brush-preview-save-default")!.onSelect()
        expect(saved[0]).toBe(cur)
    })

    test("Clear Saved Default removes it", () => {
        const { byId, saved } = build(stroke("cur"), stroke("def"))
        byId.get("brush-preview-clear-default")!.onSelect()
        expect(saved.length).toBe(1)
        expect(saved[0]).toBe(undefined)
    })

    test("on a factory-stroke node, Reset and Save-as-Default are unavailable", () => {
        // Nothing to reset to, and nothing worth saving: both would be no-ops.
        const { byId } = build(undefined, stroke("def"))
        expect(byId.get("brush-preview-reset")!.disabled).toBe(true)
        expect(byId.get("brush-preview-save-default")!.disabled).toBe(true)
        // But applying the saved default is exactly what you'd want here.
        expect(byId.get("brush-preview-apply-default")!.disabled).toBe(false)
    })

    test("with no saved default, both default-consuming actions are unavailable", () => {
        // "Apply Default" must not silently duplicate Reset when the default
        // IS the factory stroke.
        const { byId } = build(stroke("cur"), undefined)
        expect(byId.get("brush-preview-apply-default")!.disabled).toBe(true)
        expect(byId.get("brush-preview-clear-default")!.disabled).toBe(true)
        expect(byId.get("brush-preview-reset")!.disabled).toBe(false)
        expect(byId.get("brush-preview-save-default")!.disabled).toBe(false)
    })

    test("a degenerate one-point stroke counts as no stroke", () => {
        const oneDab: PreviewStrokeValue = { ...stroke("x"), points: [{ x: 0.5, y: 0.5, pressure: 1 }] }
        const { byId } = build(oneDab, oneDab)
        expect(byId.get("brush-preview-save-default")!.disabled).toBe(true)
        expect(byId.get("brush-preview-apply-default")!.disabled).toBe(true)
    })
})

// Routing: the preview menu must win in BOTH tool modes.
//
// Two different failure modes were shipped and caught on the board:
//   - Pointer mode fell through to the NODE menu (Cut / Copy / Frame Node),
//     because GraphNodeSlot maps node props explicitly and never forwarded
//     the new callback - BrushNode saw `undefined` and ignored the click.
//   - Brush mode fell through to the BOARD menu (Reset Zoom / Frame All),
//     because a brush node's body is `pointerEvents: none` while painting so
//     strokes reach the paint layer - which routes right-clicks past the node
//     entirely. That mode is served by a graph-level hit test instead.

const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas
const emptyRegistry = new CommandRegistry<{}>()
const ROUTE_ID = "brush-menu-route"
let openedIds: string[] = []
let lastMenuItems: ContextMenuItem[] = []

function RouteHarness({ toolModeRef }: { toolModeRef: { current: ToolMode } }) {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    toolModeRef.current = toolMode
    const graphRef = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", id: ROUTE_ID, x: 120, y: 120 })],
        connections: [],
    }).current
    const actionLog = useMemo(() => new ActionLog(), [])
    const onOpen = useCallback((items: ContextMenuItem[]) => {
        openedIds = items.map(i => ("id" in i ? i.id : "sep"))
        lastMenuItems = items
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 900, height: 700 }}>
                    <Pressable testID="set-brush-mode" onPress={() => setToolMode("brush")}>
                        <View style={{ width: 1, height: 1 }} />
                    </Pressable>
                    <View style={{ flex: 1 }}>
                        <NodeGraph initialGraph={graphRef} toolMode={toolMode} actionLog={actionLog} onOpenContextMenu={onOpen} />
                    </View>
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function rightClickPreview(): void {
    const el = magerie.findElementByTestId(`playback-image-${ROUTE_ID}`)
    if (!el) throw new Error(`playback-image-${ROUTE_ID} not found`)
    const r = el.getScreenRect()
    pointerSequence([{ type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2, button: 2 }])
    advanceFrames(2)
}

/** Cheap content hash of the rendered preview: enough to tell "the stroke
 *  changed" from "nothing happened". Returns null when unreadable. */
function readPreviewSignature(): string | null {
    magerie.forceRender?.()
    const el = magerie.findElementByTestId(`playback-image-${ROUTE_ID}`)
    if (!el) return null
    const r = el.getScreenRect()
    // Sample a horizontal band across the middle of the preview, where a
    // stroke lives; the factory and a painted stroke differ along it.
    let sig = ""
    const y = Math.round(r.y + r.height / 2)
    for (let i = 1; i < 16; i++) {
        const x = Math.round(r.x + (r.width * i) / 16)
        const px = magerie.readPixel?.(x, y)
        if (!px) return null
        sig += `${px.r},${px.g},${px.b},${px.a};`
    }
    return sig
}

describeIf(nativeReady, "brush preview menu routing (#546)", () => {
    test("pointer mode: right-click on the preview opens the STROKE menu, not the node menu", () => {
        const toolModeRef = { current: "select" as ToolMode }
        mountTestHarness(<RouteHarness toolModeRef={toolModeRef} />)
        advanceFrames(2)
        openedIds = []
        rightClickPreview()
        if (!openedIds.includes("brush-preview-reset")) {
            throw new Error(
                `Expected the preview stroke menu; got [${openedIds.join(", ")}]. ` +
                `"cut"/"copy" means the node menu won (check GraphNodeSlot forwards ` +
                `onPreviewContextMenu to BrushNode).`,
            )
        }
    })

    test("brush mode: the preview menu still wins over the board menu", () => {
        const toolModeRef = { current: "select" as ToolMode }
        mountTestHarness(<RouteHarness toolModeRef={toolModeRef} />)
        advanceFrames(2)
        magerie.injectClickOnElement("set-brush-mode")
        flushAll()
        advanceFrames(2)
        openedIds = []
        rightClickPreview()
        if (!openedIds.includes("brush-preview-reset")) {
            throw new Error(
                `Expected the preview stroke menu in brush mode; got [${openedIds.join(", ")}]. ` +
                `"reset-zoom"/"frame-all" means it fell through to the board menu (the node ` +
                `body is pointerEvents:none while painting, so the graph-level hit test in ` +
                `getBrushPreviewMenuItems is what must claim it).`,
            )
        }
    })

    test("Reset actually changes the rendered preview after a painted stroke", () => {
        // The field bug: Reset cleared both stroke stores but the preview kept
        // showing the painted stroke, for two independent reasons - a stale
        // per-component recordedPathRef that only ever assigned (never
        // cleared), and the live paint composite, which the display prefers
        // over the auto-preview while a session exists. Pixels are the only
        // honest assertion here: internals can all look "cleared" while the
        // user still sees the old stroke.
        const toolModeRef = { current: "select" as ToolMode }
        mountTestHarness(<RouteHarness toolModeRef={toolModeRef} />)
        advanceFrames(2)
        magerie.injectClickOnElement("set-brush-mode")
        flushAll()
        advanceFrames(2)

        // Paint a stroke across the preview.
        const el = magerie.findElementByTestId(`playback-image-${ROUTE_ID}`)!
        const r = el.getScreenRect()
        const cy = r.y + r.height / 2
        paintStroke(r.x + r.width * 0.2, cy, r.x + r.width * 0.8, cy)
        advanceFrames(6)

        const painted = readPreviewSignature()
        if (painted === null) throw new Error("preview texture unreadable after painting")

        // Reset through the real menu action.
        openedIds = []
        rightClickPreview()
        const reset = lastMenuItems.find(i => "id" in i && i.id === "brush-preview-reset")
        if (!reset || !("onSelect" in reset)) throw new Error(`Reset item missing: [${openedIds.join(", ")}]`)
        if (reset.disabled) throw new Error("Reset was disabled after painting a stroke")
        reset.onSelect()
        advanceFrames(8)

        const afterReset = readPreviewSignature()
        if (afterReset === null) throw new Error("preview texture unreadable after Reset")
        if (afterReset === painted) {
            throw new Error(
                "Reset left the preview pixel-identical to the painted stroke. " +
                "Check (a) runAutoPreviewRegen clears recordedPathRef when neither a live " +
                "recording nor params.previewStroke exists, and (b) applyStroke drops the " +
                "paint session, whose composite the display prefers over the auto-preview.",
            )
        }
    })

    test("right-click OFF the preview still gets the ordinary menus", () => {
        const toolModeRef = { current: "select" as ToolMode }
        mountTestHarness(<RouteHarness toolModeRef={toolModeRef} />)
        advanceFrames(2)
        openedIds = []
        // Empty board, far from the node.
        pointerSequence([{ type: "down", x: 850, y: 660, button: 2 }])
        advanceFrames(2)
        expect(openedIds.includes("brush-preview-reset")).toBe(false)
        expect(openedIds.length).toBeGreaterThan(0)
    })
})
