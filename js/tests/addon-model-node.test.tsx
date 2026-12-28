// Addon-provided model node tests (#359): factory shape, dynamic register/
// unregister, and the upscale executor (real GPU + a mock 2x CoreML model).

import React, { useCallback } from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, advanceFrames, expectElement, auditLayout, stubNative } from "./framework"
import { makeAddonModelNode, GENERATE_STATE_KEY } from "../src/nodes"
import { nodeRegistry } from "../src/nodes"
import type { ImageHandle } from "../src/pipeline"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import type { NodeType } from "../src/document"

declare const magerie: any
const HAS_GPU = typeof magerie !== "undefined" && !!magerie.gpu && typeof magerie.gpu.createTextureFromRGBA === "function"

/** Narrow to the GPU handle variant and return its texture id. */
function gpuTexId(h: ImageHandle): string {
    if (!h.isGPU) throw new Error("expected a GPU image handle")
    return h.textureId
}

describe("addon model node — factory", () => {
    test("produces an image->image FILTERS node with an addon: type", () => {
        const node = makeAddonModelNode({ addonId: "x", op: "upscale", displayName: "Up", modelPath: "m" })
        expect(node.type).toBe("addon:x")
        expect(node.category).toBe("FILTERS")
        expect(node.displayName).toBe("Up")
        expect(node.ports.inputs[0].type).toBe("image")
        expect(node.ports.outputs[0].type).toBe("image")
        expect(node.internal).toBeUndefined() // visible in the menu
    })

    test("declares the explicit Run button wired into the genStatus machinery", () => {
        // statusParam "genStatus" is the contract that opts the node into the
        // generic press handler (arm/cancel) + busy button state — see
        // hasGenStatusButton (GraphNodeSlot) and useGraphPipelineSync.
        const up = makeAddonModelNode({ addonId: "x", op: "upscale", displayName: "Up", modelPath: "m" })
        const params = up.parameters as Record<string, { type?: string; statusParam?: string; buttonLabel?: string }>
        expect(params.run?.type).toBe("button")
        expect(params.run?.statusParam).toBe("genStatus")
        expect(params.run?.buttonLabel).toBe("Upscale")
        const bg = makeAddonModelNode({ addonId: "y", op: "background-removal", displayName: "BG", modelPath: "m" })
        expect((bg.parameters as typeof params).run?.buttonLabel).toBe("Remove Background")
    })

    test("inpaint op produces an image+mask -> image node", () => {
        const node = makeAddonModelNode({ addonId: "ip", op: "inpaint", displayName: "Fill", modelPath: "m" })
        expect(node.ports.inputs.length).toBe(2)
        expect(node.ports.inputs[0].id).toBe("in-image")
        expect(node.ports.inputs[1].id).toBe("in-mask")
        expect(node.ports.inputs[1].type).toBe("image")
        expect(node.ports.outputs[0].type).toBe("image")
    })
})

describe("addon model node — dynamic registration", () => {
    afterEach(() => nodeRegistry.unregister("addon:reg-test"))

    test("register makes it visible; unregister removes it", () => {
        const node = makeAddonModelNode({ addonId: "reg-test", op: "upscale", displayName: "Reg", modelPath: "m" })
        nodeRegistry.register(node)
        expect(nodeRegistry.has("addon:reg-test")).toBe(true)
        expect(nodeRegistry.getAll().some(d => d.type === "addon:reg-test")).toBe(true)
        nodeRegistry.unregister("addon:reg-test")
        expect(nodeRegistry.has("addon:reg-test")).toBe(false)
    })
})

// Mock CoreML: exact 2x nearest upscale of the NCHW input.
function nearest2xBuffer(data: Float32Array, T: number): ArrayBuffer {
    const S = 2, TS = T * S, C = 3
    const out = new Float32Array(C * TS * TS)
    for (let c = 0; c < C; c++)
        for (let Y = 0; Y < TS; Y++)
            for (let X = 0; X < TS; X++)
                out[c * TS * TS + Y * TS + X] = data[c * T * T + Math.floor(Y / S) * T + Math.floor(X / S)]
    return out.buffer.slice(0)
}

describeIf(HAS_GPU, "addon model node — upscale executor (real GPU + mock model)", () => {
    test("upscales the input through the runtime and emits a GPU image", async () => {
        const T = 4
        // 4x4 input: R=x*10, G=y*10, B=x+y
        const inRGBA = new Uint8Array(T * T * 4)
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
            const i = (y * T + x) * 4
            inRGBA[i] = x * 10; inRGBA[i + 1] = y * 10; inRGBA[i + 2] = x + y; inRGBA[i + 3] = 255
        }
        const inTexId = magerie.gpu.createTextureFromRGBA(inRGBA, T, T)
        const inputHandle = { id: "in", width: T, height: T, refCount: 1, isGPU: true, textureId: inTexId }

        let predictCount = 0
        stubNative(magerie, "inference", {
            isAvailable: () => true,
            loadModel: (_p: string, cb: (r: { ok: boolean; id: number }) => void) => cb({ ok: true, id: 1 }),
            describe: () => ({ ok: true, inputs: [{ name: "input", shape: [1, 3, T, T] }], outputs: [{ name: "output", shape: [1, 3, T * 2, T * 2] }] }),
            predict: (_id: number, inputs: Array<{ data: Float32Array }>, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) => {
                predictCount++
                cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, T * 2, T * 2], data: nearest2xBuffer(inputs[0].data, T) }] })
            },
            unloadModel: () => {},
        })

        const node = makeAddonModelNode({ addonId: `exec-${Date.now()}`, op: "upscale", displayName: "Up", modelPath: `mock-${Date.now()}` })
        const state = new Map<string, unknown>()
        const ctx = {
            nodeId: "up-test",
            gpu: magerie.gpu,
            time: 0,
            getInput: (p: string) => (p === "in-image" ? { type: "image", handle: inputHandle } : null),
            getState: (k: string) => state.get(k),
            setState: (k: string, v: unknown) => state.set(k, v),
        } as unknown as Parameters<typeof node.execute>[1]

        // Explicit-Run gate: wiring alone never runs the model
        const idle = await node.execute({}, ctx)
        const idleOut = idle[0].output
        if (idleOut.type !== "image") throw new Error("expected pass-through image output")
        expect(gpuTexId(idleOut.handle)).toBe(inTexId) // pass-through, same texture
        expect(idleOut.handle.width).toBe(T)
        expect(predictCount).toBe(0) // the model was never touched

        // ── Armed Run (what the button press does) executes the model ─
        state.set(GENERATE_STATE_KEY, true)
        const out = await node.execute({}, ctx)
        expect(out[0].portId).toBe("out-image")
        const o = out[0].output
        expect(o.type).toBe("image")
        if (o.type !== "image") throw new Error("expected image output")
        expect(o.handle.width).toBe(8)
        expect(o.handle.height).toBe(8)
        expect(predictCount).toBe(1)
        expect(state.get(GENERATE_STATE_KEY)).toBe(false) // trigger consumed

        // Verify 2x-nearest pixels round-tripped through the GPU.
        const rb = magerie.gpu.readbackTexture(gpuTexId(o.handle))
        const px = (X: number, Y: number) => {
            const i = (Y * rb.width + X) * 4
            return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
        }
        expect(px(0, 0)).toEqual([0, 0, 0, 255]) // input(0,0)
        expect(px(2, 2)).toEqual([10, 10, 2, 255]) // input(1,1)
        expect(px(6, 4)).toEqual([30, 20, 5, 255]) // input(3,2)

        // Cached re-emit: same input identity, no re-run
        const again = await node.execute({}, ctx)
        const ao = again[0].output
        if (ao.type !== "image") throw new Error("expected cached image output")
        expect(ao.handle.width).toBe(8) // the upscaled result, not the pass-through
        expect(predictCount).toBe(1) // no second model run
        const arb = magerie.gpu.readbackTexture(gpuTexId(ao.handle))
        expect([arb.data[0], arb.data[1], arb.data[2], arb.data[3]]).toEqual([0, 0, 0, 255])

        // Staleness: a NEW input texture reverts to pass-through
        const inTex2 = magerie.gpu.createTextureFromRGBA(inRGBA, T, T)
        const inputHandle2 = { id: "in2", width: T, height: T, refCount: 1, isGPU: true, textureId: inTex2 }
        const ctx2 = {
            ...(ctx as unknown as Record<string, unknown>),
            getInput: (p: string) => (p === "in-image" ? { type: "image", handle: inputHandle2 } : null),
        } as unknown as Parameters<typeof node.execute>[1]
        const stale = await node.execute({}, ctx2)
        const so = stale[0].output
        if (so.type !== "image") throw new Error("expected pass-through image output")
        expect(gpuTexId(so.handle)).toBe(inTex2) // NOT the cached 8x8 result
        expect(so.handle.width).toBe(T)
        expect(predictCount).toBe(1) // still no surprise run
    })
})

describeIf(HAS_GPU, "addon model node — inpaint executor (real GPU + mock model)", () => {
    // Mock MI-GAN: 4ch in -> 3ch out, constant white (+1 in [-1,1]).
    function mockInpaintCoreml(T: number) {
        return {
            isAvailable: () => true,
            loadModel: (_p: string, cb: (r: { ok: boolean; id: number }) => void) => cb({ ok: true, id: 1 }),
            describe: () => ({ ok: true, inputs: [{ name: "input", shape: [1, 4, T, T] }], outputs: [{ name: "output", shape: [1, 3, T, T] }] }),
            predict: (_id: number, inputs: Array<{ data: Float32Array }>, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) => {
                if (inputs[0].data.length !== 4 * T * T) throw new Error("expected 4-channel input")
                cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, T, T], data: new Float32Array(3 * T * T).fill(1).buffer.slice(0) }] })
            },
            unloadModel: () => {},
        }
    }

    function solidImage(T: number, r: number, g: number, b: number) {
        const data = new Uint8Array(T * T * 4)
        for (let i = 0; i < T * T; i++) { data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255 }
        return data
    }

    test("fills only the masked (white) region, passes other pixels through", async () => {
        // Model input is 8x8 (mock); the image is larger so the radius-4 feather
        // doesn't reach the corner (realistic: crops are >=512 in practice).
        const T = 8, IW = 32, IH = 32
        const imgTex = magerie.gpu.createTextureFromRGBA(solidImage(IW, 50, 100, 150), IW, IH)
        const imgHandle = { id: "in", width: IW, height: IH, refCount: 1, isGPU: true, textureId: imgTex }
        // Mask: white center block (fill), black border (keep).
        const maskData = solidImage(IW, 0, 0, 0)
        for (let y = 12; y < 20; y++) for (let x = 12; x < 20; x++) {
            const i = (y * IW + x) * 4; maskData[i] = 255; maskData[i + 1] = 255; maskData[i + 2] = 255
        }
        const maskTex = magerie.gpu.createTextureFromRGBA(maskData, IW, IH)
        const maskHandle = { id: "mask", width: IW, height: IH, refCount: 1, isGPU: true, textureId: maskTex }

        stubNative(magerie, "inference", mockInpaintCoreml(T))

        const node = makeAddonModelNode({ addonId: `ip-${Date.now()}`, op: "inpaint", displayName: "Fill", modelPath: `mock-${Date.now()}` })
        const state = new Map<string, unknown>([[GENERATE_STATE_KEY, true]])
        const ctx = {
            nodeId: "ip-test", gpu: magerie.gpu, time: 0,
            getInput: (p: string) => (p === "in-image" ? { type: "image", handle: imgHandle } : p === "in-mask" ? { type: "image", handle: maskHandle } : null),
            getState: (k: string) => state.get(k), setState: (k: string, v: unknown) => state.set(k, v),
        } as unknown as Parameters<typeof node.execute>[1]

        const out = await node.execute({}, ctx)
        const o = out[0].output
        if (o.type !== "image") throw new Error("expected image output")
        const rb = magerie.gpu.readbackTexture(gpuTexId(o.handle))
        const px = (X: number, Y: number) => { const i = (Y * rb.width + X) * 4; return [rb.data[i], rb.data[i + 1], rb.data[i + 2]] }
        // Center (masked) -> white fill; corner (unmasked) -> original color.
        expect(px(16, 16)[0]).toBeGreaterThan(200)
        expect(px(0, 0)).toEqual([50, 100, 150])
    })

    test("no mask connected -> input passes through unchanged (armed or not)", async () => {
        const T = 8
        const imgTex = magerie.gpu.createTextureFromRGBA(solidImage(T, 12, 34, 56), T, T)
        const imgHandle = { id: "in", width: T, height: T, refCount: 1, isGPU: true, textureId: imgTex }

        stubNative(magerie, "inference", mockInpaintCoreml(T))

        const node = makeAddonModelNode({ addonId: `ip2-${Date.now()}`, op: "inpaint", displayName: "Fill", modelPath: `mock2-${Date.now()}` })
        const state = new Map<string, unknown>()
        const ctx = {
            nodeId: "ip2-test", gpu: magerie.gpu, time: 0,
            getInput: (p: string) => (p === "in-image" ? { type: "image", handle: imgHandle } : null),
            getState: (k: string) => state.get(k), setState: (k: string, v: unknown) => state.set(k, v),
        } as unknown as Parameters<typeof node.execute>[1]

        // Un-run: pass-through.
        const idle = await node.execute({}, ctx)
        const io = idle[0].output
        if (io.type !== "image") throw new Error("expected image output")
        expect(gpuTexId(io.handle)).toBe(imgTex)

        // Pressing Fill with no mask is a clean no-op, not an error.
        state.set(GENERATE_STATE_KEY, true)
        const out = await node.execute({}, ctx)
        const o = out[0].output
        if (o.type !== "image") throw new Error("expected image output")
        expect(gpuTexId(o.handle)).toBe(imgTex)
        expect(state.get(GENERATE_STATE_KEY)).toBe(false) // trigger consumed
    })
})

// P3 (#361): a known first-party addon whose model is neither bundled nor
// downloaded surfaces an actionable install message instead of a cryptic load
// failure. (Synthetic addon ids in the tests above skip this path.)
describeIf(HAS_GPU, "addon model node — not-installed UX (#361)", () => {
    test("known addon with no model present returns an actionable install error", async () => {
        // No model anywhere: every existence probe fails.
        stubNative(magerie as Record<string, unknown>, "fs", {
            bundleResourceDir: "/Bundle",
            join: (...p: string[]) => p.join("/"),
            exists: () => false,
        })
        const T = 2
        const inTex = magerie.gpu.createTextureFromRGBA(new Uint8Array(T * T * 4).fill(255), T, T)
        const inHandle = { id: "in", width: T, height: T, refCount: 1, isGPU: true, textureId: inTex }

        // u2net-bgremove is a KNOWN addon, so the presence gate applies.
        const node = makeAddonModelNode({
            addonId: "u2net-bgremove", op: "background-removal", displayName: "Remove Background",
            modelPath: "/Bundle/assets/models/u2net_320.mlpackage",
        })
        // The not-installed message surfaces on an explicit Run press (the
        // idle path passes through and never probes the model at all).
        const state = new Map<string, unknown>([[GENERATE_STATE_KEY, true]])
        const ctx = {
            nodeId: "ni-test", gpu: magerie.gpu, time: 0,
            getInput: (p: string) => (p === "in-image" ? { type: "image", handle: inHandle } : null),
            getState: (k: string) => state.get(k), setState: (k: string, v: unknown) => state.set(k, v),
        } as unknown as Parameters<typeof node.execute>[1]

        const out = await node.execute({}, ctx)
        const o = out[0].output
        if (o.type !== "error") throw new Error("expected error output")
        expect(o.message).toContain("Remove Background")
        expect(o.message).toContain("not installed")
        expect(o.message).toContain("Settings")
    })
})

// UI: the explicit Run button on a freshly created node
//
// Addon nodes previously had zero params; the button param must be counted by
// the generic min-size path so a new node renders it un-clipped.

const emptyRegistry = new CommandRegistry<{}>()

function UIHarness({ actionLog, nodeType }: { actionLog: ActionLog; nodeType: string }) {
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    const node = createGraphNode({ type: nodeType as unknown as NodeType, id: "up1", x: 220, y: 120 })
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={{ nodes: [node], connections: [] }}
                            actionLog={actionLog}
                            onAction={handleAction}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("addon model node — Run button UI", () => {
    afterEach(() => nodeRegistry.unregister("addon:ui-test"))

    test("freshly created node renders the Run button, un-clipped", () => {
        nodeRegistry.register(makeAddonModelNode({ addonId: "ui-test", op: "upscale", displayName: "Upscale UI", modelPath: "m" }))
        const actionLog = new ActionLog()
        mountTestHarness(<UIHarness actionLog={actionLog} nodeType="addon:ui-test" />)
        advanceFrames(3)

        expectElement("param-button-up1-run").toBeVisible()
        expectElement("param-button-up1-run").toBeInsideOf("node-up1")
        const issues = auditLayout("node-up1")
            .filter(i => i.severity === "error")
        expect(issues).toHaveLength(0)
    })
})
