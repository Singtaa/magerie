// The Shader node (type `sl`, docs/archive/design/sl-node-design.md section 5): ports from a
// program's declarations, the controls for unwired uniforms, time per node,
// the executor's uniform blob and last good picture, and the node on the GPU.
// Parity of the kernel with OneJS is sl-parity.test.tsx.

import React from "react"
import { View } from "magerie-react"
import {
    describe, describeIf, test, expect, mountTestHarness, flushAll, drag, expectElement, auditLayout, screenshot, getElement, elementExists, getText, getTextElement,
} from "./framework"
import { NodeGraph, createGraphNode, syncCodeNodeManifest, calculateNodeMinSize } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { isTimeDependentNode, getCodeSource } from "../src/nodes"
import type { NodeOutput } from "../src/pipeline"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { parseSLForSync } from "../src/nodes/generators/sl"
import { slNodeReadsTime } from "../src/nodes/generators/sl/definition"
import { executeSL, slUniformBlob } from "../src/nodes/generators/sl/execute"
import { compileSL } from "../src/sl"
import type { SLNodeParams } from "../src/node-types"
import { createMockContext } from "./test-helpers"
import { carbonTheme } from "../src/theme"
import { DEFAULT_SL_CODE } from "../src/nodes/generators/sl"

/** One of each row kind: a slider, number fields, a colour swatch, plus an
 *  image input that gets a port but no row. */
const THREE_KINDS = `uniform float amount = 0.5;
uniform float2 offset = float2(0.1, 0.2);
uniform float4 tint = #ff8040;
texture2D src;

float4 main() {
    float4 s = tex2D(src, uv + offset);
    return float4(s.rgb * amount + tint.rgb * 0.1, 1);
}
`

/** A long program: 584 operations and over 8 registers by onejs-sl 0.1.12's
 *  vmFit, past the OneJS VM's old budget. OneJS 3.7.0 compiles it, and Magerie
 *  always did. */
const TOO_BIG = `uniform float n = 0.5;
float4 main() {
    float s = 0;
    for (int i = 0; i < 64; i++) { s = s + sin(uv.x * i + time) * cos(uv.y * i) * n; }
    return float4(s, s * 0.5, 0, 1);
}
`

/** A still program with no library calls, so it runs on this package
 *  version: a horizontal ramp in linear light, scaled by a uniform. */
const RAMP = `uniform float gain = 1;

float4 main() {
    return float4(uv.x * gain, 0, 0, 1);
}
`

function slNode(code: string, id = "sh"): GraphNode {
    const node = createGraphNode({ type: "sl", x: 40, y: 40, id, params: { code } })
    return node
}

/** A graph whose Shader node has been through the code sync. */
function synced(code: string, extra: GraphNode[] = [], connections: Graph["connections"] = []): Graph {
    const result = syncCodeNodeManifest([slNode(code), ...extra], connections, "sh", parseSLForSync)
    return { nodes: result.nodes, connections: result.connections } as Graph
}

function params(g: Graph, id = "sh"): Record<string, unknown> {
    return g.nodes.find(n => n.id === id)!.params as Record<string, unknown>
}

/** sRGB encode of a linear value, as a byte (the kernel's slm_encode). */
function encodeByte(linear: number): number {
    const c = Math.min(1, Math.max(0, linear))
    const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
    return Math.round(s * 255)
}

describe("Shader node: ports from declarations", () => {
    test("a uniform of each width, a hex colour and a texture become typed ports", () => {
        const parsed = parseSLForSync(THREE_KINDS)
        expect(parsed.errors).toHaveLength(0)
        expect(parsed.inputs.map(i => `${i.name}:${i.type}`)).toEqual(["amount:float", "offset:vec2", "tint:color", "src:image"])
        expect(parsed.inputs[1].default).toEqual([0.1, 0.2])
        // A colour default is sRGB as written: #ff8040.
        expect(parsed.inputs[2].default!.map(v => Math.round(v * 255))).toEqual([255, 128, 64, 255])

        const g = synced(THREE_KINDS)
        const node = g.nodes[0]
        expect(node.inputs.map(p => `${p.id}:${p.type}`)).toEqual([
            "sh-in-amount:number", "sh-in-offset:vector2", "sh-in-tint:color", "sh-in-src:image",
        ])
        expect(node.outputs.map(p => `${p.id}:${p.type}`)).toEqual(["sh-out-image:image"])
    })

    test("an edit that does not compile keeps the ports and their wires, and says where", () => {
        const num = createGraphNode({ type: "number", x: 0, y: 0, id: "n1" })
        const wire = { id: "c1", fromNodeId: "n1", fromPortId: "n1-out-value", toNodeId: "sh", toPortId: "sh-in-amount" }
        const before = synced(THREE_KINDS, [num], [wire])
        // Liveness: the wire survived the first sync.
        expect(before.connections.map(c => c.id)).toEqual(["c1"])

        const broken = before.nodes.map(n => n.id === "sh" ? { ...n, params: { ...n.params, code: THREE_KINDS.replace("float4 main", "float4 mian") } } : n)
        const after = syncCodeNodeManifest(broken, before.connections, "sh", parseSLForSync)
        expect(after.changed).toBe(true)
        expect(String(params(after as Graph)._error)).not.toBe("")
        expect(after.nodes.find(n => n.id === "sh")!.inputs.map(p => p.id)).toEqual(before.nodes[0].inputs.map(p => p.id))
        expect(after.connections.map(c => c.id)).toEqual(["c1"])
    })

    test("a placed error reads 'Line N:', like the other code nodes", () => {
        const g = synced("float4 main() {\n    return float3(1, 0, 0);\n}\n")
        const error = String(params(g)._error)
        expect(`${/^Line 2: /.test(error)} ${error}`).toBe(`true ${error}`)
    })

    test("a control's value survives an unrelated edit, and a rename or a type change drops it", () => {
        const g = synced(THREE_KINDS)
        const withValues = g.nodes.map(n => ({ ...n, params: { ...n.params, inputValues: { amount: [0.9], offset: [0.3, 0.4] } } }))
        const edit = (code: string) => {
            const nodes = withValues.map(n => ({ ...n, params: { ...n.params, code } }))
            return params(syncCodeNodeManifest(nodes, [], "sh", parseSLForSync) as Graph).inputValues as Record<string, number[]>
        }
        // Liveness: an edit that keeps both declarations keeps both values.
        expect(edit(THREE_KINDS.replace("* 0.1", "* 0.2"))).toEqual({ amount: [0.9], offset: [0.3, 0.4] })
        // Renamed: `amount` becomes `gain`; its value does not follow.
        const renamed = edit(THREE_KINDS.split("amount").join("gain"))
        expect(Object.keys(renamed)).toEqual(["offset"])
        expect(renamed.offset).toEqual([0.3, 0.4])
        // Retyped: `offset` becomes a float3 under the same name.
        const retyped = edit(THREE_KINDS.replace("uniform float2 offset = float2(0.1, 0.2);", "uniform float3 offset = float3(0.1, 0.2, 0);").replace("uv + offset", "uv + offset.xy"))
        expect(Object.keys(retyped)).toEqual(["amount"])
        expect(retyped.amount).toEqual([0.9])
    })

    test("the Shader node declares its code source with controls; JavaScript and Plot do not", () => {
        expect(getCodeSource("sl")?.language).toBe("sl")
        expect(getCodeSource("sl")?.inputControls).toBe(true)
        expect(getCodeSource("javascript")?.inputControls).toBe(undefined)
        expect(getCodeSource("plot")?.inputControls).toBe(undefined)
    })
})

describe("Shader node: time per node", () => {
    test("a program that reads time re-runs on a tick; a still one does not", () => {
        expect(slNodeReadsTime({ code: "float4 main() { return float4(frac(time), 0, 0, 1); }" })).toBe(true)
        expect(slNodeReadsTime({ code: RAMP })).toBe(false)
        expect(isTimeDependentNode({ type: "sl", params: { code: RAMP } })).toBe(false)
        expect(isTimeDependentNode({ type: "sl", params: { code: "float4 main() { return float4(sin(time), 0, 0, 1); }" } })).toBe(true)
    })

    test("a source that does not compile stays time-dependent (its last good program may read time)", () => {
        expect(slNodeReadsTime({ code: "float4 main() {" })).toBe(true)
    })
})

describe("Shader node: the uniform blob", () => {
    const program = (() => { const r = compileSL(THREE_KINDS); if (!r.ok) throw new Error(r.error.message); return r.program })()
    const none = () => null

    test("each uniform fills one float4 slot with its default", () => {
        const blob = slUniformBlob(program, undefined, none)
        expect(blob).toHaveLength(12)
        expect(blob.slice(0, 4)).toEqual([0.5, 0, 0, 0])
        expect(blob.slice(4, 8).map(v => Math.round(v * 100) / 100)).toEqual([0.1, 0.2, 0, 0])
        // The colour slot is sRGB as written; the program's reads decode it.
        expect(blob.slice(8, 12).map(v => Math.round(v * 255))).toEqual([255, 128, 64, 255])
    })

    test("a wire wins over the control, the control over the default", () => {
        const own = { amount: [0.25], offset: [0.7, 0.8] }
        const wired = (id: string): NodeOutput | null => id === "in-amount" ? { type: "number", value: 0.75 } as NodeOutput : null
        const blob = slUniformBlob(program, own, wired)
        expect(blob[0]).toBe(0.75)
        expect(blob.slice(4, 6).map(v => Math.round(v * 100) / 100)).toEqual([0.7, 0.8])
    })

    test("a control value of the wrong width is ignored", () => {
        const blob = slUniformBlob(program, { offset: [0.9] }, none)
        expect(blob.slice(4, 6).map(v => Math.round(v * 100) / 100)).toEqual([0.1, 0.2])
    })
})

describeIf(isGPUAvailable(), "Shader node: the executor on the GPU", () => {
    function run(p: SLNodeParams, ctx = createMockContext({ gpu: createGPUContext()!, outputSize: { width: 32, height: 16 } })) {
        const outputs = executeSL(p, ctx)
        const out = outputs[0].output
        if (out.type !== "image" || !out.handle.isGPU) return { ctx, pixels: undefined }
        const gpu = ctx.gpu!
        const read = gpu.readbackTexture(out.handle.textureId)
        gpu.releaseTexture(out.handle.textureId)
        return { ctx, pixels: read, width: out.handle.width }
    }

    test("the ramp draws in linear light and lands encoded: red = sRGB(uv.x)", () => {
        const { pixels } = run({ code: RAMP, width: null, height: null })
        expect(pixels?.width).toBe(32)
        expect(pixels?.height).toBe(16)
        for (const x of [0, 7, 16, 31]) {
            const i = (5 * 32 + x) * 4
            expect(Math.abs(pixels!.data[i] - encodeByte((x + 0.5) / 32))).toBeLessThan(2)
            expect(pixels!.data[i + 3]).toBe(255)
        }
    })

    test("Width and Height override the document size", () => {
        const { pixels } = run({ code: RAMP, width: 24, height: 8 })
        expect(pixels?.width).toBe(24)
        expect(pixels?.height).toBe(8)
    })

    test("a control value reaches the uniform", () => {
        const { pixels } = run({ code: RAMP, width: null, height: null, inputValues: { gain: [0.5] } })
        const i = (5 * 32 + 31) * 4
        expect(Math.abs(pixels!.data[i] - encodeByte(0.5 * (31.5 / 32)))).toBeLessThan(2)
    })

    test("an edit that does not compile keeps the last good picture", () => {
        const first = run({ code: RAMP, width: null, height: null })
        // Liveness: the good program drew.
        expect(first.pixels).not.toBe(undefined)
        const second = run({ code: RAMP.replace("return", "retrun"), width: null, height: null }, first.ctx)
        expect(second.pixels).not.toBe(undefined)
        expect(second.pixels!.data[(5 * 32 + 20) * 4]).toBe(first.pixels!.data[(5 * 32 + 20) * 4])
    })

    test("with no good program yet, a broken one draws nothing", () => {
        const { pixels } = run({ code: "float4 main() {", width: null, height: null })
        expect(pixels).toBe(undefined)
    })

    // The language's caps (4 textures, 16 uniforms; the package's checker
    // refuses one more, sl-package.test.tsx) all bind: the last texture slot
    // and the last uniform slot are read.
    test("four textures and sixteen uniforms run, the last of each read", () => {
        const u = Array.from({ length: 16 }, (_, i) => `u${i}`)
        const t = Array.from({ length: 4 }, (_, i) => `t${i}`)
        const code = [
            ...u.map(n => `uniform float ${n} = 0.05;`),
            ...t.map(n => `texture2D ${n};`),
            "float4 main() {",
            `    float4 s = ${t.map(n => `tex2D(${n}, uv)`).join(" + ")};`,
            `    return float4(${u.join(" + ")}, s.g, 0, 1);`,
            "}",
        ].join("\n")
        const gpu = createGPUContext()!
        const green = executeSL({ code: "float4 main() { return float4(0, 1, 0, 1); }", width: 32, height: 16 },
            createMockContext({ gpu, outputSize: { width: 32, height: 16 } }))[0].output
        expect(green.type === "image" && green.handle.isGPU).toBe(true)
        try {
            const ctx = createMockContext({ gpu, outputSize: { width: 32, height: 16 }, getInput: (id: string) => id === "in-t3" ? green : null })
            // u15 at 0.2: the sum is 15 * 0.05 + 0.2 = 0.95 only if the sixteenth slot is read.
            const { pixels } = run({ code, width: null, height: null, inputValues: { u15: [0.2] } }, ctx)
            expect(pixels).not.toBe(undefined)
            const i = (5 * 32 + 16) * 4
            expect(Math.abs(pixels!.data[i] - encodeByte(0.95))).toBeLessThan(2)
            expect(pixels!.data[i + 1]).toBe(255)   // the green wired into t3, the fourth
        } finally {
            if (green.type === "image" && green.handle.isGPU) gpu.releaseTexture(green.handle.textureId)
        }
    })
})

describe("Shader node: an editor body, settings under the pill", () => {
    function mount(graph: Graph, height?: number): NodeGraphAction[] {
        const actions: NodeGraphAction[] = []
        const node = graph.nodes.find(n => n.id === "sh")!
        const size = calculateNodeMinSize("sl", node.params as Record<string, unknown>)
        const sized = { ...graph, nodes: graph.nodes.map(n => n.id === "sh" ? { ...n, width: 360, height: height ?? Math.max(size.height, 240) } : n) }
        mountTestHarness(
            <View testID="sl-board" style={{ width: 900, height: 700 }}>
                <NodeGraph initialGraph={sized as Graph} onAction={a => { actions.push(a) }} />
            </View>,
        )
        flushAll()
        return actions
    }

    /** Open the settings panel from the pill's gear. */
    function openSettings(): void {
        expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
        flushAll()
        expectElement("sl-settings-sh").toBeVisible()
    }

    test("idle, the body is the editor alone: no controls, note or error strip in it", () => {
        mount(synced(THREE_KINDS))
        // Liveness: the gear that holds the settings is there.
        expectElement("sl-settings-badge-sh").toBeVisible()
        expectElement("sl-settings-badge-sh").toBeInsideOf("node-title-pill-sh")
        expect(elementExists("sl-controls-sh")).toBe(false)
        expect(elementExists("sl-settings-sh")).toBe(false)
        const body = getElement("node-sh")!.getScreenRect()
        const editor = getElement("sl-editor-sh")!.getScreenRect()
        // The editor fills the body, inside its border.
        expect(body.height - editor.height).toBeLessThan(6)
        expect(body.width - editor.width).toBeLessThan(6)
        expect(auditLayout("sl-board").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-node-idle")
    })

    test("the gear opens the panel under the pill: a slider, two number fields, a colour swatch; the texture its Data switch, no slider", () => {
        mount(synced(THREE_KINDS))
        openSettings()
        const pill = getElement("node-title-pill-sh")!.getScreenRect()
        const panel = getElement("sl-settings-sh")!.getScreenRect()
        expect(panel.y).toBeGreaterThan(pill.y + pill.height - 1)
        expectElement("sl-controls-sh").toBeInsideOf("sl-settings-sh")
        expectElement("param-track-sh-in:amount").toBeVisible()
        expectElement("param-track-sh-in:amount").toBeInsideOf("sl-settings-sh")
        expectElement("driven-value-sh-in:offset.x").toBeVisible()
        expectElement("driven-value-sh-in:offset.y").toBeVisible()
        expectElement("color-value").toBeVisible()
        expectElement("color-value").toBeInsideOf("sl-settings-sh")
        expectElement("driven-value-sh-in:offset.x").toMeetWCAG("AA")
        expect(elementExists("param-track-sh-in:src")).toBe(false)
        expectElement("toggle-control-sh-in:src").toBeInsideOf("sl-settings-sh")
        expect(auditLayout("sl-board").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-node-settings-open")
        // The gear closes it again.
        expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
        flushAll()
        expect(elementExists("sl-settings-sh")).toBe(false)
    })

    test("dragging the slider writes inputValues by uniform name", () => {
        const actions = mount(synced(THREE_KINDS))
        openSettings()
        expect(drag("param-track-sh-in:amount", 60, 0)).toBe(true)
        const writes = actions.filter(a => a.type === "paramChange" && a.paramKey === "inputValues")
        expect(writes.length).toBeGreaterThan(0)
        const last = writes[writes.length - 1] as Extract<NodeGraphAction, { type: "paramChange" }>
        const values = last.value as Record<string, number[]>
        expect(values.amount).toHaveLength(1)
        expect(values.amount[0]).not.toBe(0.5)
        expect(Object.keys(values)).toEqual(["amount"])
    })

    test("a wired uniform's row is driven: the same drag writes nothing", () => {
        const num = createGraphNode({ type: "number", x: 600, y: 40, id: "n1" })
        const wire = { id: "c1", fromNodeId: "n1", fromPortId: "n1-out-value", toNodeId: "sh", toPortId: "sh-in-amount" }
        const actions = mount(synced(THREE_KINDS, [num], [wire]))
        openSettings()
        // Liveness: the row is there and the drag landed on it.
        expectElement("param-track-sh-in:amount").toBeVisible()
        expect(drag("param-track-sh-in:amount", 60, 0)).toBe(true)
        expect(actions.filter(a => a.type === "paramChange" && a.paramKey === "inputValues")).toHaveLength(0)
    })

    test("the Output group folds under the uniforms, collapsed", () => {
        mount(synced(THREE_KINDS))
        openSettings()
        expectElement("param-group-output-sh").toBeVisible()
        expectElement("param-group-output-sh").toBeInsideOf("sl-controls-sh")
    })

    test("the ports hide until the node is selected, then show on its edges (autoHidePorts)", () => {
        mount(synced(THREE_KINDS))
        const ports = ["sh-in-amount", "sh-in-offset", "sh-in-tint", "sh-in-src", "sh-out-image"].map(p => `port-sh-${p}`)
        // Code nodes auto-hide their dots, as JavaScript and GLSL do: the hit
        // target stays mounted, the drawn dot (its shape) does not.
        for (const id of ports) {
            expectElement(id).toBeVisible()
            expect(elementExists(`${id}-shape-circle`)).toBe(false)
        }
        // Select by clicking the editor: an unselected code node passes it
        // through to the body.
        expect(magerie.injectClickOnElement("sl-editor-sh")).toBe(true)
        flushAll()
        expectElement("resize-handle-sh").toBeVisible()
        // A Path reports no layout size, so its presence is the check; the
        // port rect below places it.
        for (const id of ports) expect(elementExists(`${id}-shape-circle`)).toBe(true)
        const body = getElement("node-sh")!.getScreenRect()
        // Side-floating ports sit just outside their edge: inputs left, the
        // output right.
        for (const id of ports.slice(0, 4)) {
            const cx = getElement(id)!.getScreenRect().x + getElement(id)!.getScreenRect().width / 2
            expect(cx).toBeLessThan(body.x + 1)
            expect(cx).toBeGreaterThan(body.x - 30)
        }
        const out = getElement("port-sh-sh-out-image")!.getScreenRect()
        expect(out.x + out.width / 2).toBeGreaterThan(body.x + body.width - 1)
        expect(out.x + out.width / 2).toBeLessThan(body.x + body.width + 30)
        screenshot("sl-node-selected-ports")
    })

    test("a new Shader node shows its whole default program", () => {
        const spawned = createGraphNode({ type: "sl", x: 40, y: 40, id: "sh" })
        const graph = syncCodeNodeManifest([spawned], [], "sh", parseSLForSync)
        mount(graph as Graph, graph.nodes[0].height)
        const lines = DEFAULT_SL_CODE.split("\n").length
        // CodeEditor: lineHeight round(14 * 1.5) = 21, paddingVertical 6.
        expect(getElement("sl-editor-sh")!.getScreenRect().height).toBeGreaterThan(lines * 21 + 12)
        screenshot("sl-node-default-spawn")
    })

    test("a long program gets no OneJS note: the panel holds its controls and output only", () => {
        // The note went with OneJS 3.7.0, which compiles a program of any size.
        mount(synced(TOO_BIG))
        openSettings()
        // Liveness: the panel is up with the long program's slider in it, so
        // an absent note is not a missing panel.
        expectElement("sl-settings-sh").toBeVisible()
        expectElement("sl-controls-sh").toBeVisible()
        expect(elementExists("sl-note-sh")).toBe(false)
        const panel = getElement("sl-settings-sh")!.getScreenRect()
        const controls = getElement("sl-controls-sh")!.getScreenRect()
        // Nothing below the controls: the panel ends with them (its 2px padding and border).
        expect(panel.y + panel.height - (controls.y + controls.height)).toBeLessThan(6)
        expect(auditLayout("sl-board").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-long-program-no-note")
    })

    test("the body no longer grows for controls: one uniform or none, the same least height", () => {
        const bare = calculateNodeMinSize("sl", params(synced("float4 main() { return float4(1, 0, 0, 1); }\n"))).height
        const one = calculateNodeMinSize("sl", params(synced("uniform float a = 0.5;\nfloat4 main() { return float4(a, 0, 0, 1); }\n"))).height
        expect(one).toBe(bare)
    })

    /** Device pixels in the band of editor line `line` (1-based) that are
     *  the theme's error red, the underline's colour. */
    function errorRedInLine(line: number): number {
        magerie.forceRender()
        const r = getElement("sl-editor-sh")!.getScreenRect()
        const want = carbonTheme.colors.error
        const [er, eg, eb] = [1, 3, 5].map(i => parseInt(want.slice(i, i + 2), 16))
        let hits = 0
        // Device rows: the line is 1.5 pt, and readPixel sees one device
        // pixel in four on a 2x display. Columns at whole points suffice.
        const dpr = magerie.getDevicePixelRatio()
        const top = r.y + 6 + (line - 1) * 21
        for (let py = Math.floor(top * dpr); py < (top + 21) * dpr; py++) {
            for (let x = Math.floor(r.x); x < r.x + r.width; x++) {
                const p = magerie.readDevicePixel(Math.round(x * dpr), py)
                if (p && Math.abs(p.r - er) < 24 && Math.abs(p.g - eg) < 24 && Math.abs(p.b - eb) < 24) hits++
            }
        }
        return hits
    }

    const BROKEN = "float4 main() {\n    return mix(uv.xyxy, 1, 0.5);\n}\n"

    test("a compile error: an underline under it in the text, a chip in the pill, no strip in the body", () => {
        mount(synced(BROKEN))
        expectElement("sl-error-sh").toBeVisible()
        expectElement("sl-error-sh").toBeInsideOf("node-title-pill-sh")
        expect(getText("sl-error-label-sh")).toBe("Line 2")
        expectElement("sl-error-label-sh").toMeetWCAG("AA")
        screenshot("sl-node-error-underlined")
        expect(errorRedInLine(2)).toBeGreaterThan(0)
        expect(errorRedInLine(1)).toBe(0)
        // The fixed program: no chip, no underline.
        mount(synced(BROKEN.replace("mix(", "lerp(")))
        expectElement("sl-settings-badge-sh").toBeVisible()
        expect(elementExists("sl-error-sh")).toBe(false)
        expect(errorRedInLine(2)).toBe(0)
    })

    test("a click on the chip selects the node and puts the caret on the error", () => {
        mount(synced(BROKEN))
        expect(elementExists("resize-handle-sh")).toBe(false)
        expect(magerie.injectClickOnElement("sl-error-sh")).toBe(true)
        flushAll()
        expectElement("resize-handle-sh").toBeVisible()
        const editor = getTextElement("sl-editor-sh") as unknown as { getCursorPosition(): number }
        expect(editor.getCursorPosition()).toBe(BROKEN.indexOf("mix"))
        expect(magerie.getFocusedTestId()).toBe("sl-editor-sh")
    })
})
