# Troubleshooting

## The test runner refuses to reuse a build

Run `./test.sh` or `.\test.ps1` without `--no-build` or `-NoBuild`.
The default build is incremental. When you skip it, the runner checks the
build channel and the native source stamp. A change under `src/` can make
an existing binary unsuitable even if you only want to run a JavaScript test.

## "Not inside Terminal" or "Scheduler band" on macOS

Run `./test.sh` and `./golden-path.sh` in Terminal at normal priority.
Allow Terminal to record system audio when prompted. Audio checks use a
muted tap to listen to the app. Background scheduling can also slow timers
and distort frame rates.

A full run stops if these environment checks fail. A filtered run warns.
Without the audio tap, the runner silences audio and lists any affected test
files as failures. Rerun those files in Terminal. From another shell,
`scripts/normal-prio.sh ./test.sh` uses a configured runner or opens a
background Terminal window.

## A feature works in the node graph example but not in mine

Compare your imports and providers with
`js/src/examples/node-graph/node-graph.tsx`. In particular, check how it
connects `useGraphActions` and `useUndoState` to `NodeGraph`.

## The app shows old UI after a JavaScript change

Run `./run.sh` or `.\run.ps1` from the repository root. The scripts build
and copy the bundle for the requested app or example. Running `npm run build`
in `js/` writes `js/dist/bundle.js` without updating the installed bundle.
CMake builds its own bundle from source. A fresh checkout needs no separate
JavaScript build before running the tests.

## "No matching export" in node_modules

Run `node scripts/ensure-js-deps.mjs` from the repository root. The run and
test scripts already do this before building. It runs `npm ci` when the
lockfile changes. To force a reinstall, run `npm ci` in `js/`.

## Tests stall or stop without a summary

1. Run `npm run build:test` in `js/` to check that the test bundle compiles.
2. From the repository root, run one file, for example
   `./test.sh --filter graph-model` or `.\test.ps1 -Filter graph-model`.
   Check `build/test-output/last-run.log` for errors during startup.
3. If the full bundle stalls before the first test, check that
   `js/tests/index.tsx` imports `./bootstrap` last. An imported module
   calling `createApp()` can replace the test entry point.

On macOS, `test.sh` uses `gtimeout` or `timeout` when available.
The default budget is 600 seconds. Set `MAGERIE_TEST_TIMEOUT` in seconds
if the log confirms that the run exceeded that budget.

## "Killed: 9" or "Operation not permitted" while replacing a macOS bundle

Check the signature with `codesign -dv build/Magerie.app`. If it shows
`Authority=Developer ID Application`, replacing files in that signed bundle
can invalidate its signature. Keep signed copies outside the build directory.
Move the build directory aside and run `./run.sh` to create a fresh
development build.
