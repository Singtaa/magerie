// On-device inpaint for the Content-Aware Fill action and graph node, sharing
// makeAddonModelNode/getCachedModel's one cached model instance. The model
// resolves from a downloaded install or the in-package bundle ("bundled" is
// historical); null when absent, so the UI affordance stays hidden.

import { inpaintImage, type RGBAImage } from "../../inference"
import { getCachedModel } from "./modelNode"
import { findKnownAddon, resolveAddonModel, getAddonsCacheDir, markAddonUsed } from "./knownAddons"

const INPAINT_ADDON_ID = "lama-inpaint"

/** Download preferred, else the bundle; null when no model is present. */
export function bundledInpaintModelPath(): string | null {
    const addon = findKnownAddon(INPAINT_ADDON_ID)
    if (!addon) return null
    const { path, present } = resolveAddonModel(addon, getAddonsCacheDir())
    return present ? path : null
}

/** Gates the Content-Aware Fill affordance. */
export function isInpaintAvailable(): boolean {
    return bundledInpaintModelPath() !== null
}

/** `fillMask`: one byte per pixel of `src`; >=128 marks the region to
 *  fill. */
export async function runBundledInpaint(src: RGBAImage, fillMask: Uint8Array): Promise<RGBAImage> {
    const addon = findKnownAddon(INPAINT_ADDON_ID)
    const resolved = addon ? resolveAddonModel(addon, getAddonsCacheDir()) : null
    if (!resolved || !resolved.present || !resolved.path) {
        throw new Error("On-device inpaint model is not available")
    }
    const modelId = await getCachedModel(resolved.path)
    const out = await inpaintImage(modelId, src, fillMask)
    if (resolved.source === "installed") markAddonUsed(INPAINT_ADDON_ID) // LRU bump
    return out
}
