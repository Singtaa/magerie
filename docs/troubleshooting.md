# Troubleshooting

## Don't default to `./test.sh --no-build`

**Run plain `./test.sh`.** The default path runs `cmake --build .` (`test.sh` / `test.ps1`), which is incremental: when the binary is already current, it finishes in well under a second. `--no-build` saves essentially nothing on the happy path, and using it at the wrong time makes tests run against a stale binary, producing ghost failures that look like real regressions.

**Typical failure mode:** you `git pull` / rebase, an upstream change touches C++ or a shader, you re-run with `--no-build`, and an unrelated-looking test fails. The "fix" is just a fresh build, but you spent five minutes chasing it first.

**When `--no-build` is actually OK:** tight JS-only iteration where you have verified nothing in `src/` has changed since the last build and no rebase has happened. Most of the time, just omit the flag. (Windows: `.\test.ps1 -NoBuild`, same rules.)

## `./test.sh` or `./golden-path.sh`: "Not inside Terminal"

The run has no Terminal.app process among its ancestors (an agent session, a launchd job, another terminal app). The muted audio tap every run starts (`scripts/app-audio-tap.m`) needs the System Audio Recording grant, which Terminal holds; elsewhere it is denied, and a step that records through it hangs: the golden path's loop step (1b), which records the app's own sound to check the loop is gapless, stalls until its timeout (the recording's length plus 15 s) and fails. A test that only decodes audio (an envelope, a waveform) never touches the tap. A full run refuses; a filtered run warns. Run it through `scripts/normal-prio.sh <the same command>`, which opens a background Terminal window.

## `./test.sh` or `./golden-path.sh`: "Scheduler band: this run is at priority 4"

The run was started from a process in the darwin background band, typically a background agent session (ps pri 4). There, timers coalesce (a 120 Hz timer fires about 12 Hz) and the display link runs at 5-18 Hz, so timing tests measure the scheduler: #772's video-fresh-session timed out in 2 of 3 runs at pri 4 and passed 3 of 3 in 10-11 s at normal priority. A full run refuses; a filtered run warns and goes on.

Run it through `scripts/normal-prio.sh`, which the message prints with your arguments: `scripts/normal-prio.sh ./test.sh`. It starts the command in a background Terminal window (pri 31, and Terminal stays the app the muted audio tap asks capture permission for: under a launchd job the tap is denied, so a filtered run there starts no tap: every audio start is silenced, and each file that played sound is listed red with its rerun). `nice` and `renice` do not change the band, and `taskpolicy -b <cmd>` reproduces it.

## "Native API version mismatch" error

This error means the C++ binary is out of date. The app detects this automatically at startup:

```
[Magerie] Native API version mismatch. Expected N, got M. Re-run ./test.sh or ./run.sh to rebuild the C++ binary.
```

**Fix:** Run `./test.sh` or `./run.sh` (`.\test.ps1` / `.\run.ps1`): both rebuild C++ by default. Just drop `--no-build`.

**Why it happens:** A recent session was run with `--no-build`, so the compiled binary is stale relative to `src/`. Drop `--no-build` (see the section above).

## "Feature X works in node-graph but not in my example"

This usually means the example is reimplementing something poorly instead of reusing hooks. Compare imports between the working example and yours:

```bash
# Check what hooks node-graph.tsx uses
grep -E "^import.*from.*node-graph" js/src/examples/node-graph/node-graph.tsx
# Compare with your example
grep -E "^import.*from.*node-graph" js/src/examples/<category>/your-example.tsx
```

**Fix:** Import and use the same hooks (`useConnectionDrag`, `useNodeSelection`, etc.) instead of reimplementing.

## App shows old/default UI after JS changes

This means the JS bundle was built but not copied to the app bundle. The `run.sh` script builds JS to `js/dist/bundle.js` and copies it to `build/Magerie.app/Contents/Resources/bundle.js`. If the copy step fails or the script was interrupted, the app will show stale code.

**Fix:** Re-run `./run.sh` / `.\run.ps1`: they copy the bundle themselves. A bare `npm run build` never updates the app. A bare `cmake --build build` ships a bundle it builds itself from `js/src` whenever `js/src` or the native sources changed (#1434; Windows copies into `build\Release\Resources\bundle.js`). Manual fallback: `cp js/dist/bundle.js build/Magerie.app/Contents/Resources/bundle.js`

## `./run.sh` or `./test.sh` fails with "No matching export in node_modules/..."

The checkout's `js/node_modules` is older than `js/package-lock.json`: a pull bumped a pinned package (onejs-sl is the usual one) and nothing reinstalled it. Since 2026-10-18 the entry scripts (run, test, golden-path, bench, make-fixture) call `scripts/ensure-js-deps.mjs` first, which runs `npm ci` when the lockfile's hash changed, so this now shows only after a bare `npm run build` or `node build.js`. Fix: `cd js && npm ci` (or `node scripts/ensure-js-deps.mjs`), then run the script again. Seen 2026-09-30: `src/sl/body.ts: No matching export in "node_modules/onejs-sl/src/core.ts" for import "readsOf"` with onejs-sl 0.6.0 installed and 0.7.0 pinned.

## `./test.sh` in a fresh checkout or worktree: "No rule to make target ... js/dist/bundle.js"

The C++ build copies `js/dist/bundle.js` into the app (the `BundleCopy_JsBundle_*` target depends on it, #982; before that the message was "Error copying file"), and `./test.sh` builds only the test bundle, so a checkout that never ran `./run.sh` has no app bundle to copy and the build fails. Fix: `cd js && npm ci && node build.js` once, then `./test.sh` again.

## `./test.sh` hangs forever

The test binary waits indefinitely for JS to call `bootstrap`. If the JS bundle has a compile error or runtime error during initialization, `bootstrap` never registers and the app hangs. The test runner has a 600s timeout guard (`MAGERIE_TEST_TIMEOUT` overrides it; needs `gtimeout` from `coreutils`: `brew install coreutils`). A run that dies mid-suite with no summary at a varying point is that budget, not a crash: confirm by running the binary directly.

**Common causes:**
- Wrong imports in test files: use `from "./framework"` not `from "./framework/utils"` for `describe`, `test`, `expect`
- Wrong prop casing: use `testID` (capital ID), not `testId`
- Adding C++ virtual methods (e.g., to `ITextEngine.h`) and then re-running with `./test.sh --no-build`: the stale binary crashes on vtable mismatch. Drop `--no-build` to rebuild.

**Debug:** Run `cd js && npm run build:test` first to check for JS compile errors. If that succeeds, run the binary directly with a timeout: `gtimeout 15 ./build/Magerie-harness.app/Contents/MacOS/Magerie --test 2>&1 | head -20` (the copy test.sh makes under its own bundle id, `scripts/harness-app.mjs`) (Windows: `build\Release\Magerie.exe --test`). Run from the repo root; do not append a test name - the token after `--test` is read as the bundle path. A direct run has no muted audio tap, so its sound is silenced and a test that plays sound fails the run (#1004); `MAGERIE_TEST_AUDIBLE=1` to hear it on purpose.

## `./run.sh` dies with "Killed: 9", then "cp ... Operation not permitted"

`build/Magerie.app` got release-signed in place (Developer ID + hardened runtime; the release runbook signs into `build/`). Once such an app has been launched, macOS seals the bundle: copying `bundle.js` into `Resources` returns EPERM, and launching with a modified seal gets SIGKILLed. Diagnose with `codesign -dv build/Magerie.app`: a dev build should say `Signature=adhoc`; `Authority=Developer ID Application` means a release signing pass touched it.

**Fix:** clean-room rebuild: the stamp deletion is load-bearing (without it the fresh .app lacks `default.metallib`):

```bash
rm -rf build/Magerie.app build/metallib_copied.stamp && cmake --build build
```
