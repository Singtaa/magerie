// A right-click on a node's title pill opens the node menu, wherever it lands,
// badges included, and never presses the badge (field 2026-09-26: a right-
// click on the export badge toggled the node's exported flag, and on the
// Shader's gear it opened the settings panel, because Pressable pressed on
// any button and the badges stopped the event before the pill saw it).
//
// Every node type's pill is walked: each control inside it is found by hit-
// testing, not listed by hand, so a badge added later is covered too.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, click, pointerSequence } from "./framework"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { nodeRegistry } from "../src/nodes"
import { Pressable, Text, isContextClick } from "../src/components"

/** The Terminal node starts a shell when a user places one; not in a unit test. */
const SKIP = new Set(["terminal"])

/** Actions a right-click may emit: none change the document. */
const ALLOWED = new Set<string>(["selectionChange"])

interface Board { menus: number; actions: string[] }

function mountNode(type: string): Board | null {
    let node
    try { node = createGraphNode({ type: type as never, x: 80, y: 60, id: "p" }) } catch { return null }
    const board: Board = { menus: 0, actions: [] }
    mountTestHarness(
        <View style={{ width: 1400, height: 1400 }}>
            <NodeGraph
                initialGraph={{ nodes: [node], connections: [] } as unknown as Graph}
                onOpenContextMenu={() => { board.menus++ }}
                onAction={(a: NodeGraphAction) => { board.actions.push(a.type) }}
            />
        </View>,
    )
    flushAll()
    // Selected, so pills that only show then (the Image node's) are there,
    // and badges that only show on selection too.
    const target = magerie.findElementByTestId("node-title-p") ? "node-title-p" : "node-p"
    if (!magerie.findElementByTestId(target)) return null
    click(target)
    flushAll()
    board.menus = 0
    board.actions = []
    return board
}

/** The named elements a pointer can land on inside the pill, the pill's own
 *  label included: each one's centre hit-tests to itself, inside the pill. */
function pillTargets(): string[] {
    const pill = magerie.findElementByTestId("node-title-pill-p")
    if (!pill) return []
    const pr = pill.getScreenRect()
    const out: string[] = []
    for (const id of magerie.getRegisteredTestIds?.() ?? []) {
        if (id === "node-title-pill-p" || id.startsWith("debug")) continue
        const el = magerie.findElementByTestId(id)
        if (!el) continue
        const r = el.getScreenRect()
        if (r.width <= 0 || r.height <= 0) continue
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        if (cx < pr.x || cx > pr.x + pr.width || cy < pr.y || cy > pr.y + pr.height) continue
        const path = magerie.hitTestPath(cx, cy)
        if (path.includes("node-title-pill-p") && path[path.length - 1] === id) out.push(id)
    }
    return out
}

describe("a right-click anywhere on a node's title pill opens the node menu", () => {
    test("every control on every node type's pill: the menu opens, nothing is pressed", () => {
        const problems: string[] = []
        let checked = 0
        const types = nodeRegistry.getAll().map(d => d.type as string).filter(t => !SKIP.has(t))
        for (const type of types) {
            let board = mountNode(type)
            if (!board) continue
            // One mount for all of a pill's controls: a right-click that
            // behaves changes nothing, so the next one meets the same pill.
            // After one that doesn't, the pill is mounted afresh.
            for (const id of pillTargets()) {
                board.menus = 0
                board.actions = []
                const reached = magerie.injectClickOnElement(id, { button: 2 })
                flushAll()
                checked++
                const pressed = board.actions.filter(a => !ALLOWED.has(a))
                if (!reached || board.menus !== 1 || pressed.length > 0) {
                    problems.push(`${type} ${id}: ${reached ? "" : "not there, "}menu=${board.menus} actions=[${pressed.join(",")}]`)
                    board = mountNode(type)!
                }
            }
        }
        // Liveness: the walk reached the controls, the export badges among them.
        expect(checked > 100).toBe(true)
        expect(problems).toEqual([])
    })

    test("a pen's barrel button (a right-click from a pen) on the export badge opens the menu and does not toggle export", () => {
        const board = mountNode("text")!
        const el = magerie.findElementByTestId("node-export-badge-p")!
        const r = el.getScreenRect()
        const x = r.x + r.width / 2
        const y = r.y + r.height / 2
        // tiltX marks the events as a pen's.
        pointerSequence([
            { type: "down", x, y, button: 2, tiltX: 0.1, pressure: 0.4 },
            { type: "up", x, y, button: 2, tiltX: 0.1, pressure: 0 },
        ])
        expect(board.menus).toBe(1)
        expect(board.actions.includes("setNodeExported")).toBe(false)
        // Liveness: the same badge still toggles on a left-click.
        click("node-export-badge-p")
        flushAll()
        expect(board.actions.includes("setNodeExported")).toBe(true)
    })
})

describe("Pressable: only the primary button presses", () => {
    function mountButton(): { presses: number; downs: number[] } {
        const log = { presses: 0, downs: [] as number[] }
        mountTestHarness(
            <Pressable
                testID="press-me"
                onPress={() => { log.presses++ }}
                onPointerDown={(e) => { log.downs.push(e.button ?? 0) }}
                style={{ width: 120, height: 40 }}
            >
                <Text>Press</Text>
            </Pressable>,
        )
        flushAll()
        return log
    }

    test("a right-click does not press, but still reaches onPointerDown", () => {
        const log = mountButton()
        magerie.injectClickOnElement("press-me", { button: 2 })
        flushAll()
        expect(log.presses).toBe(0)
        expect(log.downs).toEqual([2])
        // Liveness: a left-click presses.
        magerie.injectClickOnElement("press-me")
        flushAll()
        expect(log.presses).toBe(1)
    })

    test("a middle click does not press either", () => {
        const log = mountButton()
        magerie.injectClickOnElement("press-me", { button: 1 })
        flushAll()
        expect(log.presses).toBe(0)
        expect(log.downs).toEqual([1])
    })

    test("the context click is the right button", () => {
        expect(isContextClick({ button: 2 })).toBe(true)
        expect(isContextClick({ button: 0 })).toBe(false)
        expect(isContextClick({})).toBe(false)
    })
})
