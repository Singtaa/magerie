// Test Framework - main exports

// First, so every setTimeout / setInterval after it records where it was made
// (#897; timerSites.ts says why it must come before the app's modules).
import "./timerSites"

// Loading the framework redirects the native settings store to a
// per-run scratch file so tests can never write the user's real
// ~/.magerie/settings.json (see settings-isolation.ts).
export { TEST_SETTINGS_PATH } from "./settings-isolation"
// And every Terminal session at a scratch HOME and its own start files, never
// the person's ~/.zshrc (see shell-isolation.ts).
export { getTestShell } from "./shell-isolation"
export type { TestShell } from "./shell-isolation"
export { guardedAppDataRoots, appDataTouchCount, takeAppDataTouches, appDataAtTestEnd, appDataOutsideTests } from "./app-data-guard"

export { test, it, describe, describeIf, expect, expectRejects, beforeEach, afterEach, skip, TestSkipped, getTests, __beginTestFile, createSpy } from "./test"
export type { TestResult, TestSuite, TestOptions, Spy, Colour } from "./test"
export { missing, optIn, diagnostic, notBuilt, pending, platform, notInRun, progress, runState } from "./skips"
export type { SkipReason, Capability, RunState } from "./skips"
export { runTests, outputResults, main as runTestRunner, raceTestTimeout, checkSettingsStore, checkTestShell, checkSuiteGlobals, runSuiteResults } from "./runner"
export type { TestOutput } from "./runner"
export { captureSuiteGlobals, restoreSuiteGlobals, changedSuiteGlobals, unrestoredSuiteGlobals, suiteGlobalChanges } from "./suite-globals"
export type { SuiteGlobalStartup, UnrestoredGlobal, SuiteGlobalChange } from "./suite-globals"
export { planShards, suiteEstimateMs, suiteTimingsFor, estimatesFor, mergeLocalTimings, overrunNote, pastPlanNote, DEFAULT_SUITE_MS, SUITE_TIMINGS } from "./shard-plan"
export type { ShardPlan, SuiteTimingsTable, SuiteEstimates } from "./shard-plan"
export * from "./utils"
export { gesture, FRAME_MS } from "./gesture"
export { pathScreenPoint, clickPath, dragPath } from "./paths"
export type { Gesture, GestureSetup, GesturePen } from "./gesture"
export { settle, waitFor, waitForAnimations } from "./settle"
export { needsVisibleWindow, visibleWindowReasons } from "./visible-window"
export type { SettleOptions, SettlePump } from "./settle"
export { captureConsole, expectNoConsoleErrors } from "./console-capture"
export { stubNative, restoreAtTestEnd } from "./stubs"
export { deepEqual } from "./deepEqual"
export { Pixels, FloatPixels, readFloatImageFile, readTexture, readTextureFloat, readRegion, pixelAt, expectPixel, inkBounds, diffPixels, diffCounts, diffTextures, maxAdjacentStep, assertGPUPixel, assertPixelColor, assertElementColor } from "./pixels"
export type { RGBA, Area } from "./pixels"

// Layout & style testing
export { expectElement, auditLayout, auditOverlaps, unknownTextGrounds, forEachWindowSize } from "./layout"
export type {
    ElementExpectation,
    NumericConstraint,
    RectConstraint,
    LayoutIssue,
    AuditOptions,
    OverlapIssue,
    AuditOverlapsOptions,
} from "./layout"

// AI agent exploration
export { describeUI, describeElement, act, screenshot, listInteractive } from "./explore"

// Standard test provider stack (Theme + Commands + Keybindings)
export { withAppProviders, mountWithProviders } from "./providers"
export type { AppProvidersOptions } from "./providers"

// Timer helpers (mock setTimeout/clearTimeout, drain real timers)
export { installMockTimers, uninstallMockTimers, withMockTimers, flushTimers, wallSleep } from "./timers"
export { repoPath } from "./repoPath"
export { scratchFolder, removeScratchFolder } from "./scratchFolder"
export type { MockTimerHandle } from "./timers"

// The runner's test boundary (#897): the timers a test left pending
export { timerMark, timersLeftSince, summarizeLeftovers, leftoverFailure, schedulerTickFrame } from "./testBoundary"
export { expectDialog, setDialogPolicy } from "./dialogs"
export type { ExpectedDialog, DialogKind, DialogPolicy, DialogReport } from "./dialogs"
export type { LeftTimer, LeftoverReport } from "./testBoundary"
export { allowedTimer, timerAllowances } from "./timer-allowlist"
export type { TimerAllowance } from "./timer-allowlist"

// Settle-wait stage diagnostics (#665): a wait that gives up names the stage
// it was stuck on, not just the elapsed number.
export { watchSettle } from "./settle-diagnostics"
export type { SettleWatch, StageSnapshot } from "./settle-diagnostics"
