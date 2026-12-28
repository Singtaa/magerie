// Every menu and flyout the title bar's side pills open, in both pill
// layouts: the Mac's (meta pill left, tools pill right) and Windows' (swapped,
// the caption buttons right), forced here by the platform. Each opens under
// its button, inside the window, on its pill's half of the window, lined up
// with its button by one rule (panels/pillSide.ts): Snap and Symmetry flush
// with the button's outer edge on its pill's side, as a menu opens; the
// flyouts and popovers centred under their button, kept 8 inside the window;
// the ⋯ menu flush with the meta pill's outer edge. A second press on the
// button closes what it opened (on Windows the Snap menu hung left of the
// magnet under Move and Paint, and a second press on Snap or Symmetry left
// its menu open; the others closed).
//
// The Skeleton and Scene editors' title bars open nothing (Mirror and the
// Hierarchy are plain toggles), so there is nothing of theirs to place.

import React from "react"
import { View } from "magerie-react"
import {
    describe, describeIf, test, expect, afterEach, mountTestHarness, click, rightClick, getRect, elementExists, expectElement, stubNative, advanceFrames, flushAll, pointerSequence,
} from "./framework"
import { TitleBar } from "../src/panels"
import type { PillSide } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, mountBoard, openEditor } from "./mesh-editor-harness"

registerUiIcons()
registerAppIcons()

// The test window, 1280 x 800 points on both platforms.
const WINDOW_WIDTH = 1280
const EDGE = 8

type Platform = "macos" | "windows"
/** How a menu lines up with its button: flush with the button's outer edge
 *  on its pill's side ("edge"), centred under it ("centre", kept EDGE inside
 *  the window), or flush with the meta pill's outer edge ("meta-pill"). */
type Align = "edge" | "centre" | "meta-pill"

interface Opener {
    button: string
    menu: string
    align: Align
    /** The pill the button sits in. */
    pill: "tools" | "meta"
    /** The press that opens it: a click (the default) or a right click (a
     *  group face's flyout, whatever is in use). */
    open?: "click" | "rightClick"
}

function sideOf(platform: Platform, pill: "tools" | "meta"): PillSide {
    const tools: PillSide = platform === "windows" ? "left" : "right"
    return pill === "tools" ? tools : tools === "left" ? "right" : "left"
}

function settle(): void {
    advanceFrames(2)
    flushAll()
}

/** A press on the button as a person makes one: down, a frame or two, up.
 *  A click-away backdrop that closes on the down and hands the down on to
 *  what is under it (the context menu does) lets the button see the down
 *  and the up, and open again: one injected click, down and up together,
 *  never shows it. */
function secondPress(testID: string): void {
    const r = getRect(testID)
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    pointerSequence([{ type: "down", x, y, button: 0, buttons: 1 }])
    settle()
    pointerSequence([{ type: "up", x, y, button: 0, buttons: 0 }])
    settle()
}

/** Opens `o`, holds its menu to the rule, then a second press on the button
 *  closes it. Returns what went wrong, one line per fault. */
function placeAndToggle(platform: Platform, o: Opener): string[] {
    const faults: string[] = []
    if (o.open === "rightClick") rightClick(o.button)
    else click(o.button)
    settle()
    if (!elementExists(o.menu)) return [`${o.button}: no ${o.menu} after a press`]
    expectElement(o.menu).toBeVisible()
    const b = getRect(o.button)
    const m = getRect(o.menu)
    const side = sideOf(platform, o.pill)
    const right = m.x + m.width
    const at = `${o.menu} ${Math.round(m.x)}..${Math.round(right)} under ${o.button} ${Math.round(b.x)}..${Math.round(b.x + b.width)}`
    if (m.y < b.y + b.height - 2) faults.push(`${at}: not under the button (menu top ${m.y}, button bottom ${b.y + b.height})`)
    if (m.x < 0 || right > WINDOW_WIDTH) faults.push(`${at}: leaves the window`)
    if (side === "left" ? right > WINDOW_WIDTH / 2 : m.x < WINDOW_WIDTH / 2) faults.push(`${at}: off the ${side} half, where its pill sits`)
    if (o.align === "edge") {
        const off = side === "right" ? right - (b.x + b.width) : m.x - b.x
        if (Math.abs(off) > 1) faults.push(`${at}: not flush with the button's ${side} edge (off by ${Math.round(off)})`)
    } else if (o.align === "centre") {
        const off = m.x + m.width / 2 - (b.x + b.width / 2)
        const clamped = m.x <= EDGE + 1 || right >= WINDOW_WIDTH - EDGE - 1
        if (Math.abs(off) > 1 && !clamped) faults.push(`${at}: not centred under the button (off by ${Math.round(off)})`)
    } else {
        const pill = getRect("titlebar-meta-pill")
        const off = side === "left" ? m.x - pill.x : right - (pill.x + pill.width)
        if (Math.abs(off) > 1) faults.push(`${at}: not flush with the meta pill's ${side} edge (off by ${Math.round(off)})`)
    }
    secondPress(o.button)
    if (elementExists(o.menu)) faults.push(`${o.menu}: still open after a second press on ${o.button}`)
    return faults
}

function Board() {
    return (
        <SettingsProvider>
            <ThemeProvider>
                {/* The colour control places its picker inside app-root, as App has it. */}
                <View testID="app-root" style={{ width: WINDOW_WIDTH, height: 800 }}>
                    <TitleBar documentName="Balloon Festival" onAction={() => {}} activeTool="brush" />
                </View>
            </ThemeProvider>
        </SettingsProvider>
    )
}

const BOARD: Opener[] = [
    { button: "titlebar-menu-button", menu: "titlebar-menu", align: "meta-pill", pill: "meta" },
    { button: "titlebar-snap-grid-button", menu: "titlebar-grid-popover", align: "centre", pill: "meta" },
    { button: "titlebar-tool-group-paint", menu: "titlebar-tool-flyout-paint", align: "centre", pill: "tools", open: "rightClick" },
    { button: "titlebar-tool-group-retouch", menu: "titlebar-tool-flyout-retouch", align: "centre", pill: "tools", open: "rightClick" },
    { button: "titlebar-tool-group-annotate", menu: "titlebar-tool-flyout-annotate", align: "centre", pill: "tools", open: "rightClick" },
    { button: "titlebar-tool-group-vector", menu: "titlebar-tool-flyout-vector", align: "centre", pill: "tools", open: "rightClick" },
    { button: "titlebar-color-swatch", menu: "titlebar-color-popover", align: "centre", pill: "tools" },
]

const MESH_EDITOR: Opener[] = [
    { button: "mesh-editor-tool-transform", menu: "mesh-editor-transform-flyout", align: "centre", pill: "tools", open: "rightClick" },
    { button: "mesh-editor-snap", menu: "mesh-editor-snap-flyout", align: "edge", pill: "tools" },
    { button: "mesh-editor-symmetry", menu: "mesh-editor-symmetry-flyout", align: "edge", pill: "tools" },
    { button: "mesh-editor-panels", menu: "mesh-editor-panels-flyout", align: "centre", pill: "tools", open: "rightClick" },
]

for (const platform of ["macos", "windows"] as const) {
    const layout = platform === "windows" ? "Windows' layout (tools pill left)" : "the Mac's layout (tools pill right)"

    describe(`Title bar menus by their pill's side: the board, ${layout}`, () => {
        test("the ⋯ menu, the grid popover, each tool group's flyout and the colour picker open under their button and close on a second press", () => {
            stubNative(magerie, "platform", platform)
            mountTestHarness(<Board />)
            settle()
            expect(getRect("titlebar-tools-pill").x < WINDOW_WIDTH / 2, "the tools pill sits on the platform's side").toBe(platform === "windows")
            const faults = BOARD.flatMap(o => placeAndToggle(platform, o))
            expect(faults, faults.join("\n")).toEqual([])
        })
    })

    describeIf(MESH_VIEW, `Title bar menus by their pill's side: the 3D editor, ${layout}`, () => {
        afterEach(() => { releaseAllMeshes() })

        test("Transform, Snap, Symmetry and Panels open under their button and close on a second press", () => {
            stubNative(magerie, "platform", platform)
            mountBoard()
            openEditor()
            expect(getRect("titlebar-tools-pill").x < WINDOW_WIDTH / 2, "the tools pill sits on the platform's side").toBe(platform === "windows")
            const faults = MESH_EDITOR.flatMap(o => placeAndToggle(platform, o))
            expect(faults, faults.join("\n")).toEqual([])
        })
    })
}
