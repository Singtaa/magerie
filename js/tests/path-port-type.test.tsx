// The `path` port type: a line over a picture (a road, a river), its points
// in order as pure JSON. A Route gives one; a Path node reads it. It connects
// only to itself and to `any`, in the JS table and in native GraphCore alike,
// and it round-trips through valueJson as a signal does.

import { describe, test, expect } from "./framework"
import { arePortTypesCompatible, PORT_TYPES, PORT_TYPE_VISUALS } from "../src/graph-model"
import { coerceOutput } from "../src/pipeline"
import { translateNativeOutputToNodeOutput, encodeNodeOutputToNative } from "../src/pipeline/nativeOutputCodec"
import type { NodeOutput, PathPoint } from "../src/pipeline"

describe("path port type: identity and isolation", () => {
    test("registered with 2D's family, a circle", () => {
        expect(PORT_TYPES.includes("path")).toBe(true)
        expect(PORT_TYPE_VISUALS.path.family).toBe("renderer2d")
        expect(PORT_TYPE_VISUALS.path.shape).toBe("circle")
    })

    test("connects to itself and to any, and to nothing else", () => {
        expect(arePortTypesCompatible("path", "path")).toBe(true)
        expect(arePortTypesCompatible("path", "any")).toBe(true)
        expect(arePortTypesCompatible("any", "path")).toBe(true)
        let refused = 0
        for (const t of PORT_TYPES) {
            if (t === "path" || t === "any") continue
            expect(arePortTypesCompatible("path", t)).toBe(false)
            expect(arePortTypesCompatible(t, "path")).toBe(false)
            refused++
        }
        expect(refused > 10).toBe(true)
    })

    test("coerceOutput passes a path to path and any, and refuses it elsewhere", () => {
        const p: NodeOutput = { type: "path", points: [{ x: 0.1, y: 0.2 }, { x: 0.9, y: 0.8 }] }
        expect(coerceOutput(p, "path")).toBe(p)
        expect(coerceOutput(p, "any")).toBe(p)
        expect(coerceOutput(p, "image")).toBe(null)
        expect(coerceOutput(p, "renderer2d")).toBe(null)
        expect(coerceOutput({ type: "number", value: 1 }, "path")).toBe(null)
    })
})

describe("path port type: native transport", () => {
    test("points round-trip through valueJson, widths and heights where given", () => {
        const points: PathPoint[] = [
            { x: 0.1, y: 0.5 },
            { x: 0.4, y: 0.45, width: 0.03 },
            { x: 0.9, y: 0.6, width: 0.05, height: 0.25 },
        ]
        const encoded = encodeNodeOutputToNative({ portId: "out-path", output: { type: "path", points } })
        expect(encoded.length).toBe(1)
        expect(encoded[0].textureId).toBe("")
        expect(encoded[0].byteSize > 0).toBe(true)
        const decoded = translateNativeOutputToNodeOutput(encoded[0], "path")
        if (decoded.type !== "path") throw new Error(`decoded a ${decoded.type}`)
        expect(decoded.points).toEqual(points)
    })

    test("no payload is empty, a payload without points is empty, a malformed one an error", () => {
        const at = (valueJson: string) => translateNativeOutputToNodeOutput({ portId: "p", textureId: "", valueJson, byteSize: 0 }, "path").type
        expect(at("")).toBe("empty")
        expect(at("{\"nope\":1}")).toBe("empty")
        expect(at("{not json")).toBe("error")
    })
})

describe("path port type: native GraphCore", () => {
    test("native connects path to path and refuses path to image either way", () => {
        if (!magerie.graph) throw new Error("native graph bindings not bound")
        const g = magerie.graph.create()!
        g.registerNodeType({ type: "route", outputs: [{ id: "out-path", type: "path" }, { id: "out-mask", type: "image" }] })
        g.registerNodeType({ type: "pathNode", inputs: [{ id: "in-path", type: "path" }, { id: "in-image", type: "image" }] })
        g.addNode({ id: "r", type: "route", x: 0, y: 0 })
        g.addNode({ id: "p", type: "pathNode", x: 200, y: 0 })
        expect(g.canConnect("r", "out-path", "p", "in-path").ok).toBe(true)
        expect(g.canConnect("r", "out-path", "p", "in-image").ok).toBe(false)
        expect(g.canConnect("r", "out-mask", "p", "in-path").ok).toBe(false)
        expect(g.canConnect("r", "out-mask", "p", "in-image").ok).toBe(true)
        g.release()
    })
})
