// The property panel kit (js/src/components/property-panel/), composed as
// the recipe (js/src/examples/recipes/property-panel.tsx) does: every field
// one row shape, so the label column, the value column and the key mark's
// slot line up whatever a row holds; presses hand back the box's rect; the
// switch is an ordinary row.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, beforeEach, mountTestHarness, getRect, click, expectElement, auditLayout, getText, elementExists, advanceFrames, readRegion, pixelAt, drag, type, clearInput, pressKey, pointerSequence } from "./framework"
import { PropertyCard, PropertyRow, PropertySection, PropertyValue, PropertyAxes, PropertySwitch, PropertyNumber, PropertyPercent, PROPERTY_LABEL_WIDTH } from "../src/components"
import type { PropertyAnchor, PropertyKeyMark } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { registerUiIcons } from "../src/components"

const WIDTH = 300

function Harness() {
    const [shown, setShown] = useState(false)
    const [key, setKey] = useState<PropertyKeyMark>("off")
    const [pressed, setPressed] = useState("none")
    const say = (what: string) => (a: PropertyAnchor) => setPressed(`${what} ${Math.round(a.x)} ${Math.round(a.y)} ${Math.round(a.width)} ${Math.round(a.height)}`)
    return (
        <ThemeProvider theme={carbonTheme}>
            <View testID="pp-root" style={{ width: WIDTH, padding: 20 }}>
                <PropertyCard title="Torch light" type="Light" testID="pp-card">
                    <PropertyRow label="Kind" testID="pp-kind"><PropertyValue text="Point" choice onPress={say("kind")} testID="pp-kind-value" /></PropertyRow>
                    <PropertySection title="Place" testID="pp-place" />
                    <PropertyRow label="Position" keyMark="off" testID="pp-pos"><PropertyAxes values={["-1.4", "1.8", "0.6"]} onPress={(i, a) => say(`axis${i}`)(a)} testID="pp-pos-axes" /></PropertyRow>
                    <PropertyRow label="Turn" keyMark={key} onKey={() => setKey(k => k === "on" ? "off" : "on")} testID="pp-turn"><PropertyValue text="35°" testID="pp-turn-value" /></PropertyRow>
                    <PropertyRow label="Colour" keyMark="on" testID="pp-colour"><PropertyValue text="Torch orange" swatch="#ff8a3d" testID="pp-colour-value" /></PropertyRow>
                    <PropertyRow label="Fixed" testID="pp-fixed"><PropertyValue text="Not keyable" testID="pp-fixed-value" /></PropertyRow>
                    <PropertySwitch label="Shown" value={shown} onChange={setShown} testID="pp-shown" />
                </PropertyCard>
                <Text testID="pp-pressed" style={{ position: "absolute", left: -9999, top: -9999 }}>{pressed}</Text>
                <Text testID="pp-state" style={{ position: "absolute", left: -9999, top: -9999 }}>{`${shown} ${key}`}</Text>
            </View>
        </ThemeProvider>
    )
}

const ROWS = ["pp-kind", "pp-pos", "pp-turn", "pp-colour", "pp-fixed"]

describe("property panel kit", () => {
    beforeEach(() => {
        // The app registers them at start; the key mark and chevron are its.
        registerUiIcons()
        mountTestHarness(<Harness />)
    })

    test("the card, its header and every row are visible inside it, with no layout errors", () => {
        expectElement("pp-card").toBeVisible()
        expectElement("pp-card-title").toBeInsideOf("pp-card")
        expectElement("pp-card-title").toMeetWCAG("AA", "pp-card")
        for (const id of [...ROWS, "pp-place", "pp-shown"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("pp-card")
        }
        expect(auditLayout("pp-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("one row shape: labels share a column, values start and end at one x, the key slot kept on a row with no mark", () => {
        const card = getRect("pp-card")
        const valueIds = ["pp-kind-value", "pp-pos-axes-0", "pp-turn-value", "pp-colour-value", "pp-fixed-value"]
        const labels = ROWS.map(id => getRect(`${id}-label`))
        expect(new Set(labels.map(r => r.x)).size).toBe(1)
        const starts = valueIds.map(id => getRect(id).x)
        expect(new Set(starts).size).toBe(1)
        expect(starts[0] - labels[0].x).toBe(PROPERTY_LABEL_WIDTH)
        const ends = ["pp-kind-value", "pp-pos-axes-2", "pp-turn-value", "pp-colour-value", "pp-fixed-value"].map(id => { const r = getRect(id); return r.x + r.width })
        expect(new Set(ends.map(Math.round)).size).toBe(1)
        // The key mark sits right of the values, inside the card.
        const key = getRect("pp-colour-key")
        expect(key.x).toBeGreaterThanOrEqual(ends[0])
        expectElement("pp-colour-key").toBeInsideOf("pp-card")
        expect(elementExists("pp-fixed-key")).toBe(false)
        // Rows are one height, the switch row too.
        const heights = [...ROWS, "pp-shown"].map(id => getRect(id).height)
        expect(new Set(heights).size).toBe(1)
        expect(getRect("pp-shown-switch").x).toBe(starts[0])
        expect(card.width).toBe(WIDTH - 40)
    })

    test("labels and values meet WCAG AA on the card and in their boxes", () => {
        for (const id of ROWS) expectElement(`${id}-label`).toMeetWCAG("AA", "pp-card")
        expectElement("pp-turn-value-text").toMeetWCAG("AA", "pp-turn-value")
        expectElement("pp-colour-value-text").toMeetWCAG("AA", "pp-colour-value")
        expectElement("pp-shown-label").toMeetWCAG("AA", "pp-card")
        expectElement("pp-colour-value-swatch").toBeInsideOf("pp-colour-value")
    })

    test("a pressed value box hands back its own screen rect", () => {
        click("pp-kind-value")
        const r = getRect("pp-kind-value")
        expect(getText("pp-pressed")).toBe(`kind ${Math.round(r.x)} ${Math.round(r.y)} ${Math.round(r.width)} ${Math.round(r.height)}`)
        click("pp-pos-axes-2")
        const a = getRect("pp-pos-axes-2")
        expect(getText("pp-pressed")).toBe(`axis2 ${Math.round(a.x)} ${Math.round(a.y)} ${Math.round(a.width)} ${Math.round(a.height)}`)
    })

    test("the key mark presses where onKey is given, and its colour follows on / off", () => {
        const before = keyInk("pp-turn-key")
        click("pp-turn-key")
        expect(getText("pp-state")).toBe("false on")
        const after = keyInk("pp-turn-key")
        // Off draws textSecondary (grey); on draws the accent (a hue).
        expect(chroma(before)).toBeLessThan(30)
        expect(chroma(after)).toBeGreaterThan(60)
    })

    test("the switch row flips from anywhere on the row, and the track shows it", () => {
        const track = getRect("pp-shown-switch")
        const at = { x: Math.round(track.x + 10), y: Math.round(track.y + track.height / 2) }
        settle()
        const off = pixelAt(at.x, at.y)
        click("pp-shown-label")
        expect(getText("pp-state")).toBe("true off")
        settle()
        const on = pixelAt(at.x, at.y)
        expect(Math.abs(on.r - off.r) + Math.abs(on.g - off.g) + Math.abs(on.b - off.b)).toBeGreaterThan(60)
        // A click on the switch itself flips it once, not twice (the row
        // presses; the Switch does not press itself here).
        click("pp-shown-switch")
        expect(getText("pp-state")).toBe("false off")
    })
})

/** The most saturated pixel in a key mark's box. */
function keyInk(id: string): { r: number; g: number; b: number } {
    settle()
    const px = readRegion(id)
    let best = { r: 0, g: 0, b: 0 }
    for (let y = 0; y < px.height; y++) {
        for (let x = 0; x < px.width; x++) {
            const p = px.at(x, y)
            if (Math.max(p.r, p.g, p.b) > Math.max(best.r, best.g, best.b)) best = p
        }
    }
    return best
}

function chroma(p: { r: number; g: number; b: number }): number {
    return Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b)
}

/** Past the switch's 200 ms slide, then a drawn frame to read. */
function settle(): void {
    advanceFrames(20)
    magerie.forceRender()
}

const EDITOR = "property-number-edit"

function NumberHarness() {
    const [value, setValue] = useState(1)
    const [log, setLog] = useState<string[]>([])
    return (
        <ThemeProvider theme={carbonTheme}>
            <View testID="pn-root" style={{ width: WIDTH, padding: 20 }}>
                <PropertyCard testID="pn-card">
                    <PropertyRow label="Size" keyMark="off" testID="pn-row">
                        <PropertyNumber value={value} step={0.01} min={0} max={4} testID="pn-size" onChange={(v, phase) => {
                            setValue(v)
                            setLog(l => [...l, `${phase} ${v}`])
                        }} />
                    </PropertyRow>
                </PropertyCard>
                <Text testID="pn-log" style={{ position: "absolute", left: -9999, top: -9999 }}>{log.join(";")}</Text>
            </View>
        </ThemeProvider>
    )
}

const log = () => getText("pn-log").split(";").filter(Boolean)

describe("property panel kit - PropertyNumber", () => {
    beforeEach(() => {
        registerUiIcons()
        mountTestHarness(<NumberHarness />)
    })

    test("shows the value to its step's decimals, in the row's value column, readable", () => {
        expect(getText("pn-size-text")).toBe("1.00")
        expectElement("pn-size").toBeInsideOf("pn-card")
        expect(getRect("pn-size").x - getRect("pn-row-label").x).toBe(PROPERTY_LABEL_WIDTH)
        expectElement("pn-size-text").toMeetWCAG("AA", "pn-size")
        expect(auditLayout("pn-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a drag right sends live values a step a point and one commit at the end; the box shows each", () => {
        drag("pn-size", 50, 0, { steps: 5 })
        const l = log()
        expect(l.length).toBeGreaterThan(1)
        expect(l.slice(0, -1).every(x => x.startsWith("live "))).toBe(true)
        expect(l[l.length - 1]).toBe("commit 1.5")
        expect(getText("pn-size-text")).toBe("1.50")
        expect(elementExists(EDITOR)).toBe(false)
    })

    test("Shift makes the drag fine, a tenth of the step; the value stays in min and max", () => {
        drag("pn-size", 50, 0, { steps: 5, modifiers: magerie.Modifier.Shift })
        expect(log()[log().length - 1]).toBe("commit 1.05")
        drag("pn-size", -400, 0, { steps: 4 })
        expect(log()[log().length - 1]).toBe("commit 0")
        expect(getText("pn-size-text")).toBe("0.00")
    })

    test("Shift down or up mid-drag starts again from where the value is (Blender's re-base), not rescaling the whole drag", () => {
        const r = getRect("pn-size")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        const S = magerie.Modifier.Shift
        pointerSequence([
            { type: "down", x, y, button: 0 },
            { type: "move", x: x + 25, y, buttons: 1 },
            { type: "move", x: x + 50, y, buttons: 1 },
            // Shift down: the next 50 points a thousandth each.
            { type: "move", x: x + 50, y, buttons: 1, modifiers: S },
            { type: "move", x: x + 100, y, buttons: 1, modifiers: S },
        ])
        expect(getText("pn-size-text")).toBe("1.55")
        pointerSequence([
            // Shift up: a hundredth a point again, from 1.55.
            { type: "move", x: x + 100, y, buttons: 1 },
            { type: "move", x: x + 110, y, buttons: 1 },
            { type: "up", x: x + 110, y, button: 0 },
        ])
        expect(log()[log().length - 1]).toBe("commit 1.65")
    })

    test("a click opens the editor; a typed value commits once with Enter, clamped", () => {
        click("pn-size")
        expect(elementExists(EDITOR)).toBe(true)
        expectElement(EDITOR).toBeInsideOf("pn-card")
        clearInput(EDITOR)
        type(EDITOR, "2.25")
        pressKey("Enter", "Enter")
        expect(log()).toEqual(["commit 2.25"])
        expect(elementExists(EDITOR)).toBe(false)
        expect(getText("pn-size-text")).toBe("2.25")
        click("pn-size")
        clearInput(EDITOR)
        type(EDITOR, "9")
        pressKey("Enter", "Enter")
        expect(log()).toEqual(["commit 2.25", "commit 4"])
    })

    test("typed maths step from the shown value; Escape drops the typing and sends nothing", () => {
        click("pn-size")
        clearInput(EDITOR)
        type(EDITOR, "*2")
        pressKey("Enter", "Enter")
        expect(log()).toEqual(["commit 2"])
        click("pn-size")
        expect(elementExists(EDITOR)).toBe(true)
        clearInput(EDITOR)
        type(EDITOR, "3")
        pressKey("Escape", "Escape")
        expect(elementExists(EDITOR)).toBe(false)
        expect(log()).toEqual(["commit 2"])
        expect(getText("pn-size-text")).toBe("2.00")
    })
})

function PercentHarness() {
    const [value, setValue] = useState(0.5)
    const [log, setLog] = useState<string[]>([])
    return (
        <ThemeProvider theme={carbonTheme}>
            <View testID="pp-root" style={{ width: WIDTH, padding: 20 }}>
                <PropertyCard testID="pp-card">
                    <PropertyRow label="Opacity" testID="pp-row">
                        <PropertyPercent value={value} testID="pp-opacity" onChange={(v, phase) => {
                            setValue(v)
                            setLog(l => [...l, `${phase} ${v}`])
                        }} />
                    </PropertyRow>
                </PropertyCard>
                <Text testID="pp-log" style={{ position: "absolute", left: -9999, top: -9999 }}>{log.join(";")}</Text>
            </View>
        </ThemeProvider>
    )
}

const percentLog = () => getText("pp-log").split(";").filter(Boolean)

// A fill for percentages only.
describe("property panel kit - PropertyPercent", () => {
    beforeEach(() => {
        registerUiIcons()
        mountTestHarness(<PercentHarness />)
    })

    test("a percent with a fill behind it as wide as the value, drawn, the number readable on it", () => {
        expect(getText("pp-opacity-text")).toBe("50%")
        const box = getRect("pp-opacity"), fill = getRect("pp-opacity-fill")
        expect(Math.abs(fill.width - box.width / 2)).toBeLessThanOrEqual(1)
        expect(fill.x).toBe(box.x)
        expectElement("pp-opacity-fill").toBeInsideOf("pp-opacity")
        expectElement("pp-opacity-text").toMeetWCAG("AA", "pp-opacity-fill")
        expectElement("pp-opacity-text").toMeetWCAG("AA", "pp-opacity")
        // Drawn: the filled half and the empty half differ, past the digits.
        magerie.forceRender()
        const y = box.y + 3
        const filled = pixelAt(box.x + box.width * 0.4, y), empty = pixelAt(box.x + box.width * 0.9, y)
        expect(Math.abs(filled.r - empty.r) + Math.abs(filled.g - empty.g) + Math.abs(filled.b - empty.b)).toBeGreaterThan(60)
        expect(auditLayout("pp-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a drag moves the fill's edge with the pointer: a quarter of the box is 25%, one commit; Shift a tenth as fast", () => {
        const box = getRect("pp-opacity")
        drag("pp-opacity", box.width / 4, 0, { steps: 5 })
        const l = percentLog()
        expect(l.slice(0, -1).every(x => x.startsWith("live "))).toBe(true)
        expect(l[l.length - 1]).toBe("commit 0.75")
        expect(getText("pp-opacity-text")).toBe("75%")
        expect(Math.abs(getRect("pp-opacity-fill").width - box.width * 0.75)).toBeLessThanOrEqual(1)
        drag("pp-opacity", box.width / 4, 0, { steps: 5, modifiers: magerie.Modifier.Shift })
        expect(percentLog()[percentLog().length - 1]).toBe("commit 0.775")
        drag("pp-opacity", box.width * 2, 0, { steps: 4 })
        expect(percentLog()[percentLog().length - 1]).toBe("commit 1")
    })

    test("a click types it: 25 is 25%", () => {
        click("pp-opacity")
        clearInput(EDITOR)
        type(EDITOR, "25")
        pressKey("Enter", "Enter")
        expect(percentLog()).toEqual(["commit 0.25"])
        expect(getText("pp-opacity-text")).toBe("25%")
        expect(Math.abs(getRect("pp-opacity-fill").width - getRect("pp-opacity").width / 4)).toBeLessThanOrEqual(1)
    })
})
