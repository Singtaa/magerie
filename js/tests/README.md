# Magerie Test Suite

Automated UI + system tests. They run inside the real Magerie binary (`--test` loads `test-bundle.js` instead of the app bundle), so tests drive the same native elements, layout, GPU and document code production does.

Full API (matchers, interaction helpers, native `magerie.*` test surface, patterns, troubleshooting): [docs/testing-api.md](../../docs/testing-api.md). Mandatory per-task checklists: [docs/verification-playbook.md](../../docs/verification-playbook.md).

## Running

```bash
./test.sh                        # build C++ (incremental) + JS test bundles, run everything in 4 shards
./test.sh --filter "node-graph"  # case-insensitive substring on suite/test names (one process)
./test.sh --parallel 2           # N shards in parallel
./test.sh --serial               # full run in one process (= --parallel 1)
./test.sh --explore              # = --filter "explore" with full output (agent UI exploration)
./test.sh --steam                # test the Steam-channel flavor (no updater)
./test.sh --js-only              # rebuild only the JS bundle (skip cmake entirely)
./test.sh --no-build             # skip the C++ rebuild: FOOTGUN after a pull or any src/ change
```

Windows: `.\test.ps1` with `-Filter`, `-Parallel`, `-Serial`, `-Explore`, `-Steam`, `-JsOnly`, `-NoBuild`, `-Gates`. A full run defaults to 5 shards (test.sh: 4; #1272, the 600 s cut); `-Serial` (or `-Parallel 1`) runs it in one process, and a filtered run is always one process.

`--filter` and the shard are baked into the bundle at build time via the `__TEST_FILTER__` / `__TEST_SHARD__` esbuild defines (`js/build.js`). The binary itself only understands `--test`, `--test=<bundle path>` (a `.bin` path is bytecode) and `--headless`; passing a filter after `--test` is parsed as the bundle path and nothing runs. To run the binary directly, bake the bundle first (`./test.sh --filter "x"` or `cd js && npm run build:test -- --filter "x"`), then `build/Magerie-harness.app/Contents/MacOS/Magerie --test` from the repo root (the copy test.sh makes under its own bundle id, so a run never writes the real Magerie's preferences; `node scripts/harness-app.mjs build/Magerie.app` remakes it). A direct run has no muted audio tap, so its sound is silenced and a test that plays sound fails the run (#1004); `MAGERIE_TEST_AUDIBLE=1` to hear it on purpose.

Before the suite runs, `test.sh` / `test.ps1` also gate: `tsc --noEmit`, lint (errors only; warnings are advisory), and every `scripts/check-*.mjs` gate listed in `scripts/run-gates.mjs` (the one list both runners read, with each gate's platforms; `check-tests-tsc.mjs` is a ratchet over the tests' own strict tsc, and `check-harness-identity.mjs` runs once the C++ build is done), plus an unregistered-test-file check (Step 1b). Tests import `js/src` through module entry points like app code does (`check-deep-imports.mjs` scans `js/tests` too); an internal that a test truly needs goes in `scripts/deep-imports-tests-allowlist.json` with its reason.

**Filter modes.** An exact test file name selects file mode (`./test.sh --filter graph-model`: only that file plus `tests/bootstrap.tsx` is bundled, every test in it runs, ~3s). Anything else is title mode (case-insensitive substring over suite/test titles in the full bundle). Any filtered run is the fast lane: only tsc gates it; `--gates` forces lint and the static checks, and a full `./test.sh` always runs them.

## Layout

```
js/tests/
├── index.tsx              # Entry point: imports every test file (see below), then ./bootstrap last
├── bootstrap.tsx          # Host contract: installs globalThis.bootstrap, starts the runner (shared with file mode)
├── framework/             # describe/test/expect, interactions, layout matchers, explore, timers, kernel parity
├── test-helpers/          # Mock factories: ExecutionContext, GPUContext, BrushGPU
├── fixtures/              # index.ts + layout.ts (shared constants), video/ clips, inference/ model, lottie/ sample,
│                          #   kernel-parity/ pixel baselines (own README)
├── bench/                 # Benchmarks; separate bundle + runner, see bench/README.md
├── video/                 # Demo-video shot system (camera + shots/), driven by video-recorder.test.tsx
├── graph-content-area-harness.tsx # GraphContentArea as App mounts it (tool settings, design tool, size commands)
├── node-graph-utils.ts             # NodeGraph interaction helpers
├── node-graph-test-providers.tsx   # Provider wrappers for NodeGraph tests
├── ports.ts                        # The one table of ports a suite binds (shards run in parallel)
├── react-importer.ts               # A second importer of React, for react-one-interop.test
├── terminal-cli-harness.tsx        # Shared harness for the `magerie` CLI suites (real Terminal node shell)
├── terminal-shell.ts               # Per-shell (zsh / pwsh) command literals for the terminal e2e suites
└── *.test.tsx             # ~1,060 test files
```

## Adding a test file

1. Create `js/tests/<name>.test.tsx`.
2. Register it in `js/tests/index.tsx`: `import "./<name>.test"`. Step 1b of `test.sh` fails the run on any unregistered `*.test.ts(x)`; files named `_scratch-*` are exempt.
3. Add the import above `settings-isolation.test` (which must stay the last test import) and `./bootstrap` (the last import overall); see framework/README.md.

```tsx
import { describe, test, expect, mountTestHarness, click, expectElement, auditLayout } from "./framework"

describe("Counter", () => {
    test("increments", () => {
        mountTestHarness(<Counter />)
        click("counter-btn")
        expectElement("counter-text").toBeVisible()
        expect(auditLayout("root").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
```

## Gotchas

- **`testID`, not `testId`**, in JSX props. Element lookups throw and dump the registered IDs when they miss.
- **`beforeEach`/`afterEach` go inside a `describe()`.** At module scope they throw at import. Two of the same kind in one `describe()` run in registration order.
- **Absence assertions need a liveness gate.** "No undo entry", "only one re-render" pass for free when the trigger never fired. Assert the trigger happened first, and confirm a new regression test goes RED with the fix stashed.
- **Capability suites skip as a whole.** `describeIf(isGPUAvailable(), ...)` (from `js/src/pipeline/gpu`) skips the suite when `magerie.gpu` is unbound at boot. A full run fails on any such skip (UNDER-COVERAGE, #437); a filtered run only reports it.
- **`console.error` fails the test.** The runner wraps every test in `captureConsole()`. Tests that expect an error use their own inner `captureConsole()`.
- **Default per-test timeout is 30s**; `test("name", { timeout: 10000 }, fn)` overrides it.
- **Advance time explicitly** (`advanceFrames()`, `magerie.advanceTime()`, mock timers) rather than waiting on real time; call `magerie.flushLayout()` after layout-changing interactions (the framework helpers do this for you).
- **The temp root is test.sh's, not the launcher's.** `test.sh` exports `TMPDIR` as the per-user temp dir before anything runs (#985), and each test process makes its own `magerie-test-<pid>` folder under it (`magerie.fs.tempDir`). A hidden `TMPDIR` inherited from an agent host made the MCP path-jail tests fail on some machines only.
- **Settings writes are sandboxed.** The framework redirects `magerie.settings` to a per-run scratch file; never call `_setPathForTests("")` (it reverts to the user's real `~/.magerie/settings.json`).
- **Diagnostics:** `test.sh` filters stderr. To see `fprintf`/`console.log`, bake a filtered bundle and run the binary directly with `--test` (see [docs/testing-api.md](../../docs/testing-api.md#diagnostic-logging-during-tests)). `screenshot("label")` from the framework writes PNGs to `build/explore-screenshots/`.

- **Skip honestly.** A capability guard is `describeIf(cond, ...)` or `return skip(missing("gpu"))` (a kind from `framework/skips.ts`), never a bare `return` (counted as a pass). See [docs/testing-api.md](../../docs/testing-api.md#skip-test-policy).
- **Shared mocks.** `createMockContext` / `createMockGPU` from `./test-helpers`, not a private `makeContext` (gated by `scripts/check-test-quality.mjs`).
- **Bind a port from `./ports`.** Shards run at once, so two suites on one port fail whichever binds second (#725). A suite that starts a server adds a `TEST_PORTS` entry with a one-line reason and binds that; a literal at `startServer(` / `startMCPTransport(` / `mcpServerPort` is gated by `scripts/check-test-quality.mjs`.
- **Read the slow list.** Every full run ends with the 10 slowest tests (`scripts/slow-tests.mjs`); a new test near the top is a regression.
- **Read the write list.** Every full run also prints its disk writes and the heaviest test files (`scripts/test-writes.mjs`, #1158), and goes red past the budget. A test writes as small as it can still prove its claim, deletes what it wrote, and keeps a file it only reads back in memory.
- **Read the texture list.** After each top-level suite the runner frees every texture made since it began and the suite still left alive, and every full run prints the files that left the most (`scripts/swept-textures.mjs`, #1271). A test releases what it makes and unmounts what it mounts; a row with neither is the app keeping a texture past the element or node that made it. An app cache that keeps textures past a suite by design is emptied before the sweep (`TEXTURE_CACHES` in `framework/runner.ts`); a new one shows as a later file failing on a dead texture id in a full only. `MAGERIE_TEXTURE_SWEEP=count` counts and frees nothing.

## Output

Console lists `✓ PASS` / `✗ FAIL` / `○ SKIP` per test plus a summary; a `✗ FAIL` line ends with the test's file (`[js/tests/<name>.test.tsx]`). The same results are emitted as JSON between `__TEST_RESULTS_JSON__` / `__END_TEST_RESULTS_JSON__` markers (`passed`, `failed`, `skipped`, `duration`, `suites` (each with its `file`), `standalone`). Exit code 0 = all passed, 1 = any failure. A failure prints its error, then the test's own captured console errors (the first 20 and a count of the rest), a filtered stack (QuickJS frames dropped, 10 lines) and the focused element. The registered testIDs are printed only under a testID lookup failure (`TestIdNotFoundError`, thrown by `getElement`); its message already names the nearest id (#922 H4). In the runners' failure listing each failure also carries `At: js/tests/<file>:<line>:<col>`, its first stack frame in a test file, mapped through the bundle's external sourcemap (`js/dist/test-bundle.js.map`, `scripts/map-test-stack.mjs`). The last run's whole output, stderr included, stays in `build/test-output/last-run.log` on both platforms, one section per shard or `--repeat` run.
