// Addons System
// On-device AI model download / verify / install / lifecycle (epic #343).
// Public API only — no implementation here.

export { AddonsManager } from "./manager"

export { HttpDownloader } from "./httpDownloader"
export { NativeStreamingDownloader, hasNativeDownloader } from "./nativeDownloader"
export { nativeQuarantineStrip, hasNativeQuarantineStrip } from "./quarantine"

export {
    parseAddonManifest,
    verifyAndParseSignedRegistry,
    selectBuild,
    isForPlatform,
    compareVersions,
    deriveStatus,
    isSafeRelPath,
} from "./manifest"
export { TRUSTED_REGISTRY_KEYS, TRUSTED_REGISTRY_URL_PREFIX, SIGNED_REGISTRY_SCHEMA } from "./trustedKeys"

// SemVer ordering + range satisfaction (#365 axis B).
export { parseSemVer, compareSemVer, satisfies, gt, eq } from "./semver"

// Host-interface (ABI) version + compatibility gate (#365 axis C).
export { ADDON_ABI, hostSatisfies, abiSatisfies } from "./abi"

// Feature addons: ready or not, and letting go of their files.
export { AddonInUseError, isAddonOn } from "./features"

export { createInstallProgress, installReducer, isTerminal } from "./installState"

export { mkdirp } from "./fsUtil"

// The app-level manager. The UI (AddonsPanel, AddonRow, useAddons) is
// settings/'s, which depends on this module.
export { getAddonsManager } from "./appManager"

export type { AddonOp, AddonKind, AddonFeature, AddonFeatureSource, FeatureWatcher, AddonRuntime, AddonPlatform, AddonFile, AddonBuild, AddonDescriptor, AddonManifest, AddonInstalledFile, InstalledAddon, PreviousVersion, AddonStatus, AddonEntry, InstallPhase, InstallProgress, InstallEvent, CancelSignal, DownloadOptions, DownloadResult, Downloader, AddonsManagerOptions, AddonsController, AddonInstallHandle, AddonNodeSpec, AddonNodeOp, InstallHandle, ParseResult, ParseOk, ParseErr, VerifyRegistryOptions, Ed25519Verifier, CollectResult, SemVer } from "./types"
