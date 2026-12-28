# Kernel Parity Baselines

Cross-platform pixel-exact regression baselines for `IRenderer` kernel
ports (`#226`). Each `.bin` file is the raw stored bytes of a kernel's
output for a fixed input fixture. Tests in
`js/tests/kernel-parity.test.tsx` byte-diff the live output against
these baselines on every run, on both Mac and Windows.

The motivation comes from `#219`: a source-level audit of `D2DRenderer`
kernels found 8 of 10 `Apply*` overrides + 1 `Generate*` had silent
drift from the Mac MSL reference. All were invisible until exercised
with the specific input class that triggered them. The baselines here
make that drift fail the suite byte-for-byte on both platforms (there is
no CI; `./test.sh` / `.\test.ps1` on each box) instead of waiting for the
next audit to rediscover the bug.

## Format

Each file is the raw bytes returned by `magerie.gpu.readbackTexture()`
for the kernel output. That's RGBA premultiplied stored bytes (the
native readback path normalizes the BGRA-on-Windows storage to RGBA
for JS callers). File size = `width × height × 4`. Width and height
are recorded by the producing test, not stored in the file -- the
harness checks size match before byte-diff.

The path under this directory mirrors the test's `name` argument:
`assertKernelOutput(textureId, "blur/opaque-uniform")` reads/writes
`kernel-parity/blur/opaque-uniform.bin`.

## Workflow

### Verify (default)

Just run the test suite. The harness reads the committed baseline and
asserts a byte-diff within `±1` per channel (configurable per call).
Any drift fails the specific test with the exact pixel location that
diverged.

```sh
./test.sh --filter "kernel parity"      # Mac
.\test.ps1 -Filter "kernel parity"      # Windows
```

If a baseline file is missing, the test fails and says how to record it,
unless the name is listed in `pending-mac.json` (below), where it skips
with a log line.

### Record (regenerate baselines)

Recording is opt-in via a sentinel file. Touch it, run the tests
(which now write baselines instead of comparing, and fail naming each
baseline they wrote, #974), then remove it and run again to check them:

```sh
touch js/tests/fixtures/kernel-parity/.record
./test.sh --filter "kernel parity"
rm js/tests/fixtures/kernel-parity/.record
git add js/tests/fixtures/kernel-parity/
git commit -m "test: regenerate kernel-parity baselines"
```

The sentinel `.record` is gitignored so it can't be accidentally
committed. The harness checks for its existence on every test, so
you can leave it touched mid-run without restarting. A record run never
passes: every test that recorded fails with the names it wrote, so a
sentinel left behind cannot turn a run green. A full `./test.sh` refuses to
start while the sentinel exists: record with a filtered run.

> **The sentinel is global: it re-records EVERY fixture the run
> touches, not just the one you're working on.** There is no per-fixture
> record mode. So recording one new baseline on a non-reference platform
> silently rewrites every other baseline in the run with that platform's
> output, and `git add js/tests/fixtures/kernel-parity/` commits the lot.
> The overwrites pass their own tests afterwards (they now match
> themselves), so nothing goes red to warn you. Note that a fixture which
> was PASSING still shows up as modified: verification allows +/-1 per
> channel, recording writes the exact live bytes, so a sub-tolerance
> difference becomes a real file change. Those diffs are no-ops that
> commit as if they were findings. Measured on #668: a run whose only
> genuine drift was 2 fixtures rewrote 13. **Always `git status`
> after a record run and revert baselines you did not mean to touch.**
> Narrowing the run with `--filter` limits the blast radius but does not
> eliminate it: every fixture inside the filtered suite still re-records.

### When to re-record

- **A kernel's algorithm legitimately changes** (e.g., a sigma tweak,
  a new mode, a contract update). The test will fail with a size
  mismatch or pixel drift; re-record on the reference platform.
- **Floating-point rounding shifts** beyond the `±1` tolerance after
  a compiler upgrade or platform-driver change. Rare. Investigate
  whether the math actually changed before re-recording.
- **Adding a new kernel / new fixture.** First run fails with "no
  baseline"; touch the sentinel to record the initial. The static
  `scripts/check-kernel-parity.mjs --check` (run by `test.sh` /
  `test.ps1`) also fails on any fixture the suite references by a
  literal name without a `<name>.bin` on disk. If the baseline must be recorded on Mac (the
  `brush/*` policy below) and you are on Windows, list the name in
  `pending-mac.json` in this directory (create it; a JSON array of fixture
  names, e.g. `["brush/new-mode"]`) so the gate passes; the Mac run records the
  baseline and removes the entry. An entry whose baseline has landed
  is reported as stale and fails the gate, so the list never silently
  accumulates.

## Reference platform

Mac is the algorithmic reference (the MSL kernels in
`src/platform/apple/shared/MetalRenderer.mm` are the spec; Windows
ports in `src/platform/windows/D2DRenderer.cpp` mirror them). Baselines
should ideally be recorded on Mac.

That said, the `±1` per-channel tolerance absorbs the small
float-rounding differences between Metal's GPU compute and the
Windows CPU port, so baselines recorded on Windows post-`#219` audit
work for both platforms in practice. If you regenerate, prefer Mac.

The `brush/*` baselines (`#503`) are Mac-recorded by policy, not
convenience: they pin a production-shaped canvas stroke, so they carry
the stamp kernel, the per-dab live-preview composite and the commit
composite at once, and Mac's MSL is the spec for all three. Do not
record them on Windows.

## Initial baseline provenance

The baselines committed in the first batch were recorded on Windows
immediately after the `#219` audit completed (commit `165682f0` and
ancestors). Mac was verified algorithmically via source-level diff
against MSL kernels. Re-recording on Mac at any point is welcome.

## JS-supplied shader twins (#585)

The `Apply*` / `Brush*` blocks cover IRenderer kernels, whose two
implementations live in the renderer files. A second and larger family lives in
JS: every module under `js/src/nodes/` with an `_HLSL =` constant, an HLSL
emitter function (`_kernel.ts`) or a single-source `defineFilterKernel(...)`
call (49 at last count) ships an MSL string AND an HLSL string of the same algorithm, handed to `compileAndRunShader` at runtime. Nothing held
those together except a comment asking the next editor to keep them in sync.

Coverage is declared with a marker comment above the describe block:

```tsx
// @js-twin material/litPreview
describeIf(isGPUAvailable(), "JS shader twins - material lit preview", () => {
```

`scripts/check-kernel-parity.mjs` scans `js/src/nodes/` for those twin modules
and requires each to be either marked with `@js-twin` in a test (usually
`kernel-parity.test.tsx`; `sl-parity.test.tsx` holds both platforms to OneJS's
goldens) or listed in that script's `JS_TWIN_GAPS`. A marker naming no twin
module is stale and fails the gate. The gap list was seeded with the full existing set
on purpose: the goal is not to retrofit every twin at once, it is that a NEW
twin cannot ship without a fixture or a deliberate entry. Tighten as fixtures
land.

The module key is the path under `src/nodes/` without the extension and without
a trailing `/definition`, e.g. `filters/curvature`, `material/litPreview`.

**Pick inputs that exercise the branches the twins can diverge in.** The lit
preview fixtures use a saturated albedo with a bright quadrant (sRGB decode plus
the tonemap knee), a normal that tilts across the frame (the Y-flip and the
Toksvig gather - a flat normal skips Toksvig entirely), and a metal/dielectric
pair (the diffuse and ambient-floor split). Uniform inputs would pass against
almost any divergence.

## Image import (#790)

`image-import/` holds the Mac's ColorSync result for a 343-colour grid tagged
with profiles built in `js/tests/import-wide-gamut.test.tsx` from the
published parameters of Display P3, ROMM RGB and Adobe RGB (1998) (no vendor
profile bytes). Windows converts those profiles in-house
(`D2DRenderer.cpp`, `ConvertMatrixShaper`) and must land within 1. Record
them on the Mac only. A missing file fails the test, as everywhere (the
presence gate above reads only `kernel-parity.test.tsx`).

## `ojplay/`: goldens for OJPlay's parity harness

`js/tests/ojplay-goldens.test.tsx` records Normal Map, Slope Blur,
Histogram Scan, Curvature, Ambient Occlusion, Auto Levels, Channel Math,
Directional Warp and Pixelate, then set C (Curves, Material Light on a
Material (a Material Preview since the fold; tex keeps the name), HSL Adjust, Gradient, Mask, Solid Color, Alpha Merge) and set D
(SDF Shape, Channel Shuffle, Distance, Threshold, Composite) and set E (Tile
Grid: Height, Random and UV, a case per output port) for
OJPlay's `tex` parity harness. Cases
are 32 x 32 unless the manifest's `size` says otherwise (Distance at 128,
the boards' vesicas at 96 x 64 and 72 x 14). A Bit Depth 32 case's output
is RGBA32F floats (manifest `format: "rgba32f"`, its tolerance in float
units, 1/8192: an 8-bit or half-float target fails), read back in float. Beside
the outputs (`<node>/<case>.bin`) are the inputs (`inputs/<name>.bin`, so a
port never regenerates one) and `manifest.json`: per case the node, every
param resolved, which input feeds which port, and the output's tiles flag.
A port fed by another node (Material Light's `in-material`) holds that
node, its resolved params and its inputs in place of a file.
The suite fails when the manifest and the cases disagree. Re-recording
writes the manifest with `magerieCommit: "FILL-ME"`: set it by hand to the
main the baselines were recorded on, or the suite stays red. A new case is
one row in the test's `CASES`.
