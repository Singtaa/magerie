// A Restore whose archive named layers or recordings its folders lacked
// says so: the board comes back without them.

import React, { useState } from "react"
import { View, Pressable, Text } from "magerie-react"
import {
    describe, test, expect, afterEach, mountTestHarness, withAppProviders, flushAll, click,
    expectElement, getText, auditLayout, elementExists, installMockTimers, uninstallMockTimers,
} from "./framework"
import type { RecoveredArchive } from "../src/document"
import { RecoveryGapsNotifier, RECOVERY_GAPS_NOTICE_ID, recoveryGapsText } from "../src/app"
import { NotificationProvider, NotificationArea, NOTIFICATION_EXIT_MS } from "../src/notifications"
import { SettingsProvider } from "../src/settings"

type Missing = RecoveredArchive["missing"]

describe("recovery gaps notice", () => {
    afterEach(() => uninstallMockTimers())

    test("names what is missing, and nothing when nothing is", () => {
        expect(recoveryGapsText({ layers: 0, recordings: 0, assets: 0 })).toBe(null)
        expect(recoveryGapsText({ layers: 0, recordings: 1, assets: 0 })).toBe("1 recording couldn't be restored.")
        expect(recoveryGapsText({ layers: 2, recordings: 1, assets: 0 })).toBe("1 recording and 2 layers couldn't be restored.")
        expect(recoveryGapsText({ layers: 1, recordings: 3, assets: 0 })).toBe("3 recordings and 1 layer couldn't be restored.")
        expect(recoveryGapsText({ layers: 0, recordings: 0, assets: 1 })).toBe("1 file couldn't be restored.")
        expect(recoveryGapsText({ layers: 2, recordings: 1, assets: 3 })).toBe("1 recording, 2 layers and 3 files couldn't be restored.")
    })

    test("a card for a Restore with gaps, none for a whole one", () => {
        const timers = installMockTimers()
        const settle = () => {
            flushAll()
            timers.fireUpTo(NOTIFICATION_EXIT_MS)
            flushAll()
            magerie.advanceTime(NOTIFICATION_EXIT_MS + 60)
            flushAll()
        }
        function Harness() {
            const [missing, setMissing] = useState<Missing | null>(null)
            const button = (testID: string, next: Missing, left: number) => (
                <Pressable testID={testID} onPress={() => setMissing(next)} style={{ position: "absolute", left, top: 700 }}>
                    <Text>{testID}</Text>
                </Pressable>
            )
            return (
                <View testID="harness-root" style={{ width: 1200, height: 760 }}>
                    <NotificationArea />
                    <RecoveryGapsNotifier missing={missing} />
                    {button("restore-gaps", { layers: 0, recordings: 1, assets: 0 }, 20)}
                    {button("restore-whole", { layers: 0, recordings: 0, assets: 0 }, 220)}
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
        settle()
        const card = `notification-${RECOVERY_GAPS_NOTICE_ID}`
        expect(elementExists(card)).toBe(false)

        click("restore-gaps")
        settle()
        expectElement(card).toBeVisible()
        expectElement(card).toBeInsideOf("harness-root")
        expectElement(`${card}-title`).toMeetWCAG("AA")
        expectElement(`${card}-body`).toMeetWCAG("AA")
        expectElement(`${card}-body`).toNotBeTruncated()
        expect(getText(`${card}-title`)).toBe("Board recovered")
        expect(getText(`${card}-body`)).toBe("1 recording couldn't be restored.")
        expect(auditLayout("harness-root").filter(i => i.severity === "error")).toEqual([])

        click("restore-whole")
        settle()
        expect(elementExists(card)).toBe(false)
    })
})
