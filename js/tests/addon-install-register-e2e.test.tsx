// End-to-end install -> register -> availability loop (#361).
//
// Proves the real path #361 ships: the REAL AddonsManager downloads (fake
// downloader, no network) + verifies + atomically installs a model into a temp
// cache dir on the REAL native fs, then the bridge's resolver finds it on disk
// and registers the node + flips the Content-Aware Fill affordance on. This is
// the in-harness substitute for a live R2 download; only the actual R2 hosting
// is left to verify manually after `publish-models.sh`.

import { describeIf, test, expect, beforeEach, afterEach, stubNative } from "./framework"
import { AddonsManager, mkdirp, parseAddonManifest } from "../src/addons"
import type { AddonManifest, Downloader, DownloadOptions, DownloadResult } from "../src/addons"

// Unsigned fixture: inject a plain parser for the production signed-registry gate (#364).
const plainVerify = (text: string): AddonManifest => {
    const r = parseAddonManifest(text)
    if (!r.ok) throw new Error(r.error)
    return r.manifest
}
import { getFS, hasNativeFS } from "../src/fs"
import type { FileSystemAPI } from "../src/fs"
import {
    nodeRegistry,
    reconcileAddonNodes,
    resolveAddonModel,
    isInpaintAvailable,
    setAddonsCacheDir,
    getAddonsCacheDir,
    setInstalledSnapshot,
    KNOWN_ADDONS,
    modelFileFor,
} from "../src/nodes"

declare const magerie:
    | { platform?: string; crypto?: { sha256(b: ArrayBuffer | Uint8Array): string }; fs?: { exists(p: string): boolean } }
    | undefined

const NATIVE = hasNativeFS() && typeof magerie !== "undefined" && !!magerie.crypto

const lama = KNOWN_ADDONS.find(a => a.id === "lama-inpaint")!
// The e2e simulates the CURRENT platform's real install shape (#355): Mac gets
// the multi-file .mlpackage build, Windows the single-file .onnx build — which
// is exactly what the resolver expects on each.
const IS_WINDOWS = typeof magerie !== "undefined" && magerie.platform === "windows"
const PLATFORM = IS_WINDOWS ? ("windows" as const) : ("mac" as const)

function bytes(seed: string, n: number): ArrayBuffer {
    const u = new Uint8Array(n)
    for (let i = 0; i < n; i++) u[i] = (seed.charCodeAt(i % seed.length) + i * 7) & 0xff
    return u.buffer
}

// Writes the fake bytes to disk so the real fs.exists() sees the installed model.
class FakeDownloader implements Downloader {
    readonly resumable = false
    constructor(private fs: FileSystemAPI, private content: Map<string, ArrayBuffer>) {}
    async fetchToFile(url: string, destPath: string, _n: number, opts?: DownloadOptions): Promise<DownloadResult> {
        const buf = this.content.get(url)
        if (!buf) throw new Error(`no fake content for ${url}`)
        await mkdirp(this.fs, this.fs.dirname(destPath))
        const w = await this.fs.writeFileBuffer(destPath, buf)
        if (!w.ok) throw new Error(`fake write failed: ${w.error.message}`)
        opts?.onProgress?.(buf.byteLength)
        return {}
    }
}

describeIf(NATIVE, "addon install -> register -> availability e2e (#361)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let origCacheDir: string | null
    let restoreExists = () => {}
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-addon-e2e-${Date.now()}-${counter++}`)
        origCacheDir = getAddonsCacheDir()
        // Neutralize the in-package bundle (the test app may ship Big-LaMa) so the
        // resolver only sees what THIS test installs into the temp cache. Real
        // existence is preserved for temp-cache paths (where the manager writes).
        const realFs = (magerie as { fs: { exists(p: string): boolean } }).fs
        const realExists = realFs.exists.bind(realFs)
        restoreExists = stubNative(realFs, "exists", (p: string) => (p.startsWith(cacheDir) ? realExists(p) : false))
    })
    afterEach(async () => {
        restoreExists() // the reconcile below reads the real disk
        setAddonsCacheDir(origCacheDir) // restore the real install root
        setInstalledSnapshot(null) // drop the test inventory snapshot
        reconcileAddonNodes() // re-point nodes to real disk state
        await fs.deleteRecursive(cacheDir)
    })

    // A lama-inpaint manifest mirroring the real generator output for the
    // current platform: Mac = multi-file .mlpackage (paths rooted at
    // "<modelFile>/..."), Windows = one self-contained .onnx file (#355).
    function manifest(content: Map<string, ArrayBuffer>): AddonManifest {
        const b1 = bytes("model", 4096)
        const b2 = bytes("weights", 2048)
        content.set("test://model", b1)
        content.set("test://weights", b2)
        const build = IS_WINDOWS
            ? {
                  platform: PLATFORM, runtime: "onnx" as const, totalBytes: 4096,
                  files: [
                      { path: modelFileFor(lama), url: "test://model", sha256: magerie!.crypto!.sha256(b1), bytes: 4096 },
                  ],
              }
            : {
                  platform: PLATFORM, runtime: "coreml" as const, totalBytes: 4096 + 2048,
                  files: [
                      { path: `${lama.modelFile}/Data/model.mlmodel`, url: "test://model", sha256: magerie!.crypto!.sha256(b1), bytes: 4096 },
                      { path: `${lama.modelFile}/weights/weight.bin`, url: "test://weights", sha256: magerie!.crypto!.sha256(b2), bytes: 2048 },
                  ],
              }
        return {
            schema: 1,
            addons: [
                {
                    id: "lama-inpaint", name: "Content-Aware Fill (Big-LaMa)", kind: "model", op: "inpaint",
                    version: "1.0.0", license: "Apache-2.0",
                    builds: [build],
                },
            ],
        }
    }

    test("downloaded model gets discovered on disk, registers its node, and enables Content-Aware Fill", async () => {
        const content = new Map<string, ArrayBuffer>()
        const mgr = new AddonsManager({
            registryUrl: "test://registry",
            cacheDir,
            platform: PLATFORM,
            fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(manifest(content)),
            verifyRegistry: plainVerify,
        })

        // Before install: nothing on disk under our temp cache -> not present.
        setAddonsCacheDir(cacheDir)
        expect(resolveAddonModel(lama, cacheDir).present).toBe(false)
        expect(isInpaintAvailable()).toBe(false)

        // Real manager: fetch registry + install (fake download -> verify -> atomic rename).
        await mgr.fetchRegistry()
        const installed = await mgr.install("lama-inpaint")
        expect(installed.id).toBe("lama-inpaint")
        // Mirror the production bridge: push the new inventory snapshot so the
        // resolver reads the recorded files[] (relative to the version-namespaced
        // installRoot) rather than a hardcoded path.
        setInstalledSnapshot(mgr.installedList())

        // The bridge re-resolves from disk: the model (package dir on Mac,
        // single .onnx on Windows) now exists in the versioned install dir,
        // so the resolver reports an installed model...
        const resolved = resolveAddonModel(lama, cacheDir)
        expect(resolved.present).toBe(true)
        expect(resolved.source).toBe("installed")
        expect(resolved.path).toBe(fs.join(cacheDir, "official", "lama-inpaint", "1.0.0", modelFileFor(lama)))

        // ...the node registers, and the zero-wiring action lights up.
        reconcileAddonNodes()
        expect(nodeRegistry.has("addon:lama-inpaint")).toBe(true)
        expect(isInpaintAvailable()).toBe(true)

        // Remove tears it back down.
        await mgr.remove("lama-inpaint")
        setInstalledSnapshot(mgr.installedList())
        expect(resolveAddonModel(lama, cacheDir).present).toBe(false)
        expect(isInpaintAvailable()).toBe(false)
    })
})
