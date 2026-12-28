// The Number node's Range: a Number an agent named "Sea
// level" dragged 0.01 a point at any value, so 20 px was +0.2 on a 0..1
// knob, easy to overshoot (Levels Input Black, a 0..1 slider: about 0.006 a
// px). Under More, Range with Min and Max turns Value's row into a slider
// over that range (soft limits, like Blender's); off, it drags as before.

import {
    describe, test, expect, mountTestHarness, settle, elementExists, getElement, dragFromTo, click,
    flushAll, advanceFrames, pressKey, getTextInputElement, expectElement, auditLayout,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { curveForRange } from "../src/number-drag"

const step = () => { flushAll(); advanceFrames(2); flushAll() }

/** A board with one Number node; the values its Value row commits. */
async function mountNumber(params: Record<string, unknown>): Promise<number[]> {
    const node = createGraphNode({ type: "number", x: 120, y: 100, id: "n1", params })
    const graph: Graph = { nodes: [node], connections: [] }
    const writes: number[] = []
    mountTestHarness(
        <NodeGraphWithProviders initialGraph={graph}
            onAction={a => { if (a.type === "paramChange" && a.paramKey === "value" && !a.interim) writes.push(a.value as number) }} />,
    )
    await settle("elementExists('driven-value-n1-value')", () => elementExists("driven-value-n1-value"))
    step()
    return writes
}

/** Drag Value's row 20 pt right from where the value sits: on the slider's
 *  handle, or on the bar's value. Returns the row kind and the change. */
function drag20(writes: number[], from: number): string {
    const slider = elementExists("param-track-n1-value")
    const grip = getElement(slider ? "param-track-n1-value-handle" : "driven-value-n1-value")!.getScreenRect()
    const x0 = grip.x + grip.width / 2, y = grip.y + grip.height / 2
    const before = writes.length
    dragFromTo(x0, y, x0 + 20, y, { steps: 4 })
    step()
    const moved = writes.length > before ? writes[writes.length - 1] - from : 0
    return `${slider ? "slider" : "bar"}, moved ${moved.toFixed(3)}`
}

describe("Number node Range: the track rule", () => {
    test("0..1 is linear; three decades or more from zero or above it is log; a signed range is linear", () => {
        expect(curveForRange(0, 1, 0.01)).toBe("linear")
        expect(curveForRange(0, 10, 0.01)).toBe("log")
        expect(curveForRange(0, 5, 0.01)).toBe("linear")
        expect(curveForRange(0, 100, 0.01)).toBe("log")
        expect(curveForRange(1, 5000, 1)).toBe("log")
        expect(curveForRange(1, 500, 1)).toBe("linear")
        expect(curveForRange(-1, 1, 0.01)).toBe("linear")
        expect(curveForRange(1, 1, 0.01)).toBe("linear")
    })
})

describe("Number node Range: on the board", () => {
    test("Range on, 0..1: Value is a slider, and 20 pt from 0.5 moves it 0.05 to 0.15", async () => {
        const writes = await mountNumber({ value: 0.5, range: true, min: 0, max: 1 })
        const got = drag20(writes, 0.5)
        console.log(`[number-range] range 0..1: ${got}`)
        const moved = Number(got.split("moved ")[1])
        expect(`${got.split(",")[0]}, in band ${moved > 0.05 && moved < 0.15}`).toBe("slider, in band true")
        // The slider sits in the node, readable.
        for (const id of ["param-track-n1-value", "driven-value-n1-value"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("node-n1")
        }
        expectElement("driven-value-n1-value").toMeetWCAG("AA")
        expect(auditLayout("node-n1").filter(i => i.severity === "error")).toEqual([])
    })

    test("Range off: today's bar, 0.01 a point (20 pt is +0.2)", async () => {
        const writes = await mountNumber({ value: 0.5 })
        const got = drag20(writes, 0.5)
        expect(got).toBe("bar, moved 0.200")
    })

    test("Range with Max not above Min stays the bar", async () => {
        const writes = await mountNumber({ value: 0.5, range: true, min: 1, max: 1 })
        expect(drag20(writes, 0.5).startsWith("bar")).toBe(true)
    })

    test("a typed value past Max is kept (soft limits)", async () => {
        const writes = await mountNumber({ value: 0.5, range: true, min: 0, max: 1 })
        expect(elementExists("param-track-n1-value")).toBe(true)
        click("driven-value-n1-value")
        step()
        expect(elementExists("node-slider-edit")).toBe(true)
        getTextInputElement("node-slider-edit").setText("3.5")
        flushAll()
        pressKey("Enter", "Enter")
        step()
        expect(writes[writes.length - 1]).toBe(3.5)
    })

    test("Range, Min and Max sit under More, folded until it opens", async () => {
        await mountNumber({ value: 0.5, range: true, min: 0, max: 1 })
        expect(elementExists("toggle-control-n1-range")).toBe(false)
        click("param-group-more-n1")
        step()
        expectElement("toggle-control-n1-range").toBeVisible()
        expectElement("toggle-control-n1-range").toBeInsideOf("node-n1")
        expect(auditLayout("node-n1").filter(i => i.severity === "error")).toEqual([])
    })
})
