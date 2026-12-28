// A draft that can't be made is a visible state (#949). Before, the App logged
// one [WARN] and ran on with no document: brush thumbnails never saved, undo
// eviction lost paint, crash backups had no archive, and nothing said so.

import React, { useState } from "react"
import { View, Pressable, Text } from "magerie-react"
import {
    describeIf, test, expect, afterEach, mountTestHarness, withAppProviders, flushAll, click,
    expectElement, getText, auditLayout, elementExists, installMockTimers, uninstallMockTimers,
} from "./framework"
import { hasArchive, isDraftPath } from "../src/document"
import { _failNextDraftsForTests } from "../src/document/testing"
import type { DocumentHandle } from "../src/document"
import { openDraft, DraftFailureNotifier, DRAFT_FAILED_NOTICE_ID } from "../src/app"
import { NotificationProvider, NotificationArea, NOTIFICATION_EXIT_MS } from "../src/notifications"
import { SettingsProvider } from "../src/settings"

describeIf(hasArchive(), "a draft that can't be made (#949)", () => {
    const handles: DocumentHandle[] = []
    const paths: string[] = []
    afterEach(() => {
        _failNextDraftsForTests(0)
        uninstallMockTimers()
        for (const h of handles.splice(0)) {
            paths.push(h.filePath)
            h.close()
        }
        for (const p of paths.splice(0)) if (magerie.fs.exists(p)) magerie.fs.deleteRecursive(p)
    })

    function scratch(tag: string): string {
        const p = magerie.fs.join(magerie.fs.tempDir, `magerie-949-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        paths.push(p)
        return p
    }

    test("a draft its session folder refuses lands in the temp folder", () => {
        // A file where the drafts folder belongs: no draft can be made in it.
        const notAFolder = scratch("file")
        expect(magerie.fs.writeFile(notAFolder, "x").ok).toBe(true)
        const draft = openDraft("Fallback", notAFolder)
        expect(draft).not.toBe(null)
        if (!draft) return
        handles.push(draft)
        expect(draft.filePath.startsWith(notAFolder)).toBe(false)
        expect(isDraftPath(draft.filePath)).toBe(true)
    })

    test("the card stands while no document is in hand, and its Save saves", () => {
        const timers = installMockTimers()
        const settle = () => {
            flushAll()
            timers.fireUpTo(NOTIFICATION_EXIT_MS)
            flushAll()
            magerie.advanceTime(NOTIFICATION_EXIT_MS + 60)
            flushAll()
        }
        const draftsDir = scratch("drafts")
        let saves = 0
        function Harness() {
            const [handle, setHandle] = useState<DocumentHandle | null>(null)
            const newBoard = () => {
                const draft = openDraft("Untitled", draftsDir)
                if (draft) handles.push(draft)
                setHandle(draft)
            }
            return (
                <View testID="harness-root" style={{ width: 1200, height: 760 }}>
                    <NotificationArea />
                    <DraftFailureNotifier hasDocument={handle !== null} onSave={() => { saves++ }} />
                    <Pressable testID="new-board" onPress={newBoard} style={{ position: "absolute", left: 20, top: 700 }}>
                        <Text>New</Text>
                    </Pressable>
                    <Text testID="has-document" style={{ position: "absolute", left: -9999, top: -9999 }}>
                        {handle ? "yes" : "no"}
                    </Text>
                </View>
            )
        }
        mountTestHarness(withAppProviders(
            <SettingsProvider>
                <NotificationProvider>
                    <Harness />
                </NotificationProvider>
            </SettingsProvider>,
        ))
        flushAll()
        const card = `notification-${DRAFT_FAILED_NOTICE_ID}`

        // The session folder and the temp folder both refuse it.
        _failNextDraftsForTests(2)
        click("new-board")
        settle()
        expect(getText("has-document")).toBe("no")
        expectElement(card).toBeVisible()
        expectElement(`${card}-title`).toMeetWCAG("AA")
        expectElement(`${card}-body`).toMeetWCAG("AA")
        expectElement(card).toBeInsideOf("harness-root")
        expect(getText(`${card}-title`)).toBe("Board not protected")
        expect(auditLayout("harness-root").filter(i => i.severity === "error")).toEqual([])

        click(`${card}-action`)
        settle()
        expect(saves).toBe(1)

        // A draft made: the card goes.
        _failNextDraftsForTests(2)
        click("new-board")
        settle()
        expectElement(card).toBeVisible()
        click("new-board")
        settle()
        expect(getText("has-document")).toBe("yes")
        expect(elementExists(card)).toBe(false)
    })
})
