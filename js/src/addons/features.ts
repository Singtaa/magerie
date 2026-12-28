// What a feature addon turns on in the app: is it ready, who is told when that
// changes, and who must let go of its files before they are moved or deleted.
// The manager drives this; the app asks it (`isFeatureReady`, `watchFeature`).

import type { FileSystemAPI } from "../fs"
import type { AddonFeature, FeatureWatcher, InstalledAddon } from "./types"

/** How long a user of the files has to let go, ms. */
const LET_GO_MS = 5000

/** Its files were still in use: nothing was moved or deleted. */
export class AddonInUseError extends Error {
    constructor() {
        super("This addon is still in use, so nothing was changed. Try again in a moment.")
        this.name = "AddonInUseError"
    }
}

/** Installed, switched on, and allowed to run on this app version. */
export function isAddonOn(rec: InstalledAddon | undefined): boolean {
    return rec !== undefined && rec.dormantReason == null && rec.enabled !== false
}

export class AddonFeatures {
    private ready = new Map<AddonFeature, InstalledAddon>()
    private watchers = new Map<AddonFeature, Set<FeatureWatcher>>()
    /** Addons whose files are about to go: not ready, whatever the record says. */
    private leaving = new Set<string>()
    /** Feature addons with a file missing or of another size. */
    private damaged = new Set<string>()

    constructor(private readonly fs: FileSystemAPI, private readonly letGoMs = LET_GO_MS) {}

    isReady(feature: AddonFeature): boolean {
        return this.ready.has(feature)
    }

    /** The addon behind a ready feature. */
    addonFor(feature: AddonFeature): InstalledAddon | undefined {
        return this.ready.get(feature)
    }

    isDamaged(id: string): boolean {
        return this.damaged.has(id)
    }

    watch(feature: AddonFeature, watcher: FeatureWatcher): { unsubscribe(): void } {
        const set = this.watchers.get(feature) ?? new Set()
        this.watchers.set(feature, set)
        set.add(watcher)
        return { unsubscribe: () => { set.delete(watcher) } }
    }

    /** Looks at every feature addon's files on disk (sizes, not hashes: the
     *  install checked those). Models are the resolver's to look at. */
    async checkFiles(records: Iterable<InstalledAddon>): Promise<void> {
        const damaged = new Set<string>()
        for (const rec of records) if (rec.descriptor?.kind === "feature" && !(await this.whole(rec))) damaged.add(rec.id)
        this.damaged = damaged
    }

    private async whole(rec: InstalledAddon): Promise<boolean> {
        if (!rec.files?.length) return false
        for (const f of rec.files) {
            const s = await this.fs.stat(this.fs.join(rec.installRoot ?? rec.path, f.path))
            if (!s.ok || s.value.size !== f.bytes) return false
        }
        return true
    }

    /** Works out what is ready, and tells the watchers of what changed. */
    update(records: Iterable<InstalledAddon>): void {
        const next = new Map<AddonFeature, InstalledAddon>()
        for (const rec of records) {
            const feature = rec.descriptor?.kind === "feature" ? rec.descriptor.feature : undefined
            if (feature && isAddonOn(rec) && !this.damaged.has(rec.id) && !this.leaving.has(rec.id)) next.set(feature, rec)
        }
        const before = this.ready
        this.ready = next
        for (const [feature, set] of this.watchers) {
            if (before.has(feature) === next.has(feature)) continue
            for (const w of [...set]) w.changed?.(next.has(feature))
        }
    }

    /** Someone uses `rec`'s files now. */
    inUse(rec: InstalledAddon): boolean {
        const feature = rec.descriptor?.kind === "feature" ? rec.descriptor.feature : undefined
        return feature !== undefined && [...(this.watchers.get(feature) ?? [])].some((w) => w.inUse?.() === true)
    }

    /** Before `rec`'s files are moved or deleted: the feature is off, and every
     *  user of the files has let go. Throws AddonInUseError past the limit, with
     *  nothing touched. The manager calls `stay` when the move is over. */
    async leave(rec: InstalledAddon, records: Iterable<InstalledAddon>): Promise<void> {
        const feature = rec.descriptor?.kind === "feature" ? rec.descriptor.feature : undefined
        if (!feature) return
        this.leaving.add(rec.id)
        this.update(records)
        const users = [...(this.watchers.get(feature) ?? [])].map(async (w) => { await w.letGo?.() })
        if (users.length === 0) return
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), this.letGoMs) })
        // One that fails to let go still holds the files.
        const free = await Promise.race([Promise.all(users).then(() => true, () => false), late])
        if (timer !== undefined) clearTimeout(timer)
        if (!free) throw new AddonInUseError()
    }

    stay(id: string): void {
        this.leaving.delete(id)
    }
}
