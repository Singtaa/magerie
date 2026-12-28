// Bundled MI-GAN inpaint helper tests (#360): availability gating off the
// bundle dir + that runBundledInpaint resolves the bundled model path and runs
// the op (mock CoreML). The op math itself is covered by
// inference-migan-inpaint-op.test.

import { describe, describeIf, test, expect, stubNative } from "./framework"
import { isInpaintAvailable, runBundledInpaint, bundledInpaintModelPath, getAddonsCacheDir, KNOWN_ADDONS, modelFileFor } from "../src/nodes"
import { getAddonsManager } from "../src/addons"

declare const magerie: { inference?: Record<string, unknown>; fs?: Record<string, unknown> } | undefined

const HAS_MAGERIE = typeof magerie !== "undefined"
const S = 8
// Platform-appropriate artifact name (#355): .mlpackage on Mac, .onnx on Windows.
const lama = KNOWN_ADDONS.find(a => a.id === "lama-inpaint")!
const MODEL_FILE = HAS_MAGERIE ? modelFileFor(lama) : "biglama_512.mlpackage"

describeIf(HAS_MAGERIE, "inference/bundled inpaint helper", () => {
    const BUNDLED = `/Bundle/Resources/assets/models/${MODEL_FILE}`

    test("isInpaintAvailable is false without a present model, true when the bundle has it", () => {
        // No bundle dir + nothing installed -> not available.
        stubNative(magerie as Record<string, unknown>, "fs", { join: (...p: string[]) => p.join("/"), exists: () => false })
        expect(isInpaintAvailable()).toBe(false)
        expect(bundledInpaintModelPath()).toBe(null)

        // Bundle dir present AND the model file exists -> available, resolves bundled.
        stubNative(magerie as Record<string, unknown>, "fs", {
            bundleResourceDir: "/Bundle/Resources",
            join: (...p: string[]) => p.join("/"),
            exists: (p: string) => p === BUNDLED,
        })
        expect(isInpaintAvailable()).toBe(true)
        expect(bundledInpaintModelPath()).toBe(BUNDLED)

        // Bundle dir present but the model file missing (e.g. post #361 off-bundle,
        // not yet downloaded) -> not available.
        stubNative(magerie as Record<string, unknown>, "fs", {
            bundleResourceDir: "/Bundle/Resources",
            join: (...p: string[]) => p.join("/"),
            exists: () => false,
        })
        expect(isInpaintAvailable()).toBe(false)
        expect(bundledInpaintModelPath()).toBe(null)
    })

    test("runBundledInpaint loads the bundled model and fills the masked region", async () => {
        let loadedPath = ""
        stubNative(magerie as Record<string, unknown>, "fs", {
            bundleResourceDir: "/Bundle/Resources",
            join: (...p: string[]) => p.join("/"),
            exists: (p: string) => p === BUNDLED,
        })
        stubNative(magerie as Record<string, unknown>, "inference", {
            isAvailable: () => true,
            loadModel: (path: string, cb: (r: { ok: boolean; id: number }) => void) => { loadedPath = path; cb({ ok: true, id: 7 }) },
            describe: () => ({ ok: true, inputs: [{ name: "input", shape: [1, 4, S, S] }], outputs: [{ name: "output", shape: [1, 3, S, S] }] }),
            predict: (_id: number, _inputs: unknown, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) =>
                cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, S, S], data: new Float32Array(3 * S * S).fill(1).buffer.slice(0) }] }),
            unloadModel: () => {},
        })

        const W = 24, H = 24
        const data = new Uint8Array(W * H * 4)
        for (let i = 0; i < W * H; i++) { data[i * 4] = 20; data[i * 4 + 1] = 40; data[i * 4 + 2] = 60; data[i * 4 + 3] = 255 }
        const mask = new Uint8Array(W * H)
        for (let y = 10; y < 14; y++) for (let x = 10; x < 14; x++) mask[y * W + x] = 255

        const out = await runBundledInpaint({ data, width: W, height: H }, mask)
        expect(loadedPath).toBe(BUNDLED)
        // Masked center -> model white; far corner -> original.
        const at = (X: number, Y: number) => out.data[(Y * W + X) * 4]
        expect(at(12, 12)).toBeGreaterThan(200)
        expect(at(0, 0)).toBe(20)
    })

    // P3 (#361): a successful run bumps the addon's LRU time so the GC never
    // evicts an in-use DOWNLOADED model. A bundled model is not in the manager's
    // installed set, so it must NOT call markUsed.
    test("runBundledInpaint bumps LRU only when the model is a downloaded install", async () => {
        const binding = {
            isAvailable: () => true,
            loadModel: (_p: string, cb: (r: { ok: boolean; id: number }) => void) => cb({ ok: true, id: 7 }),
            describe: () => ({ ok: true, inputs: [{ name: "input", shape: [1, 4, S, S] }], outputs: [{ name: "output", shape: [1, 3, S, S] }] }),
            predict: (_id: number, _in: unknown, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) =>
                cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, S, S], data: new Float32Array(3 * S * S).fill(1).buffer.slice(0) }] }),
            unloadModel: () => {},
        }
        stubNative(magerie as Record<string, unknown>, "inference", binding)

        const W = 8, H = 8
        const data = new Uint8Array(W * H * 4).fill(120)
        const mask = new Uint8Array(W * H)
        mask[3 * W + 3] = 255

        const mgr = getAddonsManager()
        const origMarkUsed = mgr.markUsed.bind(mgr)
        const used: string[] = []
        ;(mgr as { markUsed: (id: string) => Promise<void> }).markUsed = (id: string) => { used.push(id); return Promise.resolve() }
        const cacheDir = getAddonsCacheDir()
        const join = (...p: string[]) => p.join("/")
        try {
            // Installed: the model lives under the addons cache dir -> markUsed fires.
            const installedPath = join(cacheDir ?? "/Cache", "lama-inpaint", MODEL_FILE)
            stubNative(magerie as Record<string, unknown>, "fs", { bundleResourceDir: "/Bundle", join, exists: (p: string) => p === installedPath })
            await runBundledInpaint({ data, width: W, height: H }, mask)
            expect(used).toEqual(["lama-inpaint"])

            // Bundled only: not an install -> markUsed must NOT fire.
            used.length = 0
            stubNative(magerie as Record<string, unknown>, "fs", { bundleResourceDir: "/Bundle", join, exists: (p: string) => p === `/Bundle/assets/models/${MODEL_FILE}` })
            await runBundledInpaint({ data, width: W, height: H }, mask)
            expect(used).toEqual([])
        } finally {
            ;(mgr as { markUsed: (id: string) => Promise<void> }).markUsed = origMarkUsed
        }
    })
})
