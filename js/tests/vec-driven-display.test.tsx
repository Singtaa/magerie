// alignWithParams (#508 follow-up): wired vector inputs mirror their
// components into the mapped param controls.
//
// User-reported bug: crop Size (vector2) wired into a Number node in Vec2
// mode always displayed 0,0 - the value flowed through execute() to
// out-vec2, but the X/Y controls show params, and the driven-display
// mechanism (collectDrivenParamValues) only handled scalar alignWithParam
// ports. The fix is the display-only `alignWithParams` component mapping.
//
// Pins:
//   1. Real engine: solidColor -> crop -> number(vec2) publishes the crop
//      size as driven display values {x, y} on the number node, and the
//      number node's out-vec2 carries the size (data flow).
//   2. alignedParamWiring marks the mapped keys read-only when the port is
//      wired - including from a curve source (no curve write-through for
//      multi-component ports).
//   3. hasDrivenDisplaySources counts alignWithParams wires so the paused
//      display refresh actually runs.

import {
    describe, describeIf, test, expect,
} from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import { alignedParamWiring } from "../src/node-graph/paramWiring"
import type { Connection as ConnectionData } from "../src/node-graph/types"

describeIf(isGPUAvailable(), "vec driven display: crop size -> number vec2 (#508)", () => {
    test("real engine publishes crop dimensions as driven x/y and out-vec2 carries them", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const solid = createGraphNode({ type: "solidColor", x: 0, y: 0, id: "s1" })
        solid.params = { color: "#808080", width: 8, height: 8 }
        const crop = createGraphNode({ type: "crop", x: 200, y: 0, id: "cr1" })
        crop.params = { left: 0, top: 0, right: 0.5, bottom: 0.5 }
        const num = createGraphNode({ type: "number", x: 400, y: 0, id: "n1" })
        num.params = { mode: "vec2", value: 0, x: 0, y: 0, z: 0, w: 0 }
        engine.setGraph(
            [solid, crop, num] as Parameters<typeof engine.setGraph>[0],
            [
                {
                    id: "w1",
                    fromNodeId: "s1", fromPortId: "s1-out-image",
                    toNodeId: "cr1", toPortId: "cr1-in-image",
                },
                {
                    id: "w2",
                    fromNodeId: "cr1", fromPortId: "cr1-out-size",
                    toNodeId: "n1", toPortId: "n1-in-vec2",
                },
            ],
        )
        await engine.execute()

        // Data flow: the wired vec2 passes through to out-vec2.
        const out = engine.getNodeOutput("n1", "out-vec2")
        expect(out?.type).toBe("vector2")
        if (out?.type !== "vector2") return
        expect(out.x).toBe(4)
        expect(out.y).toBe(4)

        // Display: the paused refresh has a source to show, and the
        // collector maps the components onto the x/y params.
        expect(engine.hasDrivenDisplaySources()).toBe(true)
        const driven = engine.getDrivenParamDisplayValues().get("n1")
        expect(driven?.x).toBe(4)
        expect(driven?.y).toBe(4)
    })
})

describe("alignedParamWiring: alignWithParams ports (#508)", () => {
    function wiringFor(sourceType: string) {
        const num = createGraphNode({ type: "number", x: 0, y: 0, id: "n1" })
        num.params = { mode: "vec2", value: 0, x: 0, y: 0, z: 0, w: 0 }
        const src = createGraphNode({ type: sourceType, x: -200, y: 0, id: "u1" })
        const conns: ConnectionData[] = [{
            id: "w1",
            fromNodeId: "u1", fromPortId: "u1-out-size",
            toNodeId: "n1", toPortId: "n1-in-vec2",
        }]
        const nodeMap = new Map([[num.id, num], [src.id, src]])
        return alignedParamWiring(num, conns, nodeMap)
    }

    test("wired vec2 input marks x and y as connected (read-only controls)", () => {
        const wiring = wiringFor("crop")
        expect(wiring.connectedParamKeys.has("x")).toBe(true)
        expect(wiring.connectedParamKeys.has("y")).toBe(true)
        expect(wiring.connectedParamKeys.has("z")).toBe(false)
    })

    test("curve source still lands in connectedParamKeys, never curve write-through", () => {
        const wiring = wiringFor("curve")
        expect(wiring.connectedParamKeys.has("x")).toBe(true)
        expect(wiring.curveDrivenParamKeys.has("x")).toBe(false)
        expect(wiring.curveDrivenParamKeys.has("y")).toBe(false)
    })

    test("unwired number node has no connected keys", () => {
        const num = createGraphNode({ type: "number", x: 0, y: 0, id: "n1" })
        num.params = { mode: "vec2", value: 0, x: 0, y: 0, z: 0, w: 0 }
        const wiring = alignedParamWiring(num, [], new Map([[num.id, num]]))
        expect(wiring.connectedParamKeys.size).toBe(0)
    })
})
