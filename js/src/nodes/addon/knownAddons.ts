// Known first-party addon model nodes, the single source of truth read by
// startup registration and the installed-addon bridge (addonNodeBridge.ts).
// A model file lives in-package at <bundleResourceDir>/assets/models/<file>
// or, once downloaded, at <cacheDir>/<id>/<file>.

import { getAddonsManager, isAddonOn } from "../../addons"
import type { InstalledAddon } from "../../addons"
import { isWindowsPlatform } from "../../utils"
import type { KnownAddon, ResolvedAddonModel, AddonModelOp } from "./types"

declare const magerie:
    | { fs?: { exists(path: string): boolean; bundleResourceDir?: string; join(...p: string[]): string } }
    | undefined

export function modelFileFor(addon: KnownAddon): string {
    return isWindowsPlatform() ? (addon.modelFileWindows ?? addon.modelFile) : addon.modelFile
}

export const KNOWN_ADDONS: readonly KnownAddon[] = [
    // Every first-party model is download-delivery from the signed R2 registry;
    // a fresh install bundles none.
    { id: "esrgan-upscale", op: "upscale", displayName: "Upscale (Real-ESRGAN)", modelFile: "realesrgan_x4plus_256.mlpackage", modelFileWindows: "realesrgan_x4plus_256.onnx", official: true, delivery: "download" },
    { id: "u2net-bgremove", op: "background-removal", displayName: "Remove Background", modelFile: "u2net_320.mlpackage", modelFileWindows: "u2net_320.onnx", official: true, delivery: "download" },
    { id: "lama-inpaint", op: "inpaint", displayName: "Content-Aware Fill", modelFile: "biglama_512.mlpackage", modelFileWindows: "biglama_512.onnx", official: true, delivery: "download" },
]

export function findKnownAddon(id: string): KnownAddon | undefined {
    return KNOWN_ADDONS.find(a => a.id === id)
}

// Set once by the bridge from the AddonsManager's cache dir, so the resolver
// and bundledInpaint need not re-derive the platform path. null until set
// (then only the bundle counts).
let _addonsCacheDir: string | null = null
export function setAddonsCacheDir(dir: string | null): void {
    _addonsCacheDir = dir
}
export function getAddonsCacheDir(): string | null {
    return _addonsCacheDir
}

// Installed inventory, pushed by the bridge on load and on each
// install/remove, so the resolver loads from recorded files[] / installRoot
// rather than a derived path.
let _installed = new Map<string, InstalledAddon>()
export function setInstalledSnapshot(list: readonly InstalledAddon[] | null): void {
    _installed = new Map((list ?? []).map(r => [r.id, r]))
}

function baseName(p: string): string {
    const parts = p.split(/[\\/]/)
    return parts[parts.length - 1] || p
}

/** Prefers a downloaded install over the in-package copy. `cacheDir` null
 *  = only the bundle counts. Synchronous `magerie.fs.exists`, so safe from
 *  render / registration paths. */
export function resolveAddonModel(addon: KnownAddon, cacheDir: string | null): ResolvedAddonModel {
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    if (!fs || typeof fs.exists !== "function" || typeof fs.join !== "function") {
        return { path: null, present: false, source: "none" }
    }

    const modelFile = modelFileFor(addon)

    // 1. Recorded install, resolved from files[] relative to installRoot, so a
    //    moved cache dir or a differing registry path still resolves. Dormant
    //    (ABI-incompatible) or user-disabled installs are skipped, degrading to
    //    the bundle or a download prompt.
    const rec = _installed.get(addon.id)
    const usable = isAddonOn(rec)
    const root = usable ? (rec!.installRoot ?? rec!.path) : undefined
    if (usable && rec!.files?.length && root) {
        // A .mlpackage is a DIRECTORY: with files nested under it, the loadable
        // path is the package dir. Otherwise it is the single file matching
        // modelFile (or files[0]), as for the Windows .onnx.
        const files = rec!.files!
        const isPackage = files.some(f => f.path === modelFile || f.path.startsWith(modelFile + "/"))
        const recordedPath = isPackage
            ? fs.join(root, modelFile)
            : fs.join(root, (files.find(f => baseName(f.path) === modelFile) ?? files[0]).path)
        if (fs.exists(recordedPath)) {
            return { path: recordedPath, present: true, source: "installed" }
        }
    }

    // 2. Legacy location (records without files[], or before the bridge pushes
    //    the inventory).
    const installedPath = cacheDir ? fs.join(cacheDir, addon.id, modelFile) : null
    if (installedPath && fs.exists(installedPath)) {
        return { path: installedPath, present: true, source: "installed" }
    }

    const bundledPath = fs.bundleResourceDir
        ? fs.join(fs.bundleResourceDir, "assets", "models", modelFile)
        : null
    if (bundledPath && fs.exists(bundledPath)) {
        return { path: bundledPath, present: true, source: "bundled" }
    }

    // A nominal path (bundle preferred) so the node registers and fails cleanly
    // with "not installed" when run.
    return { path: bundledPath ?? installedPath, present: false, source: "none" }
}

/** After a successful run on an installed model, so the LRU GC never evicts
 *  a model in use. Fire-and-forget; a no-op for bundled models and headless. */
export function markAddonUsed(addonId: string): void {
    try {
        void getAddonsManager().markUsed(addonId).catch(() => {})
    } catch {
        // No native fs (headless).
    }
}
