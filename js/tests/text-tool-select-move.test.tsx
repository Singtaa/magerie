// Text tool (#408) Phase 4: selection, move, delete, double-click re-edit.
// Mounts NodeGraph with the Pointer tool and a pre-seeded text object, then
// drives the committed-text overlay: click selects, drag moves (one
// updateTextObject), double-click re-enters edit, Delete removes.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    elementExists,
    getElement,
    pointerSequence,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, TextObject } from "../src/graph-model"

const SEED_ID = "t-seed"

let actions: NodeGraphAction[] = []

function seedText(): TextObject {
    return { id: SEED_ID, x: 200, y: 200, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff" }
}

function graph(): Graph {
    return { nodes: [], connections: [], annotations: { strokes: [], texts: [seedText()] } }
}

function mount(viewport: { x: number; y: number; scale: number } = { x: 0, y: 0, scale: 1 }): void {
    actions = []
    // NodeGraphTestWrapper gives Command + Keybindings providers so Delete
    // dispatches; the pinned identity viewport maps world coords to screen 1:1.
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph()}
            activeDesignTool="pointer"
            initialViewport={viewport}
            onAction={(a) => actions.push(a)}
        />
    )
    advanceFrames(2)
}

/** Center of the seeded object's rendered rect (identity viewport => screen). */
/** One press (down + up) stamped `t` seconds, the PointerEvent.timestamp clock. */
function pressAt(c: { x: number; y: number }, t: number): void {
    pointerSequence([
        { type: "down", x: c.x, y: c.y, timestamp: t },
        { type: "up", x: c.x, y: c.y, timestamp: t },
    ], { flush: "none" })
}

function objectCenter(): { x: number; y: number } {
    const r = getElement(`text-object-${SEED_ID}`).getScreenRect()
    return { x: r.x + Math.max(4, r.width / 2), y: r.y + Math.max(4, r.height / 2) }
}

describe("Text tool - committed object renders + is selectable", () => {
    test("the seeded object renders under the Pointer tool", () => {
        mount()
        expect(elementExists(`text-object-${SEED_ID}`)).toBe(true)
    })

    test("clicking selects, then Delete removes it (one removeTextObject)", () => {
        mount()
        const c = objectCenter()
        pointerSequence([
            { type: "down", x: c.x, y: c.y },
            { type: "up", x: c.x, y: c.y },
        ])

        magerie.injectKey?.("Delete", "Delete", {})
        flushAll()
        advanceFrames(1)

        const removes = actions.filter(a => a.type === "removeTextObject")
        expect(removes.length).toBe(1)
        expect((removes[0] as Extract<NodeGraphAction, { type: "removeTextObject" }>).textId).toBe(SEED_ID)
        expect(elementExists(`text-object-${SEED_ID}`)).toBe(false)
    })
})

describe("Text tool - one-motion move", () => {
    test("dragging the object records one updateTextObject with the new x/y", () => {
        mount()
        const c = objectCenter()
        pointerSequence([
            { type: "down", x: c.x, y: c.y },
            { type: "move", x: c.x + 60, y: c.y + 40 },
            { type: "up", x: c.x + 60, y: c.y + 40 },
        ])

        const moves = actions.filter(a => a.type === "updateTextObject")
        expect(moves.length).toBe(1)
        const mv = moves[0] as Extract<NodeGraphAction, { type: "updateTextObject" }>
        // Identity viewport => screen delta == world delta.
        expect(mv.x).toBe(200 + 60)
        expect(mv.y).toBe(200 + 40)
    })
})

describe("Text tool - resize to area text box", () => {
    function selectSeedForResize(): void {
        const c = objectCenter()
        pointerSequence([
            { type: "down", x: c.x, y: c.y },
            { type: "up", x: c.x, y: c.y },
        ])
        advanceFrames(1)
    }

    test("all 8 resize handles appear on selection", () => {
        mount()
        selectSeedForResize()
        for (const k of ["tl", "tm", "tr", "ml", "mr", "bl", "bm", "br"]) {
            expect(elementExists(`text-resize-${k}`)).toBe(true)
        }
    })

    test("dragging the bottom-right corner sets maxWidth + boxHeight (area text)", () => {
        mount()
        selectSeedForResize()
        // The resize box IS the object's rendered rect (post-selection).
        const box = getElement(`text-object-${SEED_ID}`).getScreenRect()
        const h = getElement("text-resize-br").getScreenRect()
        const hx = h.x + h.width / 2
        const hy = h.y + h.height / 2
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx + 90, y: hy + 40 },
            { type: "up", x: hx + 90, y: hy + 40 },
        ])

        const updates = actions.filter(a => a.type === "updateTextObject") as Array<Extract<NodeGraphAction, { type: "updateTextObject" }>>
        expect(updates.length).toBeGreaterThan(0)
        const last = updates[updates.length - 1]
        expect(last.textId).toBe(SEED_ID)
        // Exact math: the drag grows the box by exactly the screen delta at
        // identity zoom, and a br drag never moves the origin.
        expect(Math.abs(last.maxWidth! - (box.width + 90)) < 1.01).toBe(true)
        expect(Math.abs(last.boxHeight! - (box.height + 40)) < 1.01).toBe(true)
        expect(last.x).toBe(200)
        expect(last.y).toBe(200)
    })

    test("dragging the middle-left handle moves x + changes width", () => {
        mount()
        selectSeedForResize()
        const h = getElement("text-resize-ml").getScreenRect()
        const hx = h.x + h.width / 2
        const hy = h.y + h.height / 2
        // Drag left edge further left: x decreases, width grows.
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx - 30, y: hy },
            { type: "up", x: hx - 30, y: hy },
        ])

        const updates = actions.filter(a => a.type === "updateTextObject") as Array<Extract<NodeGraphAction, { type: "updateTextObject" }>>
        const last = updates[updates.length - 1]
        expect(last.x!).toBeLessThan(200)
        expect(last.maxWidth!).toBeGreaterThan(0)
    })
})

describe("Text tool - double-click re-edit", () => {
    test("double-clicking the object opens the inline editor", () => {
        mount()
        const c = objectCenter()
        pointerSequence([
            { type: "down", x: c.x, y: c.y },
            { type: "up", x: c.x, y: c.y },
            { type: "down", x: c.x, y: c.y },
            { type: "up", x: c.x, y: c.y },
        ])
        advanceFrames(1)
        expect(elementExists("text-edit-input")).toBe(true)
    })

    // #733: a double press is judged by when the person pressed (the events'
    // OS timestamps), not by when JS ran the handler. A main-thread stall of
    // 350 ms or more between the presses used to split it into two singles.
    test("a stall between the two presses keeps a double press a double press (#733)", () => {
        mount()
        const c = objectCenter()
        const t0 = magerie.systemUptime?.() || 1000
        pressAt(c, t0)
        const stalledUntil = Date.now() + 400   // longer than the 350 ms window
        while (Date.now() < stalledUntil) { /* the busy main thread */ }
        pressAt(c, t0 + 0.1)
        flushAll()
        advanceFrames(1)
        expect(elementExists("text-edit-input")).toBe(true)
    })

    test("two presses 0.5 s apart by their timestamps select, and do not re-edit (#733)", () => {
        mount()
        const c = objectCenter()
        const t0 = magerie.systemUptime?.() || 1000
        pressAt(c, t0)
        pressAt(c, t0 + 0.5)
        flushAll()
        advanceFrames(1)
        expect(elementExists("text-edit-input")).toBe(false)
        // Liveness: the presses landed on the object (it is selected).
        expect(elementExists("text-resize-br")).toBe(true)
    })
})

// Clearing the text of an already-committed object must DELETE it (the
// distinct handleTextCommit branch for non-new objects), not leave an empty
// husk or record a text update.
describe("Text tool - clearing an existing object's text deletes it", () => {
    function beginReEdit(): void {
        // Stamped 0.1 s apart, so a loaded run can't split the double press (#733).
        const c = objectCenter()
        const t0 = magerie.systemUptime?.() || 1000
        pressAt(c, t0)
        pressAt(c, t0 + 0.1)
        flushAll()
        advanceFrames(1)
        expect(elementExists("text-edit-input")).toBe(true)
    }

    function setEditorText(text: string): void {
        const el = magerie.findElementByTestId?.("text-edit-input") as { setText?: (s: string) => unknown } | undefined
        if (!el || !el.setText) throw new Error("text-edit-input not found / not a TextInput")
        el.setText(text)
        flushAll()
    }

    function commitByClickAway(): void {
        pointerSequence([
            { type: "down", x: 700, y: 500 },
            { type: "up", x: 700, y: 500 },
        ])
        advanceFrames(1)
    }

    test("empty commit emits one removeTextObject and unmounts the object", () => {
        mount()
        beginReEdit()
        setEditorText("")
        commitByClickAway()

        const removes = actions.filter(a => a.type === "removeTextObject") as Array<Extract<NodeGraphAction, { type: "removeTextObject" }>>
        expect(removes.length).toBe(1)
        expect(removes[0].textId).toBe(SEED_ID)
        expect(actions.some(a => a.type === "updateTextObject")).toBe(false)
        expect(elementExists(`text-object-${SEED_ID}`)).toBe(false)
    })

    test("whitespace-only text also deletes (trim rule)", () => {
        mount()
        beginReEdit()
        setEditorText("   ")
        commitByClickAway()

        const removes = actions.filter(a => a.type === "removeTextObject") as Array<Extract<NodeGraphAction, { type: "removeTextObject" }>>
        expect(removes.length).toBe(1)
        expect(elementExists(`text-object-${SEED_ID}`)).toBe(false)
    })
})

// The overlay divides screen deltas by the live scale in several places
// (drag, resize, handle sizing). Everything above runs at identity, which a
// missing or doubled scale factor would pass — this suite pins the math at 2x.
// getScreenRect applies the world container's live transform (probed), so with
// a 0,0 offset it returns SCREEN coords; world values are screen / SCALE.
describe("Text tool - interactions at 2x zoom", () => {
    const SCALE = 2

    function screenRect(testId: string): { x: number; y: number; width: number; height: number } {
        return getElement(testId).getScreenRect()
    }

    test("drag move converts the screen delta to world (screen / 2)", () => {
        mount({ x: 0, y: 0, scale: SCALE })
        const r = screenRect(`text-object-${SEED_ID}`)
        // Seed world x/y = 200 => screen 400 at 2x. Guard the premise so a
        // future getScreenRect semantics change fails loudly here.
        expect(Math.abs(r.x - 200 * SCALE) < 1.01).toBe(true)
        const sx = r.x + Math.max(8, r.width / 2)
        const sy = r.y + Math.max(8, r.height / 2)
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + 60, y: sy + 40 },
            { type: "up", x: sx + 60, y: sy + 40 },
        ])

        const moves = actions.filter(a => a.type === "updateTextObject") as Array<Extract<NodeGraphAction, { type: "updateTextObject" }>>
        expect(moves.length).toBe(1)
        expect(moves[0].x).toBe(200 + 60 / SCALE)
        expect(moves[0].y).toBe(200 + 40 / SCALE)
    })

    test("resize br converts the screen delta to world, exact values", () => {
        mount({ x: 0, y: 0, scale: SCALE })
        // Select (click the object center in screen coords).
        const r0 = screenRect(`text-object-${SEED_ID}`)
        const cx = r0.x + Math.max(8, r0.width / 2)
        const cy = r0.y + Math.max(8, r0.height / 2)
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "up", x: cx, y: cy },
        ])
        advanceFrames(1)

        // The br handle centers on the box corner; the box is the object's
        // rendered rect (world units = screen / SCALE).
        const box = screenRect(`text-object-${SEED_ID}`)
        const worldW = box.width / SCALE
        const worldH = box.height / SCALE
        const hx = box.x + box.width
        const hy = box.y + box.height
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx + 90, y: hy + 40 },
            { type: "up", x: hx + 90, y: hy + 40 },
        ])

        const updates = actions.filter(a => a.type === "updateTextObject") as Array<Extract<NodeGraphAction, { type: "updateTextObject" }>>
        expect(updates.length).toBeGreaterThan(0)
        const last = updates[updates.length - 1]
        expect(last.textId).toBe(SEED_ID)
        expect(Math.abs(last.maxWidth! - (worldW + 90 / SCALE)) < 1.01).toBe(true)
        expect(Math.abs(last.boxHeight! - (worldH + 40 / SCALE)) < 1.01).toBe(true)
        // A br drag never moves the origin.
        expect(last.x).toBe(200)
        expect(last.y).toBe(200)
    })
})
