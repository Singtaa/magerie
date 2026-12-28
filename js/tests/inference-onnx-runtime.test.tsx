// Windows on-device inference runtime e2e (#355).
//
// Drives the REAL native binding (ONNX Runtime + DirectML) end to end with a
// tiny committed fixture (fixtures/inference/add_one.onnx: y = x + 1, 112
// bytes). Every other inference test mocks magerie.inference; this is the one
// that exercises WindowsOnnxRuntime.cpp for real - session create, tensor
// marshaling both ways, and handle lifecycle. Windows-only: the Apple backend
// loads .mlpackage, not .onnx. Skips (rather than fails) when the vendor DLLs
// were absent at build time (isInferenceAvailable() is false then).

import { describeIf, test, expect, repoPath } from "./framework"
import { isInferenceAvailable, loadModel, describeModel, predict, unloadModel } from "../src/inference"

declare const magerie:
    | { platform?: string; fs?: { exists(p: string): boolean } }
    | undefined

const IS_WINDOWS = typeof magerie !== "undefined" && magerie.platform === "windows"

// platformGated is conditional on purpose: on Mac the skip is a documented
// platform gap (the Apple backend loads .mlpackage, this suite can never run
// there), but on WINDOWS a skip means the vendor DLLs are missing — a real
// under-coverage the #437 guard must keep flagging (fix: scripts/fetch-onnxruntime.ps1
// + a CMake reconfigure).
describeIf(IS_WINDOWS && isInferenceAvailable(), "inference/onnx runtime (real, Windows)", () => {
    test("loads, describes, predicts and unloads a real ONNX model", async () => {
        const id = await loadModel(repoPath("js/tests/fixtures/inference/add_one.onnx"))
        expect(id > 0).toBe(true)

        const info = describeModel(id)
        expect(info.ok).toBe(true)
        expect(info.inputs.length).toBe(1)
        expect(info.inputs[0].name).toBe("x")
        expect(info.inputs[0].shape.join(",")).toBe("1,4")
        expect(info.outputs.length).toBe(1)
        expect(info.outputs[0].shape.join(",")).toBe("1,4")

        const outputs = await predict(id, [
            { name: "x", shape: [1, 4], data: new Float32Array([0, 1, 2, 3]) },
        ])
        expect(outputs.length).toBe(1)
        expect(Array.from(outputs[0].data).join(",")).toBe("1,2,3,4")

        unloadModel(id)

        let failed = false
        await predict(id, [
            { name: "x", shape: [1, 4], data: new Float32Array(4) },
        ]).catch(() => { failed = true })
        expect(failed).toBe(true)
    })
}, { platformGated: !IS_WINDOWS })
