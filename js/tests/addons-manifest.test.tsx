// Addons — registry manifest parse/validate/version tests (pure, no I/O).

import { describe, test, expect } from "./framework"
import {
    parseAddonManifest,
    selectBuild,
    compareVersions,
    deriveStatus,
} from "../src/addons"
import type { AddonDescriptor, InstalledAddon } from "../src/addons"

const HASH = "a".repeat(64)

function validManifestText(): string {
    return JSON.stringify({
        schema: 1,
        publishedAt: "2026-06-16T00:00:00Z",
        addons: [
            {
                id: "birefnet-lite",
                name: "Background Removal (Fast)",
                kind: "model",
                op: "background-removal",
                version: "1.2.0",
                license: "MIT",
                builds: [
                    {
                        platform: "mac",
                        runtime: "coreml",
                        totalBytes: 1000,
                        files: [{ path: "model.mlpackage", url: "https://x/m", sha256: HASH, bytes: 1000 }],
                    },
                    {
                        platform: "windows",
                        runtime: "onnx",
                        totalBytes: 1000,
                        files: [{ path: "model.onnx", url: "https://x/o", sha256: HASH, bytes: 1000 }],
                    },
                ],
            },
        ],
    })
}

describe("addons/manifest parse", () => {
    test("parses a valid manifest", () => {
        const r = parseAddonManifest(validManifestText())
        expect(r.ok).toBe(true)
        if (r.ok) {
            expect(r.manifest.schema).toBe(1)
            expect(r.manifest.addons).toHaveLength(1)
            expect(r.manifest.addons[0].id).toBe("birefnet-lite")
        }
    })

    test("rejects invalid JSON", () => {
        const r = parseAddonManifest("{not json")
        expect(r.ok).toBe(false)
    })

    test("rejects missing schema (unreadable envelope)", () => {
        const r = parseAddonManifest(JSON.stringify({ addons: [] }))
        expect(r.ok).toBe(false)
    })

    test("rejects a missing addons array (unreadable envelope)", () => {
        const r = parseAddonManifest(JSON.stringify({ schema: 1 }))
        expect(r.ok).toBe(false)
    })

    // #365 axis A: forward-compatible. A newer schema is tolerated — we read the
    // addons we understand rather than rejecting the whole registry.
    test("tolerates a newer schema, reading known addons", () => {
        const m = JSON.parse(validManifestText())
        m.schema = 99
        const r = parseAddonManifest(JSON.stringify(m))
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons).toHaveLength(1)
    })

    // Build a 2-addon manifest so degrade can be observed (the bad one drops, the
    // good one survives) rather than collapsing to an empty registry.
    function twoAddonManifest(): Record<string, unknown> {
        const m = JSON.parse(validManifestText())
        const second = JSON.parse(JSON.stringify(m.addons[0]))
        second.id = "esrgan-upscale"
        second.op = "upscale"
        m.addons.push(second)
        return m
    }

    test("skips a malformed addon (bad op), keeps the rest", () => {
        const m = twoAddonManifest()
        ;(m.addons as Record<string, unknown>[])[0].op = "teleport"
        const r = parseAddonManifest(JSON.stringify(m))
        expect(r.ok).toBe(true)
        if (r.ok) {
            expect(r.manifest.addons).toHaveLength(1)
            expect(r.manifest.addons[0].id).toBe("esrgan-upscale")
        }
    })

    test("skips a wrong-length sha256, keeps the rest", () => {
        const m = twoAddonManifest()
        const a0 = (m.addons as { builds: { files: { sha256: string }[] }[] }[])[0]
        a0.builds[0].files[0].sha256 = "deadbeef"
        const r = parseAddonManifest(JSON.stringify(m))
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons.map(a => a.id)).toEqual(["esrgan-upscale"])
    })

    test("skips an addon whose build has no files, keeps the rest", () => {
        const m = twoAddonManifest()
        ;(m.addons as { builds: { files: unknown[] }[] }[])[0].builds[0].files = []
        const r = parseAddonManifest(JSON.stringify(m))
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons.map(a => a.id)).toEqual(["esrgan-upscale"])
    })

    test("skips a duplicate addon id (keeps the first)", () => {
        const m = JSON.parse(validManifestText())
        m.addons.push(JSON.parse(JSON.stringify(m.addons[0])))
        const r = parseAddonManifest(JSON.stringify(m))
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons).toHaveLength(1)
    })
})

describe("addons/manifest version + selection", () => {
    test("compareVersions orders correctly (SemVer)", () => {
        expect(compareVersions("1.0.0", "1.0.1")).toBe(-1)
        expect(compareVersions("1.0.1", "1.0.0")).toBe(1)
        expect(compareVersions("2.0.0", "1.9.0")).toBe(1)
        expect(compareVersions("1.0.0", "1.0.0")).toBe(0)
        // Prerelease orders below its release (the dotted-numeric impl missed this).
        expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(-1)
        expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBe(-1)
    })

    test("selectBuild picks the platform build", () => {
        const r = parseAddonManifest(validManifestText())
        if (!r.ok) throw new Error("expected ok")
        const d = r.manifest.addons[0]
        expect(selectBuild(d, "mac")?.runtime).toBe("coreml")
        expect(selectBuild(d, "windows")?.runtime).toBe("onnx")
    })

    test("selectBuild returns undefined for a missing platform", () => {
        const d: AddonDescriptor = {
            id: "x", name: "X", kind: "model", op: "upscale", version: "1.0.0", license: "BSD-3-Clause",
            builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1, files: [{ path: "a", url: "u", sha256: HASH, bytes: 1 }] }],
        }
        expect(selectBuild(d, "windows")).toBeUndefined()
    })

    test("deriveStatus reflects install state", () => {
        const r = parseAddonManifest(validManifestText())
        if (!r.ok) throw new Error("expected ok")
        const d = r.manifest.addons[0] // version 1.2.0
        expect(deriveStatus(d, undefined)).toBe("not-installed")
        const same: InstalledAddon = { id: d.id, version: "1.2.0", platform: "mac", runtime: "coreml", path: "/x", bytes: 1, installedAt: 0, lastUsedAt: 0 }
        expect(deriveStatus(d, same)).toBe("installed")
        const older: InstalledAddon = { ...same, version: "1.1.0" }
        expect(deriveStatus(d, older)).toBe("update-available")
    })
})
