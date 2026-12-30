// Addon registry generator <-> parser contract (#361).
//
// scripts/gen-model-registry.mjs runs in Node and can't be imported here
// (QuickJS), so this test independently encodes the EXACT shape that generator
// emits and asserts the app's real parseAddonManifest accepts it. If either
// side drifts (a renamed field, a multi-file .mlpackage path that the parser
// rejects, an op the registry uses but the parser doesn't know), this fails.
//
// Keep `generatedRegistryText()` byte-shaped like the generator's output:
//   schema 1, one feature addon and one inpaint addon, a mac/coreml build (.mlpackage expressed as
//   N files with nested install-relative paths) + a windows/onnx build (one
//   self-contained .onnx file, #355).

import { describe, test, expect } from "./framework"
import { isForPlatform, parseAddonManifest, selectBuild } from "../src/addons"

// A plausible 64-hex sha256 (the generator emits real hashes; shape is what matters).
const SHA = "28511aa49a8a51b6422b7a091782ebbd0a6c12e32ffd471a2333d361df6d7fa4"

// The files WindowsSpeechDecoder.cpp opens, by the names it opens them by.
const SPEECH_FILES = [
    { path: "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx", bytes: 71083163 },
    { path: "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx", bytes: 1307236 },
    { path: "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx", bytes: 259335 },
    { path: "tokens.txt", bytes: 5048 },
]

// Mirrors scripts/gen-model-registry.mjs output, shrunk to one model (Big-LaMa,
// inpaint) and the speech addon. The live registry (#473) carries all three
// models; one is enough to pin the generator<->parser field contract.
function generatedRegistryText(): string {
    const files = [
        { path: "biglama_512.mlpackage/Data/com.apple.CoreML/model.mlmodel", bytes: 1379301 },
        { path: "biglama_512.mlpackage/Data/com.apple.CoreML/weights/weight.bin", bytes: 102068096 },
        { path: "biglama_512.mlpackage/Manifest.json", bytes: 617 },
    ].map(f => ({
        path: f.path,
        url: `https://dl.magerie.com/models/lama-inpaint/1.0.0/${f.path}`,
        sha256: SHA,
        bytes: f.bytes,
    }))
    const totalBytes = files.reduce((s, f) => s + f.bytes, 0)
    const onnxFile = {
        path: "biglama_512.onnx",
        url: "https://dl.magerie.com/models/lama-inpaint/1.0.0/biglama_512.onnx",
        sha256: SHA,
        bytes: 208000000,
    }
    const speechFiles = SPEECH_FILES.map(f => ({ ...f, url: `https://dl.magerie.com/models/speech-en/1.0.0/${f.path}`, sha256: SHA }))
    return JSON.stringify({
        schema: 1,
        publishedAt: "2026-06-17T00:00:00Z",
        addons: [
            {
                id: "lama-inpaint",
                name: "Content-Aware Fill (Big-LaMa)",
                kind: "model",
                op: "inpaint",
                version: "1.0.0",
                license: "Apache-2.0",
                description: "On-device content-aware fill (object/blemish removal). Big-LaMa, 512px.",
                builds: [
                    { platform: "mac", runtime: "coreml", files, totalBytes },
                    { platform: "windows", runtime: "onnx", files: [onnxFile], totalBytes: onnxFile.bytes },
                ],
            },
            {
                id: "speech-en",
                name: "Speech (English)",
                kind: "feature",
                feature: "voice-notes",
                platforms: ["windows"],
                version: "1.0.0",
                license: "Apache-2.0",
                description: "Turns your voice into words on this computer, for Voice Notes.",
                builds: [{ platform: "windows", runtime: "onnx", files: speechFiles, totalBytes: speechFiles.reduce((s, f) => s + f.bytes, 0) }],
            },
        ],
    })
}

describe("addon registry generator contract (#361)", () => {
    test("generated registry parses cleanly", () => {
        const result = parseAddonManifest(generatedRegistryText())
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.manifest.schema).toBe(1)
        expect(result.manifest.addons).toHaveLength(2)
        expect(result.manifest.addons[0].id).toBe("lama-inpaint")
        expect(result.manifest.addons[0].op).toBe("inpaint")
    })

    test("multi-file .mlpackage with nested install-relative paths survives parsing", () => {
        const result = parseAddonManifest(generatedRegistryText())
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const build = result.manifest.addons[0].builds[0]
        expect(build.files).toHaveLength(3)
        // Nested package subpath preserved verbatim (this is what the manager
        // reconstructs under the install dir).
        expect(build.files[0].path).toBe("biglama_512.mlpackage/Data/com.apple.CoreML/model.mlmodel")
        // totalBytes is the denormalized sum the UI / GC reads.
        const sum = build.files.reduce((s, f) => s + f.bytes, 0)
        expect(build.totalBytes).toBe(sum)
    })

    test("the speech addon: a feature for Windows alone, its four files", () => {
        const result = parseAddonManifest(generatedRegistryText())
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const desc = result.manifest.addons[1]
        expect([desc.kind, desc.feature, desc.op]).toEqual(["feature", "voice-notes", undefined])
        expect([isForPlatform(desc, "windows"), isForPlatform(desc, "mac")]).toEqual([true, false])
        expect(selectBuild(desc, "windows")?.files.map(f => f.path)).toEqual(SPEECH_FILES.map(f => f.path))
        expect(selectBuild(desc, "mac")).toBeUndefined()
    })

    test("both platform builds are selectable (#355)", () => {
        const result = parseAddonManifest(generatedRegistryText())
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const desc = result.manifest.addons[0]
        expect(selectBuild(desc, "mac")?.runtime).toBe("coreml")
        const win = selectBuild(desc, "windows")
        expect(win?.runtime).toBe("onnx")
        // Single self-contained file, no external-data sidecar.
        expect(win?.files).toHaveLength(1)
        expect(win?.files[0].path).toBe("biglama_512.onnx")
    })
})
