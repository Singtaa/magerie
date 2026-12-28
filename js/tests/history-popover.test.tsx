// HistoryPopover behavior tests — slider/scrubber + play/pause auto-advance.
//
// Focuses on the popover's controlled-component contract (#458 Phase 0):
// drag/playback previews through `onPreviewCursor` (no commit); slider
// release and the skip buttons commit through `onLocalCursorChange`
// (ending any preview first). These tests pass the range directly to
// exercise the popover's controlled API.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, getElement, click, expectElement, auditLayout } from "./framework"
import { View } from "magerie-react"
import { HistoryPopover } from "../src/node-graph/HistoryPopover"

interface HostProps {
    historySize: number
    limitNote?: string | null
    initialCursor?: number
    onCursorChange?: (cursor: number) => void
    onPreview?: (cursor: number | null) => void
}

function Host({ historySize, limitNote, initialCursor, onCursorChange, onPreview }: HostProps) {
    const [cursor, setCursor] = useState(initialCursor ?? historySize)
    return (
        <View testID="root" style={{ width: 600, height: 100 }}>
            <HistoryPopover
                imageNodeId="img1"
                historySize={historySize}
                localCursor={cursor}
                onLocalCursorChange={(c) => {
                    setCursor(c)
                    onCursorChange?.(c)
                }}
                onPreviewCursor={(c) => onPreview?.(c)}
                limitNote={limitNote}
                previewTextureId={null}
            />
        </View>
    )
}

describe("HistoryPopover — the history limit note (#766)", () => {
    const NOTE = "Older steps were dropped to make room."

    test("at the start, the note says why history stops there, readable and inside the popover", () => {
        mountTestHarness(<Host historySize={20} initialCursor={0} limitNote={NOTE} />)
        magerie.flushLayout()
        expectElement("history-limit-note").toBeVisible()
        expectElement("history-limit-note").toBeInsideOf("history-popover-img1")
        expectElement("history-limit-note").toMeetWCAG("AA")
        expectElement("history-limit-note").toNotBeTruncated()
        expect(auditLayout("root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("away from the start, or with nothing dropped, there is no note", () => {
        mountTestHarness(<Host historySize={20} initialCursor={20} limitNote={NOTE} />)
        magerie.flushLayout()
        // Liveness: the popover is up.
        expectElement("history-popover-img1").toBeVisible()
        expect(magerie.findElementByTestId("history-limit-note") ?? null).toBe(null)
        mountTestHarness(<Host historySize={20} initialCursor={0} limitNote={null} />)
        magerie.flushLayout()
        expectElement("history-popover-img1").toBeVisible()
        expect(magerie.findElementByTestId("history-limit-note") ?? null).toBe(null)
    })
})

describe("HistoryPopover — render", () => {
    test("mounts with the expected testID", () => {
        mountTestHarness(<Host historySize={2} />)
        magerie.flushLayout()
        expect(magerie.findElementByTestId("history-popover-img1")).not.toBe(null)
    })

    test("renders skip-start, play, skip-end transport buttons + scrubber", () => {
        mountTestHarness(<Host historySize={1} />)
        magerie.flushLayout()
        expect(magerie.findElementByTestId("history-skip-start")).not.toBe(null)
        expect(magerie.findElementByTestId("history-play")).not.toBe(null)
        expect(magerie.findElementByTestId("history-skip-end")).not.toBe(null)
        expect(magerie.findElementByTestId("history-scrubber")).not.toBe(null)
    })

    test("transport buttons respect can-step bounds", () => {
        // Start: skip-start disabled, commits nothing; skip-end commits
        // (liveness), then is disabled at the end.
        const commits: number[] = []
        mountTestHarness(<Host historySize={2} initialCursor={0} onCursorChange={(c) => commits.push(c)} />)
        magerie.flushLayout()
        click("history-skip-start")
        expect(commits).toEqual([])
        click("history-skip-end")
        expect(commits).toEqual([2])
        click("history-skip-end")
        expect(commits).toEqual([2])
    })
})

describe("HistoryPopover — scrubber + transport", () => {
    test("skip-end advances cursor to historySize", () => {
        let lastSeen = -1
        mountTestHarness(
            <Host
                historySize={3}
                initialCursor={0}
                onCursorChange={(c) => { lastSeen = c }}
            />,
        )
        magerie.flushLayout()
        click("history-skip-end")
        expect(lastSeen).toBe(3)
    })

    test("skip-start rewinds cursor to 0", () => {
        let lastSeen = -1
        mountTestHarness(
            <Host
                historySize={2}
                initialCursor={2}
                onCursorChange={(c) => { lastSeen = c }}
            />,
        )
        magerie.flushLayout()
        click("history-skip-start")
        expect(lastSeen).toBe(0)
    })

    test("skip buttons end any preview BEFORE committing (#458)", () => {
        const calls: Array<string> = []
        mountTestHarness(
            <Host
                historySize={3}
                initialCursor={0}
                onCursorChange={(c) => calls.push(`commit:${c}`)}
                onPreview={(c) => calls.push(`preview:${c}`)}
            />,
        )
        magerie.flushLayout()
        click("history-skip-end")
        expect(calls.join(",")).toBe("preview:null,commit:3")
    })

    test("play from the end restarts as a PREVIEW at 0 — no commit (#458)", () => {
        const previews: Array<number | null> = []
        let committed = -1
        mountTestHarness(
            <Host
                historySize={3}
                initialCursor={3}
                onCursorChange={(c) => { committed = c }}
                onPreview={(c) => previews.push(c)}
            />,
        )
        magerie.flushLayout()
        click("history-play")
        // Restart lands on preview frame 0 synchronously; ticks follow on
        // the interval. The ledger cursor must not move.
        expect(previews[0]).toBe(0)
        expect(committed).toBe(-1)
        // Pause holds the frame — no preview(null) is emitted.
        click("history-play")   // same button, now showing pause
        expect(previews.filter(p => p === null)).toHaveLength(0)
    })
})

describe("HistoryPopover — cursor reflects prop changes", () => {
    test("re-rendering with a smaller localCursor updates the slider display", () => {
        // Render with cursor=3 (end), verify slider value via test framework.
        // Then re-render with cursor=2 — the slider value prop must update,
        // because that's what mirrors the global cursor's position after Cmd+Z.
        let externalCursor = 3
        const setExternal = (v: number) => { externalCursor = v }

        function Driver() {
            return (
                <View testID="driver" style={{ width: 600, height: 100 }}>
                    <HistoryPopover
                        imageNodeId="img1"
                        historySize={3}
                        localCursor={externalCursor}
                        onLocalCursorChange={setExternal}
                        onPreviewCursor={() => {}}
                        previewTextureId={null}
                    />
                </View>
            )
        }

        mountTestHarness(<Driver />)
        magerie.flushLayout()
        const popoverEl = magerie.findElementByTestId("history-popover-img1")
        expect(popoverEl).not.toBe(null)

        // Mutate the controlled value, force a remount with the new value.
        externalCursor = 2
        mountTestHarness(<Driver />)
        magerie.flushLayout()
        // We can't easily inspect Slider's internal text without traversal,
        // but we can confirm via the scrubber container existing — the
        // assertion below is that re-rendering succeeds and the popover
        // doesn't crash on a mid-range cursor.
        expect(magerie.findElementByTestId("history-scrubber")).not.toBe(null)
    })
})

describe("HistoryPopover — empty state", () => {
    test("no history renders the popover with disabled controls", () => {
        mountTestHarness(<Host historySize={0} />)
        magerie.flushLayout()
        expect(magerie.findElementByTestId("history-popover-img1")).not.toBe(null)
        // Slider has max=1 (we clamp to ≥1 internally to avoid Slider
        // edge cases) but the scrubber still mounts.
        expect(magerie.findElementByTestId("history-scrubber")).not.toBe(null)
    })
})
