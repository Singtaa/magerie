// What the runner prints under a failing test (#922 H4 fix 2): the test's
// own captured console errors, capped at 20, and the registered testIDs only
// when the failure was a testID lookup.

import { View } from "magerie-react"
import { describe, test, expect, stubNative, runSuiteResults, mountTestHarness, getElement } from "./framework"
import type { TestResult } from "./framework"

type InnerTest = { name: string; fn: () => void | Promise<void> }

// Runs `tests` through the runner's per-test loop and returns what it
// printed (the planted FAIL lines kept off the run's log) and the results.
async function printedBy(tests: InnerTest[]): Promise<{ lines: string[]; results: TestResult[] }> {
    const lines: string[] = []
    const restoreLog = stubNative(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")) })
    let results: TestResult[] = []
    try { results = await runSuiteResults({ name: "planted", tests }) } finally { restoreLog() }
    return { lines, results }
}

describe("failure context (#922 H4)", () => {
    test("a failing test's captured console errors are printed under its FAIL", async () => {
        const { lines, results } = await printedBy([{
            name: "logs then throws",
            fn: () => {
                console.error("planted console error A")
                throw new Error("planted failure")
            },
        }])
        expect(results.map(r => r.status), "the planted test failed").toEqual(["failed"])
        expect(lines.some(l => l.includes("planted console error A")), "the captured error is printed").toBe(true)
    })

    test("captured errors are capped at 20, with a count of the rest", async () => {
        const { lines } = await printedBy([{
            name: "logs 25 then throws",
            fn: () => {
                for (let i = 1; i <= 25; i++) console.error(`planted error ${i} of 25`)
                throw new Error("planted failure")
            },
        }])
        expect(lines.filter(l => /planted error \d+ of 25/.test(l)).length, "printed errors").toBe(20)
        expect(lines.some(l => l.includes("planted error 20 of 25")), "the 20th").toBe(true)
        expect(lines.some(l => l.includes("planted error 21 of 25")), "the 21st").toBe(false)
        expect(lines.some(l => l.includes("5 more")), "the rest counted").toBe(true)
    })

    test("a failure that is not a lookup prints no testIDs", async () => {
        mountTestHarness(<View testID="failure-context-probe" style={{ width: 10, height: 10 }} />)
        // Liveness: there are testIDs to print.
        expect(magerie.getRegisteredTestIds().length, "registered testIDs").toBeGreaterThan(0)
        const { lines, results } = await printedBy([{ name: "plain throw", fn: () => { throw new Error("planted failure") } }])
        expect(results.map(r => r.status), "the planted test failed").toEqual(["failed"])
        expect(lines.some(l => l.includes("Available testIDs:")), "a testID dump").toBe(false)
    })

    test("a lookup failure prints the registered testIDs", async () => {
        mountTestHarness(<View testID="failure-context-probe" style={{ width: 10, height: 10 }} />)
        const { lines } = await printedBy([{ name: "lookup", fn: () => { getElement("failure-context-no-such-id") } }])
        const dump = lines.find(l => l.includes("Available testIDs:")) ?? ""
        expect(dump.includes("failure-context-probe"), "the dump names a registered id").toBe(true)
    })
})
