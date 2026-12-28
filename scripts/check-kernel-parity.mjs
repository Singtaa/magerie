#!/usr/bin/env node
// check-kernel-parity.mjs — GPU kernel cross-platform coverage drift guard (audit-12).
//
// Every new kernel comes with a parity test. The #226 harness
// (js/tests/kernel-parity.test.tsx) asserts byte-exact Mac/Windows equivalence,
// but it is a hand-maintained set of describe("ApplyX") blocks with nothing that
// fails when a new kernel ships without a fixture — the exact drift class that
// motivated the harness (8 of 10 kernels had silent drift before it existed).
//
// This gate parses the Apply* virtuals from IRenderer.h and the covered kernels
// from kernel-parity.test.tsx, and fails if any kernel is neither covered nor
// in KNOWN_GAPS. New kernels must land with a fixture or an explicit, justified
// KNOWN_GAPS entry. Existing gaps are logged every run (no silent caps).
//
// Modes:
//   node scripts/check-kernel-parity.mjs           report (always exit 0)
//   node scripts/check-kernel-parity.mjs --check   gate: exit 1 on any kernel
//                                                  not covered and not a known gap,
//                                                  or any referenced fixture with
//                                                  no baseline on disk (M15)

import { readdirSync, statSync, existsSync } from "node:fs"
import { dirname, resolve, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const IRENDERER = resolve(ROOT, "src/core/renderer/IRenderer.h")
const PARITY = resolve(ROOT, "js/tests/kernel-parity.test.tsx")
const NODES = resolve(ROOT, "js/src/nodes")
const FIXTURES = resolve(ROOT, "js/tests/fixtures/kernel-parity")
const PENDING_MAC = resolve(FIXTURES, "pending-mac.json")

// Kernels that intentionally lack a parity fixture today. Tighten as fixtures
// land; never loosen without a reason.
// (ChannelSplit / ChannelMerge / FloodFillRandomGrayscale were listed here
// after their fixtures had already landed; the script had been reporting them
// as stale every run. Dropped 2026-07-27 with the Brush* extension.)
const KNOWN_GAPS = new Set([
    // Shares ResizeTexture's kernel on both platforms (it resizes into a
    // private texture and blits it back to the CPU), so ResizeTexture's
    // fixtures pin the filter maths. What is genuinely uncovered is the
    // readback packing, which a pixel-diff fixture cannot express.
    "ResizeAndReadTexture",
])

// Kernel-name prefixes this gate watches. `Apply` was the original scope, and
// that narrowness was itself a bug: the whole `Brush*` family (stamp, textured,
// their batch entry points, smudge, clone, heal) sat outside the gate, so
// BrushSmudge shipped with no fixture AND no compute kernel at all — a
// full-canvas CPU readback per dab that survived months of "every kernel is
// covered" reporting (#503). Adding a new prefix here is cheap; leaving one out
// is how the next silent gap happens.
// `Generate` and `Resize` joined in the 2026-08-22 review, for the same reason
// and after the same kind of miss: #570 rewrote ResizeTexture's minification on
// both platforms, and the two bodies came out different (Metal took bilinear
// taps, the HLSL twin truncating point Loads). The gate reported "every kernel
// is covered" throughout, because ResizeTexture was never in its scope.
const KERNEL_PREFIXES = ["Apply", "Brush", "Generate", "Resize"]
const prefixed = name => KERNEL_PREFIXES.some(p => name.startsWith(p))
const NAME_RE = new RegExp(`\\b((?:${KERNEL_PREFIXES.join("|")})[A-Za-z]+)\\s*\\(`)
const COVERED_RE = new RegExp(`"((?:${KERNEL_PREFIXES.join("|")})[A-Za-z]+)`)

// Parse declared kernels (virtual Apply* / Brush* in IRenderer.h)
const kernels = new Set()
for (const line of readText(IRENDERER).split("\n")) {
    if (!line.includes("virtual")) continue
    const m = line.match(NAME_RE)
    if (m && prefixed(m[1])) kernels.add(m[1])
}

// Parse covered kernels (describe / describeIf blocks in the suite)
// Both forms count as covered. A platform-gated `describeIf(..., { platformGated })`
// block still HAS its fixtures and still enforces on the reference platform —
// it is a tracked platform gap, not a missing fixture, and the test runner
// already reports those separately by name ("platform-gated suites skipped by
// design"). Matching only the bare `describe(` form made a fixture look like
// it had vanished the moment it was gated, which is the opposite of useful.
// Line-based rather than one regex because a describeIf condition can contain
// parens (`!isWindowsPlatform()`).
const covered = new Set()
for (const line of readText(PARITY).split("\n")) {
    const call = line.match(/\bdescribe(?:If)?\(/)
    if (!call) continue
    const name = line.slice(call.index).match(COVERED_RE)
    if (name) covered.add(name[1])
}

// Classify
const uncovered = [...kernels].filter(k => !covered.has(k))
const newGaps = uncovered.filter(k => !KNOWN_GAPS.has(k)).sort()
const knownGapsHit = uncovered.filter(k => KNOWN_GAPS.has(k)).sort()
const staleGaps = [...KNOWN_GAPS].filter(k => covered.has(k) || !kernels.has(k)).sort()

console.log(`GPU kernel parity coverage: ${covered.size}/${kernels.size} kernels have a fixture`)
console.log("")
if (knownGapsHit.length > 0) {
    console.log(`Known gaps (no fixture yet): ${knownGapsHit.join(", ")}`)
}
if (staleGaps.length > 0) {
    console.log(`Stale KNOWN_GAPS entries (now covered or removed — drop them): ${staleGaps.join(", ")}`)
}
if (newGaps.length === 0) {
    console.log("No new uncovered kernels.")
} else {
    console.log(`New uncovered kernels (need a parity fixture): ${newGaps.join(", ")}`)
}

if (process.argv.includes("--check") && newGaps.length > 0) {
    console.error("")
    console.error(`✗ ${newGaps.length} kernel(s) ship without a parity fixture: ${newGaps.join(", ")}`)
    console.error("  Add an opaque + semi-transparent fixture in js/tests/kernel-parity.test.tsx,")
    console.error("  or add a justified entry to KNOWN_GAPS in this script.")
    process.exit(1)
}
// A stale entry is slack a later kernel could spend without a fixture
// (#822 item 19): drop it, as pending-mac.json entries are dropped below.
if (process.argv.includes("--check") && staleGaps.length > 0) {
    console.error("")
    console.error(`✗ Stale KNOWN_GAPS entries (now covered or removed): ${staleGaps.join(", ")}. Drop them from this script.`)
    process.exit(1)
}

// JS-supplied shader twins (#585)
//
// The scan above covers IRenderer's Apply* / Brush* kernels, whose two
// implementations live in the renderer files. A SECOND and larger family of
// twin pairs lives in JS: modules under src/nodes/ that ship an MSL string and
// an HLSL string of the same algorithm, handed to compileAndRunShader at
// runtime. Nothing held those together except a comment asking the next editor
// to keep them in sync, so a change landing in one twin and not the other
// shipped a platform-specific difference with no gate firing.
//
// A module counts as covered when a test file under js/tests carries an
// `@js-twin <module>` marker for it: usually kernel-parity.test.tsx (Mac and
// Windows byte-compared against one baseline), or a suite that holds both
// platforms to one external oracle (sl-parity.test.tsx: OneJS's goldens). A
// marker that names no twin module is stale and fails --check, so a typo cannot
// pass for coverage. Everything else must be in JS_TWIN_GAPS,
// which is seeded with the full existing set: the point is not to retrofit 47
// fixtures today, it is that a NEW twin cannot ship without either a fixture or
// a deliberate entry here. Tighten as fixtures land; never loosen silently.

function walk(dir) {
    const out = []
    for (const entry of readdirSync(dir)) {
        const full = resolve(dir, entry)
        if (statSync(full).isDirectory()) out.push(...walk(full))
        else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full)
    }
    return out
}

/** Module key: path under src/nodes/ without the extension, and without a
 *  trailing `/definition` (one shader family per node reads better than
 *  `filters/curvature/definition`). */
function moduleKey(file) {
    let key = relative(NODES, file).split(sep).join("/").replace(/\.tsx?$/, "")
    return key.replace(/\/definition$/, "")
}

const jsTwins = new Set()
for (const file of walk(NODES)) {
    const src = readText(file)
    // A twin pair is an HLSL shader constant, an HLSL emitter function
    // (_kernel.ts), or a single-source defineFilterKernel
    // call (one body, both dialects emitted). Files with only one language are
    // single-platform by design and out of scope.
    if (/_HLSL\s*=|\bdefineFilterKernel\s*\(|function\s+\w*HLSL\s*\(/.test(src)) jsTwins.add(moduleKey(file))
}

// Every marker, with where it sits. A marker counts only when it names a real
// twin module: one that names nothing (a typo, a renamed or deleted module)
// covers nothing and fails --check as stale, so it cannot pass for coverage.
const jsMarkers = new Map()
const TESTS = resolve(ROOT, "js/tests")
for (const file of walk(TESTS).filter(f => f.endsWith(".test.tsx"))) {
    const lines = readText(file).split("\n")
    lines.forEach((line, i) => {
        for (const m of line.matchAll(/@js-twin\s+([\w/-]+)/g)) {
            const at = `${relative(ROOT, file)}:${i + 1}`
            jsMarkers.set(m[1], [...(jsMarkers.get(m[1]) ?? []), at])
        }
    })
}
const jsCovered = new Set([...jsMarkers.keys()].filter(k => jsTwins.has(k)))
const jsStaleMarkers = [...jsMarkers.keys()].filter(k => !jsTwins.has(k)).sort()

const JS_TWIN_GAPS = new Set([
    // _kernel: the single-source emitter. Its MSL and HLSL macro layers are
    // pinned old-vs-new per platform in js/tests/kernel-single-source.test.tsx
    // (byte-identical to the retired hand-written twins); a cross-platform
    // pixel fixture for the converted nodes is still the ask here.
    "_kernel",
    // (_floodFillLookup left this list with the batch-B single-source sweep,
    // and the file went with #1306: its consumers run gpu.applyKeyRegions,
    // pinned in kernel-parity.test.tsx's ApplyKeyRegions.)
    "_floodFillSeed", "_gaussianBlur", "_jfaDistance", "_luma",
    "filters/_innerEffect", "filters/alphaMerge",
    "filters/autoLevels", "filters/channelClamp", "filters/channelMath", "filters/channelMix",
    "filters/channelShuffle", "filters/colorBalance", "filters/colorKey",
    "filters/colorSpaceCompose", "filters/colorSpaceDecompose",
    "filters/curves", "filters/directionalWarp", "filters/dropShadow", "filters/edgeDetect",
    "filters/floodFill", "filters/floodFillToBBoxSize", "filters/floodFillToGradient",
    "filters/floodFillToPosition", "filters/floodFillToRandomColor",
    "filters/histogramRange", "filters/luminance",
    "filters/multiDirectionalWarp", "filters/nonUniformBlur", "filters/normalCombine",
    "filters/pixelate", "filters/posterize", "filters/premultiplyAlpha",
    "filters/resize", "filters/tonemap",
    "generators/pattern", "generators/splatterCircular", "material/materialBlend",
])

const jsUncovered = [...jsTwins].filter(k => !jsCovered.has(k))
const jsNewGaps = jsUncovered.filter(k => !JS_TWIN_GAPS.has(k)).sort()
const jsStale = [...JS_TWIN_GAPS].filter(k => jsCovered.has(k) || !jsTwins.has(k)).sort()

console.log("")
console.log(`JS shader twin coverage: ${jsCovered.size}/${jsTwins.size} modules have a fixture`)
if (jsStale.length > 0) {
    console.log(`Stale JS_TWIN_GAPS entries (now covered or removed — drop them): ${jsStale.join(", ")}`)
}
if (jsStaleMarkers.length > 0) {
    console.log(`Stale @js-twin markers (name no JS shader twin module): ${jsStaleMarkers.map(k => `${k} (${jsMarkers.get(k).join(", ")})`).join("; ")}`)
}
if (jsNewGaps.length === 0) {
    console.log("No new uncovered JS shader twins.")
} else {
    console.log(`New uncovered JS shader twins (need a parity fixture): ${jsNewGaps.join(", ")}`)
}

if (process.argv.includes("--check") && (jsNewGaps.length > 0 || jsStaleMarkers.length > 0)) {
    console.error("")
    if (jsNewGaps.length > 0) {
        console.error(`✗ ${jsNewGaps.length} JS shader twin(s) ship without a parity fixture: ${jsNewGaps.join(", ")}`)
        console.error("  Add a fixture in js/tests/kernel-parity.test.tsx (or a suite holding both platforms to one")
        console.error("  oracle) with an `@js-twin <module>` marker,")
        console.error("  or add a justified entry to JS_TWIN_GAPS in this script.")
    }
    if (jsStaleMarkers.length > 0) {
        console.error(`✗ ${jsStaleMarkers.length} stale @js-twin marker(s), naming no JS shader twin module under js/src/nodes:`)
        for (const k of jsStaleMarkers) console.error(`  ${k} at ${jsMarkers.get(k).join(", ")}`)
        console.error("  Fix the name to the module's path under js/src/nodes (no extension), or drop the marker.")
    }
    process.exit(1)
}

// Baseline presence (HEALTH_REPORT M15)
//
// The two scans above only ask "is there a fixture in the suite". The harness
// (js/tests/framework/kernel-parity.ts, assertKernelOutput) SOFT-SKIPS a
// fixture whose baseline is missing on disk: it logs "[kernel-parity] SKIP"
// and the test passes. So a fixture referenced in the suite but never
// recorded is a green test that pins nothing, and the coverage numbers above
// count it as covered. This rule closes that: every fixture name the suite
// references must have `<name>.bin` under js/tests/fixtures/kernel-parity/.
//
// A fixture that is legitimately waiting for its Mac recording (the brush/*
// family is Mac-recorded by policy; see the fixtures README) goes in
// js/tests/fixtures/kernel-parity/pending-mac.json, a JSON array of names.
// That file is the Windows -> Mac handoff: the Windows agent lists what it
// added, the Mac run records it and drops the entry. An entry whose baseline
// HAS landed is reported as stale and fails --check, so the list ratchets to
// empty rather than accumulating.
//
// Reference forms recognised: any string literal shaped `<dir>/<name>` on a
// line that calls assertKernelOutput(...) or a *Fixture(...) helper
// (strokeFixture / litFixture wrap assertKernelOutput with the name passed
// through verbatim). Names built at runtime from variables are invisible to
// this scan; keep them literal.
const referenced = new Set()
for (const line of readText(PARITY).split("\n")) {
    if (!/\b(?:assertKernelOutput|\w*Fixture)\s*\(/.test(line)) continue
    for (const m of line.matchAll(/"([a-z0-9-]+\/[a-z0-9._-]+)"/g)) referenced.add(m[1])
}

let pendingMac = []
if (existsSync(PENDING_MAC)) {
    const parsed = JSON.parse(readText(PENDING_MAC))
    if (!Array.isArray(parsed) || parsed.some(n => typeof n !== "string")) {
        console.error(`✗ ${relative(ROOT, PENDING_MAC)} must be a JSON array of fixture names`)
        process.exit(1)
    }
    pendingMac = parsed
}
const pendingSet = new Set(pendingMac)
const hasBaseline = name => existsSync(resolve(FIXTURES, `${name}.bin`))

const missingBaselines = [...referenced].filter(n => !hasBaseline(n) && !pendingSet.has(n)).sort()
const pendingHit = [...referenced].filter(n => !hasBaseline(n) && pendingSet.has(n)).sort()
const stalePending = pendingMac.filter(n => hasBaseline(n) || !referenced.has(n)).sort()

console.log("")
console.log(`Parity baselines on disk: ${referenced.size - missingBaselines.length - pendingHit.length}/${referenced.size} referenced fixtures`)
if (pendingHit.length > 0) {
    console.log(`Pending Mac recording (pending-mac.json): ${pendingHit.join(", ")}`)
}
if (stalePending.length > 0) {
    console.log(`Stale pending-mac.json entries (baseline landed or no longer referenced): ${stalePending.join(", ")}`)
}
if (missingBaselines.length === 0) {
    console.log("No referenced fixture is missing its baseline.")
} else {
    console.log(`Referenced fixtures with NO baseline on disk (silent soft-skip): ${missingBaselines.join(", ")}`)
}

if (process.argv.includes("--check") && (missingBaselines.length > 0 || stalePending.length > 0)) {
    console.error("")
    if (missingBaselines.length > 0) {
        console.error(`✗ ${missingBaselines.length} referenced parity fixture(s) have no baseline on disk: ${missingBaselines.join(", ")}`)
        console.error("  The harness soft-skips these, so the test is green and pins nothing. Record the")
        console.error("  baseline (touch js/tests/fixtures/kernel-parity/.record, run the suite, git add the")
        console.error("  .bin) or, if it must be recorded on Mac, list the name in")
        console.error("  js/tests/fixtures/kernel-parity/pending-mac.json.")
    }
    if (stalePending.length > 0) {
        console.error(`✗ ${stalePending.length} stale pending-mac.json entr(y/ies): ${stalePending.join(", ")}`)
        console.error("  The baseline has landed (or the fixture is gone); drop the entry.")
    }
    process.exit(1)
}
