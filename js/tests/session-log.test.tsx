// The session log (#1079). On Windows a GUI launch's stderr went nowhere
// outside --test, so a renderer change could fail quietly on a live app.
// A launch nobody redirected now writes <SessionRoot>/logs/<pid>.log
// (WindowsTestLog.cpp), and earlier runs are pruned before it opens: the
// newest five, within 64 MB. The rule is pinned here; the capture itself, a
// real launch from a hidden console as the live session relaunches, is the
// golden path's session-log step (scripts/golden-path.mjs).

import { describe, test, expect } from "./framework"
import { currentInstance } from "../src/mcp"

const MB = 1 << 20

function prune(files: { name: string; modified: number; size: number }[], keep = 5, maxBytes = 64 * MB): string[] | null {
    return magerie._sessionLogsToPruneForTests(files, keep, maxBytes)
}

describe("the session log's prune (#1079)", () => {
    test("keeps the newest four earlier runs, so five with the new one", () => {
        const files = [1, 2, 3, 4, 5, 6, 7].map(i => ({ name: `${1000 + i}.log`, modified: i, size: 1000 }))
        expect(prune(files)?.sort()).toEqual(["1001.log", "1002.log", "1003.log"])
    })

    test("drops what would take the kept logs past the byte cap, newest first", () => {
        const files = [
            { name: "10.log", modified: 3, size: 40 * MB },
            { name: "11.log", modified: 2, size: 30 * MB },
            { name: "12.log", modified: 1, size: 10 * MB },
        ]
        // 40 fits, 40 + 30 does not, 40 + 10 does.
        expect(prune(files)).toEqual(["11.log"])
    })

    test("never touches a file that is not a run's log", () => {
        const files = [
            { name: "notes.txt", modified: 1, size: 100 * MB },
            { name: "crash.log", modified: 1, size: 100 * MB },
            { name: "12a.log", modified: 1, size: 100 * MB },
            { name: "77.log", modified: 9, size: 1 },
        ]
        expect(prune(files, 1, 64 * MB)).toEqual(["77.log"])
    })

    test("nothing to prune in an empty folder", () => {
        expect(prune([])).toEqual([])
    })
})

describe("the agent instance says where this process's output goes (#1079)", () => {
    test("logPath is the file the native side named, or null", () => {
        const fromEnv = magerie.getenv ? magerie.getenv("MAGERIE_SESSION_LOG") || magerie.getenv("MAGERIE_TEST_LOG") : ""
        expect(currentInstance().logPath).toBe(fromEnv ? fromEnv : null)
    })
})
