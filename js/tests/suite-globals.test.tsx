// Suite globals (#922 M14): every piece of process-wide state a test can
// change is registered by the module that owns it (registerSuiteGlobal), the
// runner restores each one before every suite, and a suite after which a
// restore does not bring a global back fails, naming the global. Changes a
// suite made are recorded against that suite.

import { describe, test, expect, captureSuiteGlobals, changedSuiteGlobals, restoreSuiteGlobals, unrestoredSuiteGlobals, suiteGlobalChanges, checkSuiteGlobals } from "./framework"
import type { TestOutput, TestSuite } from "./framework"
import { registerSuiteGlobal } from "../src/utils"
import { _suiteGlobalsForTests } from "../src/utils/testing"
import { setStrokeRouteB, isStrokeRouteB, STROKE_ROUTE_B_DEFAULT } from "../src/brush"
// Each owner registers when it loads; load them all, so a one-file bundle
// sees every registration a full run does.
import "../src/node-graph"
import "../src/share"
import "../src/mcp"
import "../src/graph-model"
import "../src/nodes"

// What the runner reset by hand before M14, each now registered by its owner.
const FORMER_HAND_LIST = [
    "window size", "node clipboard", "cursor claims", "custom cursor",
    "share HTTP stub", "share auth token", "publish sources", "native graph shadow",
    "MCP transport public", "text raster scale", "canvas history budgets",
    "canvas history encode delay", "timelapse segment bytes", "timelapse async readback",
    "timelapse readback faults", "timelapse capture ceiling", "timelapse masked patches",
    "timelapse last frame hash", "blobstore read delay", "blobstore thread IO count",
    "stroke route B", "native stroke coordinator", "node registry",
    "native dab router", "native quick-shape replay",
]

function emptyOutput(): TestOutput {
    return {
        passed: 0, failed: 0, skipped: 0, duration: 0, suites: [], standalone: [],
        conditionalRan: 0, conditionalSkipped: 0, conditionalSkippedNames: [],
        platformGatedSkipped: 0, platformGatedSkippedNames: [],
    }
}

/** A global this file owns, registered for one body. `restore` decides
 *  whether it really goes back. */
let scratch = 0
const SCRATCH = "m14 scratch"
function withScratch(restore: (startup: number) => void, body: () => void): void {
    registerSuiteGlobal(SCRATCH, { capture: () => scratch, restore })
    try {
        body()
    } finally {
        _suiteGlobalsForTests().delete(SCRATCH)
        scratch = 0
    }
}

describe("suite globals are registered by their owners (#922 M14)", () => {
    test("every global the runner reset by hand is registered", () => {
        const names = new Set(_suiteGlobalsForTests().keys())
        expect(FORMER_HAND_LIST.filter(n => !names.has(n))).toEqual([])
    })

    test("a change is named, and a restore that works leaves nothing behind", () => {
        withScratch(startup => { scratch = startup }, () => {
            const startup = captureSuiteGlobals()
            scratch = 5
            expect(changedSuiteGlobals(startup)).toEqual([SCRATCH])
            restoreSuiteGlobals(startup)
            expect(scratch).toBe(0)
            expect(unrestoredSuiteGlobals(startup)).toEqual([])
        })
    })

    test("a global whose restore does nothing is unrestored, with both values", () => {
        withScratch(() => {}, () => {
            const startup = captureSuiteGlobals()
            scratch = 5
            restoreSuiteGlobals(startup)
            expect(unrestoredSuiteGlobals(startup)).toEqual([{ name: SCRATCH, startup: 0, now: 5 }])
        })
    })

    test("the runner fails the suite that leaves one unrestored, naming it", () => {
        withScratch(() => {}, () => {
            const startup = captureSuiteGlobals()
            scratch = 5
            const suite: TestSuite = { name: "a suite whose global sticks", tests: [] }
            const output = emptyOutput()
            checkSuiteGlobals(suite, output, startup)
            expect(suite.tests.map(t => t.status)).toEqual(["failed"])
            expect(output.failed).toBe(1)
            expect(suite.tests[0].error ?? "").toContain(SCRATCH)
            expect(suite.tests[0].error ?? "").toContain("a suite whose global sticks")
        })
    })

    test("a suite that leaves every global restorable adds nothing", () => {
        withScratch(startup => { scratch = startup }, () => {
            const startup = captureSuiteGlobals()
            scratch = 5
            const suite: TestSuite = { name: "a clean suite", tests: [] }
            const output = emptyOutput()
            checkSuiteGlobals(suite, output, startup)
            // Liveness: the change was seen, and restored.
            expect(suiteGlobalChanges().find(c => c.suite === "a clean suite")?.globals).toEqual([SCRATCH])
            expect(scratch).toBe(0)
            expect(suite.tests).toHaveLength(0)
            expect(output.failed).toBe(0)
        })
    })
})

// A real pair through the real runner: this suite changes a registered
// global and leaves it; the next one (same file, so same shard) checks the
// runner put it back and recorded which suite changed it.
const PLANTED = "suite globals (#922 M14): a suite that changes route B"

describe(PLANTED, () => {
    test("switches route B away from its default and leaves it", () => {
        setStrokeRouteB(!STROKE_ROUTE_B_DEFAULT)
        expect(isStrokeRouteB()).toBe(!STROKE_ROUTE_B_DEFAULT)
    })
})

describe("suite globals (#922 M14): the suite after it", () => {
    test("starts with route B back at its default", () => {
        expect(isStrokeRouteB()).toBe(STROKE_ROUTE_B_DEFAULT)
    })

    test("and the runner recorded the suite that changed it", () => {
        const record = suiteGlobalChanges().find(c => c.suite === PLANTED)
        expect(record?.globals.includes("stroke route B")).toBe(true)
    })
})
