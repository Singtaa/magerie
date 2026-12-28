// On-device inference: runtime wrapper tests (mocked binding).
//
// Verifies the JS wrapper's contract over magerie.inference: promise resolution,
// ArrayBuffer -> Float32Array output conversion, and error rejection. Real
// CoreML inference is verified separately (manual smoke against a .mlpackage).

import { describe, describeIf, test, expect, stubNative } from "./framework"
import { isInferenceAvailable, loadModel, describeModel, predict, unloadModel } from "../src/inference"

declare const magerie: { inference?: Record<string, unknown> } | undefined

const HAS_MAGERIE = typeof magerie !== "undefined"

describeIf(HAS_MAGERIE, "inference/runtime wrapper", () => {
    function mock(impl: Record<string, unknown>): void {
        stubNative(magerie as Record<string, unknown>, "inference", impl)
    }

    test("the native binding has one name, magerie.inference (#1040)", () => {
        const real = magerie as Record<string, unknown>
        // Liveness: the binding is registered.
        expect(typeof (real.inference as { isAvailable?: unknown } | undefined)?.isAvailable).toBe("function")
        expect("coreml" in real).toBe(false)
    })

    test("isInferenceAvailable reflects the binding", () => {
        mock({ isAvailable: () => true })
        expect(isInferenceAvailable()).toBe(true)
        mock({ isAvailable: () => false })
        expect(isInferenceAvailable()).toBe(false)
    })

    test("loadModel resolves the handle id", async () => {
        let gotPath = ""
        mock({
            isAvailable: () => true,
            loadModel: (path: string, cb: (r: { ok: boolean; id?: number }) => void) => {
                gotPath = path
                cb({ ok: true, id: 42 })
            },
        })
        const id = await loadModel("/m.mlpackage")
        expect(id).toBe(42)
        expect(gotPath).toBe("/m.mlpackage")
    })

    test("loadModel rejects on error", async () => {
        mock({ loadModel: (_p: string, cb: (r: { ok: boolean; error?: string }) => void) => cb({ ok: false, error: "compile failed" }) })
        let err: Error | null = null
        try {
            await loadModel("/bad")
        } catch (e) {
            err = e as Error
        }
        expect(err !== null).toBe(true)
        expect(err!.message).toContain("compile failed")
    })

    test("predict converts output ArrayBuffer to Float32Array", async () => {
        const expected = new Float32Array([1.5, 2.5, 3.5])
        mock({
            predict: (
                _id: number,
                inputs: Array<{ name: string; shape: number[]; data: Float32Array }>,
                cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void,
            ) => {
                // echo a known output regardless of input
                expect(inputs[0].name).toBe("input")
                cb({ ok: true, outputs: [{ name: "output", shape: [1, 3], data: expected.buffer.slice(0) }] })
            },
        })
        const out = await predict(1, [{ name: "input", shape: [1, 3], data: new Float32Array([0, 0, 0]) }])
        expect(out).toHaveLength(1)
        expect(out[0].name).toBe("output")
        expect(out[0].data instanceof Float32Array).toBe(true)
        expect(Array.from(out[0].data)).toEqual([1.5, 2.5, 3.5])
    })

    test("predict rejects on error", async () => {
        mock({ predict: (_i: number, _in: unknown, cb: (r: { ok: boolean; error?: string }) => void) => cb({ ok: false, error: "bad handle" }) })
        let err: Error | null = null
        try {
            await predict(99, [])
        } catch (e) {
            err = e as Error
        }
        expect(err !== null).toBe(true)
        expect(err!.message).toContain("bad handle")
    })

    test("describeModel returns the binding's info", () => {
        mock({ describe: (_id: number) => ({ ok: true, inputs: [{ name: "input", shape: [1, 3, 256, 256] }], outputs: [{ name: "output", shape: [1, 3, 1024, 1024] }] }) })
        const info = describeModel(7)
        expect(info.ok).toBe(true)
        expect(info.inputs[0].shape).toEqual([1, 3, 256, 256])
        expect(info.outputs[0].name).toBe("output")
    })

    test("unloadModel forwards to the binding", () => {
        let unloaded = -1
        mock({ unloadModel: (id: number) => { unloaded = id } })
        unloadModel(5)
        expect(unloaded).toBe(5)
    })
})
