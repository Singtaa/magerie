// The six number-drag controls as they behave today, pinned before #1418
// moves them onto one module: no visible change, so each
// pin here must hold unchanged through every step. What other files already
// pin is not repeated: PropertyNumber's drag, Shift and typing
// (property-panel), lost capture on Slider, VerticalSlider and
// BrushRangeSlider (capture-loss-finalizers), VerticalSlider's keys
// (vertical-slider), Tab between fields (field-tab-keys).
//
// Shift is an open decision and stays as it is per control until it is made;
// these pins spell today's rule:
//   Slider, VerticalSlider, BrushRangeSlider: a Shift drag is a plain drag.
//   NodeSliderRow: a Shift drag lands on a tenth of the step, at the same
//     speed.
//   NumberControl's bar: a Shift drag goes ten times slower, on the whole
//     step (#1422: it cannot land between steps).
// Each Slider arrow step sends onChange, then onChangeEnd (#1421).

import React, { useState } from "react"
import {
    describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, elementExists, getText,
    expectElement, auditLayout, dragFromTo, pointerSequence, pressKey, click,
} from "./framework"
import { View } from "magerie-react"
import {
    Slider, VerticalSlider, NodeSliderRow, PropertyNumber, AppOverlayProvider, registerUiIcons, SLIDER_HANDLE_WIDTH,
} from "../src/components"
import { NumberControl, BrushRangeSlider } from "../src/node-graph/controls"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import type { ChangePhase } from "../src/utils"

registerUiIcons()
const registry = new CommandRegistry<{}>()
const SHIFT = magerie.Modifier.Shift

type Sent = { v: number; phase: ChangePhase | "end" }

function mount(node: React.ReactNode): void {
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <View testID="host" style={{ width: 360, padding: 12 }}>{node}</View>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
    advanceFrames(2)
    flushAll()
}

const lastOf = (sent: Sent[], phase?: Sent["phase"]) => {
    const pick = phase ? sent.filter(s => s.phase === phase) : sent
    return pick[pick.length - 1]?.v
}

/** Press, move and lose capture: no pointer-up comes. */
function dragThenLoseCapture(x0: number, y: number, x1: number): void {
    pointerSequence([{ type: "down", x: x0, y }])
    pointerSequence([{ type: "move", x: (x0 + x1) / 2, y }, { type: "move", x: x1, y }])
    expect(magerie.injectPointerCaptureLoss()).toBe(true)
    flushAll()
    pointerSequence([{ type: "up", x: 2, y: 2 }])
}

/** The same drag twice, plain then with Shift; the values each ended on. */
function plainThenShift(drag: (mods?: number) => void, sent: Sent[]): { plain: number; shift: number } {
    drag()
    const plain = lastOf(sent)
    sent.length = 0
    drag(SHIFT)
    return { plain, shift: lastOf(sent) }
}

function SliderHost({ sent, vertical }: { sent: Sent[]; vertical?: boolean }) {
    const [value, setValue] = useState(10)
    const props = {
        value, min: 0, max: 100, step: 1, testID: "s",
        onChange: (v: number | [number, number]) => { sent.push({ v: v as number, phase: "live" }); setValue(v as number) },
        onChangeEnd: (v: number | [number, number]) => sent.push({ v: v as number, phase: "end" }),
    }
    return vertical ? <VerticalSlider {...props} height={120} /> : <Slider {...props} />
}

describe("number drag pins: Slider and VerticalSlider", () => {
    test("Slider: layout, and a Shift drag lands where a plain one does", () => {
        const sent: Sent[] = []
        mount(<SliderHost sent={sent} />)
        expectElement("s").toBeVisible()
        expectElement("s").toBeInsideOf("host")
        expect(auditLayout("host").filter(i => i.severity === "error")).toEqual([])
        const r = getRect("s")
        const { plain, shift } = plainThenShift(mods => dragFromTo(r.x + 10, r.y + r.height / 2, r.x + r.width * 0.3743, r.y + r.height / 2, { steps: 4, modifiers: mods }), sent)
        expect(plain).toBe(37)
        expect(shift).toBe(plain)
    })

    test("Slider: arrows commit one step (Shift ten steps), and End commits the max (#1421)", () => {
        const sent: Sent[] = []
        mount(<SliderHost sent={sent} />)
        magerie.setFocusByTestId("s")
        flushAll()
        pressKey("ArrowRight", "ArrowRight")
        pressKey("ArrowRight", "ArrowRight", SHIFT)
        pressKey("End", "End")
        expect(sent).toEqual([
            { v: 11, phase: "live" }, { v: 11, phase: "end" },
            { v: 21, phase: "live" }, { v: 21, phase: "end" },
            { v: 100, phase: "live" }, { v: 100, phase: "end" },
        ])
    })

    test("VerticalSlider: a Shift drag lands where a plain one does", () => {
        const sent: Sent[] = []
        mount(<SliderHost sent={sent} vertical />)
        expectElement("s-track").toBeInsideOf("host")
        const r = getRect("s-track")
        const x = r.x + r.width / 2
        const { plain, shift } = plainThenShift(mods => dragFromTo(x, r.y + r.height - 4, x, r.y + r.height * (1 - 0.3743), { steps: 4, modifiers: mods }), sent)
        expect(plain).toBe(37)
        expect(shift).toBe(plain)
    })
})

function RowHost({ sent }: { sent: Sent[] }) {
    const [value, setValue] = useState(10)
    return (
        <NodeSliderRow label="Amount" value={value} min={0} max={100} step={1} trackTestID="row" valueTestID="row-value"
            onChange={(v, phase) => { sent.push({ v, phase: phase ?? "commit" }); if (phase !== "live") setValue(v) }} />
    )
}

describe("number drag pins: NodeSliderRow", () => {
    /** Screen x where the row's value would be `raw` before any snapping. */
    const xFor = (raw: number) => {
        const r = getRect("row")
        return r.x + SLIDER_HANDLE_WIDTH / 2 + (raw / 100) * (r.width - SLIDER_HANDLE_WIDTH)
    }

    test("layout: the track, label and value sit in the row, readable", () => {
        mount(<RowHost sent={[]} />)
        for (const id of ["row", "row-label", "row-value"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("host")
        }
        expectElement("row-value").toMeetWCAG("AA")
        expect(auditLayout("host").filter(i => i.severity === "error")).toEqual([])
    })

    test("a Shift drag lands on a tenth of the step, a plain one on the step", () => {
        const sent: Sent[] = []
        mount(<RowHost sent={sent} />)
        const y = getRect("row").y + getRect("row").height / 2
        const { plain, shift } = plainThenShift(mods => dragFromTo(xFor(20), y, xFor(37.43), y, { steps: 4, modifiers: mods }), sent)
        expect(plain).toBe(37)
        expect(shift).toBeCloseTo(37.4, 6)
        expect(lastOf(sent, "commit")).toBeCloseTo(37.4, 6)
    })

    test("a lost capture commits the dragged value once", () => {
        const sent: Sent[] = []
        mount(<RowHost sent={sent} />)
        const y = getRect("row").y + getRect("row").height / 2
        dragThenLoseCapture(xFor(20), y, xFor(60))
        const commits = sent.filter(s => s.phase === "commit")
        expect(sent.filter(s => s.phase === "live").length > 0).toBe(true)
        expect(commits).toEqual([{ v: 60, phase: "commit" }])
    })

    test("a click on the value opens typing", () => {
        mount(<RowHost sent={[]} />)
        expect(elementExists("node-slider-edit")).toBe(false)
        click("row-value")
        flushAll()
        expect(elementExists("node-slider-edit")).toBe(true)
    })
})

function BarHost({ sent }: { sent: Sent[] }) {
    const [value, setValue] = useState(10)
    return (
        <NumberControl label="X" value={value} step={1} valueTestID="bar"
            onChange={(v, phase) => { sent.push({ v, phase: phase ?? "commit" }); if (phase !== "live") setValue(v) }} />
    )
}

describe("number drag pins: NumberControl's bar (relative)", () => {
    const at = () => { const r = getRect("bar"); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }

    test("layout: label and value in the bar, readable", () => {
        mount(<BarHost sent={[]} />)
        for (const id of ["bar", "bar-label"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("host")
        }
        expectElement("bar").toMeetWCAG("AA")
        expect(auditLayout("host").filter(i => i.severity === "error")).toEqual([])
    })

    test("a drag moves a step a point; Shift ten times slower, on the whole step (#1422)", () => {
        const sent: Sent[] = []
        mount(<BarHost sent={sent} />)
        const p = at()
        dragFromTo(p.x, p.y, p.x + 50, p.y, { steps: 5 })
        expect(lastOf(sent, "commit")).toBe(60)
        sent.length = 0
        // 24 points at a tenth: 2.4, snapped to the whole step.
        dragFromTo(p.x, p.y, p.x + 24, p.y, { steps: 4, modifiers: SHIFT })
        expect(lastOf(sent, "commit")).toBe(62)
    })

    test("a press that moves 2 points or less is a click: it opens typing and sends nothing", () => {
        const sent: Sent[] = []
        mount(<BarHost sent={sent} />)
        const p = at()
        dragFromTo(p.x, p.y, p.x + 2, p.y, { steps: 2 })
        expect(sent).toEqual([])
        expect(elementExists("number-control-edit")).toBe(true)
    })

    test("a lost capture commits the dragged value once", () => {
        const sent: Sent[] = []
        mount(<BarHost sent={sent} />)
        const p = at()
        dragThenLoseCapture(p.x, p.y, p.x + 30)
        expect(sent.filter(s => s.phase === "live").length > 0).toBe(true)
        expect(sent.filter(s => s.phase === "commit")).toEqual([{ v: 40, phase: "commit" }])
    })
})

describe("number drag pins: PropertyNumber", () => {
    test("a lost capture commits the dragged value once", () => {
        const sent: Sent[] = []
        function Host() {
            const [value, setValue] = useState(1)
            return <PropertyNumber value={value} step={0.01} min={0} max={4} testID="pn" onChange={(v, phase) => { sent.push({ v, phase }); setValue(v) }} />
        }
        mount(<Host />)
        expect(getText("pn-text")).toBe("1.00")
        const r = getRect("pn")
        dragThenLoseCapture(r.x + r.width / 2, r.y + r.height / 2, r.x + r.width / 2 + 40)
        expect(sent.filter(s => s.phase === "live").length > 0).toBe(true)
        const commits = sent.filter(s => s.phase === "commit")
        expect(commits.length).toBe(1)
        expect(commits[0].v).toBe(lastOf(sent, "live"))
    })
})

describe("number drag pins: BrushRangeSlider", () => {
    function Host({ sent }: { sent: Sent[] }) {
        const [range, setRange] = useState({ min: 0.2, max: 0.8 })
        return (
            <BrushRangeSlider testID="range" label="Size" minValue={range.min} maxValue={range.max}
                onChangeMin={(v, phase) => { sent.push({ v, phase: phase ?? "commit" }); if (phase !== "live") setRange(r => ({ ...r, min: v })) }}
                onChangeMax={(v, phase) => { sent.push({ v, phase: phase ?? "commit" }); if (phase !== "live") setRange(r => ({ ...r, max: v })) }} />
        )
    }

    test("layout, and a Shift drag lands where a plain one does", () => {
        const sent: Sent[] = []
        mount(<Host sent={sent} />)
        expectElement("range").toBeVisible()
        expectElement("range").toBeInsideOf("host")
        expect(auditLayout("host").filter(i => i.severity === "error")).toEqual([])
        const r = getRect("range")
        const y = r.y + r.height / 2
        const { plain, shift } = plainThenShift(mods => dragFromTo(r.x + r.width * 0.75, y, r.x + r.width * 0.6371, y, { steps: 4, modifiers: mods }), sent)
        expect(plain).toBeGreaterThan(0.2)
        expect(shift).toBe(plain)
    })
})
