// Addons — host-interface (ABI) version + compatibility gate (#365, axis C).
//
// ADDON_ABI is the host-interface contract version: the integer an addon's
// `engines.magerie` range is checked against at install + every launch. It is
// SEPARATE from the app's marketing version. Bump it ONLY when something an
// installed addon depends on changes incompatibly:
//   - the generic per-op executor I/O contract (input/output tensor shapes,
//     channel order, normalization the op applies before/after inference),
//   - the AddonNodeSpec schema (how a descriptor's node is interpreted),
//   - the targeted CoreML / ONNX op surface a model build is loaded into.
// A bump makes the soft launch-time gate mark now-incompatible installs dormant
// (with an "Enable anyway" escape hatch) instead of silently feeding them a
// contract they no longer match (the OBS silent-break failure mode).

import { satisfies } from "./semver"

/** Current host-interface contract version. INTEGER. See file header for the
 *  bump rule. Stamped into each install's meta.json so a later launch can tell
 *  whether the host still satisfies what the addon was installed against. */
export const ADDON_ABI = 1

/** ADDON_ABI expressed as a SemVer so it can be range-checked. The host is
 *  "<abi>.0.0"; a build's `engines.magerie` is a caret/comparator range. */
function abiAsVersion(abi: number = ADDON_ABI): string {
    return `${abi}.0.0`
}

/** True iff the running host (ADDON_ABI) satisfies the given engines range.
 *  An empty/missing range means "any" (lenient for pre-Phase-2 descriptors). */
export function hostSatisfies(range: string | undefined): boolean {
    if (!range) return true
    return satisfies(abiAsVersion(), range)
}

/** True iff a host at `abi` satisfies `range`. Used to re-validate an installed
 *  addon's recorded engines against the *current* ADDON_ABI at launch. */
export function abiSatisfies(range: string | undefined, abi: number = ADDON_ABI): boolean {
    if (!range) return true
    return satisfies(abiAsVersion(abi), range)
}
