// The first-run "Use with your AI agent" card (js/src/app/AgentLineTip.tsx):
// off unless agentLineTipOn is set; then once per installation, Copy puts the
// agent line on the clipboard, and writing the once-flag does not take the
// card down.

import React from "react"
import { View } from "magerie-react"

import {
    describe, test, expect, afterEach,
    mountTestHarness, withAppProviders, click, flushAll, getText, elementExists,
    expectElement, auditLayout,
} from "./framework"
import { NotificationArea, NotificationProvider } from "../src/notifications"
import { SettingsProvider, loadSettings, saveSettings, getDefaultSettings } from "../src/settings"
import { AgentLineTip, AGENT_LINE_TIP_ID } from "../src/app"
import { agentPromptLine } from "../src/mcp"

const CARD = `notification-${AGENT_LINE_TIP_ID}`

function mount(): void {
    mountTestHarness(
        withAppProviders(
            <SettingsProvider>
                <NotificationProvider>
                    <View testID="tip-root" style={{ width: 1200, height: 760 }}>
                        <NotificationArea />
                        <AgentLineTip enabled={true} />
                    </View>
                </NotificationProvider>
            </SettingsProvider>,
        ),
    )
    // The provider flips a new card visible a tick after insert.
    for (let i = 0; i < 4; i++) { magerie.advanceTime(250); flushAll() }
}

describe("first-run card: Use with your AI agent", () => {
    afterEach(() => { magerie.settings!.replace({}); saveSettings(getDefaultSettings()) })

    test("off by default: a fresh install with the setting absent shows no card", () => {
        magerie.settings!.replace({})
        expect(loadSettings().agentLineTipOn).toBe(undefined)
        mount()
        // Liveness: the area is mounted and the card was free to show (not shown before).
        expect(elementExists("tip-root")).toBe(true)
        expect(loadSettings().agentLineTipShown).toBe(undefined)
        expect(elementExists(CARD)).toBe(false)
    })

    test("turned on, a fresh install shows it once, Copy copies the agent line, and the flag is kept", () => {
        magerie.settings!.replace({})
        saveSettings({ ...loadSettings(), agentLineTipOn: true })
        expect(loadSettings().agentLineTipShown).toBe(undefined)
        mount()
        expectElement(CARD).toBeVisible()
        expectElement(CARD).toBeInsideOf("tip-root")
        expect(getText(`${CARD}-title`)).toBe("Use with your AI agent")
        expectElement(`${CARD}-title`).toMeetWCAG("AA")
        expectElement(`${CARD}-body`).toMeetWCAG("AA")
        expect(getText(`${CARD}-action-label`)).toBe("Copy")
        // Writing the once-flag left the card up.
        expect(loadSettings().agentLineTipShown).toBe(true)
        expectElement(CARD).toBeVisible()
        expect(auditLayout("tip-root").filter(i => i.severity === "error")).toHaveLength(0)

        magerie.copyToClipboard("before")
        click(`${CARD}-action`)
        flushAll()
        expect(magerie.getClipboardText()).toBe(agentPromptLine())
    })

    test("an install that has shown it does not show it again", () => {
        magerie.settings!.replace({})
        saveSettings({ ...loadSettings(), agentLineTipOn: true, agentLineTipShown: true })
        mount()
        // Liveness: the area is mounted and the flag is what stops the card.
        expect(elementExists("tip-root")).toBe(true)
        expect(loadSettings().agentLineTipShown).toBe(true)
        expect(elementExists(CARD)).toBe(false)
    })
})
