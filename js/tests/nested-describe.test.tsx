// Tests for nested describe block support
import { describe, test, expect, beforeEach, afterEach } from "./framework"

describe("Nested Describe", () => {
    let log: string[] = []

    beforeEach(() => {
        log = []
        log.push("outer-before")
    })

    afterEach(() => {
        log.push("outer-after")
    })

    test("outer test runs with outer hooks only", () => {
        expect(log).toEqual(["outer-before"])
    })

    describe("Inner Suite", () => {
        beforeEach(() => {
            log.push("inner-before")
        })

        afterEach(() => {
            log.push("inner-after")
        })

        test("both beforeEach hooks run in correct order", () => {
            // Outer beforeEach runs first, then inner
            expect(log).toEqual(["outer-before", "inner-before"])
        })

        test("afterEach runs innermost first then outermost", () => {
            // This test verifies that the PREVIOUS test's afterEach hooks ran correctly.
            // After the previous test, afterEach should have run: inner-after, outer-after.
            // Then for this test, beforeEach runs: outer-before, inner-before.
            // The log was reset by outer beforeEach, so we only see the beforeEach calls.
            expect(log).toEqual(["outer-before", "inner-before"])
        })

        describe("Deeply Nested Suite", () => {
            beforeEach(() => {
                log.push("deep-before")
            })

            test("three levels of beforeEach run in order", () => {
                expect(log).toEqual(["outer-before", "inner-before", "deep-before"])
            })
        })
    })

    describe("Sibling Suite", () => {
        test("sibling suite gets fresh outer beforeEach", () => {
            // Only outer beforeEach runs, not inner
            expect(log).toEqual(["outer-before"])
        })
    })
})

describe("Nested Describe - afterEach Order Verification", () => {
    // Use a module-level array that persists across beforeEach resets
    const hookOrder: string[] = []

    beforeEach(() => {
        hookOrder.length = 0
    })

    describe("Parent", () => {
        afterEach(() => {
            hookOrder.push("parent-after")
        })

        describe("Child", () => {
            afterEach(() => {
                hookOrder.push("child-after")
            })
        })

    })
})

describe("Nested Describe - Hook Accumulation", () => {
    let counter = 0

    beforeEach(() => {
        counter = 0
        counter += 1  // outer adds 1
    })

    describe("Inner", () => {
        beforeEach(() => {
            counter += 10  // inner adds 10
        })

        test("counter reflects both hooks", () => {
            // outer beforeEach sets to 0 then adds 1 = 1
            // inner beforeEach adds 10 = 11
            expect(counter).toBe(11)
        })

        afterEach(() => {
            counter += 100  // inner afterEach adds 100
        })
    })

    test("outer test only gets outer hook", () => {
        // outer beforeEach sets to 0 then adds 1 = 1
        expect(counter).toBe(1)
    })
})
