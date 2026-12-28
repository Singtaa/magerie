// History popover tooltips (#464): the transport row's icon buttons, the
// Timelapse chip, and the recording settings route hover to the global
// bottom-right HUD through registry keys (historyPopover.*), as the node
// pills do (node-pill-tooltips.test.tsx). Pins:
//   1. every historyPopover.* key the popover references exists, titled
//   2. hovering each control's tooltip wrapper shows its title in the HUD
//   3. the wrapper keeps each button's 26 px target and its press

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    hover,
    click,
    expectElement,
    advanceFrames,
    flushAll,
    auditLayout,
} from "./framework"
import { View } from "../src/magerie-react"
import { TooltipProvider, tooltipRegistry, DWELL_DEFAULT_MS } from "../src/tooltip"
import { HistoryPopover } from "../src/node-graph/HistoryPopover"

const PAST_DWELL = DWELL_DEFAULT_MS + 220
const registry = tooltipRegistry as Record<string, { title?: string }>
const titleOf = (key: string): string => registry[key]?.title ?? `(no ${key})`

const KEYS = [
    "historyPopover.skipStart",
    "historyPopover.play",
    "historyPopover.pause",
    "historyPopover.skipEnd",
    "historyPopover.timelapse",
    "historyPopover.settings",
    "historyPopover.record",
    "historyPopover.purge",
]

interface Pressed { calls: string[] }

function Host({ pressed }: { pressed: Pressed }) {
    const [cursor, setCursor] = useState(3)
    const [recording, setRecording] = useState(true)
    return (
        <TooltipProvider>
            <View testID="root" style={{ width: 600, height: 200, padding: 20 }}>
                <HistoryPopover
                    imageNodeId="img1"
                    historySize={6}
                    localCursor={cursor}
                    onLocalCursorChange={(c) => { setCursor(c); pressed.calls.push(`cursor:${c}`) }}
                    onPreviewCursor={() => {}}
                    previewTextureId={null}
                    onMakeTimelapse={() => pressed.calls.push("timelapse")}
                    getTimelapseInfo={() => ({ recording, byteSize: 2048 })}
                    onToggleTimelapseRecording={(on) => { setRecording(on); pressed.calls.push(`record:${on}`) }}
                    onPurgeTimelapse={() => pressed.calls.push("purge")}
                />
            </View>
        </TooltipProvider>
    )
}

function mount(): Pressed {
    const pressed: Pressed = { calls: [] }
    mountTestHarness(<Host pressed={pressed} />)
    advanceFrames(2)
    return pressed
}

function hudTitle(wrapperId: string): string {
    hover(wrapperId)
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    advanceFrames(2)
    expectElement("tooltip").toBeVisible()
    const title = magerie.findElementByTestId("tooltip-title") as { getText?: () => string } | null
    return title?.getText?.() ?? ""
}

describe("History popover tooltips - registry", () => {
    test("every historyPopover.* key the popover references exists, with a title", () => {
        for (const key of KEYS) {
            expect(!!registry[key], key).toBe(true)
            expect(!!registry[key]?.title, `${key} title`).toBe(true)
        }
    })
})

describe("History popover tooltips - HUD", () => {
    test("hovering each transport control shows its registry title", () => {
        mount()
        expect(hudTitle("history-skip-start-tip")).toBe(titleOf("historyPopover.skipStart"))
        expect(hudTitle("history-play-tip")).toBe(titleOf("historyPopover.play"))
        expect(hudTitle("history-skip-end-tip")).toBe(titleOf("historyPopover.skipEnd"))
        expect(hudTitle("history-make-timelapse-tip")).toBe(titleOf("historyPopover.timelapse"))
        expect(hudTitle("history-settings-toggle-tip")).toBe(titleOf("historyPopover.settings"))
    })

    test("the recording settings show their titles once open", () => {
        mount()
        click("history-settings-toggle")
        flushAll()
        advanceFrames(2)
        // Liveness: the settings row is up.
        expectElement("history-timelapse-recording").toBeVisible()
        expect(hudTitle("history-timelapse-record-toggle-tip")).toBe(titleOf("historyPopover.record"))
        expect(hudTitle("history-timelapse-purge-tip")).toBe(titleOf("historyPopover.purge"))
    })
})

describe("History popover tooltips - controls intact", () => {
    test("each button keeps its 26 px target and still fires", () => {
        const pressed = mount()
        for (const id of ["history-skip-start", "history-play", "history-skip-end", "history-settings-toggle"]) {
            expectElement(id).toHaveRect({ width: 26, height: 26 })
            expectElement(id).toBeInsideOf("history-popover-img1")
        }
        click("history-skip-start")
        flushAll()
        click("history-skip-end")
        flushAll()
        click("history-make-timelapse")
        flushAll()
        click("history-settings-toggle")
        flushAll()
        advanceFrames(2)
        click("history-timelapse-record-toggle")
        flushAll()
        click("history-timelapse-purge")
        flushAll()
        expect(pressed.calls).toEqual(["cursor:0", "cursor:6", "timelapse", "record:false", "purge"])
        expect(auditLayout("root").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
