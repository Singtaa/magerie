// The Shader node's Data toggle: a texture
// input whose toggle is on reaches the program as stored, with no decode and
// no clamp, so a Bake Position map's metres arrive as numbers, negatives
// kept. Off, the same picture is a colour, decoded to linear (negatives to
// 0). The toggle is a row in the gear panel, there wired or not, kept in
// params.inputValues under the texture's name.
//
// Its twin on the output (#1394), Output as Data in the Output group
// (params.dataOut): the result is stored as the program returned it, RGBA16F,
// so a height drawn in one Shader reaches the next one's Data input exactly,
// where a colour output arrives through the sRGB curve (0.5 as 0.735).

import React from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, flushAll, click, expectElement, auditLayout, getElement, getRect, elementExists } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { runBakeGPU } from "../src/nodes"
import { createGPUImageHandle } from "../src/nodes/imageHandles"
import { executeSL } from "../src/nodes/generators/sl/execute"
import { parseSLForSync } from "../src/nodes/generators/sl"
import { codeInputControls, withCodeInputValue } from "../src/node-graph/codeInputControls"
import { NodeGraph, createGraphNode, syncCodeNodeManifest, calculateNodeMinSize } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import type { MeshOp } from "../src/magerie"
import type { SLNodeParams } from "../src/node-types"
import type { ExecutionContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"

/** Red the left of 0 a Position's x reaches, green the right: metres, linear. */
const READS_X = `texture2D pos;

float4 main() {
    float4 p = tex2D(pos, uv);
    return float4(saturate(-p.x), saturate(p.x), 0, 1);
}
`

/** sRGB of a linear value, as a byte. */
const byte = (linear: number): number => Math.round(255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055))

const made = { meshes: [] as string[], snapshots: [] as string[], textures: [] as string[] }

function cleanup(): void {
    for (const t of made.textures.splice(0)) magerie.gpu?.releaseTexture(t)
    for (const s of made.snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
    for (const m of made.meshes.splice(0)) magerie.mesh!.release(m)
}

/** A Bake Position map of a 2 m square at z 0: x runs -1 to 1 across it. */
function positionMap(): string {
    const id = magerie.mesh!.create()!
    made.meshes.push(id)
    const square: MeshOp = { op: "build", verts: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0, 0], [1, 0], [1, 1], [0, 1]]] }
    expect(magerie.mesh!.apply(id, square) === null ? magerie.mesh!.lastError() : "built").toBe("built")
    const snap = magerie.mesh!.snapshot(id)!
    made.snapshots.push(snap)
    const baked = runBakeGPU(createGPUContext()!, snap, { size: "256", bleed: 2, samples: 1 })
    if ("error" in baked) throw new Error(baked.error)
    for (const map of Object.values(baked)) if (typeof map === "string") made.textures.push(map)
    return baked.position
}

describeIf(isGPUAvailable(), "Shader Data input: on the GPU", () => {
    afterEach(cleanup)

    function run(position: string, data: boolean): Uint8Array {
        const gpu = createGPUContext()!
        const image = { type: "image" as const, handle: createGPUImageHandle("test", position, 256, 256) }
        const params: SLNodeParams = { code: READS_X, width: 64, height: 8, ...(data ? { inputValues: { pos: [1] } } : {}) }
        const out = executeSL(params, createMockContext({ gpu, outputSize: { width: 64, height: 8 }, getInput: id => (id === "in-pos" ? image : null) }))[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error(`no picture: ${out.type}`)
        const read = gpu.readbackTexture(out.handle.textureId)!
        gpu.releaseTexture(out.handle.textureId)
        return read.data
    }

    /** Red and green at column x of row 4. */
    const at = (pixels: Uint8Array, x: number): string => `${pixels[(4 * 64 + x) * 4]} ${pixels[(4 * 64 + x) * 4 + 1]}`

    test("on, a Position map's metres reach the program, negatives kept; off, they are a colour clamped at 0", () => {
        const position = positionMap()
        const data = run(position, true), colour = run(position, false)
        // Column 6's centre is u = 6.5 / 64: x = -1 + 2u = -0.797, so red is 0.797.
        const x6 = -1 + 2 * (6.5 / 64)
        const [r, g] = at(data, 6).split(" ").map(Number)
        expect(Math.abs(r - byte(-x6))).toBeLessThan(3)
        expect(g).toBe(0)
        expect(at(colour, 6)).toBe("0 0")
        // Right of centre: raw x as green; as a colour, decoded and encoded back, the same x.
        const x57 = -1 + 2 * (57.5 / 64)
        expect(Math.abs(Number(at(data, 57).split(" ")[1]) - byte(x57))).toBeLessThan(3)
        expect(Math.abs(Number(at(colour, 57).split(" ")[1]) - Math.round(255 * x57))).toBeLessThan(3)
    })
})

function synced(code: string, inputValues?: Record<string, number[]>): Graph {
    const node: GraphNode = createGraphNode({ type: "sl", x: 40, y: 40, id: "sh", params: { code, ...(inputValues ? { inputValues } : {}) } })
    const result = syncCodeNodeManifest([node], [], "sh", parseSLForSync)
    return { nodes: result.nodes, connections: result.connections } as Graph
}

type Manifest = Parameters<typeof codeInputControls>[0]
const manifestOf = (g: Graph) => (g.nodes[0].params as { portManifest: Manifest }).portManifest

describe("Shader Data input: the row", () => {
    test("a texture gets a Data switch, off by default; on writes 1 under the texture's name", () => {
        const manifest = manifestOf(synced(READS_X))
        const rows = codeInputControls(manifest, undefined)
        expect(rows.schemas["in:pos"]?.type).toBe("toggle")
        expect(rows.schemas["in:pos"]?.label).toBe("pos as Data")
        expect(rows.values["in:pos"]).toBe(false)
        expect(rows.keysByInput.has("pos")).toBe(false)
        expect(withCodeInputValue(manifest, undefined, "in:pos", true)).toEqual({ pos: [1] })
        expect(codeInputControls(manifest, { pos: [1] }).values["in:pos"]).toBe(true)
    })

    test("an edit to the code keeps the toggle; renaming the texture drops it", () => {
        const kept = synced(READS_X.replace("return", "// a comment\n    return"), { pos: [1] })
        expect((kept.nodes[0].params as { inputValues?: Record<string, number[]> }).inputValues).toEqual({ pos: [1] })
        const renamed = synced(READS_X.split("pos").join("place"), { pos: [1] })
        expect((renamed.nodes[0].params as { inputValues?: Record<string, number[]> }).inputValues ?? {}).toEqual({})
    })

    test("in the gear panel, the switch shows inside it, wired or not, and turning it on writes 1", () => {
        const actions: NodeGraphAction[] = []
        const graph = synced(READS_X)
        const node = graph.nodes[0]
        const size = calculateNodeMinSize("sl", node.params as Record<string, unknown>)
        const image = createGraphNode({ type: "noise", x: -400, y: 40, id: "src" })
        const wired = {
            nodes: [{ ...node, width: 360, height: Math.max(size.height, 200) }, image],
            connections: [{ id: "c1", fromNodeId: "src", fromPortId: "src-out-image", toNodeId: "sh", toPortId: "sh-in-pos" }],
        }
        mountTestHarness(
            <View testID="data-board" style={{ width: 900, height: 700 }}>
                <NodeGraph initialGraph={wired as Graph} onAction={a => { actions.push(a) }} />
            </View>,
        )
        flushAll()
        expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
        flushAll()
        expectElement("sl-settings-sh").toBeVisible()
        expectElement("toggle-control-sh-in:pos").toBeVisible()
        expectElement("toggle-control-sh-in:pos").toBeInsideOf("sl-settings-sh")
        expect(getElement("toggle-control-sh-in:pos")!.getScreenRect().height).toBeGreaterThan(0)
        expect(auditLayout("data-board").filter(i => i.severity === "error")).toHaveLength(0)
        click("toggle-control-sh-in:pos")
        flushAll()
        const writes = actions.filter(a => a.type === "paramChange" && a.paramKey === "inputValues") as Array<Extract<NodeGraphAction, { type: "paramChange" }>>
        expect(writes.length > 0 ? writes[writes.length - 1].value : "no write").toEqual({ pos: [1] })
    })
})

/** A Shader's output on the GPU, read back as floats (straight RGBA, row 0 the top). */
function floats(gpu: NonNullable<ReturnType<typeof createGPUContext>>, textureId: string): Float32Array {
    const read = gpu.readbackTextureFloat!(textureId)
    if (!read) throw new Error("no float readback")
    return read.data
}

/** A height of 0.5, a 0 to 1 ramp across, and values outside 0..1. */
const WRITES_DATA = "float4 main() { return float4(uv.x, -0.5, 2.0, 0.5); }\n"
/** Reads its input as Data and returns it unchanged. */
const PASSES = `texture2D src;

float4 main() {
    return tex2D(src, uv);
}
`
const HALF = "float4 main() { return float4(0.5, 0.5, 0.5, 1); }\n"

describeIf(isGPUAvailable(), "Shader Data output: on the GPU", () => {
    const W = 64, H = 8
    const kept: string[] = []
    afterEach(() => { for (const t of kept.splice(0)) magerie.gpu?.releaseTexture(t) })

    function shade(params: Omit<SLNodeParams, "width" | "height">, src?: string, over: Record<string, unknown> = {}): string {
        const gpu = createGPUContext()!
        const image = src ? { type: "image" as const, handle: createGPUImageHandle("test", src, W, H) } : null
        const ctx = createMockContext({ gpu, outputSize: { width: W, height: H }, getInput: id => (id === "in-src" ? image : null), ...over })
        const out = executeSL({ width: W, height: H, ...params }, ctx)[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error(`no picture: ${out.type}`)
        kept.push(out.handle.textureId)
        return out.handle.textureId
    }

    test("on, the result is kept as written: a ramp, a negative, a value over 1 and straight alpha", () => {
        const data = floats(createGPUContext()!, shade({ code: WRITES_DATA, dataOut: true }))
        const px = (x: number) => Array.from(data.slice((4 * W + x) * 4, (4 * W + x) * 4 + 4))
        // Column 6's centre is u = 6.5 / 64; half floats hold it to about 1e-3.
        const [r, g, b, a] = px(6)
        expect(Math.abs(r - 6.5 / W)).toBeLessThan(0.002)
        expect([g, b, a]).toEqual([-0.5, 2, 0.5])
        expect(Math.abs(px(57)[0] - 57.5 / W)).toBeLessThan(0.002)
    })

    test("a height of 0.5 drawn in one Shader reaches the next one's Data input as 0.5; from a colour output, as 0.735", () => {
        const viaData = shade({ code: PASSES, inputValues: { src: [1] }, dataOut: true }, shade({ code: HALF, dataOut: true }))
        const viaColour = shade({ code: PASSES, inputValues: { src: [1] }, dataOut: true }, shade({ code: HALF }))
        const gpu = createGPUContext()!
        expect(Math.abs(floats(gpu, viaData)[(4 * W + 20) * 4] - 0.5)).toBeLessThan(0.001)
        // The colour picture stores sRGB(0.5) = 0.7354 in 8 bits: 188 / 255.
        expect(Math.abs(floats(gpu, viaColour)[(4 * W + 20) * 4] - 188 / 255)).toBeLessThan(0.001)
    })

    test("off, the picture is the colour it was: RGBA8, sRGB, clamped", () => {
        const id = shade({ code: WRITES_DATA })
        const bytes = createGPUContext()!.readbackTexture(id)!.data
        // Premultiplied by alpha 0.5: green clamps to 0, blue to 1 (255 x 0.5).
        const at = (4 * W + 57) * 4
        expect(Math.abs(bytes[at] - Math.round(byte(57.5 / W) * 0.5))).toBeLessThan(3)
        expect([bytes[at + 1], Math.abs(bytes[at + 2] - 127.5) < 2, Math.abs(bytes[at + 3] - 127.5) < 1]).toEqual([0, true, true])
    })

    test("a stepped program with a Data output hands on its history's numbers, unclamped, never the history itself", () => {
        const COUNTS = "float4 main() { return float4(tex2D(previous, uv).rgb + 0.75, 1); }\n"
        const gpu = createGPUContext()!
        const ctx = createMockContext({ gpu, outputSize: { width: W, height: H }, time: 0, isPlaying: true }) as ExecutionContext & { time: number }
        const reds: number[] = []
        try {
            for (const t of [0, 0.1, 0.2]) {
                ctx.time = t
                const out = executeSL({ code: COUNTS, width: W, height: H, dataOut: true }, ctx)[0].output
                if (out.type !== "image" || !out.handle.isGPU) throw new Error(`time ${t}: no picture`)
                expect(out.handle.textureId).not.toBe(ctx.getState<string>("historyTextureId:cur") ?? "")
                reds.push(floats(gpu, out.handle.textureId)[(4 * W + 20) * 4])
                // The next step still reads its history: releasing the picture leaves it.
                gpu.releaseTexture(out.handle.textureId)
            }
        } finally {
            for (const key of ["historyTextureId:prev", "historyTextureId:cur"]) {
                const id = ctx.getState<string>(key)
                if (id) gpu.releaseTexture(id)
            }
        }
        expect(reds).toEqual([0.75, 1.5, 2.25])
    })
})

describe("Shader Data output: the switch", () => {
    test("in the gear panel's Output group, Output as Data is off; turning it on writes dataOut true", () => {
        const actions: NodeGraphAction[] = []
        const graph = synced(READS_X)
        const node = graph.nodes[0]
        const size = calculateNodeMinSize("sl", node.params as Record<string, unknown>)
        mountTestHarness(
            <View testID="data-out-board" style={{ width: 900, height: 700 }}>
                <NodeGraph initialGraph={{ nodes: [{ ...node, width: 360, height: Math.max(size.height, 200) }], connections: [] } as Graph} onAction={a => { actions.push(a) }} />
            </View>,
        )
        flushAll()
        expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
        flushAll()
        click("param-group-output-sh")
        flushAll()
        expectElement("toggle-control-sh-dataOut").toBeVisible()
        expectElement("toggle-control-sh-dataOut").toBeInsideOf("sl-settings-sh")
        expect(auditLayout("data-out-board").filter(i => i.severity === "error")).toHaveLength(0)
        click("toggle-control-sh-dataOut")
        flushAll()
        const writes = actions.filter(a => a.type === "paramChange" && a.paramKey === "dataOut") as Array<Extract<NodeGraphAction, { type: "paramChange" }>>
        expect(writes.length > 0 ? writes[writes.length - 1].value : "no write").toBe(true)
    })
})

// On a Shader with no inputs the gear panel opened on an empty strip and a
// divider above OUTPUT. The section header's groove parts it from rows above
// it; as the panel's first row there is nothing above it but the panel's own
// border.
const NO_INPUTS = `float4 main() {
    return float4(uv.x, uv.y, 0, 1);
}
`
const ONE_UNIFORM = `uniform float k = 0.5;

float4 main() {
    return float4(k, k, k, 1);
}
`
function openGear(code: string): void {
    const graph = synced(code)
    const node = graph.nodes[0]
    const size = calculateNodeMinSize("sl", node.params as Record<string, unknown>)
    mountTestHarness(
        <View testID="gear-board" style={{ width: 900, height: 700 }}>
            <NodeGraph initialGraph={{ nodes: [{ ...node, width: 360, height: Math.max(size.height, 200) }], connections: [] } as Graph} />
        </View>,
    )
    flushAll()
    expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
    flushAll()
}

describe("Shader gear panel: its first row", () => {
    test("with no inputs, OUTPUT is the first row: flush with the panel's top, no divider above it", () => {
        openGear(NO_INPUTS)
        expectElement("param-group-output-sh").toBeVisible()
        expectElement("param-group-output-sh").toBeInsideOf("sl-settings-sh")
        const panel = getRect("sl-settings-sh"), header = getRect("param-group-output-sh")
        // The panel's border and its 2 pt padding, no more.
        expect(header.y - panel.y).toBeLessThan(4)
        expect(elementExists("param-group-output-sh-groove")).toBe(false)
        expect(auditLayout("gear-board").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("with an input row first, the row keeps its padding and OUTPUT keeps its divider", () => {
        openGear(ONE_UNIFORM)
        expectElement("param-group-output-sh").toBeVisible()
        const panel = getRect("sl-settings-sh"), header = getRect("param-group-output-sh")
        // A row sits above OUTPUT, so the header is well below the panel's top.
        expect(header.y - panel.y).toBeGreaterThan(20)
        expectElement("param-group-output-sh-groove").toBeInsideOf("sl-settings-sh")
        expect(auditLayout("gear-board").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a texture's Data switch first: OUTPUT keeps its divider", () => {
        openGear(READS_X)
        expectElement("toggle-control-sh-in:pos").toBeVisible()
        const row = getRect("toggle-control-sh-in:pos"), panel = getRect("sl-settings-sh")
        expect(row.y - panel.y).toBeGreaterThan(6)
        expectElement("param-group-output-sh-groove").toBeInsideOf("sl-settings-sh")
    })
})
