// Addons — Phase 2 (#365): SemVer + host-interface ABI gate.
//
// Pure tests (semver, deriveStatus) run everywhere; the lifecycle tests
// (dormant-on-ABI-mismatch, "Enable anyway", version-namespaced upgrade +
// rollback, GC-skips-pinned) drive the REAL native fs in a temp dir with an
// injected fake Downloader, like addons-manager.test.tsx.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import {
    AddonsManager,
    mkdirp,
    parseAddonManifest,
    deriveStatus,
    parseSemVer,
    compareSemVer,
    satisfies,
    ADDON_ABI,
    abiSatisfies,
} from "../src/addons"
import type { AddonManifest, AddonDescriptor, InstalledAddon, Downloader, DownloadOptions, DownloadResult } from "../src/addons"
import { getFS, hasNativeFS } from "../src/fs"
import type { FileSystemAPI } from "../src/fs"
import { resolveAddonModel, setInstalledSnapshot } from "../src/nodes"
import type { KnownAddon } from "../src/nodes"

const plainVerify = (text: string): AddonManifest => {
    const r = parseAddonManifest(text)
    if (!r.ok) throw new Error(r.error)
    return r.manifest
}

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
    while (Date.now() - t < ms) { /* force a distinct timestamp */ }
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

// Pure: SemVer ordering + range satisfaction (axis B)

describe("addons/semver", () => {
    test("parses core + prerelease, rejects partial", () => {
        expect(parseSemVer("1.2.3")?.patch).toBe(3)
        expect(parseSemVer("v1.2.3-beta.1")?.prerelease).toEqual(["beta", "1"])
        expect(parseSemVer("1.2")).toBe(null)
        expect(parseSemVer("nope")).toBe(null)
        expect(parseSemVer("1.0.0-")).toBe(null)
    })

    test("orders releases and prereleases (SemVer §11)", () => {
        expect(compareSemVer("1.0.0", "2.0.0")).toBe(-1)
        expect(compareSemVer("1.2.0", "1.10.0")).toBe(-1) // numeric, not lexical
        expect(compareSemVer("1.0.0-alpha", "1.0.0")).toBe(-1) // prerelease < release
        expect(compareSemVer("1.0.0-alpha.1", "1.0.0-alpha.beta")).toBe(-1) // numeric < alnum
        expect(compareSemVer("1.0.0-beta.2", "1.0.0-beta.11")).toBe(-1) // numeric, not lexical
        expect(compareSemVer("1.0.0-beta", "1.0.0-beta.2")).toBe(-1) // shorter < longer prefix
        expect(compareSemVer("1.0.0", "1.0.0")).toBe(0)
    })

    test("caret + comparator ranges", () => {
        expect(satisfies("1.2.0", "^1")).toBe(true)
        expect(satisfies("1.9.9", "^1")).toBe(true)
        expect(satisfies("2.0.0", "^1")).toBe(false)
        expect(satisfies("1.0.0", "^1.2.0")).toBe(false)
        expect(satisfies("1.3.0", "^1.2.0")).toBe(true)
        // 0.x caret stays within the minor.
        expect(satisfies("0.2.5", "^0.2.0")).toBe(true)
        expect(satisfies("0.3.0", "^0.2.0")).toBe(false)
        expect(satisfies("1.5.0", ">=1.2.0")).toBe(true)
        expect(satisfies("1.1.0", ">=1.2.0")).toBe(false)
        expect(satisfies("1.9.9", "<2.0.0")).toBe(true)
        expect(satisfies("1.2.3", "1.2.3")).toBe(true)
        expect(satisfies("1.2.3", "*")).toBe(true)
        expect(satisfies("1.2.3", "")).toBe(true)
    })

    test("prerelease never leaks across a major boundary", () => {
        // The OBS/footgun guard: a 2.0.0 prerelease must NOT satisfy ^1.
        expect(satisfies("2.0.0-beta", "^1")).toBe(false)
    })

    test("ADDON_ABI satisfies its own caret range", () => {
        expect(abiSatisfies(`^${ADDON_ABI}`)).toBe(true)
        expect(abiSatisfies(`^${ADDON_ABI + 1}`)).toBe(false)
        expect(abiSatisfies(undefined)).toBe(true) // missing engines = lenient
    })
})

// Pure: deriveStatus degrade outcomes (incompatible / yanked)

describe("addons/deriveStatus (Phase 2 outcomes)", () => {
    const desc = (over: Partial<AddonDescriptor> = {}): AddonDescriptor => ({
        id: "x", name: "X", kind: "model", op: "upscale", version: "1.0.0", license: "MIT",
        builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1, files: [{ path: "m", url: "u", sha256: "a".repeat(64), bytes: 1 }] }],
        ...over,
    })
    const inst = (over: Partial<InstalledAddon> = {}): InstalledAddon => ({
        id: "x", version: "1.0.0", platform: "mac", runtime: "coreml", path: "/x", bytes: 1, installedAt: 0, lastUsedAt: 0, ...over,
    })

    test("not-installed / installed / update-available unchanged", () => {
        expect(deriveStatus(desc(), undefined)).toBe("not-installed")
        expect(deriveStatus(desc(), inst())).toBe("installed")
        expect(deriveStatus(desc({ version: "2.0.0" }), inst())).toBe("update-available")
    })

    test("incompatible when the host ABI doesn't satisfy recorded engines", () => {
        expect(deriveStatus(desc(), inst({ engines: { magerie: `^${ADDON_ABI + 1}` } }))).toBe("incompatible")
        // ...unless "Enable anyway" overrode the gate.
        expect(deriveStatus(desc(), inst({ engines: { magerie: `^${ADDON_ABI + 1}` }, abiOverride: true }))).toBe("installed")
    })

    test("incompatible when the launch gate marked it dormant", () => {
        expect(deriveStatus(desc(), inst({ dormantReason: "needs newer host" }))).toBe("incompatible")
    })

    test("yanked when the registry pulled the installed version", () => {
        expect(deriveStatus(desc({ yanked: true }), inst())).toBe("yanked")
        // A newer non-yanked version supersedes (go get the fix).
        expect(deriveStatus(desc({ version: "2.0.0", yanked: true }), inst())).toBe("update-available")
    })
})

// Native: ABI gate (dormant + Enable anyway + revalidate)

describeIf(NATIVE, "addons ABI compatibility gate (native fs)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-abi-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        setInstalledSnapshot(null)
        await fs.deleteRecursive(cacheDir)
    })

    function makeManager(engines: { magerie?: string } | undefined, content: Map<string, ArrayBuffer>): AddonsManager {
        const a = bytes("m", 500)
        content.set("test://m", a)
        const manifest: AddonManifest = {
            schema: 1,
            addons: [{
                id: "m", name: "M", kind: "model", op: "upscale", version: "1.0.0", license: "MIT",
                engines,
                builds: [{ platform: "mac", runtime: "coreml", totalBytes: 500, files: [{ path: "model.bin", url: "test://m", sha256: sha(a), bytes: 500 }] }],
            }],
        }
        return new AddonsManager({
            registryUrl: "test://r", cacheDir, platform: "mac", fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(manifest),
            verifyRegistry: plainVerify,
        })
    }

    const addon: KnownAddon = { id: "m", op: "upscale", displayName: "M", modelFile: "model.bin" }

    test("an incompatible install is marked dormant (not a crash) and the resolver skips it", async () => {
        const mgr = makeManager({ magerie: `^${ADDON_ABI + 1}` }, new Map())
        await mgr.fetchRegistry()
        const rec = await mgr.install("m") // succeeds, but gets flagged dormant
        expect(rec.dormantReason).toBeTruthy()
        expect(mgr.list()[0].status).toBe("incompatible")

        // The bridge resolver degrades a dormant install (won't hand a bad model
        // to the executor) — falls back to absent here (no bundle in temp).
        setInstalledSnapshot(mgr.installedList())
        expect(resolveAddonModel(addon, cacheDir).present).toBe(false)
    })

    test("a compatible install is enabled and resolvable", async () => {
        const mgr = makeManager({ magerie: `^${ADDON_ABI}` }, new Map())
        await mgr.fetchRegistry()
        const rec = await mgr.install("m")
        expect(rec.dormantReason).toBeUndefined()
        expect(mgr.list()[0].status).toBe("installed")
        setInstalledSnapshot(mgr.installedList())
        expect(resolveAddonModel(addon, cacheDir).present).toBe(true)
    })

    test("Enable anyway overrides the gate and survives re-validation", async () => {
        const mgr = makeManager({ magerie: `^${ADDON_ABI + 1}` }, new Map())
        await mgr.fetchRegistry()
        await mgr.install("m")
        expect(mgr.list()[0].status).toBe("incompatible")

        await mgr.enableAnyway("m")
        expect(mgr.installedList()[0].dormantReason).toBeUndefined()
        expect(mgr.installedList()[0].abiOverride).toBe(true)
        expect(mgr.list()[0].status).toBe("installed")

        // Re-validation must NOT silently re-disable an overridden addon (the WoW
        // auto-uncheck footgun) — only actually-lapsed, non-overridden installs.
        await mgr.revalidate()
        expect(mgr.installedList()[0].dormantReason).toBeUndefined()
        setInstalledSnapshot(mgr.installedList())
        expect(resolveAddonModel(addon, cacheDir).present).toBe(true)
    })

    test("re-validation re-flags a lapsed install but leaves compatible ones alone", async () => {
        // Compatible install: revalidate clears/keeps it enabled.
        const okMgr = makeManager({ magerie: `^${ADDON_ABI}` }, new Map())
        await okMgr.fetchRegistry()
        await okMgr.install("m")
        await okMgr.revalidate()
        expect(okMgr.installedList()[0].dormantReason).toBeUndefined()

        // Simulate a record whose engines lapsed (host ABI moved past it): a fresh
        // manager loads it from disk, then re-validates -> dormant.
        const rec = okMgr.installedList()[0]
        rec.engines = { magerie: `^${ADDON_ABI + 1}` }
        rec.dormantReason = undefined
        await fs.writeFile(fs.join(rec.path, "meta.json"), JSON.stringify(rec))
        await fs.delete(fs.join(cacheDir, "installed.json")) // force reconcile-from-disk

        const reload = makeManager({ magerie: `^${ADDON_ABI}` }, new Map())
        await reload.ensureLoaded() // runs the launch-time gate
        expect(reload.installedList()[0].dormantReason).toBeTruthy()
    })
})

// Native: version-namespaced upgrade + rollback

describeIf(NATIVE, "addons versioned upgrade + rollback (native fs)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-ver-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        await fs.deleteRecursive(cacheDir)
    })

    function makeManager(content: Map<string, ArrayBuffer>, versionRef: { v: string }): AddonsManager {
        const manifest = (): AddonManifest => {
            const a = bytes(`m-${versionRef.v}`, 500)
            content.set(`test://${versionRef.v}`, a)
            return {
                schema: 1,
                addons: [{
                    id: "m", name: "M", kind: "model", op: "upscale", version: versionRef.v, license: "MIT", engines: { magerie: `^${ADDON_ABI}` },
                    builds: [{ platform: "mac", runtime: "coreml", totalBytes: 500, files: [{ path: "model.bin", url: `test://${versionRef.v}`, sha256: sha(a), bytes: 500 }] }],
                }],
            }
        }
        return new AddonsManager({
            registryUrl: "test://r", cacheDir, platform: "mac", fs,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(manifest()),
            verifyRegistry: plainVerify,
        })
    }

    test("upgrade keeps the prior version recoverable; rollback flips the pointer", async () => {
        const content = new Map<string, ArrayBuffer>()
        const versionRef = { v: "1.0.0" }
        const mgr = makeManager(content, versionRef)

        await mgr.fetchRegistry()
        await mgr.install("m") // v1
        const v1Dir = fs.join(cacheDir, "official", "m", "1.0.0", "model.bin")
        expect(await fs.exists(v1Dir)).toBe(true)

        versionRef.v = "2.0.0"
        await mgr.fetchRegistry()
        const v2 = await mgr.install("m") // v2 (upgrade)
        expect(v2.version).toBe("2.0.0")
        expect(v2.previous?.version).toBe("1.0.0")
        // v2 active, v1 moved to .trash (never destructively deleted).
        expect(await fs.exists(fs.join(cacheDir, "official", "m", "2.0.0", "model.bin"))).toBe(true)
        expect(await fs.exists(fs.join(cacheDir, "official", "m", "1.0.0"))).toBe(false)
        expect(await fs.exists(v2.previous!.path)).toBe(true)

        // Rollback restores v1 as active and trashes v2 (roll-forward stays possible).
        const back = await mgr.rollback("m")
        expect(back?.version).toBe("1.0.0")
        expect(back?.previous?.version).toBe("2.0.0")
        expect(await fs.exists(fs.join(cacheDir, "official", "m", "1.0.0", "model.bin"))).toBe(true)
        expect(mgr.installedList()[0].version).toBe("1.0.0")
    })

    test("rollback returns null when there's nothing to roll back to", async () => {
        const content = new Map<string, ArrayBuffer>()
        const mgr = makeManager(content, { v: "1.0.0" })
        await mgr.fetchRegistry()
        await mgr.install("m")
        expect(await mgr.rollback("m")).toBe(null)
    })
})

// Native: GC never evicts pinned

describeIf(NATIVE, "addons GC + pinning (native fs)", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-gc-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        await fs.deleteRecursive(cacheDir)
    })

    function modelsManifest(content: Map<string, ArrayBuffer>): AddonManifest {
        const a = bytes("A", 1000)
        const b = bytes("B", 1000)
        const c = bytes("C", 1000)
        content.set("test://A", a)
        content.set("test://B", b)
        content.set("test://C", c)
        return {
            schema: 1,
            addons: [
                { id: "c", name: "C", kind: "model", op: "upscale", version: "1.0.0", license: "MIT", builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1000, files: [{ path: "m.bin", url: "test://C", sha256: sha(c), bytes: 1000 }] }] },
                { id: "a", name: "A", kind: "model", op: "upscale", version: "1.0.0", license: "MIT", builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1000, files: [{ path: "m.bin", url: "test://A", sha256: sha(a), bytes: 1000 }] }] },
                { id: "b", name: "B", kind: "model", op: "upscale", version: "1.0.0", license: "MIT", builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1000, files: [{ path: "m.bin", url: "test://B", sha256: sha(b), bytes: 1000 }] }] },
            ],
        }
    }

    function makeManager(content: Map<string, ArrayBuffer>, cap?: number): AddonsManager {
        return new AddonsManager({
            registryUrl: "test://r", cacheDir, platform: "mac", fs, maxCacheBytes: cap,
            downloader: new FakeDownloader(fs, content),
            fetchText: async () => JSON.stringify(modelsManifest(content)),
            verifyRegistry: plainVerify,
        })
    }

    test("GC never evicts a pinned model, nor the one just downloaded; the next download makes room", async () => {
        const content = new Map<string, ArrayBuffer>()
        const mgr = makeManager(content, 1500) // only one 1000-byte model fits
        await mgr.fetchRegistry()
        await mgr.install("a")
        await mgr.setPinned("a", true)
        spinMs(2)
        await mgr.install("b") // a is pinned, b just downloaded: over the soft cap for now
        const onDisk = async () => {
            const there: string[] = []
            for (const id of ["a", "b", "c"]) if (await fs.exists(fs.join(cacheDir, "official", id, "1.0.0"))) there.push(id)
            return there
        }
        expect(await onDisk()).toEqual(["a", "b"])
        expect(mgr.installedList().map(r => r.id).sort()).toEqual(["a", "b"])
        spinMs(2)
        await mgr.install("c") // c is the newest now: b goes
        expect(await onDisk()).toEqual(["a", "c"])
        expect(mgr.installedList().map(r => r.id).sort()).toEqual(["a", "c"])
    })

    test("over cap with only pinned models warns instead of looping / evicting", async () => {
        const content = new Map<string, ArrayBuffer>()
        // Generous cap so both install + pin without eviction...
        const setup = makeManager(content, 100000)
        await setup.fetchRegistry()
        await setup.install("a")
        await setup.install("b")
        await setup.setPinned("a", true)
        await setup.setPinned("b", true)

        // ...then a tight-cap manager on the same dir hits over-cap-all-pinned.
        const mgr = makeManager(content, 1500)
        await mgr.ensureLoaded()
        const warnings: string[] = []
        const origWarn = console.warn
        console.warn = (...a: unknown[]) => { warnings.push(a.join(" ")) }
        let evicted: string[] = []
        try {
            evicted = await mgr.gc()
        } finally {
            console.warn = origWarn
        }
        expect(evicted).toEqual([])
        expect(warnings.some(w => w.includes("over cap"))).toBe(true)
        expect(await fs.exists(fs.join(cacheDir, "official", "a", "1.0.0"))).toBe(true)
        expect(await fs.exists(fs.join(cacheDir, "official", "b", "1.0.0"))).toBe(true)
    })
})
