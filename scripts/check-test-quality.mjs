#!/usr/bin/env node
// check-test-quality.mjs — static anti-pattern gate for js/tests (audit-12, +2026-09-10).
//
// js/tests/ is outside the ESLint scope (npm run lint targets src only), so
// static anti-patterns there have no other gate. The runner fails a test that
// emits console.error, but every pattern below passes green and gives false
// confidence. Each check carries its fix in its message:
//
//   1. tautological assertions: `expect(true).toBe(true)` marks a body that
//      early-returned without asserting (docs/testing-api.md Test Quality #2),
//      and `expect(isGPUAvailable()).toBe(false)` before a return is a GPU
//      skip that reads as a pass (audit H3).
//
//   2. an early return in a TEST BODY: an expression-less `return` inside an
//      `if` passes with whatever ran before it, so a missing capability,
//      asset or node reads as a pass (audit H3). A capability guard is
//      `return skip(missing("gpu"))` (reported as skipped) or describeIf; a missing
//      asset or node throws. Allowed: a branch that throws, and narrowing
//      right after an assertion of the same value (`expect(t).toBeDefined()`
//      then `if (!t) return`).
//
//   3. absence-only interaction tests:
//      a test that performs an interaction
//      (click / drag / pressKey / inject* / act ...) and then has EXACTLY ONE
//      expect, and that expect is negative (.not., toBeNull, toBeFalsy,
//      toHaveLength(0), toBe(0|false|""), toEqual([]))  passes for free when
//      the interaction silently never fired. The framework's `await settle(`
//      after the first interaction is a gate (it throws when the effect never came). Per-file counts are a RATCHET
//      (ABSENCE_ONLY_BASELINE): a file may not gain any; fix them as you touch
//      them by asserting the trigger happened first.
//
//   4. local mock builders: `function makeContext(` / `createMockGpu(` etc.,
//      or by shape any object literal with both `isCancelled` and
//      `reportProgress` (a hand-built ExecutionContext), inside a test file. 31 files carried a private makeContext
//      (10 distinct bodies) while js/tests/test-helpers exports
//      createMockContext / createMockGPU. Existing carriers are a ratchet
//      (LOCAL_MOCK_BUILDERS); new files must import the shared helpers.
//
//   5. hand-picked ports at a bind call site: a numeric literal (or a const
//      initialised to one) passed to startServer( / startMCPTransport({ port })
//      or as mcpServerPort. test.sh runs shards in parallel, and two suites on
//      one port fail whichever binds second (#725). Bound ports come from the
//      one table, js/tests/ports.ts, whose uniqueness test-ports.test.tsx pins.
//      A file that starts startMCPTransport (directly or as mcpServerPort)
//      may name only TEST_PORT_WALKERS entries: the transport walks forward
//      off a taken port, and test-ports.test.tsx keeps only a walker's block
//      clear of other entries (#726).
//
//   6. a focused test: `test.only(` / `it.only(`. The runner then skips every
//      other test, and a run that skips is still green, so one committed
//      `.only` turns a full suite into a one-test pass (#822 item 4).
//
//   7. a platform suite without its mark: describeIf(cond, name, fn) whose
//      cond is the platform (isWindowsPlatform() / isMacOSPlatform() /
//      magerie.platform, directly or through a const in the file) and no
//      { platformGated } options. On the other platform the runner counts
//      the skip as a missing capability, so that platform's FULL run goes
//      red on under-coverage, while a filtered run and --gates stay green
//      (s6, 2026-10-18). Close it with `}, { platformGated: !WINDOWS })`.
//
//   8. a platform gate that names no platform: `{ platformGated: true }` (or
//      false). platformGated is "the skip is by design HERE", so a literal
//      true is by design on every platform, the suite's own included: a seam
//      the suite needs that is missing or registered late then skips the
//      suite silently where it is meant to run. That is how #899's Mac suite
//      skipped on the Mac (its sender registered after the bundle ran). Name
//      the platform it skips on: `magerie.platform !== "windows"` for a
//      Windows suite, `!== "macos"` for a Mac one; drop the option for a
//      suite meant for both. Then a skip where the suite belongs counts as a
//      missing capability, and that full run goes red on under-coverage.
//
//   9. a module-scope local wait (pollUntil / realDelay / sleep or a twin):
//      use settle / wallSleep (audit H5; a setTimeout sleep can end early,
//      #671). Ratchet: localWaits in scripts/test-quality-baseline.json.
//  10. an ignored poll, `await pollUntil(...)` as a statement: a timeout
//      goes on as settled. Ratchet: ignoredPolls, per file.
//  11. scaffolding a shared helper replaces (audit M13): makeGraph /
//      makeImageNode / connect, sameBytes (toEqual compares typed arrays), a repo-root probe (a "", "../" prefix list, or
//      a "../"-relative repo path: use repoPath), a hand-built
//      useGraphPipelineSync options block. Ratchet: localScaffolding.
//  12. a skip guarded only by a failed Result, `if (!r.ok) return skip(...)`:
//      a read, write or createDocument that fails is the test failing, not a
//      missing capability (audit M12). Ratchet: resultSkips, per file.
//  13. an assignment to a `magerie` binding, `magerie.x.y = ...`: a stub
//      whose hand-written restore never ran when the test threw first (audit
//      M13). Use stubNative(obj, key, value). Ratchet: nativeStubs, per file.
//  14. a `.type === "..."` filter over a loosely typed log (`Array<{ type:
//      string }>`, `Record<string, unknown>[]`): a misspelt type compiles and
//      matches nothing (audit M13). Use actionLog<A>() and .ofType("...").
//      Ratchet: looseLogs, per file.
//  15. a test whose every assertion sits under an `if` with no else that
//      throws or asserts (audit M8): it passes when the condition is false,
//      and the condition is usually the thing under test. Assert the
//      discriminant first (`expect(v?.type).toBe("vector3")`), then narrow.
//  16. skip with a string: `skip("gpu")`. Name the reason by kind,
//      `skip(missing("gpu"))` (framework/skips.ts): the runner tallies the
//      key and the skip baseline holds it (audit M12).
//  17. a local pixel reader (audit M16): a module-scope function that reads
//      a texture or the screen (readbackTexture, readPixel, readDevicePixel,
//      readScreenRegion), indexes RGBA rows (`data[(y * w + x) * 4]`), or
//      copies a shared check (maxStep, inkBounds, a pixel diff). Use
//      framework/pixels: readTexture / readRegion / pixelAt give a Pixels
//      (`.at(x, y)`, `.channel("a")`), expectPixel(...).toBeNear, inkBounds,
//      diffPixels / diffTextures, maxAdjacentStep. Ratchet: localPixelReaders.
//  18. a raw magerie.injectPointerEvent call in a test: a hand-rolled gesture
//      that drops what gesture() keeps (the held button, the pen's fields,
//      time between frames) (#922 M15). Use gesture(), pointerSequence or
//      drag from "./framework". Ratchet: rawPointerEvents, per file.
//
//   node scripts/check-test-quality.mjs            report (always exit 0)
//   node scripts/check-test-quality.mjs --check    gate: exit 1 on any hit
//   node scripts/check-test-quality.mjs --print-baseline   emit current ratchet tables

import { readdirSync, statSync } from "node:fs"
import { join, dirname, resolve, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const TESTS = join(ROOT, "js/tests")
const require = createRequire(join(ROOT, "js/package.json"))
const ts = require("typescript")
const CHECK = process.argv.includes("--check")
const PRINT_BASELINE = process.argv.includes("--print-baseline")

const TAUTOLOGIES = [
    /expect\(\s*true\s*\)\s*\.\s*toBe\(\s*true\s*\)/,
    /expect\(\s*true\s*\)\s*\.\s*toBeTruthy\(\s*\)/,
    /expect\(\s*false\s*\)\s*\.\s*toBe\(\s*false\s*\)/,
    /expect\(\s*isGPUAvailable\(\s*\)\s*\)\s*\.\s*toBe\(\s*false\s*\)/,
]

// 2 and 15: an assertion call (expect, expectElement, assertX ...)
const ASSERT_CALL = /^(expect|assert)\w*$/

const INTERACTION = /\b(click|clickAt|doubleClick|rightClick|drag|dragTo|hover|pressKey|typeText|type|scroll|fileDrop|paintStroke|act|injectClick|injectClickOnElement|injectDrag|injectDragOnElement|injectPointerEvent|injectKey|injectKeyboardEvent|injectType|injectScroll|injectHover|pointerSequence|dispatch|fireEvent)\s*\(/
const FRAMEWORK_SETTLE = /import\s*\{[^}]*\bsettle\b[^}]*\}\s*from\s*"\.\/framework"/
const NEGATIVE_MATCHER = /\.not\.|\.toBeNull\(|\.toBeUndefined\(|\.toBeFalsy\(|\.toHaveLength\(\s*0\s*\)|\.toBe\(\s*(0|false|""|'')\s*\)|\.toEqual\(\s*\[\s*\]\s*\)/

const MOCK_BUILDER = /^(?:export )?(?:async )?(?:function|const)\s+(makeContext|createMockContext|createMockGpu|createMockGPU|makeGpu|makeMockGpu|mockGpu)\b/m
// 9. domain wrappers (waitForPlayback, ...) carry their own logic: not listed
const LOCAL_WAIT = /^(?:export )?(?:async )?(?:function|const)\s+(pollUntil|pollFor|realDelay|realSleep|sleep|wait|waitFor|waitReal|waitRealMs)\b/m
const LOCAL_SCAFFOLD = /^(?:export )?(?:async )?(?:function|const)\s+(makeGraph|makeImageNode|connect|sameBytes)\b/m
const ROOT_PROBE = /\[\s*""\s*,\s*"\.\.\/"|"(?:\.\.\/)+(?:fixtures|js\/tests|assets|website|third-party)\//
const RESULT_SKIP = /if \(!(?:[\w.]+|[\w.]+\((?:[^()]|\([^()]*\))*\))\.ok\) return skip\(/
const PIPELINE_SYNC_BLOCK = /\bhandleTimelapseBakeFromNode\s*:/   // a hand-built useGraphPipelineSync options block
const POLL_FNS = new Set(["pollUntil", "pollFor"])

// Ratchets (shrink-only; regenerate with --print-baseline after a burn-down)
const ABSENCE_ONLY_BASELINE = {
    "button.test.tsx": 1,
    "color-picker-panel.test.tsx": 1,
    "component-primitives.test.tsx": 1,
    "curve-node.test.tsx": 1,
    "export-node.test.tsx": 2,
    "fill-color-picker.test.tsx": 1,
    "frame-keyframes-panel.test.tsx": 1,
    "gradient-stops-editor.test.tsx": 3,
    "graph-pipeline-sync-actions.test.tsx": 1,
    "history-popover.test.tsx": 1,
    "hit-testing.test.tsx": 1,
    "hue-band-strip.test.tsx": 1,
    "image-node-controls.test.tsx": 1,
    "input.test.tsx": 1,
    "lasso-tool.test.tsx": 1,
    "layers-popover.test.tsx": 1,
    "main-board-popover.test.tsx": 1,
    "node-graph-box-select.test.tsx": 1,
    "node-graph-instance-drag.test.tsx": 1,
    "node-minimal-mode.test.tsx": 5,
    "node-parameters.test.tsx": 1,
    "node-rename.test.tsx": 1,
    "notifications.test.tsx": 1,
    "omni-menu.test.tsx": 3,
    "paint-toolbar.test.tsx": 5,
    "pen-select.test.tsx": 2,
    "pointer-events.test.tsx": 1,
    "pointer-timestamp-plumbing.test.tsx": 1,
    "pressable.test.tsx": 1,
    "recipe-node-list.test.tsx": 1,
    "reorderable-list.test.tsx": 1,
    "settings-page.test.tsx": 2,
    "simple-components.test.tsx": 1,
    "slider.test.tsx": 2,
    "styled-text-edit.test.tsx": 1,
    "subgraph-inline-edit.test.tsx": 5,
    "terminal-node.test.tsx": 1,
    "text-input-wrap-path-stability.test.tsx": 2,
    "text-input.test.tsx": 1,
    "text-selection.test.tsx": 1,
    "titlebar-buttons.test.tsx": 1,
    "tone-curve-editor.test.tsx": 1,
    "tooltip-hud.test.tsx": 6,
    "vector-path-edit.test.tsx": 1,
    "vector-toolbar.test.tsx": 2,
    "vertical-slider.test.tsx": 3,
    "video-timeline-ui.test.tsx": 2
}
const LOCAL_MOCK_BUILDERS = new Set([
    "auto-levels-multi-warp-node.test.tsx",
    "color-key.test.tsx",
    "directional-warp-node.test.tsx",
    "distance-bevel-node.test.tsx",
    "filter-hlsl-gpu.test.tsx",
    "filter-subgraph-cache.test.tsx",
    "flood-fill-node.test.tsx",
    "frame-baker.test.tsx",
    "histogram-filters-node.test.tsx",
    "image-array-p3.test.tsx",
    "image-executor-async-decode.test.tsx",
    "image-node-non-square.test.tsx",
    "layers-compositing.test.tsx",
    "material-and-preview-nodes.test.tsx",
    "material-blend-channel-dims.test.tsx",
    "material-blend-node.test.tsx",
    "mcp-server.test.tsx",
    "node-audit-correctness.test.tsx",
    "node-perf-507.test.tsx",
    "node-structural-506.test.tsx",
    "noise-anisotropic.test.tsx",
    "noise-cells.test.tsx",
    "non-uniform-blur-node.test.tsx",
    "normal-combine-node.test.tsx",
    "passthrough-refcount.test.tsx",
    "scatter-upgrade-node.test.tsx",
    "slope-blur-node.test.tsx",
    "tonemap-node.test.tsx",
    "video-nodes.test.tsx",
    "video-render.test.tsx",
    "video-timeline-loop.test.tsx",
    "video-timeline-ops.test.tsx"
])

// 9-14, 17 and 18: shrink-only, too long to keep inline
const BASELINE_FILE = join(ROOT, "scripts/test-quality-baseline.json")
const BASELINE = JSON.parse(readText(BASELINE_FILE))
const LOCAL_WAITS = new Set(BASELINE.localWaits)
const IGNORED_POLLS = BASELINE.ignoredPolls
const LOCAL_SCAFFOLDING = new Set(BASELINE.localScaffolding)
const RESULT_SKIPS = BASELINE.resultSkips
const NATIVE_STUBS = BASELINE.nativeStubs
const LOOSE_LOGS = BASELINE.looseLogs
const LOCAL_PIXEL_READERS = new Set(BASELINE.localPixelReaders)
const RAW_POINTER_EVENTS = BASELINE.rawPointerEvents
const LOOSE_LOG_TYPE = /^(Array<\{ ?type: string\b[\s\S]*\}>|Array<Record<string, unknown>>|\{ ?type: string\b[\s\S]*\}\[\]|Record<string, unknown>\[\])$/

// 17. a module-scope function that reads pixels itself, or copies a shared check
const PIXEL_READ = /\breadbackTexture\s*\(|\.readPixel\s*\(|\breadDevicePixel\s*\(|\breadScreenRegion\s*\(|\.data\[[^\]]*\*\s*4[^\]]*\](?!\s*=[^=])/
const PIXEL_CHECK_NAME = /^(maxStep|maxAdjacentStep|inkBounds|diffPixels|diffTextures)$/
function definesPixelReader(sf) {
    for (const st of sf.statements) {
        const fns = []
        if (ts.isFunctionDeclaration(st) && st.body) fns.push([st.name?.text ?? "", st.body])
        else if (ts.isVariableStatement(st)) {
            for (const d of st.declarationList.declarations) {
                const init = d.initializer
                if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) fns.push([d.name.getText(sf), init.body])
            }
        }
        for (const [name, body] of fns) {
            if (PIXEL_CHECK_NAME.test(name) || PIXEL_READ.test(body.getText(sf))) return true
        }
    }
    return false
}

function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        const st = statSync(p)
        if (st.isDirectory()) yield* walk(p)
        else if (/\.test\.(ts|tsx)$/.test(name) && !name.startsWith("_scratch-")) yield p
    }
}

// Does `root` hold a node matching `pred` that runs in its own function?
function holds(root, pred) {
    if (!root) return false
    let hit = false
    ;(function walk(n) {
        if (hit) return
        if (pred(n)) { hit = true; return }
        if (n !== root && ts.isFunctionLike(n)) return
        ts.forEachChild(n, walk)
    })(root)
    return hit
}

const isAssert = (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ASSERT_CALL.test(n.expression.text)
const isSkip = (n) => ts.isReturnStatement(n) && !!n.expression && ts.isCallExpression(n.expression) && n.expression.expression.getText() === "skip"
const LITERAL = /^(null|undefined|true|false|-?\d[\d.]*|"[^"]*"|'[^']*'|`[^`$]*`)$/
// What a condition or an assertion is about: `!t`, `t === undefined`, `t?.type !== "image"` -> "t", "t", "t.type".
function subject(e) {
    for (;;) {
        if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) e = e.expression
        else if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) e = e.operand
        else if (ts.isBinaryExpression(e) && /^[!=]==?$/.test(e.operatorToken.getText()) && LITERAL.test(e.right.getText())) e = e.left
        else break
    }
    return e.getText().replace(/\?\./g, ".")
}
// The assertion call a statement makes (`expect(x).not.toBe(y)`, awaited or not), if any.
function assertionOf(stmt) {
    if (!stmt || !ts.isExpressionStatement(stmt)) return null
    let e = stmt.expression
    while (ts.isAwaitExpression(e) || ts.isCallExpression(e) || ts.isPropertyAccessExpression(e)) {
        if (isAssert(e)) return e
        e = e.expression
    }
    return null
}
// `expect(false).toBe(true)`: an assertion that always fails, a throw by another name.
const alwaysFails = (stmt) => !!stmt && /^expect\(\s*(true|false)\s*\)\s*\.toBe\(\s*(true|false)\s*\)$/.test(stmt.getText().replace(/;$/, ""))
    && /\((true|false)\)/.exec(stmt.getText())[1] !== /toBe\(\s*(true|false)/.exec(stmt.getText())[1]
const before = (s) => {
    const list = s.parent && (ts.isBlock(s.parent) || ts.isSourceFile(s.parent) || ts.isCaseClause(s.parent)) ? s.parent.statements : null
    const i = list ? list.indexOf(s) : -1
    return i > 0 ? list.slice(0, i) : []
}
// The subjects of each operand of an && / || chain.
function subjects(c, out = []) {
    if (ts.isParenthesizedExpression(c)) return subjects(c.expression, out)
    if (ts.isBinaryExpression(c) && /^(&&|\|\|)$/.test(c.operatorToken.getText())) { subjects(c.left, out); subjects(c.right, out) }
    else out.push(subject(c))
    return out
}
// The statements right before `s` cover every value `cond` tests, so a return
// after them only narrows: assertions of those values (`expect(t).toBeDefined()`,
// `expect(a && b).toBeTruthy()`, any assertion whose value mentions it),
// a settle that assigns one, and `const` aliases declared after them.
function assertsSame(s, cond) {
    const asserted = []
    const alias = new Map()
    for (const prev of before(s).reverse()) {
        const a = assertionOf(prev)
        if (a && a.arguments[0]) { asserted.push(a.arguments[0].getText().replace(/\?\./g, ".")); continue }
        const settled = prev.getText().match(/^(?:await\s+)?settle\s*\(/) ? prev.getText() : null
        if (settled) { asserted.push(...[...settled.matchAll(/\b([A-Za-z_]\w*)\s*=(?![=>])/g)].map(m => m[1])); continue }
        if (ts.isVariableStatement(prev)) {
            for (const d of prev.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) alias.set(d.name.text, subject(d.initializer))
            continue
        }
        break
    }
    const resolve = (p) => { const head = p.split(/[.[]/)[0]; return alias.has(head) ? alias.get(head) + p.slice(head.length) : p }
    const mentions = (p) => new RegExp(`(^|[^\\w.])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`)
    const covered = (p) => asserted.some(a => mentions(p).test(a))
    return asserted.length > 0 && subjects(cond).every(p => covered(p) || covered(resolve(p)))
}

function enclosingTestCallback(node) {
    let fn = node.parent
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent
    if (!fn || !fn.parent || !ts.isCallExpression(fn.parent)) return null
    const callee = fn.parent.expression.getText()
    return /^(test|it)(\.only)?$/.test(callee) ? fn : null
}

const tautologies = []
const earlyReturns = []
const guardedOnly = []
const absenceOnly = new Map() // rel -> [lines]
const mockBuildersNow = new Set()
const literalPorts = []
const focused = []
const stringSkips = []
const unlistedWalkers = []
const unmarkedPlatform = []
const localWaitsNow = new Set()
const scaffoldingNow = new Set()
const pixelReadersNow = new Set()
const ignoredPolls = new Map() // rel -> [lines]
const resultSkips = new Map() // rel -> [lines]
const nativeStubs = new Map() // rel -> [lines]
const looseLogs = new Map() // rel -> [lines]
const rawPointerEvents = new Map() // rel -> [lines]
const literalPlatformGate = []
// 7. a describeIf condition that reads the platform
const PLATFORM_COND = /\b(isWindowsPlatform|isMacOSPlatform)\s*\(|\bmagerie\.platform\b/
// 5. the entries ports.ts declares as walkers (TEST_PORT_WALKERS)
const WALKERS = (() => {
    const src = readText(join(TESTS, "ports.ts"))
    const m = /TEST_PORT_WALKERS[^=]*=\s*\[([^\]]*)\]/.exec(src)
    if (!m) throw new Error("js/tests/ports.ts: TEST_PORT_WALKERS not found")
    return new Set([...m[1].matchAll(/"(\w+)"/g)].map(x => x[1]))
})()

for (const file of walk(TESTS)) {
    const rel = relative(TESTS, file).split("\\").join("/")
    const src = readText(file)
    src.split("\n").forEach((line, i) => {
        if (TAUTOLOGIES.some(re => re.test(line))) tautologies.push(`${rel}:${i + 1}`)
        if (RESULT_SKIP.test(line)) {
            if (!resultSkips.has(rel)) resultSkips.set(rel, [])
            resultSkips.get(rel).push(i + 1)
        }
    })
    if (MOCK_BUILDER.test(src)) mockBuildersNow.add(rel)
    if (LOCAL_WAIT.test(src)) localWaitsNow.add(rel)
    if (LOCAL_SCAFFOLD.test(src) || ROOT_PROBE.test(src) || PIPELINE_SYNC_BLOCK.test(src)) scaffoldingNow.add(rel)
    const frameworkSettle = FRAMEWORK_SETTLE.test(src)

    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
    if (definesPixelReader(sf)) pixelReadersNow.add(rel)
    // 14. the loosely typed arrays, by name, for the filter check in visit
    const looseNames = new Set()
    const findLoose = (n) => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.type && LOOSE_LOG_TYPE.test(n.type.getText(sf).replace(/\s+/g, " "))) looseNames.add(n.name.text)
        ts.forEachChild(n, findLoose)
    }
    findLoose(sf)

    // 5. names declared as a bare number (`const PORT = 7936`), for the port check
    const numericConsts = new Set()
    ;(function collect(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isNumericLiteral(node.initializer)) numericConsts.add(node.name.text)
        ts.forEachChild(node, collect)
    })(sf)
    const handPicked = (e) => !!e && (ts.isNumericLiteral(e) || (ts.isIdentifier(e) && numericConsts.has(e.text)))
    const calleeName = (call) => ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text
        : ts.isIdentifier(call.expression) ? call.expression.text : ""
    const portProp = (obj, name) => obj && ts.isObjectLiteralExpression(obj)
        ? obj.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(sf) === name)?.initializer : undefined

    // 7. const initialisers, so `const WINDOWS = isWindowsPlatform()` counts
    const inits = new Map()
    ;(function collect(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) inits.set(node.name.text, node.initializer.getText(sf))
        ts.forEachChild(node, collect)
    })(sf)
    const readsPlatform = (text, depth = 0) => PLATFORM_COND.test(text)
        || (depth < 3 && [...text.matchAll(/\b[A-Za-z_]\w*\b/g)].some(m => inits.has(m[0]) && readsPlatform(inits.get(m[0]), depth + 1)))

    let walks = false
    const portEntries = []   // [name, line] of each TEST_PORTS.<name>
    function visit(node) {
        if (ts.isPropertyAccessExpression(node) && node.expression.getText(sf) === "TEST_PORTS") portEntries.push([node.name.text, lineOf(node)])
        // 14. log.filter(a => a.type === "...") over a loose log
        if (looseNames.size && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && ts.isIdentifier(node.expression.expression) && looseNames.has(node.expression.expression.text)
            && /^(filter|find|findLast|some|every|findIndex)$/.test(node.expression.name.text)
            && node.arguments[0] && /\.type === "/.test(node.arguments[0].getText(sf))) {
            if (!looseLogs.has(rel)) looseLogs.set(rel, [])
            looseLogs.get(rel).push(lineOf(node))
        }
        // 18. a raw injectPointerEvent
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "injectPointerEvent") {
            if (!rawPointerEvents.has(rel)) rawPointerEvents.set(rel, [])
            rawPointerEvents.get(rel).push(lineOf(node))
        }
        // 13. magerie.x = ..., through any cast
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
            let root = node.left
            while (ts.isPropertyAccessExpression(root) || ts.isParenthesizedExpression(root) || ts.isAsExpression(root) || ts.isNonNullExpression(root)) root = root.expression
            if (ts.isIdentifier(root) && root.text === "magerie") {
                if (!nativeStubs.has(rel)) nativeStubs.set(rel, [])
                nativeStubs.get(rel).push(lineOf(node))
            }
        }
        // 4. a hand-built ExecutionContext, whatever its builder is called
        if (ts.isObjectLiteralExpression(node)) {
            const keys = new Set(node.properties.map(p => p.name?.getText(sf)))
            if (keys.has("isCancelled") && keys.has("reportProgress")) mockBuildersNow.add(rel)
        }
        if ((ts.isCallExpression(node) && calleeName(node) === "startMCPTransport")
            || (ts.isPropertyAssignment(node) && node.name.getText(sf) === "mcpServerPort")) walks = true
        // 2. an expression-less return inside an if, in the test's own body
        if (ts.isReturnStatement(node) && !node.expression) {
            const cb = enclosingTestCallback(node)
            let branch = node, iff = node.parent
            while (cb && iff !== cb && !ts.isIfStatement(iff)) { branch = iff; iff = iff.parent }
            if (cb && ts.isIfStatement(iff) && !holds(branch, n => ts.isThrowStatement(n) || (ts.isExpressionStatement(n) && alwaysFails(n)))
                && !assertsSame(node, iff.expression) && !assertsSame(iff, iff.expression)) {
                earlyReturns.push(`${rel}:${lineOf(node)}`)
            }
        }
        // 5. hand-picked port at a bind call site
        if (ts.isCallExpression(node)) {
            const callee = calleeName(node)
            const port = callee === "startServer" ? node.arguments[0]
                : callee === "startMCPTransport" ? portProp(node.arguments[0], "port") : undefined
            if (handPicked(port)) literalPorts.push(`${rel}:${lineOf(node)}`)
        }
        if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "mcpServerPort" && handPicked(node.initializer)) {
            literalPorts.push(`${rel}:${lineOf(node)}`)
        }
        // 7. platform suite without { platformGated }
        if (ts.isCallExpression(node) && node.expression.getText(sf) === "describeIf" && node.arguments.length >= 3
            && readsPlatform(node.arguments[0].getText(sf))) {
            const opts = node.arguments[3]
            const marked = !!opts && ts.isObjectLiteralExpression(opts) && opts.properties.some(p => p.name?.getText(sf) === "platformGated")
            if (!marked) unmarkedPlatform.push(`${rel}:${lineOf(node)}`)
        }
        // 8. a platform gate that names no platform
        if (ts.isCallExpression(node) && node.expression.getText(sf) === "describeIf" && node.arguments.length >= 4) {
            const opts = node.arguments[3]
            const gate = ts.isObjectLiteralExpression(opts)
                ? opts.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(sf) === "platformGated")
                : undefined
            const kind = gate?.initializer.kind
            if (kind === ts.SyntaxKind.TrueKeyword || kind === ts.SyntaxKind.FalseKeyword) literalPlatformGate.push(`${rel}:${lineOf(node)}`)
        }
        // 10. an ignored poll
        if (ts.isExpressionStatement(node) && ts.isAwaitExpression(node.expression)
            && ts.isCallExpression(node.expression.expression) && ts.isIdentifier(node.expression.expression.expression)
            && POLL_FNS.has(node.expression.expression.expression.text)) {
            if (!ignoredPolls.has(rel)) ignoredPolls.set(rel, [])
            ignoredPolls.get(rel).push(lineOf(node))
        }
        // 16. skip with a string
        if (ts.isCallExpression(node) && node.expression.getText(sf) === "skip" && node.arguments[0] && (ts.isStringLiteral(node.arguments[0]) || ts.isTemplateLiteral(node.arguments[0]))) stringSkips.push(`${rel}:${lineOf(node)}`)
        // 6. focused test
        if (ts.isCallExpression(node) && /^(test|it)\.only$/.test(node.expression.getText(sf))) focused.push(`${rel}:${lineOf(node)}`)
        // 3. absence-only interaction test
        if (ts.isCallExpression(node) && /^(test|it)(\.only)?$/.test(node.expression.getText(sf))) {
            const cb = node.arguments.find(a => ts.isFunctionLike(a))
            // 15. every assertion under an if whose other branch neither throws, asserts nor skips
            if (cb && cb.body) {
                const checks = []
                let throws = false
                ;(function walk(n) {
                    if (isAssert(n) || (ts.isCallExpression(n) && n.expression.getText(sf) === "settle")) checks.push(n)
                    else if (ts.isThrowStatement(n)) throws = true
                    ts.forEachChild(n, walk)
                })(cb.body)
                const guarded = (n) => {
                    for (let child = n, p = n.parent; p && p !== cb; child = p, p = p.parent) {
                        if (!ts.isIfStatement(p) || child === p.expression) continue
                        const other = child === p.thenStatement ? p.elseStatement : p.thenStatement
                        if (!holds(other, m => ts.isThrowStatement(m) || isAssert(m) || isSkip(m))) return true
                    }
                    return false
                }
                if (!throws && checks.length > 0 && checks.every(guarded)) guardedOnly.push(`${rel}:${lineOf(node)}`)
            }
            if (cb && cb.body) {
                const body = cb.body.getText(sf)
                const expects = body.match(/\bexpect(Element)?\s*\(/g) || []
                const first = body.search(INTERACTION)
                const gatesAfter = first < 0 || !frameworkSettle ? 0 : (body.slice(first).match(/\bawait\s+settle\s*\(/g) || []).length
                if (expects.length + gatesAfter === 1 && first >= 0 && NEGATIVE_MATCHER.test(body)) {
                    if (!absenceOnly.has(rel)) absenceOnly.set(rel, [])
                    absenceOnly.get(rel).push(lineOf(node))
                }
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
    if (walks) for (const [name, line] of portEntries) if (!WALKERS.has(name)) unlistedWalkers.push(`${rel}:${line} TEST_PORTS.${name}`)
}

if (PRINT_BASELINE) {
    const absence = {}
    for (const [f, lines] of [...absenceOnly].sort()) absence[f] = lines.length
    const polls = {}
    for (const [f, lines] of [...ignoredPolls].sort()) polls[f] = lines.length
    const skips = {}
    for (const [f, lines] of [...resultSkips].sort()) skips[f] = lines.length
    const stubs = {}
    for (const [f, lines] of [...nativeStubs].sort()) stubs[f] = lines.length
    const loose = {}
    for (const [f, lines] of [...looseLogs].sort()) loose[f] = lines.length
    const raw = {}
    for (const [f, lines] of [...rawPointerEvents].sort()) raw[f] = lines.length
    console.log(JSON.stringify({ absence, mockBuilders: [...mockBuildersNow].sort() }, null, 2))
    console.log("scripts/test-quality-baseline.json:")
    console.log(JSON.stringify({ localWaits: [...localWaitsNow].sort(), ignoredPolls: polls, localScaffolding: [...scaffoldingNow].sort(), resultSkips: skips, nativeStubs: stubs, looseLogs: loose, localPixelReaders: [...pixelReadersNow].sort(), rawPointerEvents: raw }, null, 2))
    process.exit(0)
}

// Evaluate ratchets
const absenceGrowth = []
for (const [f, lines] of absenceOnly) {
    const allowed = ABSENCE_ONLY_BASELINE[f] ?? 0
    if (lines.length > allowed) absenceGrowth.push(`${f}: ${lines.length} absence-only interaction test(s), baseline allows ${allowed} (lines ${lines.join(", ")})`)
}
const absenceStale = Object.keys(ABSENCE_ONLY_BASELINE).filter(f => (absenceOnly.get(f)?.length ?? 0) < ABSENCE_ONLY_BASELINE[f])
const newMockBuilders = [...mockBuildersNow].filter(f => !LOCAL_MOCK_BUILDERS.has(f)).sort()
const staleMockBuilders = [...LOCAL_MOCK_BUILDERS].filter(f => !mockBuildersNow.has(f)).sort()
const newLocalWaits = [...localWaitsNow].filter(f => !LOCAL_WAITS.has(f)).sort()
const staleLocalWaits = [...LOCAL_WAITS].filter(f => !localWaitsNow.has(f)).sort()
const pollGrowth = []
for (const [f, lines] of ignoredPolls) {
    const allowed = IGNORED_POLLS[f] ?? 0
    if (lines.length > allowed) pollGrowth.push(`${f}: ${lines.length} ignored poll(s), baseline allows ${allowed} (lines ${lines.join(", ")})`)
}
const pollStale = Object.keys(IGNORED_POLLS).filter(f => (ignoredPolls.get(f)?.length ?? 0) < IGNORED_POLLS[f])
const newScaffolding = [...scaffoldingNow].filter(f => !LOCAL_SCAFFOLDING.has(f)).sort()
const staleScaffolding = [...LOCAL_SCAFFOLDING].filter(f => !scaffoldingNow.has(f)).sort()
const newPixelReaders = [...pixelReadersNow].filter(f => !LOCAL_PIXEL_READERS.has(f)).sort()
const stalePixelReaders = [...LOCAL_PIXEL_READERS].filter(f => !pixelReadersNow.has(f)).sort()
const skipGrowth = []
for (const [f, lines] of resultSkips) {
    const allowed = RESULT_SKIPS[f] ?? 0
    if (lines.length > allowed) skipGrowth.push(`${f}: ${lines.length} Result-guarded skip(s), baseline allows ${allowed} (lines ${lines.join(", ")})`)
}
const skipStale = Object.keys(RESULT_SKIPS).filter(f => (resultSkips.get(f)?.length ?? 0) < RESULT_SKIPS[f])
const stubGrowth = []
for (const [f, lines] of nativeStubs) {
    const allowed = NATIVE_STUBS[f] ?? 0
    if (lines.length > allowed) stubGrowth.push(`${f}: ${lines.length} hand-written native stub(s), baseline allows ${allowed} (lines ${lines.join(", ")})`)
}
const stubStale = Object.keys(NATIVE_STUBS).filter(f => (nativeStubs.get(f)?.length ?? 0) < NATIVE_STUBS[f])
const looseGrowth = []
for (const [f, lines] of looseLogs) {
    const allowed = LOOSE_LOGS[f] ?? 0
    if (lines.length > allowed) looseGrowth.push(`${f}: ${lines.length} type filter(s) over a loose log, baseline allows ${allowed} (lines ${lines.join(", ")})`)
}
const looseStale = Object.keys(LOOSE_LOGS).filter(f => (looseLogs.get(f)?.length ?? 0) < LOOSE_LOGS[f])
const rawGrowth = []
for (const [f, lines] of rawPointerEvents) {
    const allowed = RAW_POINTER_EVENTS[f] ?? 0
    if (lines.length > allowed) rawGrowth.push(`${f}: ${lines.length} raw injectPointerEvent call(s), baseline allows ${allowed} (lines ${lines.join(", ")})`)
}
const rawStale = Object.keys(RAW_POINTER_EVENTS).filter(f => (rawPointerEvents.get(f)?.length ?? 0) < RAW_POINTER_EVENTS[f])
const rawTotal = [...rawPointerEvents.values()].reduce((a, l) => a + l.length, 0)

const absenceTotal = [...absenceOnly.values()].reduce((a, l) => a + l.length, 0)
console.log(`js/tests test-quality scan: ${tautologies.length} tautological assertion(s), ${earlyReturns.length} early return(s) in an if in a test body, ${guardedOnly.length} test(s) asserting only under an if, ${literalPorts.length} hand-picked port(s) at a bind, ${absenceTotal} absence-only interaction test(s) (ratchet), ${mockBuildersNow.size} file(s) with local mock builders (ratchet ${LOCAL_MOCK_BUILDERS.size}), ${localWaitsNow.size} file(s) with a local wait (ratchet ${LOCAL_WAITS.size}), ${[...ignoredPolls.values()].reduce((a, l) => a + l.length, 0)} ignored poll(s) (ratchet), ${scaffoldingNow.size} file(s) with local scaffolding (ratchet ${LOCAL_SCAFFOLDING.size}), ${[...resultSkips.values()].reduce((a, l) => a + l.length, 0)} Result-guarded skip(s) (ratchet), ${[...nativeStubs.values()].reduce((a, l) => a + l.length, 0)} hand-written native stub(s) (ratchet), ${[...looseLogs.values()].reduce((a, l) => a + l.length, 0)} type filter(s) over a loose log (ratchet), ${pixelReadersNow.size} file(s) with a local pixel reader (ratchet ${LOCAL_PIXEL_READERS.size}), ${rawTotal} raw injectPointerEvent call(s) (ratchet)`)
for (const h of tautologies) console.log(`  tautology: ${h}`)
for (const h of earlyReturns) console.log(`  early return: ${h}`)
for (const h of guardedOnly) console.log(`  asserts only under an if: ${h}`)
for (const h of literalPorts) console.log(`  hand-picked port: ${h}`)
for (const h of unlistedWalkers) console.log(`  walking bind on a non-walker entry: ${h}`)

let red = false
function fail(msg) { red = true; console.error(msg) }
if (stringSkips.length) {
    fail(`✗ ${stringSkips.length} skip(s) with a string: ${stringSkips.join(", ")}`)
    console.error(`  Name the reason by kind: skip(missing("gpu")), optIn(env), runState(...) (js/tests/framework/skips.ts).`)
}
if (focused.length) {
    fail(`✗ ${focused.length} focused test(s): ${focused.join(", ")}`)
    console.error(`  test.only skips every other test in the run, and a run that skips is green. Drop the .only.`)
}
if (unmarkedPlatform.length) {
    fail(`✗ ${unmarkedPlatform.length} platform suite(s) without { platformGated }: ${unmarkedPlatform.join(", ")}`)
    console.error(`  On the other platform the skip counts as a missing capability, and its full run goes red`)
    console.error(`  on under-coverage. Close the suite with \`}, { platformGated: !WINDOWS })\` (the platform it skips on).`)
}
if (literalPlatformGate.length) {
    fail(`✗ ${literalPlatformGate.length} platform gate(s) that name no platform: ${literalPlatformGate.join(", ")}`)
    console.error(`  { platformGated: true } makes the skip "by design" on every platform, the suite's own included, so a`)
    console.error(`  missing or late seam skips it silently where it should run (#899). Name the platform it skips on:`)
    console.error(`  \`{ platformGated: magerie.platform !== "windows" }\` for a Windows suite, \`!== "macos"\` for a Mac one,`)
    console.error(`  or drop the option for a suite meant for both.`)
}
if (tautologies.length) fail(`✗ ${tautologies.length} tautological assertion(s). Assert the behavior under test, not a constant.`)
if (earlyReturns.length) {
    fail(`✗ ${earlyReturns.length} expression-less return(s) inside an if in a test body: ${earlyReturns.join(", ")}`)
    console.error(`  The test passes with whatever ran before the return. A missing capability: \`return skip(missing("gpu"))\``)
    console.error(`  (skip from "./framework") or describeIf(cond, ...). A missing asset, node or result: throw.`)
    console.error(`  A value the test needs: assert it first, \`expect(t).toBeDefined()\`, then \`if (!t) return\` narrows.`)
}
if (guardedOnly.length) {
    fail(`✗ ${guardedOnly.length} test(s) whose every assertion sits under an if: ${guardedOnly.join(", ")}`)
    console.error(`  Each passes when its condition is false. Assert the condition first (\`expect(v?.type).toBe("vector3")\`),`)
    console.error(`  then narrow, or give the if an else that throws.`)
}
if (literalPorts.length) {
    fail(`✗ ${literalPorts.length} hand-picked port(s) at a bind call site: ${literalPorts.join(", ")}`)
    console.error(`  Parallel shards collide on a shared port (#725). Add an entry to js/tests/ports.ts`)
    console.error(`  (a fresh number, with a one-line reason) and bind TEST_PORTS.<entry>.`)
}
if (unlistedWalkers.length) {
    fail(`✗ ${unlistedWalkers.length} entr(y/ies) named in a file that starts startMCPTransport, not in TEST_PORT_WALKERS: ${unlistedWalkers.join(", ")}`)
    console.error(`  The transport walks TEST_PORT_FALLBACK ports forward when its port is taken, into other entries (#726).`)
    console.error(`  Give each such describe its own entry, list it in TEST_PORT_WALKERS (js/tests/ports.ts), and`)
    console.error(`  leave TEST_PORT_FALLBACK ports free after it; test-ports.test.tsx checks the blocks.`)
}
if (absenceGrowth.length) {
    fail(`✗ absence-only interaction tests grew past the ratchet:`)
    for (const g of absenceGrowth) console.error(`  ${g}`)
    console.error(`  One negative expect after an interaction passes for free when the trigger never fired.`)
    console.error(`  Assert the trigger happened first (an element appeared, a counter bumped), then the absence.`)
}
// Slack left in the baseline could be spent again by a new absence-only test
// in the same file (#822 item 19), so a stale count fails like a stale mock builder.
if (absenceStale.length) {
    fail(`✗ absence-only ratchet can tighten (fewer absence-only tests than baseline): ${absenceStale.join(", ")}`)
    console.error(`  Run node scripts/check-test-quality.mjs --print-baseline and paste the counts into ABSENCE_ONLY_BASELINE.`)
}
if (newMockBuilders.length) {
    fail(`✗ new local mock builder(s): ${newMockBuilders.join(", ")}`)
    console.error(`  Import createMockContext / createMockGPU from "./test-helpers" instead of defining a private copy.`)
}
if (staleMockBuilders.length) {
    fail(`✗ stale LOCAL_MOCK_BUILDERS entr(y/ies) (file no longer defines one; drop from scripts/check-test-quality.mjs): ${staleMockBuilders.join(", ")}`)
}
if (newLocalWaits.length) {
    fail(`✗ new local wait(s) (pollUntil / realDelay / sleep or a twin): ${newLocalWaits.join(", ")}`)
    console.error(`  Wait for a condition with settle("what", () => cond, { budgetMs }) and for a fixed time with`)
    console.error(`  wallSleep(ms), both from "./framework": settle throws naming what it waited for.`)
}
if (staleLocalWaits.length) {
    fail(`✗ stale localWaits entr(y/ies) (file no longer defines one; drop from scripts/test-quality-baseline.json): ${staleLocalWaits.join(", ")}`)
}
if (pollGrowth.length) {
    fail(`✗ ignored polls grew past the ratchet:`)
    for (const g of pollGrowth) console.error(`  ${g}`)
    console.error(`  \`await pollUntil(...)\` alone carries on after a timeout. Use await settle("what", () => cond).`)
}
if (pollStale.length) {
    fail(`✗ ignored-poll ratchet can tighten: ${pollStale.join(", ")}`)
    console.error(`  Run node scripts/check-test-quality.mjs --print-baseline and paste ignoredPolls into scripts/test-quality-baseline.json.`)
}
if (newScaffolding.length) {
    fail(`✗ new local scaffolding: ${newScaffolding.join(", ")}`)
    console.error(`  From "./test-helpers": testGraph() for nodes and connections, pipelineSyncTestOptions({ graphRef, pipe, ... })`)
    console.error(`  for useGraphPipelineSync's options. From "./framework": repoPath(rel) for a repo file;`)
    console.error(`  expect(bytes).toEqual(expected) for typed arrays (deepEqual for a boolean).`)
}
if (staleScaffolding.length) {
    fail(`✗ stale localScaffolding entr(y/ies) (drop from scripts/test-quality-baseline.json): ${staleScaffolding.join(", ")}`)
}
if (newPixelReaders.length) {
    fail(`✗ new local pixel reader(s): ${newPixelReaders.join(", ")}`)
    console.error(`  From "./framework": readTexture(id) / readRegion(testId | rect) / pixelAt(x, y) give a Pixels (.at(x, y),`)
    console.error(`  .channel("a")); expectPixel(p, x, y).toBeNear(rgba, tol), inkBounds, diffPixels / diffTextures,`)
    console.error(`  maxAdjacentStep. They throw on a missed read and name the frame when a read leaves it.`)
}
if (stalePixelReaders.length) {
    fail(`✗ stale localPixelReaders entr(y/ies) (file no longer defines one; drop from scripts/test-quality-baseline.json): ${stalePixelReaders.join(", ")}`)
}
if (skipGrowth.length) {
    fail(`✗ Result-guarded skips grew past the ratchet:`)
    for (const g of skipGrowth) console.error(`  ${g}`)
    console.error(`  A failed read, write or createDocument is the test failing: throw with its error, if (!r.ok) throw new Error(\`\${path}: \${r.error.message}\`).`)
}
if (skipStale.length) {
    fail(`✗ Result-skip ratchet can tighten: ${skipStale.join(", ")}`)
    console.error(`  Run node scripts/check-test-quality.mjs --print-baseline and paste resultSkips into scripts/test-quality-baseline.json.`)
}
if (stubGrowth.length) {
    fail(`✗ hand-written native stubs grew past the ratchet:`)
    for (const g of stubGrowth) console.error(`  ${g}`)
    console.error(`  stubNative(magerie.dialog, "showAlert", fake) from "./framework": the runner restores it after the test, even one that throws.`)
}
if (stubStale.length) {
    fail(`✗ native-stub ratchet can tighten: ${stubStale.join(", ")}`)
    console.error(`  Run node scripts/check-test-quality.mjs --print-baseline and paste nativeStubs into scripts/test-quality-baseline.json.`)
}
if (looseGrowth.length) {
    fail(`✗ type filters over loosely typed logs grew past the ratchet:`)
    for (const g of looseGrowth) console.error(`  ${g}`)
    console.error(`  const log = actionLog<NodeGraphAction>() from "./test-helpers"; onAction={log.push}; log.ofType("paramChange").`)
}
if (looseStale.length) {
    fail(`✗ loose-log ratchet can tighten: ${looseStale.join(", ")}`)
    console.error(`  Run node scripts/check-test-quality.mjs --print-baseline and paste looseLogs into scripts/test-quality-baseline.json.`)
}
if (rawGrowth.length) {
    fail(`✗ raw injectPointerEvent calls grew past the ratchet:`)
    for (const g of rawGrowth) console.error(`  ${g}`)
    console.error(`  gesture({ pointer, button, modifiers, frameMs }).down(x, y).moveTo(x2, y2, { steps }).up().run() from "./framework", or pointerSequence for samples one by one.`)
}
if (rawStale.length) {
    fail(`✗ raw injectPointerEvent ratchet can tighten: ${rawStale.join(", ")}`)
    console.error(`  Run node scripts/check-test-quality.mjs --print-baseline and paste rawPointerEvents into scripts/test-quality-baseline.json.`)
}
if (!red) console.log("  clean")
if (red && CHECK) process.exit(1)
