# Magerie Test Suite

Automated UI + system tests. They run inside the real Magerie binary (`--test` loads `test-bundle.js` instead of the app bundle), so tests drive the same native elements, layout, GPU and document code production does.

See [the test API](../../docs/testing-api.md) for matchers, interaction helpers and native test functions. The [verification playbook](../../docs/verification-playbook.md) has checklists by task.

## Running

```bash
./test.sh                        # build and run the full suite
./test.sh --affected             # static checks and tests selected from changes since origin/main
./test.sh --filter "node-graph"  # case-insensitive substring on suite/test names (one process)
./test.sh --parallel 2           # N shards in parallel
./test.sh --serial               # full run in one process (= --parallel 1)
./test.sh --explore              # = --filter "explore" with full output (agent UI exploration)
./test.sh --steam                # test the Steam-channel flavor (no updater)
./test.sh --js-only              # rebuild only the JS bundle (skip cmake entirely)
./test.sh --no-build             # reuse a matching native build (checks the source stamp)
```

On Windows, use `.\test.ps1` with `-Affected`, `-Filter`, `-Parallel`, `-Serial`, `-Explore`, `-Steam`, `-JsOnly`, `-NoBuild` or `-Gates`. A filtered or serial run defaults to one process. See `./test.sh --help` or `.\test.ps1 -Help` for options and [BUILD.md](../../BUILD.md#test) for choosing a base branch.

`js/build.js` applies filters and shard selection when building the test bundle. The argument after `--test` is a bundle path. To run a filtered bundle directly on macOS after building the harness, run `npm run build:test -- --filter graph-model` in `js/`, then `build/Magerie-harness.app/Contents/MacOS/Magerie --test=js/dist/test-bundle.js` from the repository root. Direct runs lack the muted audio tap. Use the wrapper for tests that play sound.

Before the suite runs, `test.sh` / `test.ps1` also gate: `tsc --noEmit`, lint (errors only; warnings are advisory), and every `scripts/check-*.mjs` gate listed in `scripts/run-gates.mjs` (the one list both runners read, with each gate's platforms; `check-tests-tsc.mjs` is a ratchet over the tests' own strict tsc, and `check-harness-identity.mjs` runs once the C++ build is done), plus an unregistered-test-file check (Step 1b). Tests import `js/src` through module entry points like app code does (`check-deep-imports.mjs` scans `js/tests` too); an internal that a test truly needs goes in `scripts/deep-imports-tests-allowlist.json` with its reason.

**Filter modes.** An exact test file name selects file mode (`./test.sh --filter graph-model`: only that file plus `tests/bootstrap.tsx` is bundled, every test in it runs, ~3s). Anything else is title mode (case-insensitive substring over suite/test titles in the full bundle). Any filtered run is the fast lane: only tsc gates it; `--gates` forces lint and the static checks, and a full `./test.sh` always runs them.

## Layout

```
js/tests/
├── index.tsx              # Entry point: imports every test file (see below), then ./bootstrap last
├── bootstrap.tsx          # Host contract: installs globalThis.bootstrap, starts the runner (shared with file mode)
├── framework/             # describe/test/expect, interactions, layout matchers, explore, timers, kernel parity
├── test-helpers/          # Mock factories: ExecutionContext, GPUContext, BrushGPU
├── fixtures/              # video clips, inference models, Lottie samples and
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
└── *.test.tsx             # Test suites
```

## Adding a test file

1. Create `js/tests/<name>.test.tsx`.
2. Register it in `js/tests/index.tsx`: `import "./<name>.test"`. Step 1b of `test.sh` fails the run on any unregistered `*.test.ts(x)`; files named `_scratch-*` are exempt.
3. Keep `import "./bootstrap"` last. It installs the entry point after all test modules load.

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
- **Diagnostics.** Read `build/test-output/last-run.log` for stderr and console output. `screenshot("label")` from the framework writes PNGs to `build/explore-screenshots/`.

- **Skip honestly.** A capability guard is `describeIf(cond, ...)` or `return skip(missing("gpu"))` (a kind from `framework/skips.ts`), never a bare `return` (counted as a pass). See [docs/testing-api.md](../../docs/testing-api.md#skip-test-policy).
- **Shared mocks.** `createMockContext` / `createMockGPU` from `./test-helpers`, not a private `makeContext` (gated by `scripts/check-test-quality.mjs`).
- **Bind a port from `./ports`.** Shards run at once, so two suites on one port fail whichever binds second (#725). A suite that starts a server adds a `TEST_PORTS` entry with a one-line reason and binds that; a literal at `startServer(` / `startMCPTransport(` / `mcpServerPort` is gated by `scripts/check-test-quality.mjs`.
- **Read the slow list.** Every full run ends with the 10 slowest tests (`scripts/slow-tests.mjs`); a new test near the top is a regression.
- **Read the write list.** Every full run also prints its disk writes and the heaviest test files (`scripts/test-writes.mjs`, #1158), and goes red past the budget. A test writes as small as it can still prove its claim, deletes what it wrote, and keeps a file it only reads back in memory.
- **Read the texture list.** After each top-level suite the runner frees every texture made since it began and the suite still left alive, and every full run prints the files that left the most (`scripts/swept-textures.mjs`, #1271). A test releases what it makes and unmounts what it mounts; a row with neither is the app keeping a texture past the element or node that made it. An app cache that keeps textures past a suite by design is emptied before the sweep (`TEXTURE_CACHES` in `framework/runner.ts`); a new one shows as a later file failing on a dead texture id in a full only. `MAGERIE_TEXTURE_SWEEP=count` counts and frees nothing.

## Output

Console lists `✓ PASS` / `✗ FAIL` / `○ SKIP` per test plus a summary; a `✗ FAIL` line ends with the test's file (`[js/tests/<name>.test.tsx]`). The same results are emitted as JSON between `__TEST_RESULTS_JSON__` / `__END_TEST_RESULTS_JSON__` markers (`passed`, `failed`, `skipped`, `duration`, `suites` (each with its `file`), `standalone`). Exit code 0 = all passed, 1 = any failure. A failure prints its error, then the test's own captured console errors (the first 20 and a count of the rest), a filtered stack (QuickJS frames dropped, 10 lines) and the focused element. The registered testIDs are printed only under a testID lookup failure (`TestIdNotFoundError`, thrown by `getElement`); its message already names the nearest id (#922 H4). In the runners' failure listing each failure also carries `At: js/tests/<file>:<line>:<col>`, its first stack frame in a test file, mapped through the bundle's external sourcemap (`js/dist/test-bundle.js.map`, `scripts/map-test-stack.mjs`). The last run's whole output, stderr included, stays in `build/test-output/last-run.log` on both platforms, one section per shard or `--repeat` run.
