# js/src/addons/

On-device AI **Addons** system: download, verify, install, version, and GC large
model files (Big-LaMa, U2Net, Real-ESRGAN; ids in `scripts/models.config.json`,
mirrored in `js/src/nodes/addon/knownAddons.ts`) from Cloudflare R2 on demand,
keeping the core binary lean. Epic: **#343**. Strategy: **#341**. Feasibility
gate: **#347** (Mac, `docs/archive/on-device-inference-spike-2026-06-16.md`) / **#355**
(Windows, closed: ONNX Runtime + DirectML).

This is the **foundation**: the registry/manifest contract, the install lifecycle
state machine, and the orchestration manager. The inference *runtime* is
deliberately NOT here: it is native (`magerie.inference`: CoreML on Mac, #359; ONNX Runtime +
DirectML on Windows, #355), and the `addon:*` nodes that call it live in
`js/src/nodes/addon/`. This is the ONLY AI in the product; never add a node that
calls a hosted model.

## Architecture: JS orchestration over native primitives

The spike found that the primitives this system needs already exist natively:

| Need | Backed by | Status |
|------|-----------|--------|
| File I/O, atomic dir rename, stat, delete | `magerie.fs` (via `js/src/fs`) | exists |
| SHA-256 verify | `magerie.crypto.sha256` | exists |
| Registry fetch / whole-file download | `magerie.http` | exists (no streaming) |
| Progress toasts | `magerie.progress` | exists |
| **Streaming + resumable download** (large files, incremental progress) | `magerie.http.download` + `NativeStreamingDownloader` | **done** |
| **macOS quarantine-xattr strip** | `magerie.fs.clearQuarantine` + `nativeQuarantineStrip` | **done** |

So the manager is a JS orchestration layer (no hot loops; the work is I/O-bound),
the same pattern as `NativePipelineEngine` and the chat AI client. The two
perf-critical / OS-only pieces are isolated behind seams so they drop in without
touching the manager:

- **`Downloader` interface**: `NativeStreamingDownloader` (over
  `magerie.http.download`) is the production impl - it streams to disk in chunks,
  hashes during transfer, resumes partials via HTTP Range, and reports
  incremental progress; the manager uses it by default when the binding is
  present. `HttpDownloader` (whole-file, no resume) remains the fallback. Either
  can be overridden via `AddonsManagerOptions.downloader`.
- **`quarantineStrip` hook**: defaults to `nativeQuarantineStrip` (backed by
  `magerie.fs.clearQuarantine`, which recursively strips `com.apple.quarantine`;
  no-op on non-Apple). Apple rejects quarantined CoreML models (enforced since
  2026-02-18). Best-effort: a strip failure warns rather than failing the
  install. Overridable via `AddonsManagerOptions.quarantineStrip`.

> Tradeoff note: project principle 1 ("systems live native") would put the
> manager in C++. We chose JS orchestration because every primitive is already
> native, the orchestration is I/O-bound (QuickJS slowness is irrelevant), and it
> is verifiable today via `./test.sh`. If the manager ever needs to run off the
> JS thread (e.g. background install during heavy GPU work), promote it behind a
> `magerie.addons.*` binding mirroring `magerie.updater`; the contract here is
> already shaped for that. This is an explicit, reversible call; flag if you want
> it native from the start.

## API

```ts
import { AddonsManager } from "./addons"

const mgr = new AddonsManager({
    registryUrl: "https://dl.magerie.com/models/registry.json",
    cacheDir: magerie.fs.join(magerie.fs.homeDir, "Library/Application Support/com.magerie.Magerie/addons"),
    platform: "mac",
    maxCacheBytes: 8 * 1024 * 1024 * 1024, // 8 GB soft cap, LRU-evicted
})

await mgr.fetchRegistry()
const entries = mgr.list() // [{ descriptor, status, installed? }]
await mgr.install("u2net-bgremove", { onProgress: p => console.log(p.phase, p.progress) })
await mgr.markUsed("u2net-bgremove") // bump LRU when an op runs the model
await mgr.remove("u2net-bgremove")
```

- **`fetchRegistry()`**: fetch + validate the R2 registry JSON.
- **`list()`**: registry joined with local install state (`not-installed` /
  `installed` / `update-available`).
- **`install(id, { onProgress, signal })`**: download to a staging dir, verify
  every file's SHA-256, then atomically `rename` staging into the install dir,
  then quarantine-strip. Cancellable via `signal.cancelled`. Drives the
  `InstallProgress` state machine.
- **`remove(id)` / `markUsed(id)` / `gc()`**: lifecycle + LRU eviction above
  `maxCacheBytes` (avoids Topaz-style multi-GB bloat).
- **`subscribe(cb)`**: observe the installed inventory (for UI).

The installed inventory persists to `<cacheDir>/installed.json` as a **versioned
envelope** `{ "layoutVersion": 1, "addons": [...] }` (#364). A pre-envelope v0
bare array is upgraded in place on load; a missing/corrupt index is **rebuilt
from disk** (each install dir holds a `meta.json` copy of its record) rather than
wiped, so one bad byte never strands a multi-GB model. Each `InstalledAddon`
records its `files[]` (path + sha256 + bytes) and `installRoot`. In-flight
downloads stage under `<cacheDir>/.staging/` and are cleaned up on success or
failure.

A `readOnly` manager reads the cache and writes nothing: no migration, no
index write, no folder made (a missing cache is empty). The app's is read-only
in a background export's child (`--export-job`, `docs/design/headless.md`
section 11), which uses the person's models and must leave their state alone.

**Path-traversal containment** (#364): a registry `file.path` is joined into the
install dir, so `parseAddonManifest` rejects absolute / drive-rooted / `..`
paths (`isSafeRelPath`), and the manager asserts every staged + installed path
stays inside its root (defense in depth).

## Versioning + host-interface (ABI) gate (#365)

Three orthogonal version axes (kept distinct):

- **A - registry format** (`AddonManifest.schema`): **forward-compatible**. A
  newer schema is read, not rejected; an individual malformed / off-origin /
  duplicate descriptor is **skipped** (per-addon degrade in `collectValidAddons`)
  so one bad entry never blanks the whole registry. Only a truly unreadable
  envelope hard-fails.
- **B - addon artifact SemVer** (`semver.ts`): real SemVer with prerelease
  ordering (`1.0.0-beta < 1.0.0`) + caret/comparator range `satisfies`. Replaces
  the old dotted-numeric compare. `yanked: true` pulls a bad build from new
  installs (already-installed copies surface a `yanked` status).
- **C - host-interface ABI** (`abi.ts`, `ADDON_ABI`): an integer separate from
  the marketing version. A build declares `engines: { magerie: "^1" }`; the
  install records it. Bump `ADDON_ABI` only when the generic-executor I/O
  contract, the `AddonNodeSpec` schema, or the targeted op surface changes.

**Version-namespaced install dirs**: `<cacheDir>/<channel>/<id>/<version>/`
(channel `official` today; `user` is Phase 3). An upgrade stages → verifies →
renames the new version in, then moves the prior version to `<cacheDir>/.trash/`
(kept for the rollback window, never destructively deleted). `rollback(id)` flips
the active pointer back. Legacy flat `<cacheDir>/<id>` installs migrate into the
versioned layout once, on load.

**Launch-time soft ABI gate**: on load (and `revalidate()`), each install's
recorded `engines` is re-checked against the running `ADDON_ABI`. An incompatible
install is marked **dormant** with a reason (the bridge skips registration, the
resolver won't hand it to an executor) instead of crashing. `enableAnyway(id)`
is the per-addon escape hatch; it persists, so re-validation never silently
re-disables an overridden addon (the auto-untick footgun). Re-validation
only re-flags installs that **actually** lapsed.

**GC** (`gc()`) skips `pinned` installs and the one just downloaded (over the
soft cap until a later install) and, when only pinned/protected entries
remain above the cap, **warns** rather than looping or evicting a model wired into
a saved document. `setPinned` / `setEnabled` manage these flags.

`deriveStatus` now returns `incompatible` and `yanked` alongside
`not-installed` / `installed` / `update-available`.

## Addons for one kind of computer, and addons with no node

- **`platforms`** (`["windows"]`): the computers an addon is for. On any
  other it is never listed, online or offline, and `install()` refuses it.
  Absent: every computer, as before (one with no build here then reads "Not
  available on this platform"). An empty or malformed list skips the entry; a
  name this app does not know hides it.
- **`kind: "feature"`**, with `feature: "speech"` in place of `op`: turns on
  a part of the app that needs a download, and adds no node. An unknown
  feature is skipped, so a later one stays hidden here.
- **Older apps** (0.1.17 to 0.1.35) skip an entry whose `kind` is not
  `"model"` and keep the rest, so a feature addon appears on none of them.
  They ignore `platforms`: on a `"model"` entry it hides nothing there. An
  addon that must never show on a Mac is a feature addon.

A part of the app asks one question and is told when the answer changes:

```ts
const addons = getAddonsManager()
addons.watchFeature("speech", {
    changed: (ready) => { /* show or hide */ },
    letGo: () => recordingIsOver, // its files are about to move: stop using them
})
void addons.ensureLoaded()
addons.isFeatureReady("speech") // installed, whole, switched on, right version
addons.featureDir("speech")     // its files' folder, "" while not ready
await addons.featureAddonName("speech") // what the list calls it, "" when none is on it
```

- Ready means whole too: at launch and after each install the files are there
  at their recorded sizes. A damaged one lists as not installed, and its
  switch installs it again.
- **The clean-up (GC) stops nobody**: it passes by a feature whose `inUse`
  says yes. Only a person's Remove, update or rollback asks to let go.
- **Before the files move** (remove, an update or rollback once its new files
  are here), `changed(false)` and then every `letGo` runs, and the
  manager waits 5 s at most. Past that, or when Windows will not move the
  folder because a file in it is open: `AddonInUseError`, nothing changed,
  and the row says so. Looking for updates and downloading ask nobody. A
  remove first moves the folder to `.staging/` in one step, so it is never
  half deleted; what could not be deleted there goes at the next launch.

## Registry / manifest format (published to R2)

```jsonc
{
  "schema": 1,
  "publishedAt": "2026-06-16T00:00:00Z",
  "addons": [
    {
      "id": "u2net-bgremove",
      "name": "Remove Background (U2Net)",
      "kind": "model",
      "op": "background-removal",
      "version": "1.0.0",
      "license": "Apache-2.0",
      "builds": [
        {
          "platform": "mac",
          "runtime": "coreml",
          "totalBytes": 114000000,
          "files": [
            { "path": "model.mlpackage", "url": "https://dl.magerie.com/models/u2net-bgremove/1.0.0/mac/model.mlpackage", "sha256": "<64-hex>", "bytes": 114000000 }
          ]
        }
      ]
    }
  ]
}
```

Mirrors the Sparkle appcast / Velopack RELEASES pattern (per-file hash + size +
version) used for app releases (`scripts/release-*`, `RELEASING.md`).

## Registry signing (the trust gate, #364)

Per-file SHA-256 only proves the bytes match the manifest you fetched over the
same channel; it does not prove the *manifest* is authentic. So the registry is
Ed25519-signed and the app trusts only registries it can verify. `fetchRegistry`
runs `verifyAndParseSignedRegistry`, which:

1. expects the signed envelope `{ "schema": 2, "keyId", "signature", "signed" }`,
   where `signed` is the exact JSON string that was signed. Signing + verifying
   the verbatim string sidesteps JSON-canonicalization drift between the Node
   signer and the QuickJS verifier;
2. verifies `signature` over `signed` against a compiled-in trusted public key
   (`trustedKeys.ts`) using the native `magerie.crypto.verifyEd25519` (TweetNaCl;
   the verification math is native, not in the most-modifiable JS tier);
3. rejects an expired registry (`expires`) and a rolled-back one (`indexVersion`
   below the highest seen, persisted in `installed.json`);
4. constrains every `file.url` to the trusted origin (`dl.magerie.com`).

An empty `TRUSTED_REGISTRY_KEYS` means nothing is trusted (the gate-first
default): the app rejects every registry until a real key is configured. Tests
inject `AddonsManagerOptions.verifyRegistry` to drive the manager with unsigned
fixtures; do not disable the gate in production code.

Keys + signing are offline (Node, not in-app): `scripts/gen-registry-keys.mjs`
makes the keypair (private stays offline, public pasted into `trustedKeys.ts`)
and `scripts/sign-registry.mjs` signs the generated registry. The signing key is
deliberately separate from the Sparkle app-update key.

The end-to-end publish runbook (one-time `setup-publishing.mjs`, the
auto-configured `publish-models.sh`, verifying, key rotation, troubleshooting)
lives in `docs/publishing-models.md`.

## Files

- `types.ts`: shape file (manifest, install state machine, `Downloader` seam, options, `AddonsController`, `AddonNodeSpec` / `AddonNodeOp` for the declarative node an addon contributes).
- `fsUtil.ts`: `mkdirp` over the `FileSystemAPI`.
- `manifest.ts`: pure parse / validate (per-addon degrade) / version-compare / build-select / status / signed-registry verify.
- `semver.ts`: pure SemVer parse / order (prerelease-aware) / range `satisfies` (#365 axis B).
- `abi.ts`: `ADDON_ABI` host-interface version + compatibility helpers (#365 axis C).
- `trustedKeys.ts`: compiled-in registry signing public key(s) + trusted origin (the trust anchor).
- `installState.ts`: pure install lifecycle reducer.
- `features.ts`: feature addons: ready or not, who is told, letting go of the files.
- `httpDownloader.ts`: v0 whole-file `Downloader` over `magerie.http`.
- `nativeDownloader.ts`: native streaming/resumable `Downloader` over `magerie.http.download`.
- `quarantine.ts`: `nativeQuarantineStrip` over `magerie.fs.clearQuarantine`.
- `manager.ts`: orchestration: registry, install, remove, GC, subscribe, persistence.
- `appManager.ts`: `getAddonsManager()` app-level singleton (platform + cache-dir config).

### Manager UX surface (#371, Phase 4)

The UI-facing `AddonsController` contract covers the full Phase 2 lifecycle:
`setPinned` / `setEnabled` / `enableAnyway` / `rollback` plus `totalBytes()` +
`maxCacheBytes` for the disk meter. Two supporting behaviors live in the
manager:

- **Descriptor snapshot**: each install records the registry descriptor it was
  installed from (`InstalledAddon.descriptor`), and `fetchRegistry` backfills
  the field onto pre-#371 records. This powers the **offline degrade**:
  `list()` without a fetched manifest serves locally-known addons from their
  snapshots, so the panel keeps its controls when the registry is unreachable.
- The checklist model (#371 design decision): the per-row switch is
  the primary affordance (tick = download-if-needed + enable; un-tick =
  disable, files stay for instant re-enable). `remove` is the only deleting
  action and confirms inline on the row's action strip (no modal: the engine
  has no portal, and a panel-scoped overlay would mis-center inside the
  settings scroll).
- Offline (and for installs the registry no longer lists), a stale-snapshot
  "update-available" is clamped to "installed": `install()` needs the live
  manifest, so offering Update would be a dead button. `list()` also unions
  installed records missing from the manifest so they stay visible/removable
  and consistent with the disk meter.

The UI (`AddonsPanel`, `AddonRow` and the `useAddons` hook) lives in
**`js/src/settings/`**, the Settings page's Addons section (#926 A9), not here.
This module is a domain engine in the execution tier (#926 A3): no React, no
UI, so the Addon nodes can import it and `settings` -> `addons` runs downward. The layers gate's `ENGINES` set holds it
there.

## Shipped state

- Streaming/resumable downloader: `magerie.http.download` + `NativeStreamingDownloader`
  (Windows WinHTTP path runtime-verified under #162).
- macOS quarantine strip: `magerie.fs.clearQuarantine` + `nativeQuarantineStrip`.
- Inference runtime: native CoreML (Mac, #359) and ONNX Runtime + DirectML
  (Windows, #355). No native ABI binding checks `ADDON_ABI` yet (#365
  follow-up).
- UI: `useAddons(controller)` + `AddonsPanel` / `AddonRow`, wired into the global
  Settings nav as the **Addons** section (`settings/SettingsPage.tsx`; internal section id
  stays `"models"`), backed by `getAddonsManager()` (`ADDONS_REGISTRY_URL`).
- Registry: the signed `models/registry.json` with all three models has been live
  at `https://dl.magerie.com/models/registry.json` since 2026-06-24, all
  `delivery:"download"` (zero-bundle end state, #343/#473). Both `mac` (CoreML
  `.mlpackage`) and `windows` (single-file ONNX) builds are published;
  `scripts/gen-model-registry.mjs` generates it from `scripts/models.config.json`.
