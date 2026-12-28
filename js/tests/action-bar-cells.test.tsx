// Action Bar 2 (docs/design/action-bar-2.md): ten cells always, square
// tiles of 44 pt (80 x 62 cells were a slab), so the bar is 448 x 52 pt; the
// key a digit in the top left corner; an empty cell a well. A filled cell
// says what it holds (a command's icon and its parameter in the accent; a
// tool's icon in its colour; a colour's swatch; a group's silhouette and live
// count); the name is the tooltip's. Cmd+Alt+digit binds the last board
// command to that slot, as one undo step. MAGERIE_AB_LOOK_SHOTS=<dir> writes
// the bar's pictures, empty and filled.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, expectElement, auditLayout, getText, getTextElement, hover, hoverAt, pixelAt, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode } from "../src/graph-model"
import type { ActionLog } from "../src/actions"
import { createEmptyActionBar, type ActionBarData, type ActionBarSlot } from "../src/action-bar"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { registerUiIcons } from "../src/components"
import { useOverlay } from "../src/theme"

interface Host { graph: Graph; log: ActionLog; bridge: GraphCommandBridge | null; accent: string }

/** A Text's colour as native holds it. */
function inkOf(id: string): string {
    const c = getTextElement(id).getTextColor()
    const ch = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0")
    return `#${ch(c.r)}${ch(c.g)}${ch(c.b)}`
}

function RoundTrip({ initial, host, bar }: { initial: Graph; host: { current: Host | null }; bar?: ActionBarData }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const accent = useOverlay().actionBarAccentText
    host.current = { graph, log: actionLog, bridge: bridgeRef.current, accent }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                initialActionBar={bar}
            />
        </TooltipProvider>
    )
}

function mount(nodes: GraphNode[], bar?: ActionBarData): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    registerUiIcons()
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes, connections: [], annotations: { strokes: [], paths: [] } }} host={host} bar={bar} />)
    flushAll()
    hideFrameContents()
    expect(host.current!.bridge).toBeTruthy()
    return host
}

const blur = (id: string, x: number, y: number) => createGraphNode({ type: "blur", id, x, y, width: 100, label: id === "a" ? "Skin" : undefined })

/** Raise the bar: the pointer in its reveal zone, past the dwell and the slide. */
function near(): void {
    const bar = magerie.findElementByTestId("action-bar")!.getScreenRect()
    const box = magerie.findElementByTestId("action-bar-container")!.getScreenRect()
    hoverAt(bar.x - 20, box.y + box.height - 8)
    flushAll()
    magerie.advanceTime(200)
    flushAll()
    magerie.advanceTime(300)
    advanceFrames(2)
}

const ALIGN: ActionBarSlot = {
    kind: "command",
    command: { view: "board", name: "board.align", label: "Align Left", title: "Align Left", params: { mode: "left" }, needs: "nodes" },
}
const FILL: ActionBarSlot = {
    kind: "command",
    command: { view: "board", name: "image.fill", label: "Fill #E8743B", title: "Fill", detail: "#E8743B", params: { color: { r: 0.9, g: 0.45, b: 0.23 }, layer: "all" }, needs: "imageNode" },
}
const PAINT: ActionBarSlot = { kind: "tool", tool: "brush", label: "Ink Pen", brush: { presetId: "builtin:round" }, color: { r: 1, g: 0.5, b: 0 } }

function filledBar(): ActionBarData {
    const bar = createEmptyActionBar()
    bar.slots[0] = { kind: "nodeGroup", nodeIds: ["a", "b"], connectionIds: [], strokeIds: [] }
    bar.slots[1] = PAINT
    bar.slots[2] = { kind: "color", color: { r: 0.91, g: 0.45, b: 0.23 } }
    bar.slots[3] = ALIGN
    bar.slots[4] = FILL
    return bar
}

/** MAGERIE_AB_LOOK_SHOTS=<dir> writes a picture of the bar. */
function shot(name: string): void {
    const dir = magerie.getenv?.("MAGERIE_AB_LOOK_SHOTS")
    if (!dir) return
    magerie.forceRender()
    magerie.captureScreenshot(`${dir}/${name}.png`)
}

describe("Action Bar 2 - the cells", () => {
    test("ten square cells of 44 pt, filled or empty, each with its key in the corner: the bar is 448 x 52 pt", () => {
        mount([blur("a", 100, 100), blur("b", 260, 100)], filledBar())
        near()
        shot("board-filled")
        for (let i = 0; i < 10; i++) {
            expectElement(`action-bar-slot-${i}`).toHaveRect({ width: 44, height: 44 })
            expectElement(`action-bar-slot-${i}-key`).toBeVisible()
            expectElement(`action-bar-slot-${i}-key`).toBeInsideOf(`action-bar-slot-${i}-chip`)
        }
        expect(getText("action-bar-slot-9-key")).toBe("0")
        // The key sits in the top left corner.
        const key = magerie.findElementByTestId("action-bar-slot-3-key")!.getScreenRect()
        const tile = magerie.findElementByTestId("action-bar-slot-3-chip")!.getScreenRect()
        expect(`key at ${key.x - tile.x},${key.y - tile.y}: ${key.x - tile.x <= 6 && key.y - tile.y <= 6 ? "corner" : "elsewhere"}`).toBe(`key at ${key.x - tile.x},${key.y - tile.y}: corner`)
        // The cells sit in a row, a cell apart: a slot never moves.
        const x0 = magerie.findElementByTestId("action-bar-slot-0")!.getScreenRect().x
        const x9 = magerie.findElementByTestId("action-bar-slot-9")!.getScreenRect().x
        expect(x9 - x0).toBe(9 * 44)
        // Sized to its slots, about a toolbar's height, centred in the window.
        expectElement("action-bar").toHaveRect({ width: 448, height: 52 })
        const bar = magerie.findElementByTestId("action-bar")!.getScreenRect()
        expect(Math.abs(bar.x + bar.width / 2 - 1100 / 2)).toBeLessThan(1)
        expect(auditLayout("action-bar").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("an empty cell is a well with its key, so the bar reads as ten slots with nothing bound", () => {
        mount([blur("a", 100, 100)])
        near()
        shot("board-empty")
        expectElement("action-bar").toHaveRect({ width: 448, height: 52 })
        for (let i = 0; i < 10; i++) {
            expectElement(`action-bar-slot-${i}-chip`).toBeVisible()
            expectElement(`action-bar-slot-${i}-key`).toBeInsideOf(`action-bar-slot-${i}-chip`)
        }
        // The well's hairline is drawn: the tile's edge differs from the
        // glass between two cells.
        const a = magerie.findElementByTestId("action-bar-slot-4-chip")!.getScreenRect()
        const b = magerie.findElementByTestId("action-bar-slot-5-chip")!.getScreenRect()
        const gap = pixelAt(Math.round((a.x + a.width + b.x) / 2), Math.round(a.y + a.height / 2))
        const well = pixelAt(Math.round(a.x + a.width / 2), Math.round(a.y + a.height / 2))
        const lum = (p: { r: number; g: number; b: number }) => p.r + p.g + p.b
        expect(`well ${lum(well)} vs glass ${lum(gap)}: ${Math.abs(lum(well) - lum(gap)) >= 6 ? "a well" : "flat"}`).toBe(`well ${lum(well)} vs glass ${lum(gap)}: a well`)
    })

    test("a command shows its icon and its parameter in the accent; a colour parameter as the colour; its name is the tooltip's", () => {
        const bar = filledBar()
        bar.slots[6] = { kind: "command", command: { view: "board", name: "board.align", label: "Align Left 0.2 m", title: "Align Left", detail: "0.2 m", params: { mode: "left" }, needs: "nodes" } }
        const host = mount([blur("a", 100, 100), blur("b", 260, 100)], bar)
        near()
        expectElement("action-bar-slot-6-icon").toBeVisible()
        expect(getText("action-bar-slot-6-detail")).toBe("0.2 m")
        expect(inkOf("action-bar-slot-6-detail")).toBe(host.current!.accent.toLowerCase())
        expectElement("action-bar-slot-6-detail").toBeInsideOf("action-bar-slot-6-chip")
        expectElement("action-bar-slot-6-detail").toNotBeTruncated()
        expectElement("action-bar-slot-6-detail").toMeetWCAG("AA")
        expect(magerie.findElementByTestId("action-bar-slot-6-name")).toBeUndefined()
        // Icon above the parameter line, without touching.
        const r = (id: string) => magerie.findElementByTestId(`action-bar-slot-6-${id}`)!.getScreenRect()
        const gap = r("detail").y - (r("icon").y + r("icon").height)
        expect(`gap ${gap}: ${gap >= 2 ? "clear" : "touching"}`).toBe(`gap ${gap}: clear`)
        // Fill's colour is a bar in that colour under its icon, not its hex.
        expect(magerie.findElementByTestId("action-bar-slot-4-detail")).toBeUndefined()
        expectElement("action-bar-slot-4-detail-colour").toBeVisible()
        expectElement("action-bar-slot-4-detail-colour").toBeInsideOf("action-bar-slot-4-chip")
        const bar4 = magerie.findElementByTestId("action-bar-slot-4-detail-colour")!.getScreenRect()
        const icon4 = magerie.findElementByTestId("action-bar-slot-4-icon")!.getScreenRect()
        expect(bar4.y - (icon4.y + icon4.height) >= 2).toBe(true)
        // #E8743B, as drawn.
        const px = pixelAt(Math.round(bar4.x + bar4.width / 2), Math.round(bar4.y + bar4.height / 2))
        const off = Math.abs(px.r - 232) + Math.abs(px.g - 116) + Math.abs(px.b - 59)
        expect(`fill bar ${px.r},${px.g},${px.b}: ${off <= 6 ? "the colour" : "not the colour"}`).toBe(`fill bar ${px.r},${px.g},${px.b}: the colour`)
        // A command without a parameter shows none, its icon in the middle.
        expect(magerie.findElementByTestId("action-bar-slot-3-detail")).toBeUndefined()
        const icon = magerie.findElementByTestId("action-bar-slot-3-icon")!.getScreenRect()
        const tile = magerie.findElementByTestId("action-bar-slot-3-chip")!.getScreenRect()
        expect(Math.abs(icon.y + icon.height / 2 - (tile.y + tile.height / 2))).toBeLessThan(1)
    })

    test("a tool shows its icon; a colour its swatch", () => {
        mount([blur("a", 100, 100), blur("b", 260, 100)], filledBar())
        near()
        expectElement("action-bar-slot-1-icon").toBeVisible()
        expectElement("action-bar-slot-1-icon").toBeInsideOf("action-bar-slot-1-chip")
        expectElement("action-bar-slot-2-swatch").toBeVisible()
        expectElement("action-bar-slot-2-swatch").toBeInsideOf("action-bar-slot-2-chip")
    })

    test("a group shows its silhouette and its live count top right", () => {
        mount([blur("a", 100, 100), blur("b", 260, 100)], filledBar())
        near()
        expect(getText("action-bar-slot-0-count")).toBe("2")
        const count = magerie.findElementByTestId("action-bar-slot-0-count")!.getScreenRect()
        const cell = magerie.findElementByTestId("action-bar-slot-0")!.getScreenRect()
        expect(count.x > cell.x + cell.width / 2).toBe(true)
        expect(count.y < cell.y + cell.height / 2).toBe(true)
        expectElement("action-bar-slot-0-silhouette").toBeInsideOf("action-bar-slot-0-chip")
        // The silhouette keeps clear of the key and the count.
        const sil = magerie.findElementByTestId("action-bar-slot-0-silhouette")!.getScreenRect()
        const key = magerie.findElementByTestId("action-bar-slot-0-key")!.getScreenRect()
        expect(`silhouette top ${sil.y} below key ${key.y + key.height} and count ${count.y + count.height}: ${sil.y >= key.y + key.height && sil.y >= count.y + count.height ? "clear" : "over"}`)
            .toBe(`silhouette top ${sil.y} below key ${key.y + key.height} and count ${count.y + count.height}: clear`)
    })

    test("a long parameter stays inside its tile", () => {
        const bar = filledBar()
        bar.slots[4] = { kind: "command", command: { ...(FILL as Extract<ActionBarSlot, { kind: "command" }>).command, detail: "by distance, a long way" } }
        mount([blur("a", 100, 100), blur("b", 260, 100)], bar)
        near()
        expectElement("action-bar-slot-4-detail").toBeInsideOf("action-bar-slot-4-chip")
        const detail = magerie.findElementByTestId("action-bar-slot-4-detail")!.getScreenRect()
        const tile = magerie.findElementByTestId("action-bar-slot-4-chip")!.getScreenRect()
        expect(`detail ${detail.width} in tile ${tile.width}: ${detail.width <= tile.width ? "fits" : "overflows"}`).toBe(`detail ${detail.width} in tile ${tile.width}: fits`)
    })

    test("a library brush's tooltip names the brush its ref names", () => {
        const bar = filledBar()
        bar.slots[5] = { kind: "brush", assetRef: { kind: "mal", id: "mal-pencil-brush" } }
        mount([blur("a", 100, 100), blur("b", 260, 100)], bar)
        near()
        hover("action-bar-slot-5")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expectElement("tooltip").toBeVisible()
        expect(getText("tooltip-title")).toBe("Pencil")
    })

    test("Cmd+Alt+digit binds the last board command, with its parameters, as one undo step", () => {
        const host = mount([blur("a", 100, 100), blur("b", 260, 300)])
        host.current!.bridge!.setSelection(["a", "b"])
        flushAll()
        host.current!.bridge!.alignMembers("left")
        flushAll()
        const before = host.current!.log.getCursor()
        magerie.injectKey("7", "Digit7", { modifiers: primaryModifier() | magerie.Modifier.Alt })
        flushAll()
        expect(host.current!.log.getCursor()).toBe(before + 1)
        near()
        expectElement("action-bar-slot-6-icon").toBeVisible()

        host.current!.log.undo()
        flushAll()
        expect(magerie.findElementByTestId("action-bar-slot-6-icon")).toBeUndefined()
    })

    test("Cmd+Alt+digit with no command run binds nothing and makes no step", () => {
        const host = mount([blur("a", 100, 100)])
        const before = host.current!.log.getCursor()
        // Liveness: the same key path with Cmd alone does bind (the selection).
        host.current!.bridge!.setSelection(["a"])
        flushAll()
        magerie.injectKey("7", "Digit7", { modifiers: primaryModifier() | magerie.Modifier.Alt })
        flushAll()
        expect(host.current!.log.getCursor()).toBe(before)
        magerie.injectKey("7", "Digit7", { modifiers: primaryModifier() })
        flushAll()
        expect(host.current!.log.getCursor()).toBe(before + 1)
    })
})
