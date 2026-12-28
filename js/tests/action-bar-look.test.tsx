// Action Bar look: where the count badge's digits land, and how a hovered
// slot fills, measured from real pixels.
//
// Device pixels throughout (readRegion, device): at 2x a logical read sees
// one pixel in four, too coarse for a half-point centring error.
// Diagnostic lines are prefixed AB-LOOK:
//   ./test.sh --filter action-bar-look
//   grep AB-LOOK build/test-output/last-run.log
// MAGERIE_AB_LOOK_SHOTS=<dir> also writes a screenshot of the bar per test.

import React from "react"
import { describe, test, expect, expectElement, mountTestHarness, flushAll, advanceFrames, getElement, getVisibility, hover, hoverAt, pointerSequence, pressKey, readRegion, pixelAt } from "./framework"
import { NodeGraphWithProviders, getActionBarState, getNodeGraphDebugState } from "./node-graph-utils"
import { InternalDragProvider, useInternalDrag, type InternalDragContextValue } from "../src/context"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import type { Graph } from "../src/node-graph/types"

type Px = { r: number; g: number; b: number }
const diff = (a: Px, b: Px) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)

/** n small nodes in a row, ids n0..n(n-1). */
function graphOf(n: number): Graph {
    const nodes = []
    for (let i = 0; i < n; i++) {
        nodes.push({ id: `n${i}`, type: "noise", x: 40 + (i % 6) * 180, y: 40 + Math.floor(i / 6) * 120, width: 160, height: 80, label: `N${i}`, inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }] })
    }
    return { nodes, connections: [] } as Graph
}

/** Slots 1..4 hold groups of 1, 3, 7 and 12 nodes (1- and 2-digit counts);
 *  slot 5 a colour. */
function barData(): ActionBarData {
    const bar = createEmptyActionBar()
    const group = (ids: number[]) => ({ kind: "nodeGroup" as const, nodeIds: ids.map(i => `n${i}`), connectionIds: [], strokeIds: [] })
    bar.slots[0] = group([0])
    bar.slots[1] = group([0, 1, 2])
    bar.slots[2] = group([0, 1, 2, 3, 4, 5, 6])
    bar.slots[3] = group([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    bar.slots[4] = { kind: "color", color: { r: 0.85, g: 0.3, b: 0.25 } }
    return bar
}

function mountBar(): void {
    magerie.setWindowSize(900, 600)
    mountTestHarness(<NodeGraphWithProviders initialGraph={graphOf(12)} initialActionBar={barData()} />)
    magerie.flushLayout()
    flushAll()
    advanceFrames(3)
}

/** Put the pointer just left of the bar in its reveal zone, past the dwell
 *  and the slide: the bar is up and no slot is hovered. */
function pointNearBar(): void {
    const r = getElement("action-bar")!.getScreenRect()
    const box = getElement("action-bar-container")!.getScreenRect()
    hoverAt(r.x - 20, box.y + box.height - 8)
    settle()
    settle()
}

/** Let the bar's timers and its slide (a native transform transition) finish. */
function settle(): void {
    flushAll()
    magerie.advanceTime(300)
    flushAll()
    advanceFrames(2)
    magerie.forceRender()
}

function shot(name: string): void {
    const dir = magerie.getenv?.("MAGERIE_AB_LOOK_SHOTS")
    if (!dir) return
    magerie.forceRender()
    magerie.captureScreenshot(`${dir}/${name}.png`)
}

interface BadgeInk {
    /** Ink bbox centre minus the badge's centre, device px. */
    dx: number
    dy: number
    ink: { x0: number; x1: number; y0: number; y1: number }
    d: number
}

/** The ink of a count badge's digits, against the badge's own fill, inside
 *  the stadium inset 1.5 pt from its edge (so the antialiased rim is not
 *  ink). Centres are compared in device pixels. */
function badgeInk(id: string): BadgeInk | string {
    const el = getElement(id)
    if (!el) return `${id} not found`
    const b = el.getScreenRect()
    const p = readRegion(id, { device: true })
    const d = p.scale
    // Region coordinates: device pixels from the badge's whole-point corner.
    const cx = (b.x - Math.floor(b.x) + b.width / 2) * d
    const cy = (b.y - Math.floor(b.y) + b.height / 2) * d
    const r = (b.height / 2) * d
    const half = (b.width / 2) * d
    const inset = 1.5 * d
    // The fill, sampled just inside the top of the circle, above any digit.
    const bg = p.at(Math.round(cx), Math.round(cy - r + inset + 0.5))
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (let y = 0; y < p.height; y++) {
        for (let x = 0; x < p.width; x++) {
            const ex = Math.max(0, Math.abs(x + 0.5 - cx) - (half - r))
            if (Math.hypot(ex, y + 0.5 - cy) > r - inset) continue
            if (diff(p.at(x, y), bg) <= 90) continue
            if (x < x0) x0 = x
            if (x > x1) x1 = x
            if (y < y0) y0 = y
            if (y > y1) y1 = y
        }
    }
    if (x0 === Infinity) return `${id}: no ink`
    return { dx: (x0 + x1 + 1) / 2 - cx, dy: (y0 + y1 + 1) / 2 - cy, ink: { x0, x1, y0, y1 }, d }
}

describe("Action Bar look: the count sits in the middle of its circle", () => {
    test("1- and 2-digit counts: ink centre within half a point of the badge centre", () => {
        mountBar()
        pointNearBar()
        shot("badges")
        const results: string[] = []
        for (const [slot, count] of [[0, "1"], [1, "3"], [2, "7"], [3, "12"]] as const) {
            const id = `action-bar-slot-${slot}-badge`
            const m = badgeInk(id)
            if (typeof m === "string") {
                expect(m).toBe(`${id}: measured`)
                continue
            }
            const box = getElement(id)!.getScreenRect()
            const t = getElement(`action-bar-slot-${slot}-count`)!.getScreenRect()
            console.log(`AB-LOOK badge "${count}" text=${t.x},${t.y} ${t.width}x${t.height} box=${box.x},${box.y} ${box.width}x${box.height} ink=${m.ink.x0}-${m.ink.x1},${m.ink.y0}-${m.ink.y1} dx=${m.dx.toFixed(2)} dy=${m.dy.toFixed(2)} (device px at ${m.d}x)`)
            // Half a point: what a device-pixel snap of the glyph can give.
            const tol = 0.5 * m.d + 0.5
            results.push(`"${count}" off centre by dx=${m.dx.toFixed(1)} dy=${m.dy.toFixed(1)} device px: ${Math.abs(m.dx) <= tol && Math.abs(m.dy) <= tol ? "centred" : "OFF"}`)
        }
        expect(results.filter(r => r.endsWith("OFF"))).toEqual([])
    })
})

describe("Action Bar look: a hovered slot fills its whole cell", () => {
    test("hover lightens the slot's whole tile, inset in its cell", () => {
        mountBar()
        pointNearBar()
        hover("action-bar-slot-1")
        settle()
        shot("hover")
        const bar = getElement("action-bar")!.getScreenRect()
        const slot = getElement("action-bar-slot-1")!.getScreenRect()
        const other = getElement("action-bar-slot-2")!.getScreenRect()
        console.log(`AB-LOOK bar=${bar.x},${bar.y} ${bar.width}x${bar.height} slot1=${slot.x},${slot.y} ${slot.width}x${slot.height}`)
        // The tile is the cell inset by 2 pt: a rounded key, 4 pt from the next.
        const tile = getElement("action-bar-slot-1-chip")!.getScreenRect()
        expect(`tile inset ${tile.x - slot.x},${tile.y - slot.y} ${slot.x + slot.width - tile.x - tile.width},${slot.y + slot.height - tile.y - tile.height}`).toBe("tile inset 2,2 2,2")
        // And the pixels say so: 3 pt inside the tile's top edge, the
        // hovered tile is lighter than the cell beside it.
        const hovered = pixelAt(tile.x + tile.width / 2, tile.y + 3)
        const idle = pixelAt(other.x + other.width / 2, tile.y + 3)
        const lift = (hovered.r + hovered.g + hovered.b) - (idle.r + idle.g + idle.b)
        console.log(`AB-LOOK hover edge: hovered=${JSON.stringify(hovered)} idle=${JSON.stringify(idle)} lift=${lift}`)
        expect(`hover fill at the tile's top: ${lift > 6 ? "yes" : `no (lift ${lift})`}`).toBe("hover fill at the tile's top: yes")
    })
})

describe("Action Bar rises from the window's bottom edge", () => {
    function barShown(): boolean {
        return getVisibility("action-bar").visible
    }
    function state(what: string): string {
        return `${what}: ${barShown() ? "up" : "down"}`
    }
    /** Time passes a frame at a time, as in the app: timers fire, React
     *  renders, the slide runs. */
    function wait(ms: number): void {
        flushAll()
        advanceFrames(Math.ceil(ms / 16))
        magerie.forceRender()
    }
    /** The bar's place when up, and the window's bottom under it. */
    function place(): { cx: number; left: number; right: number; top: number; bottom: number } {
        const bar = getElement("action-bar")!.getScreenRect()
        const box = getElement("action-bar-container")!.getScreenRect()
        return { cx: bar.x + bar.width / 2, left: bar.x, right: bar.x + bar.width, top: box.y, bottom: box.y + box.height }
    }

    test("down, it draws nothing; a dwell in the zone raises it, and the board under it never moves", () => {
        mountBar()
        const p = place()
        hoverAt(p.cx, 60)
        wait(1000)
        expect(state("pointer far above")).toBe("pointer far above: down")
        // Down, the pill's pixels are the board's: nothing of it is drawn.
        const down = readRegion("action-bar-container", { device: true })

        hoverAt(p.cx, p.bottom - 8)
        wait(60)
        expect(state("in the zone, 60 ms")).toBe("in the zone, 60 ms: down")
        wait(400)
        shot("up")
        expect(state("in the zone, past the dwell")).toBe("in the zone, past the dwell: up")
        const up = readRegion("action-bar-container", { device: true })
        // Liveness for the pixel claim: up, the bar changes its region.
        let changed = 0
        for (let y = 0; y < up.height; y += 4) {
            for (let x = 0; x < up.width; x += 4) if (diff(up.at(x, y), down.at(x, y)) > 12) changed++
        }
        expect(changed).toBeGreaterThan(50)
        // The container holds its place both ways: the zones hold still.
        expect(place()).toEqual(p)

        hoverAt(p.cx, 60)
        wait(1000)
        const downAgain = readRegion("action-bar-container", { device: true })
        let stray = 0
        for (let y = 0; y < down.height; y += 2) {
            for (let x = 0; x < down.width; x += 2) if (diff(downAgain.at(x, y), down.at(x, y)) > 6) stray++
        }
        expect(`down again, pixels off the board: ${stray}`).toBe("down again, pixels off the board: 0")
    })

    test("a sweep past the bottom does not flash it", () => {
        mountBar()
        const p = place()
        hoverAt(p.cx, 60)
        wait(1000)
        hoverAt(p.cx, p.bottom - 8)
        wait(60)
        hoverAt(p.cx, 60)
        wait(1000)
        expect(state("swept through the zone")).toBe("swept through the zone: down")
    })

    test("the zone: the bottom 24 pt, across the bar and 120 pt either side", () => {
        mountBar()
        // Wide enough that 130 pt either side of the bar is still window.
        magerie.setWindowSize(1280, 600)
        magerie.flushLayout()
        flushAll()
        const p = place()
        const at = (x: number, y: number): boolean => {
            hoverAt(p.cx, 60)
            wait(1000)
            hoverAt(x, y)
            wait(500)
            return barShown()
        }
        expect({
            centre: at(p.cx, p.bottom - 2),
            top: at(p.cx, p.bottom - 22),
            above: at(p.cx, p.bottom - 30),
            left: at(p.left - 110, p.bottom - 8),
            pastLeft: at(p.left - 130, p.bottom - 8),
            right: at(p.right + 110, p.bottom - 8),
            pastRight: at(p.right + 130, p.bottom - 8),
        }).toEqual({ centre: true, top: true, above: false, left: true, pastLeft: false, right: true, pastRight: false })
    })

    test("up, its margin holds it; it falls 400 ms after the pointer leaves", () => {
        mountBar()
        const p = place()
        hoverAt(p.cx, p.bottom - 8)
        wait(500)
        expect(state("raised")).toBe("raised: up")
        hoverAt(p.cx, p.top - 40)
        wait(1000)
        expect(state("40 pt above it")).toBe("40 pt above it: up")
        hover("action-bar-slot-1")
        wait(1000)
        expect(state("on a slot")).toBe("on a slot: up")
        hoverAt(p.cx, 60)
        wait(300)
        expect(state("left 300 ms ago")).toBe("left 300 ms ago: up")
        wait(400)
        expect(state("left 700 ms ago")).toBe("left 700 ms ago: down")
    })

    test("a colour drag raises it wherever the pointer is; the drop's pulse holds it, then it falls", () => {
        let ctx: InternalDragContextValue | null = null
        function Probe() {
            ctx = useInternalDrag()
            return null
        }
        magerie.setWindowSize(900, 600)
        mountTestHarness(
            <InternalDragProvider>
                <Probe />
                <NodeGraphWithProviders initialGraph={graphOf(12)} initialActionBar={barData()} />
            </InternalDragProvider>,
        )
        magerie.flushLayout()
        flushAll()
        const p = place()
        hoverAt(p.cx, 60)
        wait(1000)
        expect(state("before the drag")).toBe("before the drag: down")

        ctx!.startDrag({ kind: "color", color: { r: 0.1, g: 0.2, b: 0.3 } }, 100, 60)
        wait(300)
        expect(state("colour drag, pointer far")).toBe("colour drag, pointer far: up")

        const slot = getElement("action-bar-slot-6")!.getScreenRect()
        ctx!.notifyDrop(slot.x + slot.width / 2, slot.y + slot.height / 2)
        wait(300)
        expect(getActionBarState().slots[6]?.kind).toBe("color")
        expect(state("300 ms after the drop")).toBe("300 ms after the drop: up")
        hoverAt(p.cx, 60)
        wait(1500)
        expect(state("the pulse over, pointer far")).toBe("the pulse over, pointer far: down")
    })

    test("a number key recalls with the bar down, and it peeks for 900 ms", () => {
        mountBar()
        const p = place()
        hoverAt(p.cx, 60)
        wait(1000)
        expect(state("pointer far")).toBe("pointer far: down")
        pressKey("2", "Digit2")
        expect(getNodeGraphDebugState().selectedNodeIds.slice().sort()).toEqual(["n0", "n1", "n2"])
        wait(300)
        expect(state("300 ms after the digit")).toBe("300 ms after the digit: up")
        wait(400)
        expect(state("700 ms after")).toBe("700 ms after: up")
        wait(600)
        expect(state("1300 ms after")).toBe("1300 ms after: down")
    })

    test("a peek with the pointer near stays up", () => {
        mountBar()
        const p = place()
        hoverAt(p.cx, p.top - 30)
        wait(1000)
        expect(state("near but never in the zone")).toBe("near but never in the zone: down")
        pressKey("2", "Digit2")
        wait(2000)
        expect(state("the peek over, pointer near")).toBe("the peek over, pointer near: up")
    })
    test("bound or not, one rule: an empty bar rises on a rest at the bottom, ten empty cells", () => {
        magerie.setWindowSize(900, 600)
        mountTestHarness(<NodeGraphWithProviders initialGraph={graphOf(4)} />)
        magerie.flushLayout()
        flushAll()
        advanceFrames(3)
        // Liveness: nothing is bound.
        expect(getActionBarState().slots.some(Boolean)).toBe(false)
        const p = place()
        hoverAt(p.cx, 60)
        wait(1000)
        expect(state("nothing bound, pointer far")).toBe("nothing bound, pointer far: down")
        hoverAt(p.cx, p.bottom - 8)
        wait(500)
        expect(state("nothing bound, a rest at the bottom")).toBe("nothing bound, a rest at the bottom: up")
        for (let i = 0; i < 10; i++) {
            expectElement(`action-bar-slot-${i}-key`).toBeVisible()
            expectElement(`action-bar-slot-${i}`).toBeInsideOf("action-bar")
        }
        expectElement("action-bar").toBeInsideOf("node-graph")
        hoverAt(p.cx, 60)
        wait(1000)
        expect(state("left again")).toBe("left again: down")
    })

    test("a drag that ends at the bottom does not raise it under the pointer; a rest after the release does", () => {
        mountBar()
        const p = place()
        hoverAt(p.left - 200, 200)
        wait(1000)
        // Pressed on empty board, dragged into the zone and held there.
        pointerSequence([
            { type: "down", x: p.left - 200, y: 200, button: 0, buttons: 1 },
            { type: "move", x: p.cx, y: p.bottom - 40, button: 0, buttons: 1 },
            { type: "move", x: p.cx, y: p.bottom - 8, button: 0, buttons: 1 },
        ])
        wait(600)
        pointerSequence([{ type: "move", x: p.cx + 2, y: p.bottom - 8, button: 0, buttons: 1 }])
        wait(600)
        expect(state("held in the zone, pressed")).toBe("held in the zone, pressed: down")
        pointerSequence([{ type: "up", x: p.cx + 2, y: p.bottom - 8, button: 0, buttons: 0 }])
        hoverAt(p.cx + 3, p.bottom - 8)
        wait(500)
        expect(state("released, resting in the zone")).toBe("released, resting in the zone: up")
    })
})
