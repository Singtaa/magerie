// A node per known first-party addon, its model from a download (preferred)
// or the in-package bundle, re-pointed live as models are installed or
// removed. The node registers even without a model, so it is discoverable;
// running it then gives a clean error. Content-Aware Fill's availability
// gating is in bundledInpaint.ts, on the same resolver.

import { nodeRegistry } from "../registry"
import type { NodeDefinition } from "../types"
import { makeAddonModelNode, makeAddonPlaceholderNode, ADDON_NODE_PREFIX } from "./modelNode"
import { KNOWN_ADDONS, resolveAddonModel, setAddonsCacheDir, getAddonsCacheDir, setInstalledSnapshot } from "./knownAddons"
import { getAddonsManager } from "../../addons"

let inited = false

// addonId -> what reconcile last registered: mode ("real:<path>" or
// "placeholder") and the definition the registry holds (its own copy, with
// param ports added). Skips no-op
// re-registers but still swaps real <-> placeholder. The skip also requires
// the registry to still hold that very definition: something else (the test
// runner's per-suite restore) may have replaced it.
const registered = new Map<string, { mode: string; def: NodeDefinition | undefined }>()

function nodeTypeFor(id: string): string {
    return `${ADDON_NODE_PREFIX}${id}`
}

/** The REAL node (enabled, model present) or a PLACEHOLDER. The type is ALWAYS
 *  registered, so saved instances resolve with ports intact; re-registering
 *  swaps live instances in place. Idempotent. */
export function reconcileAddonNodes(): void {
    const cacheDir = getAddonsCacheDir()
    for (const addon of KNOWN_ADDONS) {
        const type = nodeTypeFor(addon.id)
        const { path, present } = resolveAddonModel(addon, cacheDir)
        // The model resolves: downloaded, enabled, ABI-ok.
        const enabled = present && !!path
        const mode = enabled ? `real:${path}` : "placeholder"
        const last = registered.get(addon.id)
        if (last && last.mode === mode && nodeRegistry.get(type) === last.def) continue

        // Avoids the registry's overwrite warning.
        if (nodeRegistry.get(type)) nodeRegistry.unregister(type)
        const def = enabled
            ? makeAddonModelNode({ addonId: addon.id, op: addon.op, displayName: addon.displayName, modelPath: path! })
            : makeAddonPlaceholderNode({ addonId: addon.id, op: addon.op, displayName: addon.displayName })
        nodeRegistry.register(def)
        registered.set(addon.id, { mode, def: nodeRegistry.get(type) })
    }
}

export function initAddonNodes(): void {
    if (inited) return
    inited = true
    try {
        const mgr = getAddonsManager()
        setAddonsCacheDir(mgr.cacheDir)
        // The resolver reads the snapshot's recorded files[].
        mgr.subscribe(installed => {
            setInstalledSnapshot(installed)
            reconcileAddonNodes()
        })
        // The subscription fires only on change: seed from what is installed.
        void mgr
            .ensureLoaded()
            .then(() => {
                setInstalledSnapshot(mgr.installedList())
                reconcileAddonNodes()
            })
            .catch(() => {})
    } catch {
        // No native fs: bundled-only, no live updates.
    }
    reconcileAddonNodes()
}
