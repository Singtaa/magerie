// Test Runner - executes tests and outputs JSON results

import { TestSkipped } from "./test"
import { getTests, clearTests, hasOnlyTests, getConditionalStats, TestResult, TestSuite, TestSuiteDefinition } from "./test"
import { captureConsole } from "./console-capture"
import { _trackEnginesForTests } from "../../src/pipeline/testing"
import { clearTextRasterCache } from "../../src/canvas2d"
import { planShards, estimatesFor, overrunNote, pastPlanNote, testShardDefine } from "./shard-plan"
import { leakedSettingsPath, restoreTestSettingsPath } from "./settings-isolation"
import { leakedTestShell, restoreTestShell } from "./shell-isolation"
import { appDataAtTestEnd, appDataTouchCount, appDataOutsideTests } from "./app-data-guard"
import { releaseTestHarness, TestIdNotFoundError } from "./utils"
import { openStubScope } from "./stubs"
import { holdTestDeadline } from "./settle"
import { unknownTextGrounds } from "./layout"
import { captureSuiteGlobals, restoreSuiteGlobals, changedSuiteGlobals, unrestoredSuiteGlobals, recordSuiteGlobalChanges, suiteGlobalChanges } from "./suite-globals"
import type { SuiteGlobalStartup, SuiteGlobalChange } from "./suite-globals"
import { contrastAllowlist } from "./contrast-allowlist"
import { drainSchedulerTick, timerMark, timersLeftSince, summarizeLeftovers, leftoverFailure } from "./testBoundary"
import type { LeftoverReport } from "./testBoundary"
import { watchInjectedModifiers, modifiersAtTestEnd } from "./modifierBoundary"
import { allowedTimer } from "./timer-allowlist"
import { dialogsAtTestStart, dialogsAtTestEnd, summarizeDialogs } from "./dialogs"
import type { DialogReport } from "./dialogs"
import { ownerClaimsAtTestStart, ownerClaimsAtTestEnd } from "./owner-claims"
import { kernelParityRecordedAtTestEnd } from "./kernel-parity"

declare const __TEST_FILTER__: string | undefined
// Set by build.js file mode: the comma-separated test FILES this bundle holds.
declare const __TEST_FILE__: string | undefined

export interface TestOutput {
    passed: number
    failed: number
    skipped: number
    duration: number
    suites: TestSuite[]
    standalone: TestResult[]
    // #437: capability-gated (describeIf) suite coverage - bundle-global (same across
    // shards), so test.sh takes the max, not the sum. skippedNames says WHAT dropped.
    conditionalRan: number
    conditionalSkipped: number
    conditionalSkippedNames: string[]
    // Declared platform gates ({ platformGated } true on this platform) - documented gaps,
    // reported informationally, never fail the #437 guard.
    platformGatedSkipped: number
    platformGatedSkippedNames: string[]
    // Text grounds auditLayout could not reduce to one colour (#922 H8): where
    // each sat and why. Neither a pass nor a failure, so they are counted.
    unknownTextGrounds?: Array<{ where: string; unknown: string }>
    // Sharded runs only: "<index>/<total> <suites run here>/<suites planned> <plan hash>".
    // test.sh checks across shards: one hash, and the parts add up (shard-plan.ts).
    shardPlan?: string
    // #897: each test that ended with timers it made still pending (testBoundary.ts).
    leftoverTimers?: LeftoverReport[]
    // #897: timers left pending that timer-allowlist.json lets outlive their
    // test, by callback name.
    allowedTimers?: Record<string, number>
    // #922 M22: native dialogs raised with no expectDialog, and expectations never met.
    dialogs?: DialogReport[]
    // #922 M14: each suite that left a registered global changed, and which.
    // The runner restored them; this says who changed what.
    suiteGlobalChanges?: SuiteGlobalChange[]
    /** The process's bytes written by the end of the run (#1158). */
    bytesWritten?: number
    /** Whether the runner's texture sweep freed what suites left alive or
     *  only counted it (#1271, MAGERIE_TEXTURE_SWEEP=count); absent when the
     *  binary has no sweep. */
    textureSweep?: "count" | "free"
}

function getTestFilter(): string {
    return typeof __TEST_FILTER__ !== "undefined" ? __TEST_FILTER__ : ""
}

function getTestShard(): { index: number; total: number } | null {
    const raw = testShardDefine()
    if (!raw) return null
    // A shard bundle whose value is not "i/N" (a build.js --shards slip)
    // must not quietly run every suite: abort, which test.sh reads as a
    // shard with no results.
    const m = /^(\d+)\/(\d+)$/.exec(raw)
    const index = m ? parseInt(m[1], 10) : NaN
    const total = m ? parseInt(m[2], 10) : NaN
    if (isNaN(index) || isNaN(total) || total < 1 || index < 0 || index >= total) {
        throw new Error(`test runner: this bundle's shard is "${raw}", not "i/N" (js/build.js --shards)`)
    }
    return { index, total }
}

function matchesFilter(name: string, filter: string): boolean {
    return name.toLowerCase().includes(filter.toLowerCase())
}

// Check if any test in a suite (recursively) matches the filter
function suiteMatchesFilter(suite: TestSuiteDefinition, filter: string, namePrefix: string = ""): boolean {
    const fullName = namePrefix ? `${namePrefix} > ${suite.name}` : suite.name
    if (matchesFilter(fullName, filter)) return true
    for (const test of suite.tests) {
        if (matchesFilter(test.name, filter)) return true
    }
    for (const child of suite.suites || []) {
        if (suiteMatchesFilter(child, filter, fullName)) return true
    }
    return false
}

// Run all registered tests
export async function runTests(): Promise<TestOutput> {
    const { suites, standalone } = getTests()
    const onlyMode = hasOnlyTests()
    const filter = getTestFilter()
    const shard = getTestShard()
    const startTime = Date.now()
    watchInjectedModifiers()

    if (onlyMode) {
        console.log("  ⚡ test.only() detected — running only focused tests\n")
    }

    if (filter) {
        console.log(`  ⚡ Filter active: running tests matching '${filter}'\n`)
    }

    const fileMode = typeof __TEST_FILE__ !== "undefined" ? __TEST_FILE__ : ""
    if (fileMode) {
        console.log(`  ⚡ File mode: running every test in ${fileMode}\n`)
    }

    if (shard) {
        console.log(`  ⚡ Shard ${shard.index + 1}/${shard.total}\n`)
    }

    // Process-wide state a test can change (#922 M14): each global's owner
    // registers it (registerSuiteGlobal; the native knobs in
    // framework/suite-globals.ts), it is captured here before any test runs,
    // restored before every suite, and checked after each (checkSuiteGlobals).
    const startupGlobals = captureSuiteGlobals()

    const _cond = getConditionalStats()
    const output: TestOutput = {
        passed: 0,
        failed: 0,
        skipped: 0,
        duration: 0,
        suites: [],
        standalone: [],
        conditionalRan: _cond.ran,
        conditionalSkipped: _cond.skipped,
        conditionalSkippedNames: _cond.skippedNames,
        platformGatedSkipped: _cond.platformGatedSkipped,
        platformGatedSkippedNames: _cond.platformGatedSkippedNames,
    }

    // Run standalone tests (only in shard 0 to avoid double-counting)
    if (!shard || shard.index === 0) {
        for (const test of standalone) {
            if (filter && !matchesFilter(test.name, filter)) continue
            const skip = test.skip || (onlyMode && !test.only)
            const closeStubs = openStubScope()
            const result = await runSingleTest(test.name, test.fn, skip, test.timeout)
            closeStubs()
            if (test.mustRun) result.mustRun = test.mustRun
            output.standalone.push(result)
            updateCounts(output, result)
        }
    }

    // Shard: this process runs its part of a plan over every suite the filter
    // keeps, balanced by measured duration, a file's suites in one shard
    // (shard-plan.ts). Every shard plans the same way from the same inputs.
    let shardSuites: Set<number> | null = null
    // The plan's estimate per suite, by index, and the shard's planned load:
    // a suite or a shard well past them is named in the log ([shard-budget]).
    const suiteEstimate = new Map<number, number>()
    let shardPlannedMs = 0
    let shardLabel = ""
    let pastPlanSaid = false
    const shardStart = Date.now()
    if (shard) {
        const eligible: number[] = []
        for (let i = 0; i < suites.length; i++) {
            if (!filter || suiteMatchesFilter(suites[i], filter)) eligible.push(i)
        }
        const estimates = estimatesFor(magerie.platform)
        const plan = planShards(eligible.map(i => suites[i].name), shard.total, estimates.ms, eligible.map(i => suites[i].file), estimates.unknownMs)
        shardSuites = new Set(eligible.filter((_, k) => plan.shardOf[k] === shard.index))
        eligible.forEach((suiteIdx, k) => suiteEstimate.set(suiteIdx, plan.estimateMs[k]))
        shardPlannedMs = plan.load[shard.index]
        shardLabel = `${shard.index + 1}/${shard.total}`
        output.shardPlan = `${shard.index}/${shard.total} ${shardSuites.size}/${eligible.length} ${plan.hash}`
        console.log(`  ⚡ Shard ${shard.index + 1}/${shard.total}: ${shardSuites.size} of ${eligible.length} suites, ~${Math.round(plan.load[shard.index] / 1000)} s estimated\n`)
    }

    // #661: a pipeline engine a suite creates and never disposes keeps its
    // native pipeline registered and ticked by App::Update for the rest of the
    // run (13 of them, 712k dead ticks in one 2026-09 full run), holding its
    // textures, and the ticks land in whichever suite runs next. The runner
    // owns that cleanup, so it covers every suite, today's and future ones: it
    // disposes every engine a top-level suite created (a no-op for one already
    // disposed) and forgets it. Engines made at import time (before the first
    // suite) are left alone.
    const liveEngines = _trackEnginesForTests()
    const disposeLeakedEngines = (before: ReadonlySet<unknown>) => {
        for (const engine of [...liveEngines]) {
            if (before.has(engine)) continue
            liveEngines.delete(engine)
            try { engine.dispose() } catch (e) { console.error(`[runner] disposing a leaked pipeline engine threw: ${String(e)}`) }
        }
    }

    // Run test suites (recursively handles nested describes)
    for (let suiteIdx = 0; suiteIdx < suites.length; suiteIdx++) {
        const suite = suites[suiteIdx]
        if (filter && !suiteMatchesFilter(suite, filter)) continue
        if (shardSuites && !shardSuites.has(suiteIdx)) continue
        restoreSuiteGlobals(startupGlobals)
        const suiteStart = Date.now()
        const suiteResult: TestSuite = {
            name: suite.name,
            file: suite.file,
            tests: [],
        }
        const enginesBefore = new Set(liveEngines)
        const canvasesBefore = new Set(magerie.canvas?.list() ?? [])
        const silencedBefore = silencedAudioStarts()
        const textureMark = magerie._textureMarkForTests?.()
        runningTestFile = suite.file
        contrastAllowlist.startSuite(suite.file)
        const writtenBefore = processBytesWritten()
        await runSuiteRecursive(suite, suiteResult, output, [], [], "", onlyMode, filter)
        runningTestFile = undefined
        // A test that pins the untapped case resets the count; a drop is not a start.
        const silencedHere = silencedAudioStarts() - silencedBefore
        const silencedFile = suite.file ?? suite.name
        if (silencedHere > 0) silencedAudioByFile.set(silencedFile, (silencedAudioByFile.get(silencedFile) ?? 0) + silencedHere)
        contrastAllowlist.endSuite(!filter && !onlyMode && !suiteResult.tests.some(t => t.status === "skipped"))
        output.suites.push(suiteResult)
        // The suite's last harness stays mounted until a mount tears it down,
        // and a canvas made without a harness until someone releases it: either
        // kept its history in the tiers every canvas shares, and a later suite
        // that settled them with the budgets at 0 spilled it to disk under the
        // next one's byte counts (history-cap-merge-redo-bugs' last board, then
        // history-walk, then paint-history-tiers). Torn down here, like the
        // engines below.
        releaseTestHarness(canvasesBefore)
        disposeLeakedEngines(enginesBefore)
        const swept = sweepTextures(textureMark)
        if (swept) suiteResult.texturesSwept = swept
        // After the teardown: what a suite leaves for it to flush is the suite's.
        const writtenAfter = processBytesWritten()
        if (writtenBefore >= 0 && writtenAfter >= 0) suiteResult.bytesWritten = writtenAfter - writtenBefore
        checkSettingsStore(suiteResult, output)
        checkTestShell(suiteResult, output)
        checkAppDataOutsideTests(suiteResult, output)
        checkSuiteGlobals(suiteResult, output, startupGlobals)

        // Print compact suite summary
        const suiteElapsed = Date.now() - suiteStart
        let passed = 0, failed = 0, skipped = 0
        for (const t of suiteResult.tests) {
            if (t.status === "passed") passed++
            else if (t.status === "failed") failed++
            else if (t.status === "skipped") skipped++
        }
        const total = passed + failed + skipped
        if (total > 0) {
            const skipNote = skipped > 0 ? `, ${skipped} skipped` : ""
            if (failed > 0) {
                console.log(`  ✗ ${suite.name} (${passed}/${total} passed${skipNote}, ${suiteElapsed}ms)`)
            } else {
                console.log(`  ✓ ${suite.name} (${passed} passed${skipNote}, ${suiteElapsed}ms)`)
            }
        } else {
            // Timed too, so the timings table names every suite a run had and
            // a complete column never mistakes this one for a new suite.
            console.log(`  · ${suite.name} (no tests, ${suiteElapsed}ms)`)
        }
        if (shardSuites) {
            const late = overrunNote(suite.name, suiteEstimate.get(suiteIdx) ?? 0, suiteElapsed)
            if (late) console.log(`  ${late}`)
            const past = pastPlanSaid ? null : pastPlanNote(shardLabel, shardPlannedMs, Date.now() - shardStart, suite.name)
            if (past) { console.log(`  ${past}`); pastPlanSaid = true }
        }
    }

    // #922 H8: a listed contrast red its file did not produce is a fixed
    // line still listed. Fail it, so the allowlist only shrinks.
    for (const stale of contrastAllowlist.stale()) {
        const result: TestResult = {
            name: `contrast allowlist: ${stale.file} ${stale.where}`,
            status: "failed",
            error: `Listed in js/tests/framework/contrast-allowlist.json ("${stale.fix}") but the audit no longer reports it: ` +
                "delete the line",
        }
        output.standalone.push(result)
        updateCounts(output, result)
    }

    if (magerie._textureSweepForTests) output.textureSweep = textureSweepMode()
    if (suiteGlobalChanges().length > 0) output.suiteGlobalChanges = [...suiteGlobalChanges()]
    const written = processBytesWritten()
    if (written >= 0) output.bytesWritten = written
    output.duration = Date.now() - startTime
    return output
}

// The texture sweep (#1271). A texture lives in the native registry until its
// last reference goes, so one a suite made and never released stayed until
// the process ended: 1.3 GB in 1718 textures by the end of a full, about a
// quarter of what a test process held; freeing them took a serial full's
// peak from 5184 to 3782 MB. After a suite's teardown the runner
// frees every texture made since the suite began, and records what it freed
// on the suite (texturesSwept); scripts/swept-textures.mjs sums them by file
// over every shard and prints the ten largest. The count is the instrument: a
// file whose tests release what they make and unmount what they mount leaves
// none, so what it leaves is the test's to release or the app's to stop
// keeping. MAGERIE_TEXTURE_SWEEP=count counts and frees nothing.
const textureSweepMode = (): "count" | "free" => magerie.getenv?.("MAGERIE_TEXTURE_SWEEP") === "count" ? "count" : "free"

// The app's caches that hold textures past a suite by design, each bounded.
// Each is emptied, releasing what it holds, before a freeing sweep: the sweep
// would free a texture under the cache, and a later suite's hit would hand out
// a dead id (canvas2d-text's glyph pixels read transparent). A new cache of the
// kind shows the same way, a later file's pixel test failing in a full only.
const TEXTURE_CACHES: (() => void)[] = [clearTextRasterCache]

function sweepTextures(mark: number | undefined): { count: number; bytes: number } | undefined {
    if (mark === undefined) return undefined
    if (textureSweepMode() === "free") for (const clear of TEXTURE_CACHES) clear()
    const swept = magerie._textureSweepForTests?.(mark, textureSweepMode() === "free")
    return swept && swept.count > 0 ? swept : undefined
}

type HookFn = () => void | Promise<void>

const DEFAULT_TEST_TIMEOUT = 30000 // 30 seconds

// The file of the top-level suite now running, so every FAIL line names it:
// the test bundle is minified, so a stack cannot. js/build.js records the
// basename without its extension, and every test file is a .tsx.
let runningTestFile: string | undefined

// Audio starts the engine silenced for want of test.sh's muted tap (#1004), by the file whose
// suite made them: the run fails, and test.sh lists these files for a rerun inside Terminal.
const silencedAudioByFile = new Map<string, number>()
const silencedAudioStarts = (): number => magerie._testAudioForTests?.().silencedStarts ?? 0

// Each server a test (or a hook before it) could not start because its port was
// taken, and who held the port then, as the native side read it at the failure:
// a FAIL names the holder instead of leaving "Expected false to be true". A passing
// test drops the list (a port walk expects some binds to fail).
const takeFailedBinds = (): string[] => magerie.mcp?._takeFailedBindsForTests?.() ?? []

function failLine(name: string, detail: string): string {
    const where = runningTestFile ? ` [js/tests/${runningTestFile}.tsx]` : ""
    return `  ✗ FAIL: ${name}${detail}${where}`
}

/** Reject after `ms` of WALL CLOCK, however the timer clock behaves (#671).
 *
 *  `setTimeout` here fires from `JSRuntime::TickTimers`, off `_currentTime`, a
 *  virtual clock advanced by `App::Update`'s real frame delta AND by every
 *  `magerie.advanceTime` / `advanceFrames` / `waitFor` / `waitForStable` call,
 *  which add time for free. Across a full run it races the wall, so a "30
 *  second" budget expires in a fraction of it: measured at 163 ms of wall for
 *  `first mutation after idle executes promptly` and 175 ms for `a param
 *  change mid-epoch on a not-yet-processed node converges`, each reported as
 *  "Test timed out after 30000ms" and each ~12-19 ms alone. A rotating cast of
 *  victims: who is unlucky depends on what the suite did to the clock before.
 *
 *  So the timer is only a wake-up and the wall clock decides: each firing
 *  re-arms for the real time still owed, and only a `Date.now` reading ends
 *  the test. A hung test still dies at 30 real seconds.
 *
 *  The wake-up is `magerie.setRealTimeout`, not `setTimeout` (#708): a demo
 *  take runs the timer queue on its own clock (`setTimerClockMs`), which real
 *  time does not move, so a `setTimeout` wake-up would never come.
 *
 *  Cancelling clears the pending timer, not just a flag: a dead timer still
 *  fires (rejection ignored) and marks a frame dirty, and one leaked per async
 *  test showed up later in a full run as frames nobody asked for
 *  (frame-driver-asleep's idle bound, tree f, 2026-10-11). */
function rejectAfterRealMs(ms: number, message: string): { promise: Promise<never>; cancel: () => void } {
    let cancelled = false
    let timer: number | undefined
    const promise = new Promise<never>((_, reject) => {
        const armed = Date.now()
        const wake = (): void => {
            timer = undefined
            // Stop re-arming the moment the test wins the race: a re-arming
            // chain would keep firing for the rest of the run, doing exactly
            // the clock-advancing work this function exists to defend against.
            if (cancelled) return
            const owed = ms - (Date.now() - armed)
            if (owed <= 0) {
                reject(new Error(message))
                return
            }
            timer = magerie.setRealTimeout(wake, owed)
        }
        timer = magerie.setRealTimeout(wake, ms)
    })
    const cancel = (): void => {
        cancelled = true
        if (timer !== undefined) magerie.clearRealTimeout(timer)
        timer = undefined
    }
    return { promise, cancel }
}

/** Race an async test body against its timeout: `timeout` when the test was
 *  registered with `test(name, { timeout }, fn)`, else the 30 s default.
 *  Exported (through the framework index) so the per-test timeout contract
 *  can be pinned without running a failing test through the real runner. */
export async function raceTestTimeout(result: PromiseLike<unknown>, timeout: number | undefined, name: string): Promise<void> {
    const testTimeout = timeout ?? DEFAULT_TEST_TIMEOUT
    const deadline = rejectAfterRealMs(testTimeout, `Test timed out after ${testTimeout}ms: "${name}"`)
    // A settle gives up before this race does, naming its wait.
    const releaseDeadline = holdTestDeadline(Date.now() + testTimeout)
    try {
        await Promise.race([result, deadline.promise])
    } finally {
        deadline.cancel()
        releaseDeadline()
    }
}

/** Planted runs in progress (runSuiteResults), each inside an outer test. */
let plantedDepth = 0

async function runSuiteRecursive(
    suite: TestSuiteDefinition,
    suiteResult: TestSuite,
    output: TestOutput,
    parentBeforeEachs: HookFn[],
    parentAfterEachs: HookFn[],
    namePrefix: string = "",
    onlyMode: boolean = false,
    filter: string = ""
): Promise<void> {
    const fullName = namePrefix ? `${namePrefix} > ${suite.name}` : suite.name
    const suiteMatchesName = filter && matchesFilter(fullName, filter)

    // Collect beforeEach/afterEach chains (parent hooks run first for before, last for after)
    const beforeEachs = suite.beforeEach
        ? [...parentBeforeEachs, suite.beforeEach]
        : parentBeforeEachs
    const afterEachs = suite.afterEach
        ? [suite.afterEach, ...parentAfterEachs]
        : parentAfterEachs

    // Run this suite's own tests
    for (const test of suite.tests) {
        // Skip tests that don't match filter (unless the suite name matched)
        if (filter && !suiteMatchesName && !matchesFilter(test.name, filter)) continue

        const displayName = namePrefix ? `${fullName} > ${test.name}` : test.name
        const skip = test.skip || (onlyMode && !test.only)
        // Every way out of this test records through here, so a mustRun test
        // is marked whether it passed, failed or skipped. Not one in a suite
        // gated off this platform: it skips here by design, and the verdict
        // lists it nowhere, so kit-verdicts refuses no full for it (#1030).
        const record = (result: TestResult) => {
            if (test.mustRun && !test.offPlatform) result.mustRun = test.mustRun
            suiteResult.tests.push(result)
            updateCounts(output, result)
        }

        // Skipped tests run no setup/teardown.
        if (skip) {
            record(await runSingleTest(displayName, test.fn, true, test.timeout, true))
            continue
        }

        // Stubs from beforeEach, the body and afterEach go back after all three.
        const closeStubs = openStubScope()

        // Run all beforeEach hooks (outermost first). A throw here is FATAL:
        // record the test as failed and skip its body + afterEach. The old
        // behavior swallowed the error and ran the body against a half-mounted
        // harness, producing either a misleading downstream failure or a
        // spurious pass — and the console.error fired outside the per-test
        // capture window, so it never surfaced in the summary.
        const mark = timerMark()
        const canvasesAtTestStart = new Set(magerie.canvas?.list() ?? [])
        const dialogStart = dialogsAtTestStart(output.dialogs ??= [])
        const claimsStart = ownerClaimsAtTestStart()
        const appDataStart = appDataTouchCount()
        let setupError: unknown = null
        for (const hook of beforeEachs) {
            try {
                await hook()
            } catch (e) {
                setupError = e
                break
            }
        }

        if (setupError !== null) {
            const message = setupError instanceof Error
                ? (setupError.stack ? formatStack(setupError.stack) : setupError.message)
                : String(setupError)
            console.log(failLine(displayName, ""))
            console.log(`    Error: Setup failed in beforeEach: ${message}`)
            const result: TestResult = {
                name: displayName,
                status: "failed",
                error: `Setup failed in beforeEach: ${message}`,
            }
            dialogsAtTestEnd(displayName, dialogStart, output.dialogs)
            record(result)
            closeStubs()
            continue
        }

        const result = await runSingleTest(displayName, test.fn, false, test.timeout, true)

        // Run all afterEach hooks (innermost first). A throw here also fails
        // the test: leaked teardown corrupts later tests, so it must not pass
        // silently. Fold the teardown error into the result before counting.
        for (const hook of afterEachs) {
            try {
                await hook()
            } catch (e) {
                const message = e instanceof Error ? e.message : String(e)
                console.log(failLine(displayName, " (afterEach)"))
                console.log(`    Error: afterEach failed: ${message}`)
                if (result.status !== "failed") {
                    result.status = "failed"
                    result.error = `afterEach failed: ${message}`
                }
            }
        }
        closeStubs()

        // #922 M22: dialogs it raised with no expectDialog, expectations it never met.
        const dialogFailure = dialogsAtTestEnd(displayName, dialogStart, output.dialogs)
        if (dialogFailure !== null) {
            console.log(failLine(displayName, " (dialogs)"))
            console.log(`    Error: ${dialogFailure}`)
            if (result.status !== "failed") {
                result.status = "failed"
                result.error = dialogFailure
            }
        }

        // Owner claims it made and kept (owner-claims.ts).
        const claimFailure = await ownerClaimsAtTestEnd(claimsStart)
        if (claimFailure !== null) {
            console.log(failLine(displayName, " (owner claims)"))
            console.log(`    Error: ${claimFailure}`)
            if (result.status !== "failed") {
                result.status = "failed"
                result.error = claimFailure
            }
        }

        // Kernel-parity baselines it recorded instead of checking (#974).
        const recordFailure = kernelParityRecordedAtTestEnd()
        if (recordFailure !== null) {
            console.log(failLine(displayName, " (kernel-parity record)"))
            console.log(`    Error: ${recordFailure}`)
            if (result.status !== "failed") {
                result.status = "failed"
                result.error = recordFailure
            }
        }

        // #1253: modifiers it left held are let go, and named.
        const modifiersLeft = modifiersAtTestEnd(displayName)
        if (modifiersLeft !== null) console.log(`    ${modifiersLeft}`)

        // #897: a test never runs beside another test's live tree. Its harness
        // goes at its own end, with the canvases it made, and the scheduler
        // tick that unmount queued runs now; then what it left pending is its
        // own leak, not a tree still mounted.
        releaseTestHarness(canvasesAtTestStart)
        drainSchedulerTick()

        // #1403: a path it handed the native side inside the person's own
        // Magerie data (app-data-guard.ts), its teardown included.
        const appDataFailure = appDataAtTestEnd(appDataStart)
        if (appDataFailure !== null) {
            console.log(failLine(displayName, " (real app data)"))
            console.log(`    Error: ${appDataFailure}`)
            if (result.status !== "failed") {
                result.status = "failed"
                result.error = appDataFailure
            }
        }

        // #897: the timers this test left pending, less the ones
        // timer-allowlist.json lets outlive it, fail it: a timer that outlives
        // its test fires in the next one, on the shared clock.
        const pending = timersLeftSince(mark)
        const left: typeof pending = []
        for (const t of pending) {
            if (allowedTimer(displayName, t)) (output.allowedTimers ??= {})[t.name] = (output.allowedTimers?.[t.name] ?? 0) + 1
            else left.push(t)
        }
        if (left.length > 0) (output.leftoverTimers ??= []).push({ test: displayName, timers: left })
        // A planted run (runSuiteResults) sits inside an outer test, whose own
        // end covers every timer made meanwhile; what the outer test has in
        // flight around a planted test is not that test's.
        if (left.length > 0 && plantedDepth === 0) {
            const leftover = leftoverFailure(left)
            console.log(failLine(displayName, " (timers left pending)"))
            console.log(`    Error: ${leftover}`)
            if (result.status !== "failed") {
                result.status = "failed"
                result.error = leftover
            }
        }

        record(result)
    }

    // Recursively run child suites
    if (suite.suites) {
        for (const childSuite of suite.suites) {
            if (filter && !suiteMatchesName && !suiteMatchesFilter(childSuite, filter, fullName)) continue
            await runSuiteRecursive(
                childSuite,
                suiteResult,
                output,
                beforeEachs,
                afterEachs,
                fullName,
                onlyMode,
                filter
            )
        }
    }
}

/** Framework self-tests: one suite through the per-test loop, its results
 *  counted in no run. */
export async function runSuiteResults(suite: TestSuiteDefinition): Promise<TestResult[]> {
    const suiteResult: TestSuite = { name: suite.name, tests: [] }
    const uncounted: TestOutput = {
        passed: 0, failed: 0, skipped: 0, duration: 0, suites: [], standalone: [],
        conditionalRan: 0, conditionalSkipped: 0, conditionalSkippedNames: [], platformGatedSkipped: 0, platformGatedSkippedNames: [],
    }
    plantedDepth++
    try { await runSuiteRecursive(suite, suiteResult, uncounted, [], []) } finally { plantedDepth-- }
    return suiteResult.tests
}

/** A failing test's captured console errors printed under it; the rest
 *  are counted. */
const CONSOLE_ERRORS_SHOWN = 20

function formatStack(stack: string): string {
    return stack
        .split("\n")
        .filter(line => !line.includes("native") && !line.includes("[eval]"))
        .slice(0, 10)
        .join("\n")
}

async function runSingleTest(
    name: string,
    fn: () => void | Promise<void>,
    skip?: boolean,
    timeout?: number,
    quiet?: boolean
): Promise<TestResult> {
    if (skip) {
        if (!quiet) console.log(`  ○ SKIP: ${name}`)
        return { name, status: "skipped" }
    }

    // Start beacon: name the test BEFORE its body runs (and before
    // captureConsole swallows per-test output). The per-test timeout arms only
    // for thenable results, so a SYNCHRONOUS infinite loop or native deadlock
    // never trips it: gtimeout kills the binary, and stdout names every test
    // that finished but not the one that wedged. The last "▶ START" with no
    // matching PASS/FAIL is the hang. Emitted for every test (quiet suites
    // too); test.sh's result-line allowlist hides "▶" lines, and its gtimeout
    // (124) branch greps for the last one.
    console.log(`  ▶ START: ${name}`)

    const captured = captureConsole()
    const startTime = Date.now()
    try {
        const result = fn()
        if (result && typeof (result as any).then === "function") {
            // Async test — race against timeout
            await raceTestTimeout(result as PromiseLike<unknown>, timeout, name)
        }
        // Drain one microtask cycle to surface any pending async errors
        await Promise.resolve()
        const duration = Date.now() - startTime
        captured.restore()

        // Check for console errors during a passing test
        if (captured.errors.length > 0) {
            console.log(failLine(name, ` (${duration}ms)`))
            const errorMsg = `Test passed but produced ${captured.errors.length} console error(s):\n` +
                captured.errors.map(e => `  - ${e}`).join("\n")
            console.log(`    Error: ${errorMsg}`)
            return { name, status: "failed", error: errorMsg, consoleErrors: captured.errors, duration }
        }

        takeFailedBinds()
        const consoleWarnings = captured.warnings.length > 0 ? captured.warnings : undefined
        if (!quiet) {
            if (consoleWarnings) {
                console.log(`  ✓ PASS: ${name} (${duration}ms) ⚠ ${consoleWarnings.length} warning(s)`)
            } else {
                console.log(`  ✓ PASS: ${name} (${duration}ms)`)
            }
        }
        return { name, status: "passed", consoleWarnings, duration }
    } catch (e) {
        const duration = Date.now() - startTime
        captured.restore()

        if (e instanceof TestSkipped) {
            if (!quiet) console.log(`  ○ SKIP: ${name} (${e.reason}${e.note ? `; ${e.note}` : ""})`)
            return { name, status: "skipped", reason: e.reason, note: e.note, duration }
        }

        const binds = takeFailedBinds()
        const error = (e instanceof Error ? e.message : String(e)) + (binds.length ? ` [${binds.join("; ")}]` : "")
        const stack = e instanceof Error && e.stack ? formatStack(e.stack) : undefined
        console.log(failLine(name, ` (${duration}ms)`))
        console.log(`    Error: ${error}`)

        // The test's own console errors, before the stack so the runners'
        // failure listing (cut at "Stack:") keeps them (#922 H4).
        if (captured.errors.length > 0) {
            console.log(`    Console errors (${captured.errors.length}):`)
            for (const line of captured.errors.slice(0, CONSOLE_ERRORS_SHOWN)) console.log(`      - ${line}`)
            const rest = captured.errors.length - CONSOLE_ERRORS_SHOWN
            if (rest > 0) console.log(`      (${rest} more)`)
        }

        if (stack) {
            console.log(`    Stack:`)
            for (const line of stack.split("\n")) {
                console.log(`      ${line}`)
            }
        }

        // Rich failure context: every registered testID, for a lookup
        // failure only (getElement's message names the nearest).
        try {
            const testIds = e instanceof TestIdNotFoundError ? magerie.getRegisteredTestIds() : undefined
            if (testIds && testIds.length > 0) {
                console.log(`    Available testIDs: ${testIds.join(", ")}`)
            }
            const focused = magerie.getFocusedTestId()
            if (focused) {
                console.log(`    Focused element: ${focused}`)
            }
        } catch (_) {
            // Diagnostics are best-effort, don't fail the test runner
        }

        const consoleErrors = captured.errors.length > 0 ? captured.errors : undefined
        const consoleWarnings = captured.warnings.length > 0 ? captured.warnings : undefined
        return { name, status: "failed", error, stack, consoleErrors, consoleWarnings, duration }
    }
}

/** After each top-level suite: a suite that re-points the settings store
 *  must put it back on the scratch file, since "" is the user's real
 *  settings.json for every suite after it. One that does not gets a failed
 *  "(runner)" result, and the store is pointed back. Checked per suite, so
 *  every shard checks it (#822 item 15). */
export function checkSettingsStore(suiteResult: TestSuite, output: TestOutput): void {
    const leakedPath = leakedSettingsPath()
    if (leakedPath === null) return
    const result: TestResult = {
        name: "(runner) leaves the settings store on the test scratch file",
        status: "failed",
        error: `${suiteResult.name} left magerie.settings on ${leakedPath === "" ? "the PRODUCTION settings file (\"\")" : leakedPath}; restore TEST_SETTINGS_PATH when done`,
        duration: 0,
    }
    suiteResult.tests.push(result)
    // Counted like any test, so the run fails and exits non-zero.
    updateCounts(output, result)
    restoreTestSettingsPath()
}

/** After a suite: Terminal sessions start the scratch shell again
 *  (shell-isolation.ts); a suite that left its own fails, and is put back. */
export function checkTestShell(suiteResult: TestSuite, output: TestOutput): void {
    const left = leakedTestShell()
    if (left === null) return
    const result: TestResult = {
        name: "(runner) leaves Terminal sessions on the test shell",
        status: "failed",
        error: `${suiteResult.name} left magerie.terminal._shellForTests on ${left}; call it with "" and [] when done`,
        duration: 0,
    }
    suiteResult.tests.push(result)
    updateCounts(output, result)
    restoreTestShell()
}

/** After a suite: the person's own data reached between its tests, natively
 *  or from JS (app-data-guard.ts, #1405), fails the suite it ends in. */
export function checkAppDataOutsideTests(suiteResult: TestSuite, output: TestOutput): void {
    const message = appDataOutsideTests()
    if (message === null) return
    const result: TestResult = {
        name: "(runner) no work between tests reaches the person's own data",
        status: "failed",
        error: `before or after a test of ${suiteResult.name}: ${message}`,
        duration: 0,
    }
    suiteResult.tests.push(result)
    // Counted like any test, so the run fails and exits non-zero.
    updateCounts(output, result)
}

/** After a suite and its teardown (#922 M14): records which registered
 *  globals the suite changed, restores them all, and fails the suite for any
 *  a restore did not bring back, so a broken or missing restore names itself
 *  and the suite that showed it. */
export function checkSuiteGlobals(suiteResult: TestSuite, output: TestOutput, startup: SuiteGlobalStartup): void {
    recordSuiteGlobalChanges(suiteResult.name, changedSuiteGlobals(startup))
    restoreSuiteGlobals(startup)
    const unrestored = unrestoredSuiteGlobals(startup)
    if (unrestored.length === 0) return
    const left = unrestored.map(u => `"${u.name}" (startup ${JSON.stringify(u.startup)}, after its restore ${JSON.stringify(u.now)})`)
    const result: TestResult = {
        name: "(runner) leaves every process-wide global restorable",
        status: "failed",
        error: `${suiteResult.name} left ${left.join(", ")}: its restore does not bring it back (js/tests/framework/suite-globals.ts)`,
        duration: 0,
    }
    suiteResult.tests.push(result)
    // Counted like any test, so the run fails and exits non-zero.
    updateCounts(output, result)
}

function updateCounts(output: TestOutput, result: TestResult): void {
    switch (result.status) {
        case "passed":
            output.passed++
            break
        case "failed":
            output.failed++
            break
        case "skipped":
            output.skipped++
            break
    }
}

// Tally skip(reason) reasons across all results, most frequent first.
function skipReasonTally(output: TestOutput): Array<[string, number]> {
    const tally = new Map<string, number>()
    const add = (r: TestResult) => { if (r.reason) tally.set(r.reason, (tally.get(r.reason) ?? 0) + 1) }
    output.standalone.forEach(add)
    for (const suite of output.suites) suite.tests.forEach(add)
    return [...tally].sort((a, b) => b[1] - a[1])
}

// Count total warnings across all test results
function countWarnings(output: TestOutput): number {
    let total = 0
    for (const result of output.standalone) {
        if (result.consoleWarnings) total += result.consoleWarnings.length
    }
    for (const suite of output.suites) {
        for (const result of suite.tests) {
            if (result.consoleWarnings) total += result.consoleWarnings.length
        }
    }
    return total
}

// Output results as JSON
export function outputResults(output: TestOutput): void {
    console.log("\n" + "=".repeat(50))
    console.log("TEST RESULTS")
    console.log("=".repeat(50))
    console.log(`Passed: ${output.passed}`)
    console.log(`Failed: ${output.failed}`)
    console.log(`Skipped: ${output.skipped}`)
    const reasons = skipReasonTally(output)
    if (reasons.length > 0) {
        console.log(`  Skipped via skip(reason): ${reasons.map(([r, n]) => `${r} x${n}`).join(", ")}`)
    }
    console.log(`Capability suites (describeIf): ran ${output.conditionalRan}, skipped ${output.conditionalSkipped}`)
    if (output.conditionalSkipped > 0) {
        console.log(`  Skipped capability suites: ${output.conditionalSkippedNames.join(", ")}`)
    }
    if (output.platformGatedSkipped > 0) {
        console.log(`  Platform-gated suites skipped by design: ${output.platformGatedSkippedNames.join(", ")}`)
    }
    output.unknownTextGrounds = unknownTextGrounds()
    if (output.unknownTextGrounds.length > 0) {
        const kinds = new Map<string, number>()
        for (const g of output.unknownTextGrounds) kinds.set(g.unknown, (kinds.get(g.unknown) ?? 0) + 1)
        console.log(`Text grounds the contrast audit could not read: ${output.unknownTextGrounds.length} (` +
            `${[...kinds].map(([k, n]) => `${k} x${n}`).join(", ")})`)
    }
    for (const line of summarizeLeftovers(output.leftoverTimers ?? [])) console.log(line)
    const allowed = Object.entries(output.allowedTimers ?? {})
    if (allowed.length > 0) console.log(`Timers left pending on the allowlist (#897, timer-allowlist.json): ${allowed.map(([n, c]) => `${n} x${c}`).join(", ")}`)
    for (const line of summarizeDialogs(output.dialogs ?? [])) console.log(line)
    const totalWarnings = countWarnings(output)
    if (totalWarnings > 0) {
        console.log(`Warnings: ${totalWarnings}`)
    }
    // The retain check's verdict (MAGERIE_RETAIN_CHECK, #1116): frames where a
    // retained layer's picture stood in, each compared with a full redraw.
    const activity = typeof magerie !== "undefined" ? magerie.getActivityCounters?.() : null
    if (activity && (activity.retainChecksRun > 0 || activity.retainFullDraws > 0)) {
        console.log(`[RETAIN-CHECK] ${activity.retainChecksRun} frames compared, ${activity.retainMismatches} differed ` +
            `(retained layers: ${activity.retainSnapshotDraws} picture draws, ${activity.retainFullDraws} full, ${activity.retainCaptures} kept)`)
    }
    console.log(`Duration: ${output.duration}ms`)
    console.log("=".repeat(50))

    // This process's temp folder (magerie-test-<pid>, #697), so test.sh can
    // remove it after a green run. The script cannot use the pid it started:
    // under gtimeout that is the wrapper's.
    if (typeof magerie !== "undefined" && magerie.fs) console.log(`__TEST_TEMP_DIR__ ${magerie.fs.tempDir}`)

    // Output JSON for programmatic parsing (compact to reduce I/O overhead)
    console.log("\n__TEST_RESULTS_JSON__")
    console.log(JSON.stringify(output))
    console.log("__END_TEST_RESULTS_JSON__")
}

/** The process's bytes written so far (#1158), or -1 where it is not read. */
function processBytesWritten(): number {
    return typeof magerie !== "undefined" ? magerie._processBytesWrittenForTests?.() ?? -1 : -1
}

// Main entry point for test runner
export async function main(): Promise<void> {
    console.log("Magerie Test Runner")
    console.log("=".repeat(50))

    // Outside test.sh's muted tap the engine plays nothing (TestConfig.h),
    // and a run that tried to fails: it would have played aloud.
    const audio = magerie._testAudioForTests?.()
    if (audio?.silenced) console.log("Test audio: SILENCED (no muted tap: run through test.sh); a test that plays sound fails the run")

    try {
        const output = await runTests()
        outputResults(output)

        const silenced = silencedAudioStarts()
        // One line a file, which test.sh turns into the run's audio-silenced reason and the rerun.
        for (const [file, n] of silencedAudioByFile) console.log(`✗ AUDIO SILENCED: ${file} (${n} start(s))`)
        if (silenced > 0) {
            console.log(`✗ FAIL: ${silenced} audio start(s) silenced: this run has no muted tap and would have played aloud. Run it through test.sh inside Terminal (scripts/normal-prio.sh; MAGERIE_TEST_AUDIBLE=1 to hear it).`)
        }
        // Exit the app with appropriate code
        const exitCode = output.failed > 0 || silenced > 0 ? 1 : 0
        magerie.exitApp(exitCode)
    } catch (e) {
        console.error("Test runner error:", e)
        magerie.exitApp(1)
    }
}
