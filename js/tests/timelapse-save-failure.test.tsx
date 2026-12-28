// A save that cannot write a timelapse recording says so and retries (#766
// P1-4). Before this, writeAsset's false (over the 1 GB asset ceiling, a
// full disk) was ignored and the recording's revision was marked written,
// so the document silently kept an older recording, or none, and no later
// save tried again.
//
// The failing write is a real document handle whose store refuses the
// recording: making a real 1 GB recording, or a full disk, here would take
// minutes. Since the segmented save (#766 P1-4) the recording is written
// natively through withNativeStore, so that is where the failure goes in: a
// failing write hands the native save a store it cannot use.

import React from "react"
import { View } from "magerie-react"
import {
    describe, test, expect, afterEach, mountTestHarness, withAppProviders, flushAll,
    expectElement, getText, auditLayout, elementExists, installMockTimers, uninstallMockTimers,
} from "./framework"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { Graph } from "../src/graph-model"
import type { CanvasStrokeOpts } from "../src/magerie"
import {
    bakeTimelapseRecordings, getTimelapseSaveFailures, clearTimelapseSaveFailures,
    TimelapseSaveNotifier, TIMELAPSE_SAVE_NOTICE_ID,
} from "../src/app"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses } from "../src/canvas"
import type { NativeStrokeSession } from "../src/canvas"
import { NotificationProvider, NotificationArea, NOTIFICATION_EXIT_MS } from "../src/notifications"
import { SettingsProvider } from "../src/settings"

const NODE = "imgSaveFail"
const ASSET = `timelapse-${NODE}`
const graph = { nodes: [{ id: NODE, type: "image" }], connections: [] } as unknown as Graph

const strokeOpts = (): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
    color: { r: 1, g: 0, b: 0, a: 1 },
})

function paint(session: NativeStrokeSession, layer: string, x: number): void {
    session.begin(layer, strokeOpts())
    session.dab(x, 8, 4, 1, 0)
    session.commit()
}

// The real handle, with the recording's native write failing while
// `failing.on` is set.
function withFailingWrites(handle: DocumentHandle, failing: { on: boolean; attempts: number }): DocumentHandle {
    return new Proxy(handle, {
        get(target, prop) {
            if (prop === "withNativeStore") {
                return <T,>(fn: (store: unknown) => T, opts?: { write?: boolean }): T | undefined => {
                    if (!opts?.write) return target.withNativeStore(fn, opts)
                    failing.attempts++
                    return failing.on ? fn({}) : target.withNativeStore(fn, opts)
                }
            }
            const value = Reflect.get(target, prop) as unknown
            return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value
        },
    })
}

describe("timelapse save failure is visible and retried (#766)", () => {
    let session: NativeStrokeSession | null = null
    let handle: DocumentHandle | null = null
    afterEach(() => {
        unregisterPaintSession(NODE)
        session?.release()
        session = null
        handle?.close()
        handle = null
        clearPendingTimelapses()
        clearTimelapseSaveFailures()
        uninstallMockTimers()
    })

    test("a failed write keeps the old recording, reports it, and the next save writes it", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-savefail-test")
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, `savefail-${Date.now()}.mage`), "tl-savefail")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error(created.error.message)
        handle = created.value
        const failing = { on: false, attempts: 0 }
        const doc = withFailingWrites(handle, failing)

        session = createNativeStrokeSession(32, 32)!
        session.startTimelapseRecording()
        const layer = session.addLayer()
        paint(session, layer, 8)
        registerPaintSession(NODE, session)

        // First save writes.
        bakeTimelapseRecordings(graph, doc, { reportFailures: true })
        const firstBytes = handle.readAsset(ASSET)
        expect(firstBytes).not.toBe(null)
        expect(getTimelapseSaveFailures()).toEqual([])

        // More painting, then a save whose write fails.
        paint(session, layer, 20)
        failing.on = true
        const attemptsBefore = failing.attempts
        bakeTimelapseRecordings(graph, doc, { reportFailures: true })
        expect(failing.attempts).toBe(attemptsBefore + 1)   // the write was tried
        expect(getTimelapseSaveFailures()).toEqual([NODE])
        // The document keeps the recording it had.
        expect(handle.readAsset(ASSET)!.byteLength).toBe(firstBytes!.byteLength)

        // The next save tries again (the revision was not marked written),
        // and success clears the failure.
        failing.on = false
        bakeTimelapseRecordings(graph, doc, { reportFailures: true })
        expect(failing.attempts).toBe(attemptsBefore + 2)
        expect(getTimelapseSaveFailures()).toEqual([])
        expect(handle.readAsset(ASSET)!.byteLength).toBeGreaterThan(firstBytes!.byteLength)
    })

    test("the autosave archive does not report its failures", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-savefail-test")
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, `autosave-${Date.now()}.mage`), "tl-autosave")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error(created.error.message)
        handle = created.value
        const failing = { on: true, attempts: 0 }
        session = createNativeStrokeSession(32, 32)!
        session.startTimelapseRecording()
        paint(session, session.addLayer(), 8)
        registerPaintSession(NODE, session)
        bakeTimelapseRecordings(graph, withFailingWrites(handle, failing))
        expect(failing.attempts).toBe(1)
        expect(getTimelapseSaveFailures()).toEqual([])
    })

    test("the notice shows while a recording is unwritten and goes when it is written", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-savefail-test")
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, `notice-${Date.now()}.mage`), "tl-notice")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error(created.error.message)
        handle = created.value
        const failing = { on: true, attempts: 0 }
        const doc = withFailingWrites(handle, failing)
        const timers = installMockTimers()
        // The failure set changes outside React: a commit runs the notifier's
        // effect, which schedules the card's enter (or exit) timer.
        const settle = () => {
            flushAll()
            timers.fireUpTo(NOTIFICATION_EXIT_MS)
            flushAll()
            magerie.advanceTime(NOTIFICATION_EXIT_MS + 60)
            flushAll()
        }

        mountTestHarness(withAppProviders(
            <SettingsProvider>
                <NotificationProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 760 }}>
                        <NotificationArea />
                        <TimelapseSaveNotifier />
                    </View>
                </NotificationProvider>
            </SettingsProvider>,
        ))
        flushAll()
        const card = `notification-${TIMELAPSE_SAVE_NOTICE_ID}`
        expect(elementExists(card)).toBe(false)

        session = createNativeStrokeSession(32, 32)!
        session.startTimelapseRecording()
        paint(session, session.addLayer(), 8)
        registerPaintSession(NODE, session)
        bakeTimelapseRecordings(graph, doc, { reportFailures: true })
        settle()
        expectElement(card).toBeVisible()
        expectElement(`${card}-title`).toMeetWCAG("AA")
        expectElement(`${card}-body`).toMeetWCAG("AA")
        expectElement(card).toBeInsideOf("harness-root")
        expect(getText(`${card}-title`)).toBe("Timelapse not saved")
        expect(getText(`${card}-body`)).toBe("The painting saved, its recording didn't. The next save tries again.")
        expect(auditLayout("harness-root").filter(i => i.severity === "error")).toEqual([])

        failing.on = false
        bakeTimelapseRecordings(graph, doc, { reportFailures: true })
        settle()
        expect(getTimelapseSaveFailures()).toEqual([])
        expect(elementExists(card)).toBe(false)
    })
})
