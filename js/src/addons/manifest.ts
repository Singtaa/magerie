// Addons — registry manifest parsing, validation, and version logic.
//
// Pure functions, no I/O. The manager fetches the registry text; this module
// turns it into a validated `AddonManifest` and answers "which build?" and
// "is there an update?".

import type { AddonBuild, AddonDescriptor, AddonPlatform, AddonStatus, InstalledAddon, CollectResult, ParseResult, VerifyRegistryOptions } from "./types"
import { SIGNED_REGISTRY_SCHEMA as SIGNED_SCHEMA } from "./trustedKeys"
import { compareSemVer, gt, eq } from "./semver"
import { ADDON_ABI, abiSatisfies } from "./abi"

const OPS = new Set(["background-removal", "upscale", "selection", "inpaint"])
const FEATURES = new Set(["voice-notes"])
const RUNTIMES = new Set(["coreml", "onnx", "mps"])
const PLATFORMS = new Set(["mac", "windows"])

function isNonEmptyString(v: unknown): v is string {
    return typeof v === "string" && v.length > 0
}

/** A registry-supplied `file.path` is joined into the install/staging dir, so it
 *  must be a contained relative path. Reject absolute paths, drive letters, and
 *  any `..` / empty segment so a malicious or buggy registry can't write outside
 *  the addon's dir (path-traversal containment, #364). */
export function isSafeRelPath(p: string): boolean {
    if (!isNonEmptyString(p)) return false
    // Absolute (POSIX "/…", Windows "\…") or drive-rooted ("C:\…", "C:/…").
    if (/^([a-zA-Z]:)?[\\/]/.test(p)) return false
    if (/^[a-zA-Z]:/.test(p)) return false // bare drive-relative "C:foo"
    for (const seg of p.split(/[\\/]/)) {
        if (seg === "" || seg === "..") return false
    }
    return true
}

function validateBuild(b: unknown, where: string, trustedUrlPrefix?: string): string | null {
    if (typeof b !== "object" || b === null) return `${where}: not an object`
    const build = b as Record<string, unknown>
    if (!PLATFORMS.has(build.platform as string)) return `${where}: bad platform "${String(build.platform)}"`
    if (!RUNTIMES.has(build.runtime as string)) return `${where}: bad runtime "${String(build.runtime)}"`
    if (!Array.isArray(build.files) || build.files.length === 0) return `${where}: no files`
    for (let i = 0; i < build.files.length; i++) {
        const f = build.files[i] as Record<string, unknown>
        const fw = `${where}.files[${i}]`
        if (!isNonEmptyString(f.path)) return `${fw}: missing path`
        if (!isSafeRelPath(f.path as string)) return `${fw}: unsafe path "${String(f.path)}"`
        if (!isNonEmptyString(f.url)) return `${fw}: missing url`
        if (trustedUrlPrefix && !(f.url as string).startsWith(trustedUrlPrefix)) return `${fw}: url not on trusted origin`
        if (!isNonEmptyString(f.sha256) || (f.sha256 as string).length !== 64) return `${fw}: bad sha256`
        if (typeof f.bytes !== "number" || f.bytes <= 0) return `${fw}: bad bytes`
    }
    if (typeof build.totalBytes !== "number" || build.totalBytes <= 0) return `${where}: bad totalBytes`
    return null
}

function validateDescriptor(d: unknown, where: string, trustedUrlPrefix?: string): string | null {
    if (typeof d !== "object" || d === null) return `${where}: not an object`
    const desc = d as Record<string, unknown>
    if (!isNonEmptyString(desc.id)) return `${where}: missing id`
    if (!isNonEmptyString(desc.name)) return `${where}: missing name`
    if (desc.kind === "feature") {
        if (!FEATURES.has(desc.feature as string)) return `${where}: unknown feature "${String(desc.feature)}"`
    } else {
        if (desc.kind !== "model") return `${where}: bad kind "${String(desc.kind)}"`
        if (!OPS.has(desc.op as string)) return `${where}: bad op "${String(desc.op)}"`
    }
    // A name this app does not know is another computer's: hidden, not bad.
    if (desc.platforms !== undefined && (!Array.isArray(desc.platforms) || desc.platforms.length === 0 || !desc.platforms.every(isNonEmptyString))) {
        return `${where}: bad platforms`
    }
    if (!isNonEmptyString(desc.version)) return `${where}: missing version`
    if (!isNonEmptyString(desc.license)) return `${where}: missing license`
    if (!Array.isArray(desc.builds) || desc.builds.length === 0) return `${where}: no builds`
    for (let i = 0; i < desc.builds.length; i++) {
        const err = validateBuild(desc.builds[i], `${where}.builds[${i}]`, trustedUrlPrefix)
        if (err) return err
    }
    // Optional Phase-2 metadata (engines / inputSpec / yanked) is forward-compat:
    // present-but-wrong types are tolerated (treated as absent) so a newer
    // registry never trips an older client. No validation gate here.
    return null
}

/** Forward-compatible per-addon degrade (#365 axis A): keep every well-formed
 *  descriptor with a unique id, SKIP individual malformed / duplicate / (when a
 *  trusted origin is required) off-origin ones rather than rejecting the whole
 *  registry. A truly unreadable envelope is still hard-rejected by the callers.
 *  Shared by the unsigned parser and the signed verifier. */
function collectValidAddons(arr: unknown[], trustedUrlPrefix?: string): CollectResult {
    const ids = new Set<string>()
    const addons: AddonDescriptor[] = []
    const skipped: { index: number; error: string }[] = []
    for (let i = 0; i < arr.length; i++) {
        const err = validateDescriptor(arr[i], `addons[${i}]`, trustedUrlPrefix)
        if (err) { skipped.push({ index: i, error: err }); continue }
        const id = (arr[i] as Record<string, unknown>).id as string
        if (ids.has(id)) { skipped.push({ index: i, error: `duplicate addon id "${id}"` }); continue }
        ids.add(id)
        addons.push(arr[i] as AddonDescriptor)
    }
    return { addons, skipped }
}

/** Parse + validate a registry JSON string. Never throws. NOTE: this validates
 *  the unsigned schema-1 shape only; the app trusts a registry through
 *  `verifyAndParseSignedRegistry`. Kept for the generator self-check + tests. */
export function parseAddonManifest(text: string): ParseResult {
    let raw: unknown
    try {
        raw = JSON.parse(text)
    } catch (e) {
        return { ok: false, error: `invalid JSON: ${(e as Error).message}` }
    }
    if (typeof raw !== "object" || raw === null) return { ok: false, error: "manifest is not an object" }
    const obj = raw as Record<string, unknown>
    // Envelope-level checks are still hard failures (truly unreadable). A NEWER
    // schema is tolerated, not rejected (#365 axis A: forward-compatible) — we
    // read the addons we understand and per-addon-degrade the rest.
    if (typeof obj.schema !== "number") return { ok: false, error: "missing schema number" }
    if (!Array.isArray(obj.addons)) return { ok: false, error: "missing addons array" }
    const { addons } = collectValidAddons(obj.addons)
    return {
        ok: true,
        manifest: {
            schema: obj.schema,
            publishedAt: typeof obj.publishedAt === "string" ? obj.publishedAt : undefined,
            addons,
        },
    }
}

// Signed-registry verification (#364)

/** Verify + parse a SIGNED registry document. The outer shape is
 *  `{ schema: 2, keyId?, signature, signed }` where `signed` is the exact JSON
 *  string `{ indexVersion?, publishedAt?, expires?, addons }` that was signed.
 *  Signing over the verbatim `signed` string (rather than a re-serialized
 *  object) sidesteps JSON canonicalization differences between the Node signer
 *  and the QuickJS verifier. Never throws. */
export function verifyAndParseSignedRegistry(text: string, opts: VerifyRegistryOptions): ParseResult {
    let outer: unknown
    try {
        outer = JSON.parse(text)
    } catch (e) {
        return { ok: false, error: `invalid JSON: ${(e as Error).message}` }
    }
    if (typeof outer !== "object" || outer === null) return { ok: false, error: "registry is not an object" }
    const o = outer as Record<string, unknown>
    if (o.schema !== SIGNED_SCHEMA) {
        return { ok: false, error: `registry not signed (schema ${String(o.schema)}, expected ${SIGNED_SCHEMA})` }
    }
    if (typeof o.signed !== "string") return { ok: false, error: "missing signed payload" }
    if (typeof o.signature !== "string") return { ok: false, error: "missing signature" }
    const keyId = typeof o.keyId === "string" ? o.keyId : undefined

    const candidates = keyId
        ? (opts.trustedKeys[keyId] ? [opts.trustedKeys[keyId]] : [])
        : Object.values(opts.trustedKeys)
    if (candidates.length === 0) {
        return { ok: false, error: keyId ? `unknown signing key "${keyId}"` : "no trusted signing keys configured" }
    }
    const signed = o.signed
    const signature = o.signature
    const verified = candidates.some(pub => {
        try {
            return opts.verify(signed, signature, pub)
        } catch {
            return false
        }
    })
    if (!verified) return { ok: false, error: "registry signature invalid" }

    let inner: unknown
    try {
        inner = JSON.parse(signed)
    } catch (e) {
        return { ok: false, error: `invalid signed payload: ${(e as Error).message}` }
    }
    if (typeof inner !== "object" || inner === null) return { ok: false, error: "signed payload is not an object" }
    const doc = inner as Record<string, unknown>

    if (typeof doc.expires === "string" && typeof opts.now === "number") {
        const exp = Date.parse(doc.expires)
        if (!Number.isNaN(exp) && opts.now > exp) return { ok: false, error: "registry expired" }
    }
    const indexVersion = typeof doc.indexVersion === "number" ? doc.indexVersion : 0
    if (typeof opts.minIndexVersion === "number" && indexVersion < opts.minIndexVersion) {
        return { ok: false, error: `registry rolled back (indexVersion ${indexVersion} < ${opts.minIndexVersion})` }
    }

    if (!Array.isArray(doc.addons)) return { ok: false, error: "missing addons array" }
    // The signature already authenticated the WHOLE document; now per-addon
    // degrade (#365 axis A) so one malformed / off-origin descriptor in an
    // authentic registry doesn't blank out the others. The trusted-origin
    // constraint is enforced per descriptor here (skip, don't fail-all).
    const { addons } = collectValidAddons(doc.addons, opts.trustedUrlPrefix)

    return {
        ok: true,
        manifest: {
            schema: SIGNED_SCHEMA,
            publishedAt: typeof doc.publishedAt === "string" ? doc.publishedAt : undefined,
            indexVersion,
            expires: typeof doc.expires === "string" ? doc.expires : undefined,
            keyId,
            addons,
        },
    }
}

/** Whether the addon is for this computer at all. No `platforms`: every one. */
export function isForPlatform(descriptor: AddonDescriptor, platform: AddonPlatform): boolean {
    return !descriptor.platforms || descriptor.platforms.includes(platform)
}

/** Pick the build matching `platform`, or undefined if none. */
export function selectBuild(descriptor: AddonDescriptor, platform: AddonPlatform): AddonBuild | undefined {
    return descriptor.builds.find(b => b.platform === platform)
}

/** Compare two addon versions: -1 / 0 / 1 (a<b / a==b / a>b). Now real SemVer
 *  (prerelease-aware: "1.0.0-beta" < "1.0.0"); replaces the old dotted-numeric
 *  comparison (#365 axis B). Kept under this name for back-compat. */
export function compareVersions(a: string, b: string): number {
    return compareSemVer(a, b)
}

/** Derive UI status by joining a registry descriptor with the local install
 *  record (#365). Beyond not-installed / installed / update-available it now
 *  surfaces two degrade states:
 *   - "incompatible": the install was flagged dormant by the launch-time ABI
 *     gate, or the running host (ADDON_ABI / `opts.abi`) no longer satisfies the
 *     recorded `engines` range — UNLESS the user chose "Enable anyway"
 *     (abiOverride).
 *   - "yanked": the registry pulled the exact installed version (a bad build).
 *  Pure: incompatibility is read from the recorded fields, not recomputed I/O. */
export function deriveStatus(
    descriptor: AddonDescriptor,
    installed?: InstalledAddon,
    opts?: { abi?: number },
): AddonStatus {
    if (!installed) return "not-installed"
    const overridden = installed.abiOverride === true
    const incompatible = !overridden &&
        (installed.dormantReason != null || !abiSatisfies(installed.engines?.magerie, opts?.abi ?? ADDON_ABI))
    if (incompatible) return "incompatible"
    if (descriptor.yanked && eq(descriptor.version, installed.version)) return "yanked"
    if (gt(descriptor.version, installed.version)) return "update-available"
    return "installed"
}
