// Addons — Phase 1 hardening: path-traversal containment, the versioned
// installed.json envelope (+ v0 migration), reconcile-from-disk, recorded
// files[]/installRoot, and the resolver reading the recorded files (#364, #361 P4).
//
// Pure tests run everywhere; the inventory/reslover tests drive the REAL native
// fs in a temp dir (like addons-manager.test.tsx) with an injected fake
// Downloader so no network is needed.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { AddonsManager, mkdirp, parseAddonManifest, isSafeRelPath } from "../src/addons"
import type { AddonManifest, Downloader, DownloadOptions, DownloadResult } from "../src/addons"

// Unsigned fixtures: inject a plain parser for the production signed-registry gate (#364).
const plainVerify = (text: string): AddonManifest => {
    const r = parseAddonManifest(text)
    if (!r.ok) throw new Error(r.error)
    return r.manifest
}
import { getFS, hasNativeFS } from "../src/fs"
import type { FileSystemAPI } from "../src/fs"
import { resolveAddonModel, setInstalledSnapshot } from "../src/nodes"
import type { KnownAddon } from "../src/nodes"

declare const magerie: { crypto?: { sha256(b: ArrayBuffer | Uint8Array): string } } | undefined

const NATIVE = hasNativeFS() && typeof magerie !== "undefined" && !!magerie.crypto

function bytes(seed: string, n: number): ArrayBuffer {
    const u = new Uint8Array(n)
    for (let i = 0; i < n; i++) u[i] = (seed.charCodeAt(i % seed.length) + i * 7) & 0xff
    return u.buffer
}
function sha(buf: ArrayBuffer): string {
    return magerie!.crypto!.sha256(buf)
}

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

// Pure: path-traversal containment

describe("addons/manifest path-traversal containment", () => {
    test("isSafeRelPath rejects escapes and accepts contained paths", () => {
        expect(isSafeRelPath("model.mlpackage")).toBe(true)
        expect(isSafeRelPath("sub/dir/weights.bin")).toBe(true)
        expect(isSafeRelPath("../evil")).toBe(false)
        expect(isSafeRelPath("a/../../etc/passwd")).toBe(false)
        expect(isSafeRelPath("/etc/passwd")).toBe(false)
        expect(isSafeRelPath("\\windows\\system32")).toBe(false)
        expect(isSafeRelPath("C:\\Windows")).toBe(false)
        expect(isSafeRelPath("C:relative")).toBe(false)
        expect(isSafeRelPath("a//b")).toBe(false) // empty segment
        expect(isSafeRelPath("")).toBe(false)
    })

    test("parseAddonManifest drops a build whose file.path escapes the install dir", () => {
        // Per-addon degrade (#365): an unsafe-path addon is SKIPPED, never
        // surfaced for install (so it can't write outside its dir), while any
        // sibling addons survive. Defense-in-depth assertInside still guards the
        // install path. Here the only addon is unsafe -> the registry parses with
        // zero addons rather than failing whole.
        const evil = JSON.stringify({
            schema: 1,
            addons: [
                {
                    id: "x", name: "X", kind: "model", op: "upscale", version: "1.0.0", license: "MIT",
                    builds: [{
                        platform: "mac", runtime: "coreml", totalBytes: 10,
                        files: [{ path: "../../escape.bin", url: "https://dl.magerie.com/x", sha256: "a".repeat(64), bytes: 10 }],
                    }],
                },
            ],
        })
        const r = parseAddonManifest(evil)
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons).toHaveLength(0)
    })

    test("parseAddonManifest accepts a safe nested file.path", () => {
        const ok = JSON.stringify({
            schema: 1,
            addons: [
                {
                    id: "x", name: "X", kind: "model", op: "upscale", version: "1.0.0", license: "MIT",
                    builds: [{
                        platform: "mac", runtime: "coreml", totalBytes: 10,
                        files: [{ path: "sub/model.bin", url: "https://dl.magerie.com/x", sha256: "a".repeat(64), bytes: 10 }],
                    }],
                },
            ],
        })
        expect(parseAddonManifest(ok).ok).toBe(true)
    })
})

// Native: inventory envelope, migration, reconcile, records

describeIf(NATIVE, "addons inventory (native fs)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0
    const extraDirs: string[] = []

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-addons-p1-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        await fs.deleteRecursive(cacheDir)
        for (const d of extraDirs.splice(0)) await fs.deleteRecursive(d)
    })

    function manifest(content: Map<string, ArrayBuffer>): AddonManifest {
        const a = bytes("alpha", 800)
        const b = bytes("beta", 400)
        content.set("test://a", a)
        content.set("test://b", b)
        return {
            schema: 1,
            addons: [{
                id: "birefnet-lite", name: "BG", kind: "model", op: "background-removal",
                version: "1.0.0", license: "MIT",
                builds: [{
                    platform: "mac", runtime: "coreml", totalBytes: 1200,
                    files: [
                        { path: "a.bin", url: "test://a", sha256: sha(a), bytes: 800 },
                        { path: "sub/b.bin", url: "test://b", sha256: sha(b), bytes: 400 },
                    ],
                }],
            }],
        }
    }

    function makeManager(content: Map<string, ArrayBuffer>, dir = cacheDir): AddonsManager {
        return new AddonsManager({
            registryUrl: "test://registry", cacheDir: dir, platform: "mac", fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(manifest(content)),
            verifyRegistry: plainVerify,
        })
    }

    test("install records files[] + installRoot and writes meta.json", async () => {
        const mgr = makeManager(new Map())
        await mgr.fetchRegistry()
        const rec = await mgr.install("birefnet-lite")
        // Version-namespaced layout: <cacheDir>/<channel>/<id>/<version>/ (#365).
        expect(rec.installRoot).toBe(fs.join(cacheDir, "official", "birefnet-lite", "1.0.0"))
        expect(rec.channel).toBe("official")
        expect((rec.files ?? []).map(f => f.path).sort()).toEqual(["a.bin", "sub/b.bin"])
        expect((rec.files ?? []).every(f => f.sha256.length === 64 && f.bytes > 0)).toBe(true)
        expect(await fs.exists(fs.join(rec.path, "meta.json"))).toBe(true)
    })

    test("persists the versioned envelope, not a bare array", async () => {
        const mgr = makeManager(new Map())
        await mgr.fetchRegistry()
        await mgr.install("birefnet-lite")
        const read = await fs.readFile(fs.join(cacheDir, "installed.json"))
        expect(read.ok).toBe(true)
        if (read.ok) {
            const parsed = JSON.parse(read.value)
            expect(Array.isArray(parsed)).toBe(false)
            expect(parsed.layoutVersion).toBe(1)
            expect(parsed.addons[0].id).toBe("birefnet-lite")
        }
    })

    test("migrates a pre-envelope v0 bare array without wiping", async () => {
        await mkdirp(fs, cacheDir)
        const v0 = [{
            id: "birefnet-lite", version: "1.0.0", platform: "mac", runtime: "coreml",
            path: fs.join(cacheDir, "birefnet-lite"), bytes: 1200, installedAt: 1, lastUsedAt: 2,
        }]
        await fs.writeFile(fs.join(cacheDir, "installed.json"), JSON.stringify(v0))

        const mgr = makeManager(new Map())
        await mgr.ensureLoaded()
        expect(mgr.installedList().map(r => r.id)).toEqual(["birefnet-lite"])

        const read = await fs.readFile(fs.join(cacheDir, "installed.json"))
        expect(read.ok).toBe(true)
        if (read.ok) {
            const parsed = JSON.parse(read.value)
            expect(Array.isArray(parsed)).toBe(false)
            expect(parsed.layoutVersion).toBe(1)
            expect(parsed.addons[0].id).toBe("birefnet-lite")
        }
    })

    test("reconciles from meta.json when installed.json is deleted (no orphan)", async () => {
        const mgr1 = makeManager(new Map())
        await mgr1.fetchRegistry()
        await mgr1.install("birefnet-lite")

        // Simulate a lost index.
        await fs.delete(fs.join(cacheDir, "installed.json"))

        const mgr2 = makeManager(new Map())
        await mgr2.ensureLoaded()
        expect(mgr2.installedList().map(r => r.id)).toEqual(["birefnet-lite"])
        // Index was rewritten from the recovered inventory.
        expect(await fs.exists(fs.join(cacheDir, "installed.json"))).toBe(true)
    })

    test("does NOT wipe inventory on a corrupt index (recovers from disk)", async () => {
        const mgr1 = makeManager(new Map())
        await mgr1.fetchRegistry()
        await mgr1.install("birefnet-lite")
        await fs.writeFile(fs.join(cacheDir, "installed.json"), "{ this is not json")

        const mgr2 = makeManager(new Map())
        await mgr2.ensureLoaded()
        expect(mgr2.installedList().map(r => r.id)).toEqual(["birefnet-lite"])
    })

    test("resolves installRoot after the cache dir is relocated", async () => {
        const mgr1 = makeManager(new Map())
        await mgr1.fetchRegistry()
        await mgr1.install("birefnet-lite")

        const moved = `${cacheDir}-moved`
        extraDirs.push(moved)
        const mv = await fs.rename(cacheDir, moved)
        expect(mv.ok).toBe(true)

        const mgr2 = makeManager(new Map(), moved)
        await mgr2.ensureLoaded()
        const rec = mgr2.installedList()[0]
        expect(rec.installRoot).toBe(fs.join(moved, "official", "birefnet-lite", "1.0.0"))
        expect(await fs.exists(fs.join(rec.installRoot!, "a.bin"))).toBe(true)
    })
})

// Native: resolver reads recorded files[] (the #361 P4 decoupling)

describeIf(NATIVE, "resolveAddonModel reads recorded files (#361 P4)", () => {
    let fs: FileSystemAPI
    let dir: string
    let counter = 0

    beforeEach(async () => {
        fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-resolve-${Date.now()}-${counter++}`)
        await mkdirp(fs, dir)
    })
    afterEach(async () => {
        setInstalledSnapshot(null)
        await fs.deleteRecursive(dir)
    })

    const addon: KnownAddon = { id: "test-rec", op: "upscale", displayName: "Test", modelFile: "model.mlpackage" }

    test("resolves from files[] relative to installRoot, with cacheDir null", async () => {
        await fs.writeFile(fs.join(dir, "model.mlpackage"), "weights")
        setInstalledSnapshot([{
            id: "test-rec", version: "1.0.0", platform: "mac", runtime: "coreml",
            path: dir, installRoot: dir, files: [{ path: "model.mlpackage", sha256: "x".repeat(64), bytes: 7 }],
            bytes: 7, installedAt: 1, lastUsedAt: 1,
        }])
        const r = resolveAddonModel(addon, null)
        expect(r.present).toBe(true)
        expect(r.source).toBe("installed")
        expect(r.path).toBe(fs.join(dir, "model.mlpackage"))
    })

    test("resolves even when the installed file name differs from modelFile (the P4 bug)", async () => {
        await fs.writeFile(fs.join(dir, "weights_v2.bin"), "w")
        setInstalledSnapshot([{
            id: "test-rec", version: "2.0.0", platform: "mac", runtime: "coreml",
            path: dir, installRoot: dir, files: [{ path: "weights_v2.bin", sha256: "y".repeat(64), bytes: 1 }],
            bytes: 1, installedAt: 1, lastUsedAt: 1,
        }])
        const r = resolveAddonModel(addon, null)
        expect(r.present).toBe(true)
        expect(r.path).toBe(fs.join(dir, "weights_v2.bin"))
    })

    test("not present once the snapshot is cleared and no bundle exists", () => {
        setInstalledSnapshot(null)
        const r = resolveAddonModel(addon, null)
        expect(r.present).toBe(false)
    })
})
