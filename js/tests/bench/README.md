# Magerie Benchmarks

Performance benchmarks for Magerie, separate from the test suite.

## Usage

```bash
# Run all benchmarks
./bench.sh

# Rebuild C++ first
./bench.sh --build

# Filter by name
./bench.sh --filter mount
./bench.sh --filter "full-rerender"

# Regression gate
./bench.sh --save-baseline   # Five runs to .bench-baseline.json: each row its median, spread and threshold
./bench.sh --compare         # Three runs against it, with the same --filter: exits 1 when a row moves past its own threshold
./bench.sh --runs N          # Launch the bench N times (a row's time is its median across them)
```

## Adding Benchmarks

Create a `.bench.tsx` file and import it from `index.tsx` (benches are bundled by `npm run build:bench`, i.e. `node build.js --bench`, into `bench-bundle.js`; `--filter` arrives as the `__BENCH_FILTER__` define):

```ts
import { bench, benchSuite } from "./runner"

benchSuite("my-component", () => {
    bench("operation-name", () => {
        // Code to benchmark: this function is timed
        mountTestHarness(<MyComponent />)
        flushAll()
    })

    bench("heavy-op", () => {
        // ...
    }, { warmup: 3, iterations: 10 })  // Override defaults
})
```

**API:**
- `bench(name, fn, opts?)`: Register a benchmark. Default: 2 warmup, 5 iterations.
- `benchSuite(name, fn)`: Group benchmarks under a prefix.

**Options:**
- `warmup`: Number of warmup runs (default 2, discarded)
- `iterations`: Number of measured runs (default 5)
- `setup`: Function called before each run (warmup + measured). Not timed. Use to mount a graph or reset state so only the interaction is measured.

## The cap on a launch

A launch has no fixed timeout. The runner prints `[bench-row] i/N begin <name>` and `[bench-row] i/N end <ms>ms <name>` around each row, and `scripts/bench-watch.mjs` gives each row its own cap: 4 times its whole wall time in the saved baseline (`wallMs`: setups, warmups and measured runs), at least 60 s, or 300 s for a row the baseline does not have. A row past its cap stops the launch, and the line names it (#1303). The fixed 300 s it replaced failed by itself once a quiet Windows launch took 290 s. A row that runs long on purpose needs nothing more: its saved wall time sets its cap.

## Interpreting Results

```
  Benchmark                          min    median      max
  mount 10n                         12ms     14ms     18ms
```

- **min**: Best case (least GC pressure, warm caches)
- **median**: Typical case (use for comparisons)
- **max**: Worst case (GC pauses, cold caches)

Each benchmark runs the function multiple times (default 5) after warmup runs (default 2). The warmup runs are discarded.

## Architecture

- `runner.ts` - Core benchmark engine (`bench()`, `benchSuite()`, `runBenchmarks()`)
- `index.tsx` - Entry point, bootstraps into the app via `--test` mode
- `node-graph.bench.tsx` - NodeGraph interaction benchmarks (mount, pan, zoom, drag, rerender)
- `param-change.bench.tsx` - Slider-tick native re-marshal cost: full re-push vs targeted (#266)
- `execute-pass.bench.tsx` - Pipeline execute-pass wall time, cold + param-cone (AGR #301)
- `document-open.bench.tsx` - Synchronous io half of document open (AGR #301)
- `canvas-composite.bench.tsx` - Layer composite cost on the paint canvas
- `undo-memory.bench.tsx` - Paint-undo snapshot memory profile (informational)
- `brush-taper-lag.bench.tsx` - Brush width-catch-up lag + re-stamp cost instrument (#248/#394)
- `brush-preview-regen.bench.tsx` - Brush node auto-preview regen per slider tick (33 ms throttle): dab replay, stamp, composite, hand-off to the board (#547 items 3, 4)
- `graph-push.bench.tsx` - Full graph push, 31-level document (open, level swap, whole-graph undo): native setGraph, child-graph shadow, per-node Subgraph mirrors (#894)
- `paint-commit-cost.bench.tsx` - Pen-lift cost vs canvas size: CommitStroke touches only the stroke's padded bounds (brush review 2026-10-11, A)
- `paint-frame-cost.bench.tsx` - Live-stroke frame time on the real board against brush size, canvas size and stroke speed; hitches = dropped frames (#767 finding 11). `--filter paint-frame`
- `tilt-oval-stamp.bench.tsx` - Textured stamp batch cost, round dabs against per-dab roundness (the tilt oval); same dabs every arm, GPU-synced. `--filter tilt-oval`
- `timeline-waveform.bench.tsx` - One build of a Video Timeline's waveform, three minutes of audio at an empty timeline's resting zoom under a node-wide window (#647, #651). `--filter timeline-waveform`
- `stroke-engine-ab.bench.tsx` - The native and JS stroke engines on the same stroke, unpaced and paced to 16 ms: dabs and fused-kernel work per frame, native / js ratios (#770); and the width catch-up's final fires vs re-fires with taper on and off (Ink, Pencil). `--filter stroke-engine-ab`
- `bench.sh` / `bench.ps1` (repo root) - runner: builds JS (and C++ with `--build` / `-Build`), copies the bundle, runs the app, formats output, saves/compares `.bench-baseline.json`

Output is JSON between `__BENCH_RESULTS_JSON__` markers for machine parsing.

## Current Benchmarks

| Benchmark | What it measures |
|-----------|-----------------|
| mount 10/20/30n | First render of N-node graph |
| pan 20n/100n x10 | 10 consecutive scroll events past drift threshold (sustained panning) |
| zoom 20n x5 | 5 magnify events crossing 15% scale threshold (sustained zoom) |
| drag-node 20n/100n | Drag a node 100px (pointer down + 10 moves + up) |
| drag-connection 20n | Drag from output port to input port (threshold + 5 moves + drop) |
| select-node 20n | Click to select a node in 20-node graph |
| full-rerender 10/20/30/100n | Unmount + remount (structural change; 100n = the open remount storm) |
| info elements-per-node | Element count per additional node (informational) |
| param-resync full-repush/targeted | Per-slider-tick graph re-marshal: today's full re-push vs #266 targeted path |
| execute-pass cold 12/30/100n | Full pipeline pass on a never-seen graph (open-time first pass) |
| execute-pass param-cone 12/30/100n | Pass after one upstream param change (slider debounce-gap freeze) |
| execute-pass param-toggle 30n | Alternating a param between two already-cached values: pure cache walk, orders of magnitude below param-cone. Regressing toward param-cone means force-eviction is back or cache-hit version stability broke |
| document-open 30/100n x5 | openDocumentForEdit + close on a synthesized .mage (io half of open only) |
| open-to-interactive 100n | The board's mount at open: a 100-node board, every node rendered in the first frame |
| mount 20n+brush, drag-node 20n brush | Same graphs with a Brush node (its heavy control stack); a regression vs the plain 20n row means the brush node re-renders per pointer frame again |
| canvas idle composite | Idle-frame composite cost, 5-layer 1024 canvas |
| undo-region memory profile | Paint-undo snapshot memory (informational, prints MB tables) |
| brush-taper-lag lag/lever/stutter matrices | Width catch-up lead lag: onset/fill gap, taper-lever sweep, per-frame jumpiness per tick cadence (informational `[info]` lines) |
| brush-taper-lag stroke cost tick=33/8ms | Wall time of a full catch-up stroke (forward pass + grow ticks) at 33ms vs 8ms cadence |
| stroke-engine-ab native vs js | Airbrush 100/200, routes A and B, unpaced and paced to 16 ms: frame wall time, dabs and fused-kernel thread-dab iterations per frame per engine, and a "same work" verdict (`[info]` lines) |
| stroke-engine-ab catch-up fires | Ink and Pencil 100/200, taper on (the chip-click brush) and off (End Length 0), native, paced 16 ms: final fires vs catch-up re-fires per stroke and per frame, fires per birth, the lift, kernel work and wall time per frame (`[info]` lines) |

## Windows: the test window's timer (#1292)

Since 2 Nov 2026 every `--test` window on Windows is cloaked (09cccad74), and
Windows 11 stops honouring a cloaked or minimized process's 1 ms timer about
9 s after it starts: its `Sleep(1)` and its timed waits then take about
15.6 ms. So every Windows bench run since 2 Nov measured a throttled process,
and a `-Compare` against a baseline saved before then compared a cloaked run
with a shown one. Each run now prints the window's state and a `Sleep(1)`
sample at its end (`[test-window] at the end: ...`). Read that line before
reading a Windows row as a regression. Save a fresh Windows baseline only on
the setup the comparison will run on.

## GPU time on a power-capped GPU

On a GPU running at its power cap (the Windows box's RTX 3080 at 166 W), the
milliseconds a pass takes measure the clock as much as the work. The clock
drops as the GPU's duty cycle rises: SM 1382 MHz at 89% busy vs 1579 MHz at
60% (#770). So in an unpaced bench (frames back to back, a sync
per frame), whichever variant spends LESS CPU per frame keeps the GPU busier
and reads as MORE GPU time for the same work. That made the native stroke
engine look 15-30% costlier on the stamp kernel, with identical kernel work.
A bench that moves the pointer a fixed distance per frame also makes the input
faster on the faster variant, which changes what the stroke draws.

To compare two variants' GPU cost: pace frames to a fixed period, compare the
work (`magerie.canvas._fusedDabWorkTake()` for the stamp kernels), and if you
need milliseconds, log the clock beside them (`nvidia-smi
--query-gpu=timestamp,clocks.sm,power.draw,clocks_throttle_reasons.active
--format=csv -lms 100`) and compare at equal duty cycle.
