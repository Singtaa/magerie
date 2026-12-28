// A Plot definition that reads `t` animates like a curve that reads it
// directly (#836).

import { describe, test, expect } from "./framework"
import { plotNode } from "../src/nodes/generators/plot"
import { createMockContext, createMockGPU } from "./test-helpers"
import type { CanvasRenderingContext2D } from "../src/canvas2d"
import type { ThemeSnapshot } from "../src/pipeline"

const HEADER = "//@resolution 100x80\n//@xrange -10..10\n//@yrange -10..10\n"

const THEME: ThemeSnapshot = {
    text: "#ffffff",
    textSecondary: "#aaaaaa",
    border: "#3c3c3c",
    background: "#292929",
    gridColor: "#333333",
    gridColorMajor: "#444444",
}

/** Every moveTo / lineTo the paint issues, as "x,y" strings. */
async function pathAt(code: string, time: number): Promise<string[]> {
    const out = await plotNode.execute({ code: HEADER + code }, createMockContext())
    const output = out[0].output
    if (output.type !== "renderer2d") throw new Error(`plot returned ${output.type}`)
    const points: string[] = []
    const ctx = new Proxy({}, {
        get: (_target, name) => (...args: number[]) => {
            if (name === "moveTo" || name === "lineTo") points.push(`${args[0].toFixed(2)},${args[1].toFixed(2)}`)
        },
        set: () => true,
    }) as unknown as CanvasRenderingContext2D
    output.renderable.paint(ctx, {
        width: 100,
        height: 80,
        pixelRatio: 1,
        time,
        viewport: { xmin: -10, xmax: 10, ymin: -10, ymax: 10 },
        theme: THEME,
        gpu: createMockGPU().gpu,
    })
    return points
}

describe("Plot: time in definitions", () => {
    test("a curve that reads t moves between t = 0 and t = 3", async () => {
        expect((await pathAt("y = t", 0)).join(" ")).not.toBe((await pathAt("y = t", 3)).join(" "))
    })

    test("a definition that reads t moves its curve between t = 0 and t = 3", async () => {
        const live = (await pathAt("y = t", 3)).join(" ")
        expect((await pathAt("a = t\ny = a", 3)).join(" ")).toBe(live)
    })

    test("a definition that reads t through another one follows it", async () => {
        const live = (await pathAt("y = t", 3)).join(" ")
        expect((await pathAt("a = t / 2\nb = a * 2\ny = b", 3)).join(" ")).toBe(live)
    })

    test("a later static redefinition wins over a timed one", async () => {
        const two = (await pathAt("y = 2", 3)).join(" ")
        expect((await pathAt("a = t\na = 2\ny = a", 3)).join(" ")).toBe(two)
    })
})
