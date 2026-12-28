// Addons — manager orchestration tests.
//
// Drives the REAL native fs (temp dir) + real `magerie.crypto.sha256` verify
// path, with an injected fake Downloader so no network is needed. This exercises
// the actual install → verify → atomic-rename → persist → GC flow.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { AddonsManager, mkdirp, parseAddonManifest } from "../src/addons"
import type { AddonManifest, Downloader, DownloadOptions, DownloadResult, InstallPhase } from "../src/addons"

// These tests drive the manager with UNSIGNED schema-1 fixtures, so they inject
// a plain parser in place of the production signed-registry trust gate (#364).
const plainVerify = (text: string): AddonManifest => {
    const r = parseAddonManifest(text)
    if (!r.ok) throw new Error(r.error)
    return r.manifest
}
import { getFS, hasNativeFS } from "../src/fs"
import type { FileSystemAPI } from "../src/fs"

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
function spinMs(ms: number): void {
    const t = Date.now()
    while (Date.now() - t < ms) { /* busy-wait to force a distinct timestamp */ }
}

class FakeDownloader implements Downloader {
    readonly resumable = false
    constructor(private fs: FileSystemAPI, private content: Map<string, ArrayBuffer>) {}
    async fetchToFile(url: string, destPath: string, _expectedBytes: number, opts?: DownloadOptions): Promise<DownloadResult> {
        if (opts?.signal?.cancelled) throw new Error("cancelled")
        const buf = this.content.get(url)
        if (!buf) throw new Error(`no fake content for ${url}`)
        await mkdirp(this.fs, this.fs.dirname(destPath))
        const w = await this.fs.writeFileBuffer(destPath, buf)
        if (!w.ok) throw new Error(`fake write failed: ${w.error.message}`)
        opts?.onProgress?.(buf.byteLength)
        return {}
    }
}

describeIf(NATIVE, "addons/manager (native fs)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-addons-test-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        await fs.deleteRecursive(cacheDir)
    })

    function oneAddonManifest(content: Map<string, ArrayBuffer>): AddonManifest {
        const b1 = bytes("alpha", 1234)
        const b2 = bytes("beta", 567)
        content.set("test://a", b1)
        content.set("test://b", b2)
        return {
            schema: 1,
            addons: [
                {
                    id: "birefnet-lite", name: "BG Removal", kind: "model", op: "background-removal",
                    version: "1.0.0", license: "MIT",
                    builds: [
                        {
                            platform: "mac", runtime: "coreml", totalBytes: 1234 + 567,
                            files: [
                                { path: "a.bin", url: "test://a", sha256: sha(b1), bytes: 1234 },
                                { path: "sub/b.bin", url: "test://b", sha256: sha(b2), bytes: 567 },
                            ],
                        },
                    ],
                },
            ],
        }
    }

    function makeManager(content: Map<string, ArrayBuffer>, manifest: AddonManifest, maxCacheBytes?: number): AddonsManager {
        return new AddonsManager({
            registryUrl: "test://registry",
            cacheDir,
            platform: "mac",
            maxCacheBytes,
            fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(manifest),
            verifyRegistry: plainVerify,
        })
    }

    // #174 phase1: models used to live inside the Velopack install root
    // (%LOCALAPPDATA%\Magerie), which an app update/uninstall removes wholesale.
    // The manager now relocates the whole cache dir on first load when a
    // `legacyCacheDir` is set. These pin "users on 0.1.16 don't lose models".
    test("relocates a legacy cache dir on first load (models survive the move)", async () => {
        const legacyDir = fs.join(fs.tempDir, `magerie-addons-legacy-${Date.now()}-${counter++}`)
        const newDir = fs.join(fs.tempDir, `magerie-addons-new-${Date.now()}-${counter++}`)
        const modelRel = fs.join("official", "big-lama", "1.0.0", "model.onnx")
        await mkdirp(fs, fs.dirname(fs.join(legacyDir, modelRel)))
        expect((await fs.writeFile(fs.join(legacyDir, modelRel), "FAKE-MODEL-BYTES")).ok).toBe(true)
        try {
            const mgr = new AddonsManager({
                registryUrl: "test://registry", cacheDir: newDir, legacyCacheDir: legacyDir,
                platform: "windows", fs, downloader: new FakeDownloader(fs, new Map()),
                fetchText: async () => JSON.stringify({ schema: 1, addons: [] }), verifyRegistry: plainVerify,
            })
            await mgr.ensureLoaded()   // triggers the one-time relocation
            expect(await fs.exists(fs.join(newDir, modelRel))).toBe(true)   // moved to the new root
            expect(await fs.exists(legacyDir)).toBe(false)                  // old dir gone
            const read = await fs.readFile(fs.join(newDir, modelRel))
            expect(read.ok && read.value === "FAKE-MODEL-BYTES").toBe(true) // bytes intact
        } finally {
            await fs.deleteRecursive(legacyDir)
            await fs.deleteRecursive(newDir)
        }
    })

    test("migration is a no-op when the new cache dir already exists (idempotent, never clobbers)", async () => {
        const legacyDir = fs.join(fs.tempDir, `magerie-addons-legacy2-${Date.now()}-${counter++}`)
        const newDir = fs.join(fs.tempDir, `magerie-addons-new2-${Date.now()}-${counter++}`)
        await mkdirp(fs, legacyDir); await fs.writeFile(fs.join(legacyDir, "stale.txt"), "OLD")
        await mkdirp(fs, newDir); await fs.writeFile(fs.join(newDir, "keep.txt"), "NEW")
        try {
            const mgr = new AddonsManager({
                registryUrl: "test://registry", cacheDir: newDir, legacyCacheDir: legacyDir,
                platform: "windows", fs, downloader: new FakeDownloader(fs, new Map()),
                fetchText: async () => JSON.stringify({ schema: 1, addons: [] }), verifyRegistry: plainVerify,
            })
            await mgr.ensureLoaded()
            expect(await fs.exists(fs.join(newDir, "keep.txt"))).toBe(true)      // new dir untouched
            expect(await fs.exists(fs.join(legacyDir, "stale.txt"))).toBe(true)  // legacy left intact (no data loss)
        } finally {
            await fs.deleteRecursive(legacyDir)
            await fs.deleteRecursive(newDir)
        }
    })

    test("installs, verifies, and lands files atomically", async () => {
        const content = new Map<string, ArrayBuffer>()
        const mgr = makeManager(content, oneAddonManifest(content))
        await mgr.fetchRegistry()

        const phases: InstallPhase[] = []
        const rec = await mgr.install("birefnet-lite", { onProgress: p => phases.push(p.phase) })

        expect(rec.path).toBe(fs.join(cacheDir, "official", "birefnet-lite", "1.0.0"))
        expect(await fs.exists(rec.path)).toBe(true)
        const f1 = await fs.stat(fs.join(rec.path, "a.bin"))
        expect(f1.ok).toBe(true)
        if (f1.ok) expect(f1.value.size).toBe(1234)
        expect(await fs.exists(fs.join(rec.path, "sub/b.bin"))).toBe(true)

        // status + persistence
        expect(mgr.list()[0].status).toBe("installed")
        expect(await fs.exists(fs.join(cacheDir, "installed.json"))).toBe(true)

        // lifecycle phases were observed in order
        expect(phases).toContain("downloading")
        expect(phases).toContain("verifying")
        expect(phases).toContain("installing")
        expect(phases[phases.length - 1]).toBe("installed")

        // staging content cleaned up (the .staging container may remain empty)
        const stagingBase = fs.join(cacheDir, ".staging")
        if (await fs.exists(stagingBase)) {
            const entries = await fs.readDir(stagingBase)
            expect(entries.ok && entries.value.length === 0).toBe(true)
        }
    })

    test("calls quarantineStrip for each installed file", async () => {
        const content = new Map<string, ArrayBuffer>()
        const stripped: string[] = []
        const mgr = new AddonsManager({
            registryUrl: "test://registry",
            cacheDir,
            platform: "mac",
            fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(oneAddonManifest(content)),
            verifyRegistry: plainVerify,
            quarantineStrip: async (p: string) => { stripped.push(p) },
        })
        await mgr.fetchRegistry()
        const rec = await mgr.install("birefnet-lite")
        expect(stripped).toContain(fs.join(rec.path, "a.bin"))
        expect(stripped).toContain(fs.join(rec.path, "sub/b.bin"))
        expect(stripped).toHaveLength(2)
    })

    test("rejects on hash mismatch and leaves nothing installed", async () => {
        const content = new Map<string, ArrayBuffer>()
        const manifest = oneAddonManifest(content)
        // Corrupt the served bytes for the first file (sha in manifest no longer matches).
        content.set("test://a", bytes("CORRUPT", 1234))
        const mgr = makeManager(content, manifest)
        await mgr.fetchRegistry()

        let threw = false
        try {
            await mgr.install("birefnet-lite")
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
        expect(await fs.exists(fs.join(cacheDir, "birefnet-lite"))).toBe(false)
        expect(mgr.list()[0].status).toBe("not-installed")
    })

    test("remove deletes the installed addon", async () => {
        const content = new Map<string, ArrayBuffer>()
        const mgr = makeManager(content, oneAddonManifest(content))
        await mgr.fetchRegistry()
        const rec = await mgr.install("birefnet-lite")
        expect(await fs.exists(rec.path)).toBe(true)
        await mgr.remove("birefnet-lite")
        expect(await fs.exists(rec.path)).toBe(false)
        expect(mgr.list()[0].status).toBe("not-installed")
    })

    test("cancel before download aborts cleanly", async () => {
        const content = new Map<string, ArrayBuffer>()
        const mgr = makeManager(content, oneAddonManifest(content))
        await mgr.fetchRegistry()
        const signal = { cancelled: true }
        let lastPhase: InstallPhase = "idle"
        let threw = false
        try {
            await mgr.install("birefnet-lite", { signal, onProgress: p => (lastPhase = p.phase) })
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
        expect(lastPhase).toBe("cancelled")
        expect(await fs.exists(fs.join(cacheDir, "birefnet-lite"))).toBe(false)
    })

    test("GC evicts least-recently-used above the cap", async () => {
        const content = new Map<string, ArrayBuffer>()
        const a = bytes("modelA", 1000)
        const b = bytes("modelB", 1000)
        content.set("test://A", a)
        content.set("test://B", b)
        const manifest: AddonManifest = {
            schema: 1,
            addons: [
                { id: "a", name: "A", kind: "model", op: "upscale", version: "1.0.0", license: "BSD-3-Clause",
                  builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1000, files: [{ path: "m.bin", url: "test://A", sha256: sha(a), bytes: 1000 }] }] },
                { id: "b", name: "B", kind: "model", op: "upscale", version: "1.0.0", license: "BSD-3-Clause",
                  builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1000, files: [{ path: "m.bin", url: "test://B", sha256: sha(b), bytes: 1000 }] }] },
            ],
        }
        const mgr = makeManager(content, manifest, 1500) // only one 1000-byte addon fits
        await mgr.fetchRegistry()

        await mgr.install("a")
        spinMs(2) // ensure b's lastUsedAt is strictly newer than a's
        await mgr.install("b") // install of b triggers GC, evicting LRU "a"

        expect(mgr.totalBytes()).toBeLessThanOrEqual(1500)
        expect(await fs.exists(fs.join(cacheDir, "official", "a", "1.0.0"))).toBe(false)
        expect(await fs.exists(fs.join(cacheDir, "official", "b", "1.0.0"))).toBe(true)
    })
})

// #371: descriptor snapshot + offline list + upgrade-preserves-flags
// Real-manager coverage of the Phase 4 additions: the UI suites drive these
// paths through a fake controller that mirrors this logic, so only these tests
// pin the actual manager behavior.

describeIf(NATIVE, "addons offline list + descriptor snapshot (native fs)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-addons-snap-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        await fs.deleteRecursive(cacheDir)
    })

    function manifestV(version: string, content: Map<string, ArrayBuffer>): AddonManifest {
        const b = bytes(`payload-${version}`, 800)
        const url = `test://model-${version}`
        content.set(url, b)
        return {
            schema: 1,
            addons: [{
                id: "birefnet-lite", name: "BG Removal", kind: "model", op: "background-removal",
                version, license: "MIT",
                builds: [{ platform: "mac", runtime: "coreml", totalBytes: 800, files: [{ path: "m.bin", url, sha256: sha(b), bytes: 800 }] }],
            }],
        }
    }

    function makeSnapManager(content: Map<string, ArrayBuffer>, manifest: AddonManifest): AddonsManager {
        return new AddonsManager({
            registryUrl: "test://registry",
            cacheDir,
            platform: "mac",
            fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(manifest),
            verifyRegistry: plainVerify,
        })
    }

    test("offline list() serves installed addons from the descriptor snapshot", async () => {
        const content = new Map<string, ArrayBuffer>()
        const m1 = makeSnapManager(content, manifestV("1.0.0", content))
        await m1.fetchRegistry()
        await m1.install("birefnet-lite")

        // Fresh manager on the same cache dir, NO fetchRegistry (offline).
        const m2 = makeSnapManager(new Map(), { schema: 1, addons: [] })
        await m2.ensureLoaded()
        const entries = m2.list()
        expect(entries).toHaveLength(1)
        expect(entries[0].descriptor.name).toBe("BG Removal")
        expect(entries[0].status).toBe("installed")
        expect(entries[0].installed?.version).toBe("1.0.0")
    })

    test("offline status clamps a stale-snapshot update to installed (rollback case)", async () => {
        const c1 = new Map<string, ArrayBuffer>()
        const m1 = makeSnapManager(c1, manifestV("1.0.0", c1))
        await m1.fetchRegistry()
        await m1.install("birefnet-lite")
        spinMs(2)
        const c2 = new Map<string, ArrayBuffer>()
        const m2 = makeSnapManager(c2, manifestV("1.1.0", c2))
        await m2.fetchRegistry()
        await m2.install("birefnet-lite") // upgrade: previous=1.0.0, snapshot=1.1.0
        const rolled = await m2.rollback("birefnet-lite")
        expect(rolled?.version).toBe("1.0.0")

        // Offline relaunch: snapshot (1.1.0) is newer than the install (1.0.0),
        // but with no registry an update can't be acted on - must NOT surface
        // update-available (that would render a dead Update button).
        const m3 = makeSnapManager(new Map(), { schema: 1, addons: [] })
        await m3.ensureLoaded()
        const entries = m3.list()
        expect(entries).toHaveLength(1)
        expect(entries[0].status).toBe("installed")
        expect(entries[0].installed?.version).toBe("1.0.0")
    })

    test("fetchRegistry backfills snapshots onto pre-#371 records and persists", async () => {
        const content = new Map<string, ArrayBuffer>()
        const manifest = manifestV("1.0.0", content)
        const m1 = makeSnapManager(content, manifest)
        await m1.fetchRegistry()
        await m1.install("birefnet-lite")

        // Simulate a pre-#371 inventory: strip the descriptor field on disk.
        const indexPath = fs.join(cacheDir, "installed.json")
        const read = await fs.readFile(indexPath)
        if (!read.ok) throw new Error("could not read installed.json")
        const env = JSON.parse(read.value) as { addons: Array<Record<string, unknown>> }
        delete env.addons[0].descriptor
        await fs.writeFile(indexPath, JSON.stringify(env))

        const m2 = makeSnapManager(content, manifest)
        await m2.ensureLoaded()
        expect(m2.list()).toHaveLength(0) // offline: descriptor-less record can't render
        await m2.fetchRegistry() // backfill + persist
        expect(m2.list()).toHaveLength(1)
        expect(m2.list()[0].descriptor.name).toBe("BG Removal")
        const after = await fs.readFile(indexPath)
        if (!after.ok) throw new Error("could not re-read installed.json")
        expect(after.value.includes("\"descriptor\"")).toBe(true)
    })

    test("upgrade preserves pinned/disabled (the WoW footgun) at the manager level", async () => {
        const c1 = new Map<string, ArrayBuffer>()
        const m1 = makeSnapManager(c1, manifestV("1.0.0", c1))
        await m1.fetchRegistry()
        await m1.install("birefnet-lite")
        await m1.setPinned("birefnet-lite", true)
        await m1.setEnabled("birefnet-lite", false)
        spinMs(2)
        const c2 = new Map<string, ArrayBuffer>()
        const m2 = makeSnapManager(c2, manifestV("1.1.0", c2))
        await m2.fetchRegistry()
        const rec = await m2.install("birefnet-lite")
        expect(rec.version).toBe("1.1.0")
        expect(rec.pinned).toBe(true)
        expect(rec.enabled).toBe(false)
        expect(rec.previous?.version).toBe("1.0.0")
    })

    test("online list() keeps an installed addon the registry dropped", async () => {
        const content = new Map<string, ArrayBuffer>()
        const m1 = makeSnapManager(content, manifestV("1.0.0", content))
        await m1.fetchRegistry()
        await m1.install("birefnet-lite")

        // Same cache dir; the registry no longer lists the addon at all.
        const m2 = makeSnapManager(new Map(), { schema: 1, addons: [] })
        await m2.fetchRegistry()
        const entries = m2.list()
        expect(entries).toHaveLength(1)
        expect(entries[0].status).toBe("installed")
        expect(entries[0].installed?.id).toBe("birefnet-lite")
        expect(m2.totalBytes()).toBe(800) // disk meter stays consistent with the visible list
    })
})
