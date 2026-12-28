// Addons — install lifecycle state-machine tests (pure reducer).

import { describe, test, expect } from "./framework"
import { createInstallProgress, installReducer, isTerminal } from "../src/addons"
import type { InstallProgress } from "../src/addons"

function drive(events: Parameters<typeof installReducer>[1][]): InstallProgress {
    let s = createInstallProgress()
    for (const e of events) s = installReducer(s, e)
    return s
}

describe("addons/installState", () => {
    test("starts idle", () => {
        const s = createInstallProgress()
        expect(s.phase).toBe("idle")
        expect(s.progress).toBe(0)
    })

    test("happy path reaches installed at progress 1", () => {
        const s = drive([
            { type: "queue" },
            { type: "start", bytesTotal: 100, fileCount: 2 },
            { type: "progress", bytesDone: 50, fileIndex: 0 },
            { type: "progress", bytesDone: 100, fileIndex: 1 },
            { type: "verify" },
            { type: "install" },
            { type: "done" },
        ])
        expect(s.phase).toBe("installed")
        expect(s.progress).toBe(1)
        expect(s.bytesDone).toBe(100)
        expect(s.fileCount).toBe(2)
    })

    test("download progress stays under the download weight", () => {
        const s = drive([
            { type: "queue" },
            { type: "start", bytesTotal: 100, fileCount: 1 },
            { type: "progress", bytesDone: 100, fileIndex: 0 },
        ])
        expect(s.phase).toBe("downloading")
        // full download maps to DOWNLOAD_WEIGHT (0.9), leaving room for verify/install
        expect(s.progress).toBeCloseTo(0.9, 5)
    })

    test("progress is ignored outside the downloading phase", () => {
        const s = drive([
            { type: "queue" },
            { type: "progress", bytesDone: 10, fileIndex: 0 },
        ])
        expect(s.phase).toBe("queued")
        expect(s.bytesDone).toBe(0)
    })

    test("error is terminal and records the message", () => {
        const s = drive([
            { type: "queue" },
            { type: "start", bytesTotal: 100, fileCount: 1 },
            { type: "error", error: "hash mismatch" },
        ])
        expect(s.phase).toBe("error")
        expect(s.error).toBe("hash mismatch")
        expect(isTerminal(s.phase)).toBe(true)
    })

    test("cancel is terminal", () => {
        const s = drive([
            { type: "queue" },
            { type: "start", bytesTotal: 100, fileCount: 1 },
            { type: "cancel" },
        ])
        expect(s.phase).toBe("cancelled")
        expect(isTerminal(s.phase)).toBe(true)
    })

    test("events after a terminal phase are no-ops (no resurrection)", () => {
        const s = drive([
            { type: "queue" },
            { type: "start", bytesTotal: 100, fileCount: 1 },
            { type: "cancel" },
            { type: "progress", bytesDone: 100, fileIndex: 0 },
            { type: "done" },
        ])
        expect(s.phase).toBe("cancelled")
    })
})
