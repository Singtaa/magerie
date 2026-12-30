// Addons that are for one kind of computer (`platforms`), and addons that turn
// on a feature in place of adding a node (`kind: "feature"`): who sees them,
// when the feature is ready, and how its files are let go of before they go.

import { describeIf, test, expect, afterEach, mountTestHarness, click, expectElement, auditLayout, settle, getText, stubNative } from "./framework"
import React from "react"
import { AddonInUseError, parseAddonManifest, isForPlatform, mkdirp } from "../src/addons"
import type { AddonDescriptor } from "../src/addons"
import { AddonsPanel } from "../src/settings"
import { KNOWN_ADDONS, nodeRegistry } from "../src/nodes"
import { hasNativeFS } from "../src/fs"
import { SPEECH_ID, speechDescriptor, speechManager, thrown } from "./speech-addon-fixture"

const NATIVE = hasNativeFS() && !!magerie.crypto

function model(platforms?: unknown): Record<string, unknown> {
    const { feature: _f, platforms: _p, ...rest } = speechDescriptor()
    return { ...rest, id: "test-model", kind: "model", op: "upscale", ...(platforms === undefined ? {} : { platforms }) }
}
function windowsModel(id: string): AddonDescriptor {
    return { ...(model() as unknown as AddonDescriptor), id }
}
function idsOf(addons: unknown[]): string[] {
    const r = parseAddonManifest(JSON.stringify({ schema: 1, addons }))
    return r.ok ? r.manifest.addons.map((a) => a.id) : [`error: ${r.error}`]
}

describeIf(NATIVE, "addons: an entry's computers and its feature", () => {
    test("a feature addon needs a feature this app knows; a model still needs its op", () => {
        expect(idsOf([speechDescriptor(), model()])).toEqual([SPEECH_ID, "test-model"])
        expect(idsOf([{ ...speechDescriptor(), feature: "telepathy" }, model()])).toEqual(["test-model"])
        expect(idsOf([{ ...speechDescriptor(), feature: undefined }, model()])).toEqual(["test-model"])
        expect(idsOf([{ ...model(), op: undefined }, speechDescriptor()])).toEqual([SPEECH_ID])
    })

    test("a badly formed platforms skips the entry; a name from a later app only hides it", () => {
        for (const bad of [[], "windows", [1], [""], null]) expect(idsOf([model(bad), speechDescriptor()])).toEqual([SPEECH_ID])
        expect(idsOf([model(["linux"])])).toEqual(["test-model"])
        expect(isForPlatform(model(["linux"]) as unknown as AddonDescriptor, "windows")).toBe(false)
        expect(isForPlatform(model() as unknown as AddonDescriptor, "mac")).toBe(true)
    })

    test("an app from before this skips the entry and keeps the rest", () => {
        // The checks 0.1.17 to 0.1.36 make first, as they made them; then 0.1.37's, which has no Voice Notes.
        const old = (d: Record<string, unknown>) => d.kind === "model" && ["background-removal", "upscale", "selection", "inpaint"].includes(d.op as string)
        const entries = [speechDescriptor() as unknown as Record<string, unknown>, model()]
        expect(entries.filter(old).map((d) => d.id)).toEqual(["test-model"])
        const one37 = (d: Record<string, unknown>) => (d.kind === "feature" ? d.feature === "speech" : old(d))
        expect(entries.filter(one37).map((d) => d.id)).toEqual(["test-model"])
    })
})

describeIf(NATIVE, "addons: listed only on the computer it is for", () => {
    const drops: Array<() => Promise<unknown>> = []
    afterEach(async () => { while (drops.length) await drops.pop()!() })

    test("a Mac never lists the Windows addon, online or offline, and will not install it", async () => {
        const mac = speechManager({ platform: "mac", addons: [speechDescriptor(), model() as unknown as AddonDescriptor] })
        drops.push(mac.drop)
        await mac.manager.fetchRegistry()
        expect(mac.manager.list().map((e) => e.descriptor.id)).toEqual(["test-model"])
        expect(await thrown(() => mac.manager.install(SPEECH_ID))).toContain("not for platform")
        expect(mac.net.fetches).toBe(0)

        const win = speechManager()
        drops.push(win.drop)
        await win.manager.fetchRegistry()
        expect(win.manager.list().map((e) => `${e.descriptor.id} ${e.status}`)).toEqual([`${SPEECH_ID} not-installed`])
        await win.manager.install(SPEECH_ID)
        // Another run, no registry: known from what is installed.
        const offline = speechManager({ cacheDir: win.cacheDir })
        await offline.manager.ensureLoaded()
        expect(offline.manager.list().map((e) => e.status)).toEqual(["installed"])
        // That folder on a Mac: still hidden.
        const moved = speechManager({ cacheDir: win.cacheDir, platform: "mac" })
        await moved.manager.ensureLoaded()
        expect(moved.manager.list()).toEqual([])
    })

    test("it adds no node", async () => {
        const before = nodeRegistry.getAll().length
        const win = speechManager()
        drops.push(win.drop)
        await win.manager.fetchRegistry()
        await win.manager.install(SPEECH_ID)
        expect(KNOWN_ADDONS.some((a) => a.id === SPEECH_ID)).toBe(false)
        expect(nodeRegistry.getAll().length).toBe(before)
    })

    test("Settings shows it on Windows with its switch, and not on a Mac", async () => {
        const win = speechManager()
        drops.push(win.drop)
        mountTestHarness(<AddonsPanel controller={win.manager} />)
        await settle("the row", () => magerie.findElementByTestId(`addon-${SPEECH_ID}-enable`) != null)
        expect(getText(`addon-${SPEECH_ID}-debug-meta`)).toContain("Speech for Voice Notes")
        expectElement(`addon-${SPEECH_ID}-frame`).toBeVisible()
        expect(auditLayout("addons-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        expect(getText("addons-panel-section-description")).toContain("upscale, Voice Notes, and more")
        const next = `addon-${SPEECH_ID}-next`
        expect(magerie.findElementByTestId(next) == null, "nothing to say before it is on").toBe(true)
        click(`addon-${SPEECH_ID}-enable`)
        await settle("installed and on", () => win.manager.isFeatureReady("voice-notes"))
        await settle("the row says so", () => getText(`addon-${SPEECH_ID}-debug-flags`).includes("enabled:true"))
        // On: what to do with it, for who has never seen Voice Notes.
        await settle("what is next", () => magerie.findElementByTestId(next) != null)
        expect(getText(next)).toBe("Voice Notes is ready. Close Settings and move the pointer to the bottom left of the board: its mic button shows up there.")
        expectElement(next).toBeVisible()
        expectElement(next).toMeetWCAG("AA")
        expectElement(next).toBeInsideOf(`addon-${SPEECH_ID}-frame`)
        expect(auditLayout("addons-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        click(`addon-${SPEECH_ID}-enable`)
        await settle("off", () => !win.manager.isFeatureReady("voice-notes"))
        await settle("the line is gone with it", () => magerie.findElementByTestId(next) == null)
        expect(win.manager.installedList().length).toBe(1)

        const mac = speechManager({ platform: "mac", addons: [speechDescriptor(), model() as unknown as AddonDescriptor] })
        drops.push(mac.drop)
        mountTestHarness(<AddonsPanel controller={mac.manager} />)
        await settle("the Mac's list", () => magerie.findElementByTestId("addon-test-model-frame") != null)
        expect(magerie.findElementByTestId(`addon-${SPEECH_ID}-frame`) == null).toBe(true)
    })
})

describeIf(NATIVE, "addons: is the feature ready, and who is told", () => {
    const drops: Array<() => Promise<unknown>> = []
    afterEach(async () => { while (drops.length) await drops.pop()!() })
    async function installed(opts: Parameters<typeof speechManager>[0] = {}) {
        const s = speechManager(opts)
        drops.push(s.drop)
        await s.manager.fetchRegistry()
        const told: boolean[] = []
        s.manager.watchFeature("voice-notes", { changed: (r) => { told.push(r) } })
        await s.manager.install(SPEECH_ID)
        return { ...s, told }
    }

    test("installed, off, on, removed: told once each, only when the answer changes", async () => {
        const { manager, told } = await installed()
        expect(told).toEqual([true])
        await manager.setEnabled(SPEECH_ID, false)
        await manager.setPinned(SPEECH_ID, true)
        expect(told).toEqual([true, false])
        await manager.setEnabled(SPEECH_ID, true)
        await manager.remove(SPEECH_ID)
        expect(told).toEqual([true, false, true, false])
        expect(manager.isFeatureReady("voice-notes")).toBe(false)
    })

    test("while it downloads, and after a damaged download, it is not ready", async () => {
        const s = speechManager()
        drops.push(s.drop)
        await s.manager.fetchRegistry()
        let go = () => {}
        s.net.gate = new Promise((r) => { go = r })
        s.net.corrupt = true
        const failed = thrown(() => s.manager.install(SPEECH_ID))
        await settle("the download runs", () => s.net.fetches === 1)
        expect(s.manager.isFeatureReady("voice-notes")).toBe(false)
        go()
        expect(await failed).toContain("hash mismatch")
        expect(s.manager.isFeatureReady("voice-notes")).toBe(false)
        expect(s.manager.list()[0].status).toBe("not-installed")
    })

    test("a file missing at the next launch: not ready, shown as not installed, and the switch puts it back", async () => {
        const first = await installed()
        const path = first.fs.join(first.manager.installedList()[0].path, "model.onnx")
        expect((await first.fs.writeFile(path, "short")).ok).toBe(true)
        const next = speechManager({ cacheDir: first.cacheDir })
        await next.manager.ensureLoaded()
        await next.manager.fetchRegistry()
        expect(next.manager.isFeatureReady("voice-notes")).toBe(false)
        expect(next.manager.list()[0].status).toBe("not-installed")
        await next.manager.install(SPEECH_ID)
        expect(next.manager.isFeatureReady("voice-notes")).toBe(true)
        expect(next.manager.list()[0].status).toBe("installed")
    })

    test("a check for updates leaves its user alone; the update asks once the new files are here", async () => {
        const { manager, registry, net, told } = await installed()
        const asked: number[] = []
        manager.watchFeature("voice-notes", { letGo: () => { asked.push(net.fetches) } })
        registry.addons = [speechDescriptor("1.1.0")]
        await manager.fetchRegistry()
        expect(manager.list()[0].status).toBe("update-available")
        expect(asked).toEqual([])
        net.corrupt = true
        expect(await thrown(() => manager.install(SPEECH_ID))).toContain("hash mismatch")
        // The damaged update changed nothing: still 1.0.0, still ready.
        expect(asked).toEqual([])
        expect(told).toEqual([true])
        net.corrupt = false
        await manager.install(SPEECH_ID)
        expect(asked).toEqual([3])
        expect(told).toEqual([true, false, true])
        expect(manager.installedList()[0].version).toBe("1.1.0")
        await manager.rollback(SPEECH_ID)
        expect(asked.length).toBe(2)
        expect(manager.installedList()[0].version).toBe("1.0.0")
        expect(manager.isFeatureReady("voice-notes")).toBe(true)
    })

    test("files never let go of: remove, update and rollback stop in time, say so, and leave it whole", async () => {
        const { manager, registry, fs } = await installed({ letGoMs: 60 })
        registry.addons = [speechDescriptor("1.1.0")]
        await manager.fetchRegistry()
        await manager.install(SPEECH_ID)
        const before = JSON.stringify(manager.installedList()[0])
        const hold = manager.watchFeature("voice-notes", { letGo: () => new Promise<void>(() => {}) })
        const inUse = new AddonInUseError().message
        expect(await thrown(() => manager.remove(SPEECH_ID))).toBe(inUse)
        expect(await thrown(() => manager.rollback(SPEECH_ID))).toBe(inUse)
        expect(await thrown(() => manager.install(SPEECH_ID))).toBe(inUse)
        expect(JSON.stringify(manager.installedList()[0])).toBe(before)
        expect(await fs.exists(fs.join(manager.installedList()[0].path, "model.onnx"))).toBe(true)
        expect(manager.isFeatureReady("voice-notes")).toBe(true)
        // Let go of: it goes, files and all.
        hold.unsubscribe()
        const dir = manager.installedList()[0].path
        await manager.remove(SPEECH_ID)
        expect(await fs.exists(dir)).toBe(false)
        expect(manager.isFeatureReady("voice-notes")).toBe(false)
    })

    test("an update stopped half way by a leftover folder in use puts the version before back, its rollback too", async () => {
        const { manager, registry, fs } = await installed()
        registry.addons = [speechDescriptor("1.1.0")]
        await manager.fetchRegistry()
        await manager.install(SPEECH_ID)
        // A folder already where 1.2.0 goes, which will not move.
        registry.addons = [speechDescriptor("1.2.0")]
        await manager.fetchRegistry()
        const before = manager.installedList()[0]
        const leftover = fs.join(fs.dirname(before.path), "1.2.0")
        await mkdirp(fs, leftover)
        const rename = fs.rename.bind(fs)
        const stuck = stubNative(fs, "rename", async (from: string, to: string) =>
            from === leftover ? { ok: false, error: { code: "PERMISSION", message: "in use", path: from } } : rename(from, to))
        expect(await thrown(() => manager.install(SPEECH_ID))).toBe(new AddonInUseError().message)
        const after = manager.installedList()[0]
        expect(after.version).toBe("1.1.0")
        expect(await fs.exists(fs.join(after.path, "model.onnx"))).toBe(true)
        expect(manager.isFeatureReady("voice-notes")).toBe(true)
        stuck()
        expect((await manager.rollback(SPEECH_ID))?.version).toBe("1.0.0")
        expect(manager.isFeatureReady("voice-notes")).toBe(true)
    })

    test("the clean-up skips a feature in use and asks nobody to stop; idle, it may take it", async () => {
        const s = speechManager({ addons: [speechDescriptor(), windowsModel("other-a"), windowsModel("other-b")], maxCacheBytes: 900 })
        drops.push(s.drop)
        await s.manager.fetchRegistry()
        await s.manager.install(SPEECH_ID)
        const told: string[] = []
        let busy = true
        s.manager.watchFeature("voice-notes", { inUse: () => busy, letGo: () => { told.push("let go") }, changed: (r) => { told.push(`ready ${r}`) } })
        await s.manager.install("other-a")
        await s.manager.setPinned("other-a", true)
        // Over the cap, with speech the least recently used.
        await s.manager.install("other-b")
        const ids = () => s.manager.installedList().map((r) => r.id).sort()
        expect(told).toEqual([])
        expect(ids()).toEqual(["other-a", "other-b", SPEECH_ID])
        busy = false
        await s.manager.setPinned(SPEECH_ID, false)
        await s.manager.install("other-b")
        expect(told).toEqual(["ready false", "let go"])
        expect(ids()).toEqual(["other-a", "other-b"])
    })

    test("the row says why a remove did nothing", async () => {
        const { manager } = await installed({ letGoMs: 60 })
        manager.watchFeature("voice-notes", { letGo: () => new Promise<void>(() => {}) })
        mountTestHarness(<AddonsPanel controller={manager} />)
        await settle("the row", () => magerie.findElementByTestId(`addon-${SPEECH_ID}-remove`) != null)
        click(`addon-${SPEECH_ID}-remove`)
        click(`addon-${SPEECH_ID}-remove-confirm`)
        await settle("the notice", () => magerie.findElementByTestId(`addon-${SPEECH_ID}-notice`) != null)
        expect(getText(`addon-${SPEECH_ID}-notice`)).toBe(new AddonInUseError().message)
        expectElement(`addon-${SPEECH_ID}-notice`).toBeVisible()
        expectElement(`addon-${SPEECH_ID}-notice`).toMeetWCAG("AA")
        expectElement(`addon-${SPEECH_ID}-notice`).toBeInsideOf(`addon-${SPEECH_ID}-frame`)
        expect(auditLayout("addons-panel").filter((i) => i.severity === "error")).toHaveLength(0)
    })
})
