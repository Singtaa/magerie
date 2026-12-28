// Addons — app-level manager singleton.
//
// Constructs one AddonsManager for the running app with platform-appropriate
// config: the R2 registry URL, a per-user cache dir, and the detected platform.
// The UI (SettingsPage -> AddonsPanel) consumes this; tests inject their own
// controller instead. Constructing the manager does no I/O - the registry is
// only fetched when the panel mounts.

import { getFS } from "../fs"
import { isWindowsPlatform } from "../utils"
import { AddonsManager } from "./manager"
import type { AddonPlatform } from "./types"

/** Where the model registry JSON lives on R2 (symmetric with mac/ + windows/). */
const ADDONS_REGISTRY_URL = "https://dl.magerie.com/models/registry.json"

/** Soft cap on the on-device model cache before LRU eviction (8 GB). */
const MAX_CACHE_BYTES = 8 * 1024 * 1024 * 1024

let _manager: AddonsManager | null = null

// Downloaded models live in Application Support, NOT Caches (#361). macOS purges
// ~/Library/Caches under disk pressure, which would silently delete a model the
// user waited to download mid-session. Models are user-installed content; the
// 8 GB LRU GC (MAX_CACHE_BYTES) is the deliberate cleanup, not the OS. Windows
// LocalAppData is a persistent (non-purged) location that also keeps large model
// binaries off any roaming profile.
//
// Windows #174 phase1: the cache moved from %LOCALAPPDATA%\Magerie\addons (which
// sat INSIDE the Velopack install root - an app uninstall/update removes that
// tree wholesale, and it triggered a "directory already exists" install prompt)
// to the publisher-qualified %LOCALAPPDATA%\DragonGround\Magerie\addons, OUTSIDE
// the install root. `legacyCacheDir` is the old path so the manager migrates any
// existing models on first load (see AddonsManager.ensureLoaded). Mac never had
// the collision (install is in /Applications), so it keeps its path + no migration.
function defaultCacheDir(platform: AddonPlatform): string {
    const fs = getFS()
    return platform === "windows"
        ? fs.join(fs.homeDir, "AppData", "Local", "DragonGround", "Magerie", "addons")
        : fs.join(fs.homeDir, "Library", "Application Support", "com.magerie.Magerie", "addons")
}

/** Pre-relocation Windows cache dir to migrate models FROM (undefined on Mac). */
function legacyCacheDir(platform: AddonPlatform): string | undefined {
    if (platform !== "windows") return undefined
    return getFS().join(getFS().homeDir, "AppData", "Local", "Magerie", "addons")
}

/** The process-wide AddonsManager (lazily created, then cached). */
export function getAddonsManager(): AddonsManager {
    if (_manager) return _manager
    const platform: AddonPlatform = isWindowsPlatform() ? "windows" : "mac"
    _manager = new AddonsManager({
        registryUrl: ADDONS_REGISTRY_URL,
        cacheDir: defaultCacheDir(platform),
        legacyCacheDir: legacyCacheDir(platform),
        // A background export's child reads the person's models, writes none.
        readOnly: typeof magerie !== "undefined" && !!magerie.window?.exportJob?.(),
        platform,
        maxCacheBytes: MAX_CACHE_BYTES,
    })
    return _manager
}
