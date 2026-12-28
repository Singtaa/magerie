// Magerie Test Framework
// Minimal test framework for UI testing

import { findDifference, deepEqual, formatValue } from "./deepEqual"
import type { SkipReason } from "./skips"

export interface TestResult {
    name: string
    status: "passed" | "failed" | "skipped"
    /** Why a test skipped itself via skip(reason): the reason's key. */
    reason?: string
    /** The reason's note (how to make it run), printed, never tallied. */
    note?: string
    /** Copied from the test's own `mustRun` option, whatever its status. */
    mustRun?: string
    error?: string
    stack?: string
    consoleErrors?: string[]
    consoleWarnings?: string[]
    duration?: number
}

export interface TestSuite {
    name: string
    /** The test file's basename, no extension (build.js). */
    file?: string
    tests: TestResult[]
    /** Bytes the process wrote while the suite ran (#1158), when the
     *  platform reports it. scripts/test-writes.mjs sums them per file. */
    bytesWritten?: number
    /** The textures the suite left alive, which the runner freed (or only
     *  counted) after its teardown (#1271): count and bytes, absent when
     *  none. scripts/swept-textures.mjs sums them per file. */
    texturesSwept?: { count: number; bytes: number }
}

interface TestCase {
    name: string
    fn: () => void | Promise<void>
    skip?: boolean
    only?: boolean
    timeout?: number
    mustRun?: string
    /** Registered inside a describeIf suite gated off this platform
     *  ({ platformGated } true here): its skip is by design, so the runner
     *  lists it in no verdict as a mustRun test (#1030). */
    offPlatform?: boolean
}

export interface TestOptions {
    timeout?: number
    skip?: boolean
    /** Why a normal full must run this test to a pass, though an instrumented
     *  run (test.sh --shader-validation) skips it. The verdict lists every
     *  mustRun test with its status, and the merge refuses a skip in one run
     *  unless a normal full of the same tree passed the test (#934). */
    mustRun?: string
}

export interface TestSuiteDefinition {
    name: string
    tests: TestCase[]
    beforeEach?: () => void | Promise<void>
    afterEach?: () => void | Promise<void>
    suites?: TestSuiteDefinition[]
    /** The test file that registered this top-level suite ("name.test"), so a
     *  shard plan keeps a file's suites in one shard (#785). */
    file?: string
}

// Global state
const suiteStack: TestSuiteDefinition[] = []
const rootSuites: TestSuiteDefinition[] = []
const standaloneTests: TestCase[] = []
let _skipAll = 0
// Inside a describeIf suite gated off this platform (#1030): its cases are
// marked offPlatform, so a mustRun among them is no mustRun skip here.
let _offPlatform = 0

// #437: capability-gated suites (describeIf) tracking. A full ./test.sh on a
// machine with all native capabilities should skip NONE of these; any skip means
// a whole category (GPU, native FS, archive, ...) silently didn't run. Counted at
// registration so the guard can distinguish "capability missing" from a --filter run.
let _conditionalRan = 0
const _conditionalSkippedNames: string[] = []
// Suites skipped by a DECLARED platform gate ({ platformGated } true here) are a
// documented cross-platform gap, not a capability flake, so they are counted
// separately and do NOT trip the #437 under-coverage guard on the other OS.
const _platformGatedSkippedNames: string[] = []
export function getConditionalStats(): { ran: number; skipped: number; skippedNames: string[]; platformGatedSkipped: number; platformGatedSkippedNames: string[] } {
    return {
        ran: _conditionalRan,
        skipped: _conditionalSkippedNames.length,
        skippedNames: _conditionalSkippedNames.slice(),
        platformGatedSkipped: _platformGatedSkippedNames.length,
        platformGatedSkippedNames: _platformGatedSkippedNames.slice(),
    }
}

// The test file whose module body is running. js/build.js puts a call to
// __beginTestFile first in every *.test.ts(x) of a test bundle (after that
// file's imports, which run first), so each top-level suite records the file
// that registered it.
let _currentTestFile: string | undefined
export function __beginTestFile(file: string): void {
    _currentTestFile = file
}

function currentSuite(): TestSuiteDefinition | null {
    return suiteStack.length > 0 ? suiteStack[suiteStack.length - 1] : null
}

// describe() - group related tests
export function describe(name: string, fn: () => void): void {
    const suite: TestSuiteDefinition = {
        name,
        tests: [],
    }
    const parent = currentSuite()
    suiteStack.push(suite)
    fn()
    suiteStack.pop()
    if (parent) {
        if (!parent.suites) {
            parent.suites = []
        }
        parent.suites.push(suite)
    } else {
        suite.file = _currentTestFile
        rootSuites.push(suite)
    }
}

// describeIf() - conditionally run a describe block, or skip all its tests.
// Pass { platformGated: <off the suite's platform> } when the condition
// includes a deliberate platform gate (e.g. `magerie.platform === "macos"`
// until a kernel port lands, closed with `magerie.platform !== "macos"`):
// the skip is then reported as a documented platform gap instead of tripping
// the #437 capability under-coverage guard on the other OS, while a skip on
// the suite's own platform still trips it (#899). Never a literal true:
// scripts/check-test-quality.mjs rule 8.
export function describeIf(
    condition: boolean,
    name: string,
    fn: () => void,
    options?: { platformGated?: boolean },
): void {
    if (condition) {
        _conditionalRan++
        describe(name, fn)
    } else {
        const offPlatform = !!options?.platformGated
        if (offPlatform) {
            _platformGatedSkippedNames.push(name)
        } else {
            _conditionalSkippedNames.push(name)
        }
        _skipAll++
        if (offPlatform) _offPlatform++
        describe(name, fn)
        if (offPlatform) _offPlatform--
        _skipAll--
    }
}

// test() - define a test case
// Supports: test("name", fn) or test("name", { timeout: 5000 }, fn)
export function test(
    name: string,
    fnOrOptions: (() => void | Promise<void>) | TestOptions,
    maybeFn?: () => void | Promise<void>
): void {
    let fn: () => void | Promise<void>
    let timeout: number | undefined
    let mustRun: string | undefined
    let skip: boolean | undefined = _skipAll > 0 ? true : undefined

    if (typeof fnOrOptions === "function") {
        fn = fnOrOptions
    } else {
        fn = maybeFn!
        timeout = fnOrOptions.timeout
        mustRun = fnOrOptions.mustRun
        if (fnOrOptions.skip) skip = true
    }

    const testCase: TestCase = { name, fn, skip, timeout, mustRun, ...(_offPlatform > 0 ? { offPlatform: true } : {}) }
    const suite = currentSuite()
    if (suite) {
        suite.tests.push(testCase)
    } else {
        standaloneTests.push(testCase)
    }
}

// it() - alias for test()
export const it = test

// skip(reason) - abandon the CURRENT test as "skipped", not "passed".
//
// The honest form of an environmental guard. `if (!magerie.gpu) return` at
// the top of a test body was a silent PASS with zero assertions: on a box
// without the capability the suite printed green while the test never ran
// (267 such sites across 56 files when this landed, 2026-09-10). Now:
//
//     test("blurs", () => {
//         if (!magerie.gpu) return skip(missing("gpu"))
//         ...
//     })
//
// The runner records the test as skipped with the reason, the summary tallies
// reasons, and test.sh prints the count in yellow. Prefer describeIf(cond, ...)
// when a whole suite needs the capability; use skip() for one-off guards and
// conditions only known inside the test. scripts/check-test-quality.mjs fails
// a bare environmental `return` in a test body.
export class TestSkipped extends Error {
    public readonly reason: string
    public readonly note?: string
    constructor({ key, note }: SkipReason) {
        super(`skipped: ${key}`)
        this.name = "TestSkipped"
        this.reason = key
        this.note = note
    }
}
/** Leave the test as skipped: `return skip(missing("gpu"))` (./skips). */
export function skip(reason: SkipReason): never {
    if (typeof reason !== "object" || typeof reason?.key !== "string") {
        throw new Error(`skip(${JSON.stringify(reason)}): name the reason by kind (missing("gpu"), optIn(...), ...; framework/skips.ts)`)
    }
    throw new TestSkipped(reason)
}

test.skip = function(name: string, fn: () => void | Promise<void>): void {
    const testCase: TestCase = { name, fn, skip: true }
    const suite = currentSuite()
    if (suite) {
        suite.tests.push(testCase)
    } else {
        standaloneTests.push(testCase)
    }
}

// test.only() - run only this test (all non-only tests become skipped)
// Supports: test.only("name", fn) or test.only("name", { timeout: 5000 }, fn)
test.only = function(
    name: string,
    fnOrOptions: (() => void | Promise<void>) | TestOptions,
    maybeFn?: () => void | Promise<void>
): void {
    let fn: () => void | Promise<void>
    let timeout: number | undefined
    if (typeof fnOrOptions === "function") {
        fn = fnOrOptions
    } else {
        fn = maybeFn!
        timeout = fnOrOptions.timeout
    }
    const testCase: TestCase = { name, fn, only: true, timeout }
    const suite = currentSuite()
    if (suite) {
        suite.tests.push(testCase)
    } else {
        standaloneTests.push(testCase)
    }
}

// A hook belongs to the suite it is registered in. One called at file scope
// has no suite: it used to be dropped without a word, so a file-level reset
// never ran, and its leftover state broke a later suite only when the shard plan put the two together. Throw at
// import instead, so the file fails the same way in every run.
function hookOutsideSuite(hook: string): Error {
    return new Error(
        `${hook}() was called outside a describe(): it has no suite and would never run. ` +
        `Register it inside each describe() it should cover.`,
    )
}

// A second hook of the same kind in one describe runs after the first, in
// registration order; it used to replace the first silently (#822 item 25).
// Stays synchronous when both hooks are.
function chainHooks(first: (() => void | Promise<void>) | undefined, next: () => void | Promise<void>): () => void | Promise<void> {
    if (!first) return next
    return () => {
        const r = first()
        return r instanceof Promise ? r.then(() => next()) : next()
    }
}

// beforeEach() - run before each test in current suite
export function beforeEach(fn: () => void | Promise<void>): void {
    if (_skipAll > 0) return  // Don't register hooks for skipped suites
    const suite = currentSuite()
    if (!suite) throw hookOutsideSuite("beforeEach")
    suite.beforeEach = chainHooks(suite.beforeEach, fn)
}

// afterEach() - run after each test in current suite
export function afterEach(fn: () => void | Promise<void>): void {
    if (_skipAll > 0) return  // Don't register hooks for skipped suites
    const suite = currentSuite()
    if (!suite) throw hookOutsideSuite("afterEach")
    suite.afterEach = chainHooks(suite.afterEach, fn)
}

/** A colour as toBeWithin compares it: 0-255 channels, alpha optional. */
export interface Colour { r: number; g: number; b: number; a?: number }

function showColour(c: Partial<Colour> | null | undefined): string {
    if (!c || typeof c !== "object") return show(c)
    return c.a === undefined ? `rgb(${c.r}, ${c.g}, ${c.b})` : `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`
}

// Messages built only on failure (an eager JSON.stringify threw on a BigInt or
// a cycle), via formatValue, capped (audit L4). A label leads them (H4).
const MAX_SHOWN = 300

function show(value: unknown): string {
    const s = formatValue(value)
    return s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN)}… (${s.length} chars)` : s
}

class Expectation<T> {
    constructor(private actual: T, private label?: string, private negated = false) {}

    get not(): Expectation<T> {
        return new Expectation(this.actual, this.label, !this.negated)
    }

    private assert(condition: boolean, message: () => string): void {
        const pass = this.negated ? !condition : condition
        if (!pass) {
            throw new Error(this.label ? `${this.label}: ${message()}` : message())
        }
    }

    private get not_(): string {
        return this.negated ? "not " : ""
    }

    toBe(expected: T): void {
        this.assert(Object.is(this.actual, expected) || this.actual === expected,
            () => `Expected ${show(this.actual)} ${this.not_}to be ${show(expected)}`)
    }

    toEqual(expected: T): void {
        // Structural, not JSON.stringify: that made any two Sets (or Maps)
        // equal. Semantics and the H3 history: ./deepEqual.ts.
        const difference = findDifference(this.actual, expected)
        this.assert(difference === null,
            () => `Expected ${show(this.actual)} ${this.not_}to equal ${show(expected)}` +
                (difference ? ` (first difference at ${difference})` : ""))
    }

    toBeTruthy(): void {
        this.assert(Boolean(this.actual), () => `Expected ${show(this.actual)} ${this.not_}to be truthy`)
    }

    toBeFalsy(): void {
        this.assert(!this.actual, () => `Expected ${show(this.actual)} ${this.not_}to be falsy`)
    }

    toBeNull(): void {
        this.assert(this.actual === null, () => `Expected ${show(this.actual)} ${this.not_}to be null`)
    }

    toBeUndefined(): void {
        this.assert(this.actual === undefined, () => `Expected ${show(this.actual)} ${this.not_}to be undefined`)
    }

    toBeDefined(): void {
        this.assert(this.actual !== undefined, () => `Expected ${show(this.actual)} ${this.not_}to be defined`)
    }

    toBeGreaterThan(expected: number): void {
        this.assert((this.actual as number) > expected,
            () => `Expected ${show(this.actual)} ${this.not_}to be greater than ${show(expected)}`)
    }

    toBeLessThan(expected: number): void {
        this.assert((this.actual as number) < expected,
            () => `Expected ${show(this.actual)} ${this.not_}to be less than ${show(expected)}`)
    }

    toBeGreaterThanOrEqual(expected: number): void {
        this.assert((this.actual as number) >= expected,
            () => `Expected ${show(this.actual)} ${this.not_}to be >= ${show(expected)}`)
    }

    toBeLessThanOrEqual(expected: number): void {
        this.assert((this.actual as number) <= expected,
            () => `Expected ${show(this.actual)} ${this.not_}to be <= ${show(expected)}`)
    }

    toBeCloseTo(expected: number, precision = 2): void {
        const diff = Math.abs((this.actual as number) - expected)
        const threshold = Math.pow(10, -precision) / 2
        this.assert(diff < threshold,
            () => `Expected ${show(this.actual)} ${this.not_}to be close to ${show(expected)} (diff: ${show(diff)})`)
    }

    /** |actual - expected| <= tolerance; reports the difference. A colour
     *  compares per channel, alpha only when `expected` has it. */
    toBeWithin(expected: number | Colour, tolerance: number): void {
        if (typeof expected === "number") {
            const diff = Math.abs((this.actual as number) - expected)
            this.assert(diff <= tolerance,
                () => `Expected ${show(this.actual)} ${this.not_}to be within ${show(tolerance)} of ${show(expected)} (diff: ${show(diff)})`)
            return
        }
        const actual = this.actual as unknown as Partial<Colour> | null | undefined
        const channels = (expected.a === undefined ? ["r", "g", "b"] : ["r", "g", "b", "a"]) as Array<keyof Colour>
        const off = channels.filter(k => {
            const v = actual?.[k]
            return typeof v !== "number" || Math.abs(v - expected[k]!) > tolerance
        })
        this.assert(off.length === 0, () => `Expected ${showColour(actual)} ${this.not_}to be within ${tolerance} of ${showColour(expected)}`
            + (off.length ? ` (${off.map(k => `${k} off by ${typeof actual?.[k] === "number" ? Math.abs(actual[k]! - expected[k]!) : "?"}`).join(", ")})` : ""))
    }

    /** Contains a string pattern, or matches a RegExp. */
    toMatch(pattern: string | RegExp): void {
        const s = this.actual as unknown as string
        const ok = typeof s === "string" && (typeof pattern === "string" ? s.includes(pattern) : pattern.test(s))
        this.assert(ok, () => `Expected ${show(s)} ${this.not_}to match ${typeof pattern === "string" ? show(pattern) : String(pattern)}`)
    }

    toContain(expected: unknown): void {
        const arr = this.actual as unknown[]
        this.assert(arr.includes(expected),
            () => `Expected ${show(arr)} ${this.not_}to contain ${show(expected)}`)
    }

    toHaveLength(expected: number): void {
        const length = (this.actual as unknown[]).length
        this.assert(length === expected,
            () => `Expected length ${length} ${this.not_}to be ${expected}: ${show(this.actual)}`)
    }

    toThrow(expectedMessage?: string): void {
        let thrownError: Error | null = null
        let threw = false
        try {
            (this.actual as () => void)()
        } catch (e) {
            threw = true
            thrownError = e as Error
        }

        if (expectedMessage && thrownError) {
            this.assert(threw && thrownError.message.includes(expectedMessage),
                () => `Expected function ${this.not_}to throw "${expectedMessage}", got "${thrownError!.message}"`)
        } else {
            this.assert(threw, () => `Expected function ${this.not_}to throw`)
        }
    }

    toMatchObject(expected: Record<string, unknown>): void {
        const actual = this.actual as Record<string, unknown>
        this.assert(partialMatch(actual, expected),
            () => `Expected ${show(actual)} ${this.not_}to match ${show(expected)}`)
    }

    toHaveBeenCalled(): void {
        const spy = this.actual as unknown as Spy
        this.assert(spy.callCount > 0,
            () => `Expected spy ${this.not_}to have been called (called ${spy.callCount} times)`)
    }

    toHaveBeenCalledTimes(n: number): void {
        const spy = this.actual as unknown as Spy
        this.assert(spy.callCount === n,
            () => `Expected spy ${this.not_}to have been called ${n} times (called ${spy.callCount} times)`)
    }

    toHaveBeenCalledWith(...args: unknown[]): void {
        const spy = this.actual as unknown as Spy
        const found = spy.calls.some(call =>
            call.length === args.length &&
            call.every((arg, i) => deepEqual(arg, args[i]))
        )
        this.assert(found,
            () => `Expected spy ${this.not_}to have been called with ${show(args)}` +
                (spy.calls.length ? ` (calls: ${show(spy.calls)})` : " (no calls)"))
    }
}

/** `label` leads the failure message. */
export function expect<T>(actual: T, label?: string): Expectation<T> {
    return new Expectation(actual, label)
}

/** `promise` must reject (message matching `match`, if given); returns the error. */
export async function expectRejects(promise: Promise<unknown>, match?: string | RegExp, label?: string): Promise<Error> {
    const lead = label ? `${label}: ` : ""
    let error: unknown
    try {
        const value = await promise
        throw new ExpectRejectsResolved(`${lead}Expected the promise to reject, it resolved with ${show(value)}`)
    } catch (e) {
        if (e instanceof ExpectRejectsResolved) throw new Error(e.message)
        error = e
    }
    const message = error instanceof Error ? error.message : String(error)
    if (match !== undefined && !(typeof match === "string" ? message.includes(match) : match.test(message))) {
        throw new Error(`${lead}Expected the rejection to match ${typeof match === "string" ? JSON.stringify(match) : String(match)}, got "${message}"`)
    }
    return error instanceof Error ? error : new Error(message)
}

class ExpectRejectsResolved extends Error {}

// Check if any test.only() tests exist
export function hasOnlyTests(): boolean {
    if (standaloneTests.some(t => t.only)) return true
    return rootSuites.some(suiteHasOnly)
}

function suiteHasOnly(suite: TestSuiteDefinition): boolean {
    if (suite.tests.some(t => t.only)) return true
    return (suite.suites || []).some(suiteHasOnly)
}

// Get all registered tests
export function getTests(): { suites: TestSuiteDefinition[], standalone: TestCase[] } {
    return { suites: rootSuites, standalone: standaloneTests }
}

// Clear all tests (for re-running)
export function clearTests(): void {
    rootSuites.length = 0
    standaloneTests.length = 0
}

// Partial object matching (for toMatchObject)

function partialMatch(actual: unknown, expected: unknown): boolean {
    if (expected === actual) return true
    if (expected === null || actual === null) return expected === actual
    if (typeof expected !== "object" || typeof actual !== "object") {
        return deepEqual(actual, expected)
    }
    // Containers with no own enumerable keys would match anything below.
    if (expected instanceof Set || expected instanceof Map || expected instanceof Date || ArrayBuffer.isView(expected)) {
        return deepEqual(actual, expected)
    }
    if (Array.isArray(expected)) {
        if (!Array.isArray(actual)) return false
        if (actual.length !== expected.length) return false
        return expected.every((item, i) => partialMatch((actual as unknown[])[i], item))
    }
    const expectedObj = expected as Record<string, unknown>
    const actualObj = actual as Record<string, unknown>
    for (const key of Object.keys(expectedObj)) {
        if (!(key in actualObj)) return false
        if (!partialMatch(actualObj[key], expectedObj[key])) return false
    }
    return true
}

// Spy / Mock system

export interface Spy {
    (...args: unknown[]): unknown
    calls: unknown[][]
    callCount: number
    lastCall: unknown[] | undefined
    reset(): void
}

export function createSpy(impl?: (...args: unknown[]) => unknown): Spy {
    const calls: unknown[][] = []

    const spy = function(...args: unknown[]): unknown {
        calls.push(args)
        spy.calls = calls
        spy.callCount = calls.length
        spy.lastCall = args
        if (impl) return impl(...args)
        return undefined
    } as Spy

    spy.calls = calls
    spy.callCount = 0
    spy.lastCall = undefined
    spy.reset = () => {
        calls.length = 0
        spy.calls = calls
        spy.callCount = 0
        spy.lastCall = undefined
    }

    return spy
}
