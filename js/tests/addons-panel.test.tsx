// Addons — manager UI tests (#371): AddonRow presentational states +
// AddonsPanel/useAddons integration (WoW-style checklist, compat badge,
// Enable anyway, pin, rollback, disk meter, Update All, offline degrade).

import React from "react"
import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    click,
    getElement,
    elementExists,
    expectElement,
    auditLayout,
    advanceFrames,
    hover,
    type as typeText,
    getText,
} from "./framework"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { AddonRow, AddonsPanel } from "../src/settings"
import type { AddonRowAction } from "../src/settings"
import { deriveStatus } from "../src/addons"
import type {
    AddonDescriptor,
    AddonEntry,
    AddonInstallHandle,
    AddonManifest,
    AddonsController,
    InstallProgress,
    InstalledAddon,
} from "../src/addons"

// fixtures

const HASH = "a".repeat(64)
const GB = 1024 * 1024 * 1024

function descriptor(
    id: string,
    op: AddonDescriptor["op"],
    version: string,
    bytes: number,
    extra?: Partial<AddonDescriptor>,
): AddonDescriptor {
    return {
        id, name: `Model ${id}`, kind: "model", op, version, license: "MIT",
        builds: [{ platform: "mac", runtime: "coreml", totalBytes: bytes, files: [{ path: "model", url: "u", sha256: HASH, bytes }] }],
        ...extra,
    }
}

const MANIFEST: AddonManifest = {
    schema: 1,
    addons: [descriptor("birefnet-lite", "background-removal", "1.0.0", 114_000_000), descriptor("realesrgan", "upscale", "1.0.0", 67_000_000)],
}

function entryFor(id: string, installed?: InstalledAddon, manifest: AddonManifest = MANIFEST): AddonEntry {
    const d = manifest.addons.find(a => a.id === id)!
    return { descriptor: d, status: deriveStatus(d, installed), installed }
}

function installedRec(id: string, version: string, extra?: Partial<InstalledAddon>, manifest: AddonManifest = MANIFEST): InstalledAddon {
    const d = manifest.addons.find(a => a.id === id)!
    return {
        id, version, platform: "mac", runtime: "coreml", path: `/x/${id}`, bytes: d.builds[0].totalBytes,
        installedAt: 0, lastUsedAt: 0, descriptor: d, ...extra,
    }
}

// Synchronous in-memory controller: install emits progress then resolves +
// notifies, so the panel transitions to "installed" after the microtasks drain.
// Mirrors the manager's offline degrade: when the fetch fails, list() serves
// installed records from their descriptor snapshots, clamping a stale-snapshot
// "update-available" to "installed" (update needs the live registry).
// `holdInstalls` parks install() on an unresolved promise until
// releaseInstalls(), for in-flight UI states.
class FakeController implements AddonsController {
    readonly platform = "mac" as const
    readonly maxCacheBytes: number
    calls: string[] = []
    holdInstalls = false
    private releasers: Array<() => void> = []
    private installed = new Map<string, InstalledAddon>()
    private subs = new Set<(i: InstalledAddon[]) => void>()
    private fetched = false
    constructor(
        private failFetch = false,
        private manifest: AddonManifest = MANIFEST,
        maxCacheBytes: number = 8 * GB,
    ) {
        this.maxCacheBytes = maxCacheBytes
    }
    seed(rec: InstalledAddon): this {
        this.installed.set(rec.id, rec)
        return this
    }
    releaseInstalls(): void {
        const rs = this.releasers
        this.releasers = []
        rs.forEach(r => r())
    }
    async fetchRegistry(): Promise<AddonManifest> {
        if (this.failFetch) throw new Error("network down")
        this.fetched = true
        return this.manifest
    }
    list(): AddonEntry[] {
        if (!this.fetched) {
            return [...this.installed.values()]
                .filter(rec => rec.descriptor)
                .map(rec => {
                    const raw = deriveStatus(rec.descriptor!, rec)
                    const status = raw === "update-available" ? "installed" : raw
                    return { descriptor: rec.descriptor!, status, installed: rec }
                })
        }
        return this.manifest.addons.map(d => {
            const inst = this.installed.get(d.id)
            return { descriptor: d, status: deriveStatus(d, inst), installed: inst }
        })
    }
    async install(id: string, handle?: AddonInstallHandle): Promise<InstalledAddon> {
        this.calls.push(`install:${id}`)
        const d = this.manifest.addons.find(a => a.id === id)!
        const total = d.builds[0].totalBytes
        const fc = d.builds[0].files.length
        handle?.onProgress?.({ phase: "downloading", progress: 0.45, bytesDone: total * 0.5, bytesTotal: total, fileIndex: 0, fileCount: fc })
        handle?.onProgress?.({ phase: "installing", progress: 0.95, bytesDone: total, bytesTotal: total, fileIndex: 0, fileCount: fc })
        if (this.holdInstalls) {
            await new Promise<void>(resolve => this.releasers.push(resolve))
        }
        const prior = this.installed.get(id)
        const rec = installedRec(id, d.version, {
            pinned: prior?.pinned, enabled: prior?.enabled, abiOverride: prior?.abiOverride,
            previous: prior && prior.version !== d.version
                ? { version: prior.version, path: prior.path, installRoot: prior.path, bytes: prior.bytes, runtime: prior.runtime, platform: prior.platform }
                : prior?.previous,
        }, this.manifest)
        this.installed.set(id, rec)
        this.notify()
        handle?.onProgress?.({ phase: "installed", progress: 1, bytesDone: total, bytesTotal: total, fileIndex: 0, fileCount: fc })
        return rec
    }
    async remove(id: string): Promise<void> {
        this.calls.push(`remove:${id}`)
        this.installed.delete(id)
        this.notify()
    }
    async setPinned(id: string, pinned: boolean): Promise<void> {
        this.calls.push(`setPinned:${id}:${pinned}`)
        const rec = this.installed.get(id)
        if (rec) {
            rec.pinned = pinned
            this.notify()
        }
    }
    async setEnabled(id: string, enabled: boolean): Promise<void> {
        this.calls.push(`setEnabled:${id}:${enabled}`)
        const rec = this.installed.get(id)
        if (rec) {
            rec.enabled = enabled ? undefined : false
            this.notify()
        }
    }
    async enableAnyway(id: string): Promise<void> {
        this.calls.push(`enableAnyway:${id}`)
        const rec = this.installed.get(id)
        if (rec) {
            rec.abiOverride = true
            rec.dormantReason = undefined
            this.notify()
        }
    }
    async rollback(id: string): Promise<InstalledAddon | null> {
        this.calls.push(`rollback:${id}`)
        const rec = this.installed.get(id)
        if (!rec?.previous) return null
        const restored: InstalledAddon = {
            ...rec,
            version: rec.previous.version,
            bytes: rec.previous.bytes,
            previous: undefined,
        }
        this.installed.set(id, restored)
        this.notify()
        return restored
    }
    totalBytes(): number {
        let sum = 0
        for (const rec of this.installed.values()) sum += rec.bytes
        return sum
    }
    subscribe(cb: (i: InstalledAddon[]) => void) {
        this.subs.add(cb)
        return { unsubscribe: () => { this.subs.delete(cb) } }
    }
    private notify() {
        const snap = [...this.installed.values()]
        this.subs.forEach(cb => cb(snap))
    }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve()
        flushAll()
    }
}

// AddonRow (presentational)

let lastActions: AddonRowAction[] = []
function Row({ entry, progress }: { entry: AddonEntry; progress?: InstallProgress }) {
    lastActions = []
    return (
        <ThemeProvider theme={carbonTheme}>
            {/* TooltipProvider because the row's secondary actions are icon-only
                and carry their naming in the tooltip HUD. */}
            <TooltipProvider>
                <View testID="row-root" style={{ width: 700, height: 200 }}>
                    <AddonRow entry={entry} platform="mac" progress={progress} onAction={a => lastActions.push(a)} />
                </View>
            </TooltipProvider>
        </ThemeProvider>
    )
}

// The secondary actions dropped their text labels for icons, so the tooltip HUD
// is now the ONLY thing that names them. That makes the wiring load-bearing for
// discoverability rather than a nicety - if it silently stops resolving, the
// row becomes three unlabelled glyphs.
//
// It is also what the `primitives/` extraction bought: `components/` could not
// import `tooltip/` before without forming a module cycle.
describe("addons/AddonRow - icon actions are named by the tooltip HUD", () => {
    const PAST_DWELL = DWELL_DEFAULT_MS + 220

    function hoverTip(testID: string): string {
        hover(testID)
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        return getText("tooltip-title")
    }

    test("pin, roll back and remove each resolve their registry entry", () => {
        const rec = installedRec("birefnet-lite", "1.0.0")
        rec.previous = { version: "0.9.0", path: rec.path, installRoot: rec.path, bytes: rec.bytes, runtime: rec.runtime, platform: rec.platform }
        mountTestHarness(<Row entry={entryFor("birefnet-lite", rec)} />)
        advanceFrames(2)

        expect(hoverTip("addon-birefnet-lite-pin")).toBe("Pin version")
        expect(hoverTip("addon-birefnet-lite-rollback")).toBe("Roll back")
        expect(hoverTip("addon-birefnet-lite-remove")).toBe("Remove")
    })

    test("a pinned addon offers to unpin", () => {
        const rec = installedRec("birefnet-lite", "1.0.0", { pinned: true })
        mountTestHarness(<Row entry={entryFor("birefnet-lite", rec)} />)
        advanceFrames(2)
        expect(hoverTip("addon-birefnet-lite-pin")).toBe("Unpin version")
    })
})

describe("addons/AddonRow", () => {
    test("not-installed shows the enable switch as the install affordance", () => {
        mountTestHarness(<Row entry={entryFor("birefnet-lite")} />)
        expectElement("addon-birefnet-lite").toBeVisible()
        expectElement("addon-birefnet-lite-enable").toBeVisible()
        expectElement("addon-birefnet-lite-enable").toBeInsideOf("addon-birefnet-lite")
        // Install/Remove are secondary or absent; no bare Install button.
        expect(elementExists("addon-birefnet-lite-install")).toBe(false)
        expect(elementExists("addon-birefnet-lite-remove")).toBe(false)
        expect(auditLayout("addon-birefnet-lite").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("ticking a not-installed row dispatches install", () => {
        mountTestHarness(<Row entry={entryFor("realesrgan")} />)
        click("addon-realesrgan-enable")
        expect(lastActions).toHaveLength(1)
        expect(lastActions[0]).toMatchObject({ type: "install", id: "realesrgan" })
    })

    test("installed shows switch on + Pin + Remove; un-ticking dispatches disable", () => {
        mountTestHarness(<Row entry={entryFor("birefnet-lite", installedRec("birefnet-lite", "1.0.0"))} />)
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(getText("addon-birefnet-lite-debug-flags")).toBe("pinned:false enabled:true override:false")
        expectElement("addon-birefnet-lite-enable").toBeVisible()
        expectElement("addon-birefnet-lite-pin").toBeVisible()
        expectElement("addon-birefnet-lite-remove").toBeVisible()
        click("addon-birefnet-lite-enable")
        expect(lastActions[0]).toMatchObject({ type: "setEnabled", id: "birefnet-lite", enabled: false })
    })

    test("update-available renders from -> to versions, download size, changelog, and Update", () => {
        const manifest: AddonManifest = {
            schema: 1,
            addons: [descriptor("birefnet-lite", "background-removal", "1.1.0", 128 * 1024 * 1024, { changelog: "Sharper mattes" })],
        }
        const rec = installedRec("birefnet-lite", "1.0.0", {}, manifest)
        mountTestHarness(<Row entry={entryFor("birefnet-lite", rec, manifest)} />)
        expect(getText("addon-birefnet-lite-debug-status")).toBe("update-available")
        expectElement("addon-birefnet-lite-update").toBeVisible()
        expectElement("addon-birefnet-lite-remove").toBeVisible()
        const meta = getText("addon-birefnet-lite-debug-meta")
        expect(meta).toContain("v1.0.0 -> v1.1.0")
        expect(meta).toContain("update 128 MB")
        expect(meta).toContain("New: Sharper mattes")
    })

    test("downloading shows a progress bar + Cancel", () => {
        const progress: InstallProgress = { phase: "downloading", progress: 0.45, bytesDone: 5, bytesTotal: 10, fileIndex: 0, fileCount: 1 }
        mountTestHarness(<Row entry={entryFor("birefnet-lite")} progress={progress} />)
        expectElement("addon-birefnet-lite-progress").toBeVisible()
        expectElement("addon-birefnet-lite-cancel").toBeVisible()
        expect(getText("addon-birefnet-lite-debug-progress")).toBe("downloading:0.45")
        expect(auditLayout("addon-birefnet-lite").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Cancel press dispatches a cancel action", () => {
        const progress: InstallProgress = { phase: "downloading", progress: 0.2, bytesDone: 2, bytesTotal: 10, fileIndex: 0, fileCount: 1 }
        mountTestHarness(<Row entry={entryFor("realesrgan")} progress={progress} />)
        click("addon-realesrgan-cancel")
        expect(lastActions[0]).toMatchObject({ type: "cancel", id: "realesrgan" })
    })

    test("incompatible renders the compat badge + reason + Enable anyway", () => {
        const rec = installedRec("birefnet-lite", "1.0.0", {
            engines: { magerie: "^2" },
            dormantReason: "Needs a newer Magerie",
        })
        mountTestHarness(<Row entry={entryFor("birefnet-lite", rec)} />)
        expect(getText("addon-birefnet-lite-debug-status")).toBe("incompatible")
        expectElement("addon-birefnet-lite-badge").toBeVisible()
        expect(getText("addon-birefnet-lite-badge")).toBe("Needs a newer Magerie")
        expectElement("addon-birefnet-lite-badge").toMeetWCAG("AA")
        expectElement("addon-birefnet-lite-enable-anyway").toBeVisible()
        expectElement("addon-birefnet-lite-remove").toBeVisible()
        click("addon-birefnet-lite-enable-anyway")
        expect(lastActions[0]).toMatchObject({ type: "enableAnyway", id: "birefnet-lite" })
        expect(auditLayout("addon-birefnet-lite").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("an active override is badged in the meta line (override lifecycle copy)", () => {
        const rec = installedRec("birefnet-lite", "1.0.0", {
            engines: { magerie: "^2" },
            abiOverride: true,
        })
        mountTestHarness(<Row entry={entryFor("birefnet-lite", rec)} />)
        // Override suppresses the dormancy gate: the row reads installed, badged.
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("override:true")
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("Compatibility override on")
    })

    test("yanked renders the withdrawn badge", () => {
        const manifest: AddonManifest = {
            schema: 1,
            addons: [descriptor("birefnet-lite", "background-removal", "1.0.0", 114_000_000, { yanked: true })],
        }
        const rec = installedRec("birefnet-lite", "1.0.0", {}, manifest)
        mountTestHarness(<Row entry={entryFor("birefnet-lite", rec, manifest)} />)
        expect(getText("addon-birefnet-lite-debug-status")).toBe("yanked")
        expectElement("addon-birefnet-lite-badge").toBeVisible()
        expect(getText("addon-birefnet-lite-badge")).toBe("Version withdrawn")
    })

    test("a not-installed addon needing a newer host is not installable", () => {
        const manifest: AddonManifest = {
            schema: 1,
            addons: [descriptor("future-model", "inpaint", "1.0.0", 50_000_000, { engines: { magerie: "^99" } })],
        }
        mountTestHarness(<Row entry={entryFor("future-model", undefined, manifest)} />)
        expectElement("addon-future-model-badge").toBeVisible()
        expect(getText("addon-future-model-badge")).toBe("Needs a newer Magerie")
        expect(elementExists("addon-future-model-enable")).toBe(false)
        expect(elementExists("addon-future-model-install")).toBe(false)
    })

    test("Roll back shows only when a previous version exists", () => {
        const noPrev = installedRec("birefnet-lite", "1.0.0")
        mountTestHarness(<Row entry={entryFor("birefnet-lite", noPrev)} />)
        expect(elementExists("addon-birefnet-lite-rollback")).toBe(false)

        const withPrev = installedRec("birefnet-lite", "1.0.0", {
            previous: { version: "0.9.0", path: "/t", installRoot: "/t", bytes: 100_000_000, runtime: "coreml", platform: "mac" },
        })
        mountTestHarness(<Row entry={entryFor("birefnet-lite", withPrev)} />)
        expectElement("addon-birefnet-lite-rollback").toBeVisible()
        click("addon-birefnet-lite-rollback")
        expect(lastActions[0]).toMatchObject({ type: "rollback", id: "birefnet-lite" })
    })

    test("pinned row is visually distinguished + badged in the meta line", () => {
        mountTestHarness(<Row entry={entryFor("birefnet-lite", installedRec("birefnet-lite", "1.0.0", { pinned: true }))} />)
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("pinned:true")
        expectElement("addon-birefnet-lite-frame").toHaveStyle({ backgroundColor: carbonTheme.colors.backgroundSecondary })
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("Pinned")
        click("addon-birefnet-lite-pin")
        expect(lastActions[0]).toMatchObject({ type: "setPinned", id: "birefnet-lite", pinned: false })
    })
})

// AddonsPanel + useAddons

function Panel({ controller, width = 760, height = 640 }: { controller: AddonsController; width?: number; height?: number }) {
    return (
        <ThemeProvider theme={carbonTheme}>
            <View style={{ width, height }}>
                <AddonsPanel controller={controller} />
            </View>
        </ThemeProvider>
    )
}

describe("addons/AddonsPanel", () => {
    test("lists registry entries after load", async () => {
        mountTestHarness(<Panel controller={new FakeController()} />)
        await settle()
        expectElement("addons-panel").toBeVisible()
        expectElement("addon-birefnet-lite").toBeVisible()
        expectElement("addon-realesrgan").toBeVisible()
        expectElement("addon-birefnet-lite-enable").toBeVisible()
        expect(auditLayout("addons-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("tick installs; un-tick disables but keeps the files; re-tick re-enables", async () => {
        const controller = new FakeController()
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("not-installed")

        click("addon-birefnet-lite-enable")
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("enabled:true")

        click("addon-birefnet-lite-enable")
        await settle()
        expect(controller.calls).toContain("setEnabled:birefnet-lite:false")
        // Disabled, NOT removed: still installed on disk.
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("enabled:false")

        click("addon-birefnet-lite-enable")
        await settle()
        expect(controller.calls).toContain("setEnabled:birefnet-lite:true")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("enabled:true")
    })

    test("Remove confirms inline on the row, then deletes", async () => {
        const controller = new FakeController().seed(installedRec("birefnet-lite", "1.0.0"))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        click("addon-birefnet-lite-remove")
        await settle()
        expectElement("addon-birefnet-lite-remove-confirm").toBeVisible()
        expect(controller.calls).not.toContain("remove:birefnet-lite")
        click("addon-birefnet-lite-remove-confirm")
        await settle()
        expect(controller.calls).toContain("remove:birefnet-lite")
        expect(getText("addon-birefnet-lite-debug-status")).toBe("not-installed")
    })

    test("Keep dismisses the remove confirm without deleting", async () => {
        const controller = new FakeController().seed(installedRec("birefnet-lite", "1.0.0"))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        click("addon-birefnet-lite-remove")
        await settle()
        expectElement("addon-birefnet-lite-remove-keep").toBeVisible()
        click("addon-birefnet-lite-remove-keep")
        await settle()
        expect(elementExists("addon-birefnet-lite-remove-confirm")).toBe(false)
        expect(controller.calls).not.toContain("remove:birefnet-lite")
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
    })

    test("Enable anyway flips an incompatible row to enabled", async () => {
        const controller = new FakeController().seed(installedRec("birefnet-lite", "1.0.0", {
            engines: { magerie: "^2" },
            dormantReason: "Needs a newer Magerie",
        }))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("incompatible")
        click("addon-birefnet-lite-enable-anyway")
        await settle()
        expect(controller.calls).toContain("enableAnyway:birefnet-lite")
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("enabled:true")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("override:true")
    })

    test("pin toggle reaches the controller and highlights the row", async () => {
        const controller = new FakeController().seed(installedRec("birefnet-lite", "1.0.0"))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        click("addon-birefnet-lite-pin")
        await settle()
        expect(controller.calls).toContain("setPinned:birefnet-lite:true")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("pinned:true")
        expectElement("addon-birefnet-lite-frame").toHaveStyle({ backgroundColor: carbonTheme.colors.backgroundSecondary })
    })

    test("rollback restores the prior version", async () => {
        const controller = new FakeController().seed(installedRec("birefnet-lite", "1.0.0", {
            previous: { version: "0.9.0", path: "/t", installRoot: "/t", bytes: 100_000_000, runtime: "coreml", platform: "mac" },
        }))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expectElement("addon-birefnet-lite-rollback").toBeVisible()
        click("addon-birefnet-lite-rollback")
        await settle()
        expect(controller.calls).toContain("rollback:birefnet-lite")
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("v0.9.0")
        // Rollback consumed the trash slot; the affordance goes away.
        expect(elementExists("addon-birefnet-lite-rollback")).toBe(false)
    })

    test("offline still lists locally-known addons with controls, non-alarming copy", async () => {
        const controller = new FakeController(true).seed(installedRec("birefnet-lite", "1.0.0"))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        // Not the hard error body: the inline offline notice + the local rows.
        expect(elementExists("addons-panel-error")).toBe(false)
        expectElement("addons-panel-offline").toBeVisible()
        expectElement("addons-panel-offline").toMeetWCAG("AA")
        expectElement("addons-panel-retry").toBeVisible()
        expectElement("addon-birefnet-lite").toBeVisible()
        expectElement("addon-birefnet-lite-enable").toBeVisible()
        expectElement("addon-birefnet-lite-remove").toBeVisible()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
    })

    test("offline with nothing installed shows the soft empty state + Retry", async () => {
        mountTestHarness(<Panel controller={new FakeController(true)} />)
        await settle()
        expectElement("addons-panel-error").toBeVisible()
        expectElement("addons-panel-retry").toBeVisible()
    })

    test("disk meter reflects total vs cap with pinned called out", async () => {
        const controller = new FakeController(false, MANIFEST, 8 * GB)
            .seed(installedRec("birefnet-lite", "1.0.0", { pinned: true }))
            .seed(installedRec("realesrgan", "1.0.0"))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expectElement("addons-panel-disk-meter").toBeVisible()
        // Binary units: 181,000,000 B ~ 173 MB; the 114,000,000 B pin ~ 109 MB.
        const label = getText("addons-panel-disk-meter-label")
        expect(label).toContain("173 MB of 8.0 GB used")
        expect(label).toContain("109 MB pinned")
        expectElement("addons-panel-disk-meter-label").toMeetWCAG("AA")
        expect(auditLayout("addons-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Update All updates compat-eligible entries only", async () => {
        const manifest: AddonManifest = {
            schema: 1,
            addons: [
                descriptor("birefnet-lite", "background-removal", "1.1.0", 120_000_000),
                // Registry version needs a newer host: Update All must skip it.
                descriptor("realesrgan", "upscale", "2.0.0", 70_000_000, { engines: { magerie: "^99" } }),
            ],
        }
        const controller = new FakeController(false, manifest)
            .seed(installedRec("birefnet-lite", "1.0.0", {}, manifest))
            .seed(installedRec("realesrgan", "1.0.0", {}, manifest))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expectElement("addons-panel-update-all").toBeVisible()
        // The blocked row explains itself instead of offering Update.
        expect(elementExists("addon-realesrgan-update")).toBe(false)
        expect(getText("addon-realesrgan-debug-meta")).toContain("Update needs a newer Magerie")

        click("addons-panel-update-all")
        await settle()
        expect(controller.calls).toContain("install:birefnet-lite")
        expect(controller.calls).not.toContain("install:realesrgan")
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("v1.1.0")
    })

    test("Update hidden when the new version has no build for this platform", async () => {
        const d = descriptor("birefnet-lite", "background-removal", "1.1.0", 50_000_000)
        d.builds[0].platform = "windows" // new version dropped the mac build
        const manifest: AddonManifest = { schema: 1, addons: [d] }
        const controller = new FakeController(false, manifest)
            .seed(installedRec("birefnet-lite", "1.0.0", {}, manifest))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("update-available")
        expect(elementExists("addon-birefnet-lite-update")).toBe(false)
        expect(elementExists("addons-panel-update-all")).toBe(false)
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("Update not available on this platform")
    })

    test("Update All can't double-fire while its batch runs", async () => {
        const manifest: AddonManifest = {
            schema: 1,
            addons: [descriptor("birefnet-lite", "background-removal", "1.1.0", 128 * 1024 * 1024)],
        }
        const controller = new FakeController(false, manifest)
            .seed(installedRec("birefnet-lite", "1.0.0", {}, manifest))
        controller.holdInstalls = true
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        click("addons-panel-update-all")
        await settle()
        // Batch in flight: a second click (button disabled + hook in-flight
        // guard) must not start a second install.
        click("addons-panel-update-all")
        await settle()
        expect(controller.calls.filter(c => c === "install:birefnet-lite")).toHaveLength(1)
        controller.releaseInstalls()
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("v1.1.0")
    })

    test("Update preserves pin + disabled state (the WoW footgun)", async () => {
        const manifest: AddonManifest = {
            schema: 1,
            addons: [descriptor("birefnet-lite", "background-removal", "1.1.0", 128 * 1024 * 1024)],
        }
        const controller = new FakeController(false, manifest)
            .seed(installedRec("birefnet-lite", "1.0.0", { pinned: true, enabled: false }, manifest))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("update-available")
        click("addon-birefnet-lite-update")
        await settle()
        expect(getText("addon-birefnet-lite-debug-meta")).toContain("v1.1.0")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("pinned:true")
        expect(getText("addon-birefnet-lite-debug-flags")).toContain("enabled:false")
        expectElement("addon-birefnet-lite-frame").toHaveStyle({ backgroundColor: carbonTheme.colors.backgroundSecondary })
    })

    test("offline never offers Update (stale snapshot clamps to installed)", async () => {
        // Snapshot descriptor is v1.1.0 (e.g. after a rollback) but the install
        // is v1.0.0 and the registry is unreachable: update is impossible, so
        // the row must read installed, with no Update / Update All.
        const manifest: AddonManifest = {
            schema: 1,
            addons: [descriptor("birefnet-lite", "background-removal", "1.1.0", 128 * 1024 * 1024)],
        }
        const controller = new FakeController(true, manifest)
            .seed(installedRec("birefnet-lite", "1.0.0", {}, manifest))
        mountTestHarness(<Panel controller={controller} />)
        await settle()
        expect(getText("addon-birefnet-lite-debug-status")).toBe("installed")
        expect(elementExists("addon-birefnet-lite-update")).toBe(false)
        expect(elementExists("addons-panel-update-all")).toBe(false)
    })

    test("worst-case rows fit the real settings content width (475px)", async () => {
        // 760 modal - 220 sidebar - 1 divider - 2x32 content padding = 475px for
        // the panel; the SettingsRow control column is ~217px. The busiest rows:
        // update-available + previous + pinned, and an incompatible dormant row.
        const manifest: AddonManifest = {
            schema: 1,
            addons: [
                descriptor("birefnet-lite", "background-removal", "1.1.0", 128 * 1024 * 1024, { changelog: "Sharper mattes" }),
                descriptor("realesrgan", "upscale", "1.0.0", 67_000_000),
            ],
        }
        const controller = new FakeController(false, manifest)
            .seed(installedRec("birefnet-lite", "1.0.0", {
                pinned: true,
                previous: { version: "0.9.0", path: "/t", installRoot: "/t", bytes: 100_000_000, runtime: "coreml", platform: "mac" },
            }, manifest))
            .seed(installedRec("realesrgan", "1.0.0", {
                engines: { magerie: "^2" },
                dormantReason: "Needs a newer Magerie",
            }, manifest))
        mountTestHarness(<Panel controller={controller} width={475} height={900} />)
        await settle()
        expect(auditLayout("addons-panel").filter(i => i.severity === "error")).toHaveLength(0)
        for (const tid of ["update", "enable", "pin", "rollback", "remove"]) {
            expectElement(`addon-birefnet-lite-${tid}`).toBeVisible()
            expectElement(`addon-birefnet-lite-${tid}`).toBeInsideOf("addon-birefnet-lite-frame")
        }
        expectElement("addon-realesrgan-badge").toBeVisible()
        expectElement("addon-realesrgan-enable-anyway").toBeVisible()
        expectElement("addon-realesrgan-enable-anyway").toBeInsideOf("addon-realesrgan-frame")
    })

    test("search appears above the threshold and filters rows", async () => {
        const many: AddonManifest = {
            schema: 1,
            addons: Array.from({ length: 8 }, (_, i) =>
                descriptor(`model-${i}`, i % 2 === 0 ? "upscale" : "inpaint", "1.0.0", 10_000_000)),
        }
        mountTestHarness(<Panel controller={new FakeController(false, many)} />)
        await settle()
        expectElement("addons-panel-search").toBeVisible()
        typeText("addons-panel-search-input", "model-3")
        await settle()
        expect(elementExists("addon-model-3")).toBe(true)
        expect(elementExists("addon-model-0")).toBe(false)
    })

    test("search stays hidden below the threshold", async () => {
        mountTestHarness(<Panel controller={new FakeController()} />)
        await settle()
        expect(elementExists("addons-panel-search")).toBe(false)
    })
})
