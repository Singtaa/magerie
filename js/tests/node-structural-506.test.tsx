// #506 structural drivability (2026-07-28 audit follow-through).
//
// Pins:
//   - Switch.selection is numeric + drivable (was a select: a Switch could
//     not be driven at all). v1 select strings migrate; fractional driven
//     values cut at the .5 boundaries.
//   - math: in-a/in-b align to their param rows (driven display), and unary
//     ops hide the dead B row + port.
//   - remap / smooth: unwired in-value falls back to the new `value` param
//     instead of a silent 0.
//   - textImage: in-text overrides the inline content (AI-generator
//     contract).
//   - colorKey: out-matte companion output on every path.
//   - crop: out-size vector2 output carries the cropped dimensions.

import { describe, test, expect } from "./framework"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { nodeRegistry } from "../src/nodes"
import { switchNode } from "../src/nodes/generators/switch"
import { remapNode } from "../src/nodes/generators/remap"
import { smoothNode } from "../src/nodes/generators/smooth"
import { textImageNode } from "../src/nodes/generators/textImage"
import { colorKeyNode } from "../src/nodes/filters/colorKey"
import { cropNode } from "../src/nodes/filters/crop"
import { createCPUImageHandle } from "../src/nodes/imageHandles"

function makeContext(inputs: Record<string, NodeOutput>, gpu?: GPUContext): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 8, height: 8 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu,
    } as unknown as ExecutionContext
}

function cpuImage(fillValue: number, w = 4, h = 4): NodeOutput {
    const handle = createCPUImageHandle("src", w, h)
    handle.data.fill(fillValue)
    return { type: "image", handle }
}

function outOf(outputs: PortOutput[], portId: string): NodeOutput | undefined {
    return outputs.find(o => o.portId === portId)?.output
}

// Switch: numeric drivable selection

describe("switch numeric selection (#506)", () => {
    test("selection is a drivable slider with a synthesized port", () => {
        const def = nodeRegistry.get("switch")!
        const schema = def.parameters.selection as { type: string; animatable?: boolean }
        expect(schema.type).toBe("slider")
        expect(schema.animatable).toBe(true)
        expect(def.ports.inputs.some(p => p.id === "in-param-selection")).toBe(true)
    })

    test("migrateParams converts v1 select strings to numbers", () => {
        expect(switchNode.migrateParams!(1, { inputCount: "4", selection: "3" }).selection).toBe(3)
        expect(switchNode.migrateParams!(1, { inputCount: "2", selection: "junk" }).selection).toBe(1)
        expect(switchNode.migrateParams!(1, {}).selection).toBe(1)
    })

    test("fractional driven values round at the .5 boundary", async () => {
        const inputs = {
            "in-a": cpuImage(10),
            "in-b": cpuImage(20),
            "in-c": cpuImage(30),
        }
        // 2.6 -> input C (index 3 rounds), 2.4 -> input B. C is wired, so
        // the card shows A to C (inputCount 3, as the board keeps it).
        const outHigh = await switchNode.execute({ inputCount: 3, selection: 2.6 }, makeContext(inputs))
        const outLow = await switchNode.execute({ inputCount: 3, selection: 2.4 }, makeContext(inputs))
        const hi = outOf(outHigh, "out-image")
        const lo = outOf(outLow, "out-image")
        expect(hi?.type).toBe("image")
        expect(lo?.type).toBe("image")
        if (hi?.type === "image" && !hi.handle.isGPU) expect(hi.handle.data[0]).toBe(30)
        if (lo?.type === "image" && !lo.handle.isGPU) expect(lo.handle.data[0]).toBe(20)
    })

    test("legacy string selection still routes (pre-migration tolerance)", async () => {
        const inputs = { "in-a": cpuImage(10), "in-b": cpuImage(20) }
        const outputs = await switchNode.execute(
            { selection: "2" as unknown as number },
            makeContext(inputs),
        )
        const out = outOf(outputs, "out-image")
        expect(out?.type).toBe("image")
        if (out?.type === "image" && !out.handle.isGPU) expect(out.handle.data[0]).toBe(20)
    })
})

// math: aligned operand ports + unary gating

describe("math operand ports (#506)", () => {
    test("in-param-a / in-param-b align to their param rows", () => {
        const def = nodeRegistry.get("math")!
        expect(def.ports.inputs.find(p => p.id === "in-param-a")?.alignWithParam).toBe("a")
        expect(def.ports.inputs.find(p => p.id === "in-param-b")?.alignWithParam).toBe("b")
    })

    test("b param and its port hide on unary ops", () => {
        const def = nodeRegistry.get("math")!
        const bSchema = def.parameters.b as { visibleWhen?: { param: string; values: unknown[] } }
        const bPort = def.ports.inputs.find(p => p.id === "in-param-b") as { visibleWhen?: { values?: unknown[] } }
        expect(bSchema.visibleWhen?.param).toBe("operation")
        expect(bSchema.visibleWhen?.values.includes("sin")).toBe(false)
        expect(bSchema.visibleWhen?.values.includes("add")).toBe(true)
        expect(bPort.visibleWhen?.values?.includes("sin")).toBe(false)
    })
})

// remap / smooth: value param fallback

describe("remap/smooth value fallback (#506)", () => {
    test("unwired remap uses the value param (was a silent 0)", async () => {
        const outputs = await remapNode.execute(
            { value: 0.5, inputMin: 0, inputMax: 1, outputMin: 0, outputMax: 100, clamp: true },
            makeContext({}),
        )
        const out = outOf(outputs, "out-result")
        expect(out?.type).toBe("number")
        if (out?.type === "number") expect(out.value).toBe(50)
    })

    test("unwired smooth converges toward the value param", async () => {
        const ctx = makeContext({})
        const first = await smoothNode.execute({ value: 10, factor: 0.5 }, ctx)
        const out = outOf(first, "out-result")
        expect(out?.type).toBe("number")
        if (out?.type === "number") expect(out.value).toBe(10)
    })
})

// textImage: in-text override

describe("textImage in-text (#506)", () => {
    test("declares the aligned text input", () => {
        const def = nodeRegistry.get("textImage")!
        const port = def.ports.inputs.find(p => p.id === "in-text")
        expect(port?.type).toBe("text")
        expect(port?.alignWithParam).toBe("content")
    })

    test("a connected text input overrides the inline content", async () => {
        const captured: { text: string | null } = { text: null }
        const gpu = {
            renderTextToTexture: (text: string) => {
                captured.text = text
                return { textureId: "text-tex", width: 64, height: 32 }
            },
        } as unknown as GPUContext
        await textImageNode.execute(
            { ...textImageNode.getDefaultParams(), content: "inline" },
            makeContext({ "in-text": { type: "text", value: "wired" } }, gpu),
        )
        expect(captured.text).toBe("wired")
    })
})

// colorKey: out-matte companion

describe("colorKey out-matte (#506)", () => {
    test("GPU path dispatches twice and emits both ports", async () => {
        const dispatches: number[][] = []
        let nextId = 1
        const gpu = {
            compileAndRunShader: (_s: string, _in: string, _w: number, _h: number,
                _x: number, _y: number, _z: number, _wp: number,
                _add: string[] | undefined, uniforms?: number[]) => {
                dispatches.push(uniforms ? [...uniforms] : [])
                return { textureId: `ck-${nextId++}`, error: "" }
            },
        } as unknown as GPUContext
        const handle = { id: "h", width: 4, height: 4, refCount: 1, textureId: "src", isGPU: true } as ImageHandle
        const outputs = await colorKeyNode.execute(
            colorKeyNode.getDefaultParams(),
            makeContext({ "in-image": { type: "image", handle } }, gpu),
        )
        expect(dispatches).toHaveLength(2)
        // Second dispatch forces matte mode (uniform slot 4 = 1).
        expect(dispatches[1][4]).toBe(1)
        expect(outOf(outputs, "out-image")?.type).toBe("image")
        expect(outOf(outputs, "out-matte")?.type).toBe("image")
    })

    test("CPU path emits a grayscale matte alongside the image", async () => {
        const outputs = await colorKeyNode.execute(
            colorKeyNode.getDefaultParams(),
            makeContext({ "in-image": cpuImage(255) }),
        )
        const matte = outOf(outputs, "out-matte")
        expect(matte?.type).toBe("image")
        if (matte?.type === "image" && !matte.handle.isGPU) {
            // Keying white on a white image: matte fully keyed (0), gray in
            // R=G=B, alpha 255.
            expect(matte.handle.data[0]).toBe(matte.handle.data[1])
            expect(matte.handle.data[3]).toBe(255)
        }
    })
})

// crop: out-size

describe("crop out-size (#506)", () => {
    test("CPU path emits the cropped dimensions as vector2", async () => {
        const outputs = await cropNode.execute(
            { left: 0, top: 0, right: 0.5, bottom: 0.5 },
            makeContext({ "in-image": cpuImage(128, 8, 8) }),
        )
        const size = outOf(outputs, "out-size")
        expect(size?.type).toBe("vector2")
        if (size?.type === "vector2") {
            expect(size.x).toBe(4)
            expect(size.y).toBe(4)
        }
    })
})
