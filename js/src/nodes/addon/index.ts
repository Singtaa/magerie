// Registered at runtime by the bridge (installed downloads preferred over the
// in-package bundle), not by a static register().

export { makeAddonModelNode, makeAddonPlaceholderNode, ADDON_NODE_PREFIX, getCachedModel } from "./modelNode"
export { runBundledInpaint, isInpaintAvailable, bundledInpaintModelPath } from "./bundledInpaint"
export { initAddonNodes, reconcileAddonNodes } from "./addonNodeBridge"
export { KNOWN_ADDONS, findKnownAddon, resolveAddonModel, modelFileFor, setAddonsCacheDir, getAddonsCacheDir, setInstalledSnapshot } from "./knownAddons"
export type { AddonModelNodeConfig, AddonModelOp, AddonBakeRGBA, KnownAddon, ResolvedAddonModel, AddonModelSource } from "./types"
