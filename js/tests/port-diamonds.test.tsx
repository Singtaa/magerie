// @census nodes
// What a diamond means (port review B3): an input on a param row, which
// drives that row, and nothing else. Every port type is a circle, a
// Skeleton's Character included (its label and its one-way wire into a mesh
// input tell it from a mesh). Multi-Blend's layer inputs drive no row (each
// sat beside a blend-mode menu), so they sit with the other ports.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, elementExists, readRegion } from "./framework"
import { NodeGraphWithProviders, getPortCenter } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { nodeRegistry } from "../src/nodes"
import { PORT_TYPE_VISUALS } from "../src/graph-model"
import type { Graph } from "../src/graph-model"
import { releaseAllMeshes } from "../src/mesh"
import { releaseAllScenes } from "../src/scene"

const TEXT_PARAMS = new Set(["text", "textarea", "string"])

/** Of the box the port's fill covers, the share it fills: about 0.78 for a
 *  circle, 0.5 for a diamond. Read in device pixels, against the port's own
 *  centre colour, since a port sits half on its card and half on the board.
 *  Only the fill joined to the centre counts: a wire of the port's colour
 *  leaving past the box's edge is not the port. */
function filledShare(nodeId: string, portId: string): number {
    const p = readRegion(`port-${nodeId}-${portId}`, { device: true })
    const cx = Math.floor(p.width / 2), cy = Math.floor(p.height / 2)
    const c = p.at(cx, cy)
    const fills = (x: number, y: number) => {
        const q = p.at(x, y)
        return Math.max(Math.abs(q.r - c.r), Math.abs(q.g - c.g), Math.abs(q.b - c.b)) <= 40
    }
    const seen = new Uint8Array(p.width * p.height)
    const todo: Array<[number, number]> = [[cx, cy]]
    seen[cy * p.width + cx] = 1
    let n = 0, x0 = p.width, y0 = p.height, x1 = -1, y1 = -1
    while (todo.length > 0) {
        const [x, y] = todo.pop()!
        n++
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
            if (nx < 0 || ny < 0 || nx >= p.width || ny >= p.height || seen[ny * p.width + nx] || !fills(nx, ny)) continue
            seen[ny * p.width + nx] = 1
            todo.push([nx, ny])
        }
    }
    // Liveness: the read saw a port, not a sliver.
    expect(n, `port-${nodeId}-${portId} fill pixels`).toBeGreaterThan(30)
    return n / ((x1 - x0 + 1) * (y1 - y0 + 1))
}

const shape = (nodeId: string, portId: string) => filledShare(nodeId, portId) > 0.65 ? "circle" : "diamond"

function board(): Graph {
    return {
        nodes: [
            createGraphNode({ type: "multiBlend", id: "m", x: 40, y: 40 }),
            createGraphNode({ type: "skeleton", id: "s", x: 420, y: 40 }),
            createGraphNode({ type: "textImage", id: "t", x: 800, y: 40 }),
            createGraphNode({ type: "scene", id: "sc", x: 420, y: 520 }),
        ],
        // Wired, so the Character port shows (it hides while unwired).
        connections: [{ id: "c1", fromNodeId: "s", fromPortId: "s-out-skeleton", toNodeId: "sc", toPortId: "sc-in-object-1" }],
    }
}

describe("port diamonds (port review B3)", () => {
    // The board's Scene and Skeleton make a scene and a mesh by node id: freed
    // here, so a later file that counts scenes finds none of this one's.
    afterEach(() => {
        mountTestHarness(null)
        releaseAllScenes()
        releaseAllMeshes()
    })

    test("every port type draws as a circle", () => {
        const notCircle = Object.entries(PORT_TYPE_VISUALS).filter(([, v]) => v.shape !== "circle").map(([t]) => t)
        expect(notCircle).toEqual([])
    })

    test("an input on a param row drives that row: a number, or text into a text param", () => {
        const wrong: string[] = []
        let onRows = 0
        for (const def of nodeRegistry.getAll()) {
            if (String(def.type).includes(":")) continue
            for (const port of def.ports?.inputs ?? []) {
                if (!port.alignWithParam) continue
                onRows++
                const param = def.parameters?.[port.alignWithParam]
                const drives = PORT_TYPE_VISUALS[port.type]?.family === "numeric"
                    || (port.type === "text" && !!param && TEXT_PARAMS.has(param.type))
                if (!drives) wrong.push(`${def.type} ${port.id} (${port.type}) on ${port.alignWithParam}`)
            }
        }
        expect(onRows).toBeGreaterThan(50)
        expect(wrong).toEqual([])
    })

    test("on the board: Multi-Blend's layers and a Character are circles in the ports section; a param port is a diamond", () => {
        magerie.setWindowSize(1280, 800)
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <NodeGraphWithProviders initialGraph={board()} />
            </View>,
        )
        flushAll()
        advanceFrames(4)
        expect(elementExists("connection-c1")).toBe(true)
        // The measure can tell: Text Image's text port drives its Text row.
        expect(`in-text ${shape("t", "t-in-text")}`).toBe("in-text diamond")
        expect(`out-skeleton ${shape("s", "s-out-skeleton")}`).toBe("out-skeleton circle")
        // A fresh Multi-Blend shows Layers 1 and 2 (port review B6: the rest grow as they are wired).
        const layers = [1, 2].map(i => `m-in-layer${i}`)
        expect(layers.map(id => `${id} ${shape("m", id)}`)).toEqual(layers.map(id => `${id} circle`))
        // In the ports section: Layer 1 shares the output's row, the others
        // follow it row by row, above the params.
        const out = getPortCenter("m", "m-out-image")!
        const ys = layers.map(id => getPortCenter("m", id)!.y)
        expect(Math.abs(ys[0] - out.y)).toBeLessThan(1)
        for (let i = 1; i < ys.length; i++) {
            const step = ys[i] - ys[i - 1]
            expect(step > 0 && step < 40, `Layer ${i + 1} is the next row (${step})`).toBe(true)
        }
    })
})
